"""会话信任策略与官方 HITL 的条件中断。

只读、询问、工作区内自动改动和完全信任共用一套工具边界；
需要人工确认时交给官方 HITL。
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from ..config import TRUST_LEVELS, TrustLevel, normalize_trust
from ..paths import context_value, is_protected_workspace_path, workspace_path
from ..tools.metadata import (
    FILE_MUTATIONS,
    QUERY_TOOLS,
    READ_ONLY_ALLOWED_TOOLS,
    READ_ONLY_STATE_TOOLS,
    SESSION_CONTROL_TOOLS,
    tool_safety,
)

Action = Literal["allow", "ask", "deny"]
READ_ONLY_ROLES = frozenset({"planner", "reviewer"})


def hooks_allowed(trust_level: str, agent_role: str) -> bool:
    """Hook 可执行本地命令，只在允许本机脚本的线程中启用。"""
    return trust_level in {"ask", "full"} and agent_role not in READ_ONLY_ROLES


def _call_key(name: str, arguments: Mapping[str, Any], context: Any) -> str:
    # 合并默认参数并对路径类参数按工作区归一化，这样同义写法能命中同一条记住的批准。
    normalized = dict(tool_safety(name).default_args)
    normalized.update(arguments)
    for key in ("path", "file_path", "root_dir", "cwd"):
        if value := normalized.get(key):
            normalized[key] = str(workspace_path(context, str(value)))
    identity = json.dumps(
        {"tool": name, "workspace": str(workspace_path(context)), "arguments": normalized},
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(identity.encode("utf-8")).hexdigest()


def is_read_only(name: str, arguments: Mapping[str, Any]) -> bool:
    """判断调用是否可在只读档执行；待办和父子消息属于运行状态操作。"""
    if name in READ_ONLY_ALLOWED_TOOLS:
        return True
    return name == "delegate_to_subagent" and arguments.get("role", "planner") in {
        "planner",
        "reviewer",
    }


def _mutation_paths(name: str, arguments: Mapping[str, Any]) -> list[str] | None:
    """提取文件修改类工具的目标路径列表，参数非法时返回 None。"""
    if name == "multi_edit":
        raw_edits = arguments.get("edits")
        if not isinstance(raw_edits, list) or not raw_edits:
            return None
        paths: list[str] = []
        for item in raw_edits:
            path = item.get("path") if isinstance(item, Mapping) else getattr(item, "path", None)
            if not isinstance(path, str) or not path:
                return None
            paths.append(path)
        return paths
    path = arguments.get("path")
    if not isinstance(path, str) or not path:
        return None
    return [path]


@dataclass(frozen=True)
class PolicyDecision:
    """一次权限判定的结果快照。动作只有放行询问拒绝三种，原因给人看，来源标明是信任档位还是会话记住。"""

    action: Action
    reason: str
    source: str = "trust"


@dataclass
class Policy:
    """记录单线程信任档位和仅在询问档生效的精确调用授权。"""

    trust_level: TrustLevel = "ask"
    session_grants: set[str] = field(default_factory=set)

    def grant_call(self, name: str, arguments: Mapping[str, Any], context: Any) -> str:
        """记住一次精确调用，下次同形调用可直接放行。传入工具名参数和上下文，返回调用指纹。只在询问档位下调用，别的档位记了也用不上。"""
        key = _call_key(name, arguments, context)
        self.session_grants.add(key)
        return key

    def decide(self, name: str, arguments: Mapping[str, Any], context: Any) -> PolicyDecision:
        """先落实角色上限，再按当前线程档位判定一次工具调用。"""
        level = self.trust_level
        read_only = is_read_only(name, arguments)
        if context_value(context, "agent_role") in READ_ONLY_ROLES and not read_only:
            return PolicyDecision("deny", "规划和评审子 Agent 只能调用只读工具")
        if level == "full":
            return PolicyDecision("allow", "Full trust")
        if read_only:
            return PolicyDecision("allow", "Read-only tool")
        if level == "read_only":
            return PolicyDecision("deny", "Tool unavailable in read-only trust")
        if name in SESSION_CONTROL_TOOLS:
            return PolicyDecision("allow", "会话控制与任务消息不需要工具审批")
        if level == "workspace_auto":
            if name in FILE_MUTATIONS:
                paths = _mutation_paths(name, arguments)
                if not paths:
                    return PolicyDecision("deny", "文件写入必须提供路径")
                workspace = workspace_path(context)
                for raw_path in paths:
                    try:
                        target = workspace_path(context, raw_path)
                        parent = workspace_path(context, Path(raw_path).parent)
                    except (OSError, ValueError):
                        return PolicyDecision("deny", "文件写入路径无效")
                    if not target.is_relative_to(workspace) or (
                        name == "delete_file" and not parent.is_relative_to(workspace)
                    ):
                        return PolicyDecision("deny", "文件工具不能写入工作区外")
                    if name == "delete_file" and target == workspace:
                        return PolicyDecision("deny", "禁止删除工作区根目录")
                    if is_protected_workspace_path(target, workspace):
                        return PolicyDecision(
                            "ask", "受保护的工作区配置或仓库元数据路径需要人工批准"
                        )
                return PolicyDecision("allow", "文件工具在工作区内自动放行")
            return PolicyDecision("ask", "此工具需要人工批准")
        if _call_key(name, arguments, context) in self.session_grants:
            return PolicyDecision("allow", "Exact call approved for this session", "session")
        return PolicyDecision("ask", "Side-effecting tool requires approval")


def policy_for(context: Any) -> Policy:
    """从上下文取出会话策略，拿不到就给默认询问策略。传入上下文，返回策略对象。返回的默认对象不要外存，记批准会丢。"""
    policy = context_value(context, "policy")
    return policy if isinstance(policy, Policy) else Policy()


__all__ = [
    "Policy",
    "PolicyDecision",
    "TrustLevel",
    "TRUST_LEVELS",
    "QUERY_TOOLS",
    "READ_ONLY_ALLOWED_TOOLS",
    "READ_ONLY_STATE_TOOLS",
    "READ_ONLY_ROLES",
    "FILE_MUTATIONS",
    "SESSION_CONTROL_TOOLS",
    "hooks_allowed",
    "is_read_only",
    "normalize_trust",
    "policy_for",
]
