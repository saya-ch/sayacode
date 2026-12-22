"""本地安装拥有的文件位置。

目录存放应用元数据和图数据库。会话消息只在检查点库中。
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any


def context_value(context: Any, name: str, default: Any = None) -> Any:
    """从字典或运行上下文对象读取一个命名值。"""
    return (
        context.get(name, default)
        if isinstance(context, Mapping)
        else getattr(context, name, default)
    )


def workspace_path(context: Any, value: str | Path = ".") -> Path:
    """相对当前运行工作区解析路径，绝对路径保持全局语义。"""
    root = Path(context_value(context, "workspace", Path.cwd())).expanduser().resolve()
    candidate = Path(value).expanduser()
    return (candidate if candidate.is_absolute() else root / candidate).resolve()


def is_protected_workspace_path(target: Path, workspace: Path) -> bool:
    """判断路径是否为工作区根目录、版本库/代理配置目录（.git/.sayacode）或 .mcp.json。"""
    resolved_target = target.resolve()
    resolved_root = workspace.resolve()
    if resolved_target == resolved_root:
        return True
    if not resolved_target.is_relative_to(resolved_root):
        return False
    parts = [part.lower() for part in resolved_target.relative_to(resolved_root).parts]
    if not parts:
        return True
    if parts[0] in {".git", ".sayacode"}:
        return True
    return len(parts) == 1 and parts[0] == ".mcp.json"


def workspace_write_path(context: Any, value: str | Path, *, deleting: bool = False) -> Path:
    """在文件工具实际落盘前，按当前线程档位检查写入路径。"""
    root = workspace_path(context)
    target = workspace_path(context, value)
    policy = context_value(context, "policy")
    level = getattr(policy, "trust_level", context_value(context, "trust_level", "ask"))
    role = context_value(context, "agent_role", "main")
    if level == "read_only" or role in {"planner", "reviewer"}:
        raise PermissionError("当前线程不允许使用文件写入工具")
    if deleting and target == root:
        raise PermissionError("禁止删除工作区根目录")
    if level == "workspace_auto" and not target.is_relative_to(root):
        raise PermissionError("工作区内自动改动不允许文件工具写入工作区外")
    return target


def _private_dir(path: Path) -> Path:
    # 建出私有目录，非视窗系统顺手收紧权限，收不紧也不报错，调用方直接拿返回的路径用。
    path.mkdir(parents=True, exist_ok=True)
    if os.name != "nt":
        try:
            path.chmod(0o700)
        except OSError:
            pass
    return path


@dataclass(frozen=True, slots=True)
class AppPaths:
    """解析后的一套本地安装路径。根下放配置和库，敏感输出目录自动建好并收紧权限。"""

    home: Path

    @classmethod
    def resolve(cls, home: str | Path | None = None, *, create: bool = True) -> "AppPaths":
        """解析安装根目录。传入指定目录或空，返回路径集合。优先级是传入值先于环境变量再兜底家目录，建目录失败会直接抛错。"""
        configured = home or os.environ.get("SAYACODE_HOME")
        root = Path(configured).expanduser() if configured else Path.home() / ".sayacode"
        root = root.resolve()
        if create:
            _private_dir(root)
        return cls(root)

    @property
    def config(self) -> Path:
        return self.home / "config.json"

    @property
    def checkpoints(self) -> Path:
        return self.home / "checkpoints.sqlite3"

    @property
    def store(self) -> Path:
        return self.home / "store.sqlite3"

    @property
    def audit(self) -> Path:
        return self.home / "audit.jsonl"

    @property
    def outputs(self) -> Path:
        return _private_dir(self.home / "outputs")

    @property
    def worktrees(self) -> Path:
        return _private_dir(self.home / "worktrees")

    @property
    def hooks(self) -> Path:
        return self.home / "hooks.json"

    @property
    def instructions(self) -> Path:
        """用户手工维护的全局说明，和自动学习记忆分开。"""
        return self.home / "instructions.md"

    @property
    def global_skill_roots(self) -> tuple[Path, ...]:
        """返回额外的全局 Skill 目录（~/.agent/skills 与 ~/.agents/skills）。

        仅在使用默认 ~/.sayacode（或目录名为 .sayacode）时自动发现上级目录中的
        .agent/skills 与 .agents/skills，避免隔离测试目录误读本机真实全局技能；
        亦可通过 SAYACODE_GLOBAL_SKILL_DIRS（以系统路径分隔符分隔）显式指定。
        """
        candidates: list[Path] = []
        default_home = (Path.home() / ".sayacode").resolve()
        if self.home == default_home or self.home.name == ".sayacode":
            candidates.append(self.home.parent / ".agent" / "skills")
            candidates.append(self.home.parent / ".agents" / "skills")
        extra = os.environ.get("SAYACODE_GLOBAL_SKILL_DIRS", "")
        for part in extra.split(os.pathsep):
            cleaned = part.strip()
            if cleaned:
                candidates.append(Path(cleaned).expanduser())
        deduped: list[Path] = []
        seen: set[Path] = set()
        for item in candidates:
            resolved = item.resolve()
            if resolved not in seen:
                seen.add(resolved)
                deduped.append(resolved)
        return tuple(deduped)

    def project_root(self, workspace: Path) -> Path:
        """返回工作区内的项目配置目录。传入工作区，返回其下配置目录。不建目录，只是拼路径。"""
        return workspace / ".sayacode"

    def project_hooks(self, workspace: Path) -> Path:
        """返回工作区内的钩子配置文件路径。传入工作区，返回文件路径。不读文件不存在也不报错。"""
        return self.project_root(workspace) / "hooks.json"


__all__ = [
    "AppPaths",
    "context_value",
    "is_protected_workspace_path",
    "workspace_path",
    "workspace_write_path",
]
