"""统一的工具安全元数据，驱动审批策略、重试过滤与界面目录投影。"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, Literal

from langchain_core.tools import BaseTool

ToolEffect = Literal["read_only", "state", "write", "destructive", "exec", "network", "external"]


@dataclass(frozen=True, slots=True)
class ToolSafety:
    """单个工具的副作用分级与参数归一化元数据。"""

    effect: ToolEffect
    read_only: bool
    destructive: bool
    workspace_scoped_auto: bool = False
    retryable: bool = False
    default_args: Mapping[str, Any] = field(default_factory=dict)

    def to_metadata(self) -> dict[str, Any]:
        return {
            "effect": self.effect,
            "read_only": self.read_only,
            "destructive": self.destructive,
            "workspace_scoped_auto": self.workspace_scoped_auto,
        }


_READ_ONLY_RETRYABLE = ToolSafety(
    effect="read_only", read_only=True, destructive=False, retryable=True
)
_READ_ONLY_STATE = ToolSafety(effect="state", read_only=True, destructive=False, retryable=False)
_NETWORK_READ_ONLY = ToolSafety(
    effect="network", read_only=True, destructive=False, retryable=True
)
_SESSION_CONTROL = ToolSafety(effect="state", read_only=False, destructive=False, retryable=False)
_WORKSPACE_WRITE = ToolSafety(
    effect="write",
    read_only=False,
    destructive=False,
    workspace_scoped_auto=True,
    retryable=False,
)
_WORKSPACE_DESTRUCTIVE = ToolSafety(
    effect="destructive",
    read_only=False,
    destructive=True,
    workspace_scoped_auto=True,
    retryable=False,
)
_EXTERNAL_DEFAULT = ToolSafety(
    effect="external", read_only=False, destructive=False, retryable=False
)

TOOL_SAFETY: dict[str, ToolSafety] = {
    # 只读查询工具（遇瞬时错误可自动重试）
    "read_file": _READ_ONLY_RETRYABLE,
    "list_directory": _READ_ONLY_RETRYABLE,
    "glob_search": _READ_ONLY_RETRYABLE,
    "grep_search": _READ_ONLY_RETRYABLE,
    "read_output_file": _READ_ONLY_RETRYABLE,
    "list_skills": _READ_ONLY_RETRYABLE,
    "read_skill_resource": _READ_ONLY_RETRYABLE,
    "search_memory": _READ_ONLY_RETRYABLE,
    "analyze_project": _READ_ONLY_RETRYABLE,
    "list_symbols": _READ_ONLY_RETRYABLE,
    "git": _READ_ONLY_RETRYABLE,
    "task_delivery": _READ_ONLY_RETRYABLE,
    # 联网只读查询
    "web_search": _NETWORK_READ_ONLY,
    "web_fetch": _NETWORK_READ_ONLY,
    # 只读档位允许的线程内状态读写工具
    "load_skill": _READ_ONLY_STATE,
    "write_todos": _READ_ONLY_STATE,
    "task_status": _READ_ONLY_STATE,
    "task_wait": _READ_ONLY_STATE,
    "list_tasks": _READ_ONLY_STATE,
    "report_to_parent": _READ_ONLY_STATE,
    # 会话控制与父任务协调（非只读档位下无需人工重复审批）
    "send_message_to_subagent": _SESSION_CONTROL,
    "task_cancel": _SESSION_CONTROL,
    "poll_background_command": _SESSION_CONTROL,
    "stop_background_command": _SESSION_CONTROL,
    # 需走审批规则的状态/委派工具
    "delegate_to_subagent": _SESSION_CONTROL,
    "propose_memory": _SESSION_CONTROL,
    # 文件写改与删除
    "write_file": _WORKSPACE_WRITE,
    "search_replace": _WORKSPACE_WRITE,
    "multi_edit": _WORKSPACE_WRITE,
    "delete_file": _WORKSPACE_DESTRUCTIVE,
    # 本机命令执行
    "execute_command_tool": ToolSafety(
        effect="exec",
        read_only=False,
        destructive=True,
        retryable=False,
        default_args={"cwd": ".", "timeout": 120, "input_text": None},
    ),
    "start_background_command": ToolSafety(
        effect="exec",
        read_only=False,
        destructive=True,
        retryable=False,
        default_args={"cwd": "."},
    ),
}

SESSION_CONTROL_TOOLS = frozenset(
    {
        "send_message_to_subagent",
        "task_cancel",
        "poll_background_command",
        "stop_background_command",
    }
)

QUERY_TOOLS = frozenset(
    name
    for name, safety in TOOL_SAFETY.items()
    if safety.read_only and safety.effect in {"read_only", "network"} or name == "load_skill"
)

RETRYABLE_QUERY_TOOLS = frozenset(
    name for name, safety in TOOL_SAFETY.items() if safety.retryable
)

READ_ONLY_STATE_TOOLS = frozenset(
    name
    for name, safety in TOOL_SAFETY.items()
    if safety.read_only and safety.effect == "state" and name != "load_skill"
)

READ_ONLY_ALLOWED_TOOLS = QUERY_TOOLS | READ_ONLY_STATE_TOOLS

FILE_MUTATIONS = frozenset(
    name for name, safety in TOOL_SAFETY.items() if safety.workspace_scoped_auto
)


def tool_safety(name: str, tool: BaseTool | None = None) -> ToolSafety:
    """依次从全局登记表、工具 metadata 查询安全元数据，缺省按外部工具保守处理。"""
    if name in TOOL_SAFETY:
        return TOOL_SAFETY[name]
    raw = (tool.metadata or {}).get("sayacode_safety") if tool is not None else None
    if isinstance(raw, Mapping):
        effect = raw.get("effect", "external")
        if effect not in {
            "read_only",
            "state",
            "write",
            "destructive",
            "exec",
            "network",
            "external",
        }:
            effect = "external"
        return ToolSafety(
            effect=effect,
            read_only=bool(raw.get("read_only", False)),
            destructive=bool(raw.get("destructive", False)),
            workspace_scoped_auto=bool(raw.get("workspace_scoped_auto", False)),
            retryable=False,
        )
    return _EXTERNAL_DEFAULT


def annotate_tool(tool: BaseTool, safety: ToolSafety | None = None) -> BaseTool:
    """返回附带 ``sayacode_safety`` 元数据的工具副本，不修改原对象。"""
    resolved = safety or tool_safety(tool.name, tool)
    metadata = {**(tool.metadata or {}), "sayacode_safety": resolved.to_metadata()}
    return tool.model_copy(update={"metadata": metadata})


__all__ = [
    "FILE_MUTATIONS",
    "QUERY_TOOLS",
    "READ_ONLY_ALLOWED_TOOLS",
    "READ_ONLY_STATE_TOOLS",
    "RETRYABLE_QUERY_TOOLS",
    "SESSION_CONTROL_TOOLS",
    "TOOL_SAFETY",
    "ToolEffect",
    "ToolSafety",
    "annotate_tool",
    "tool_safety",
]
