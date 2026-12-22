"""只读 Git 查询工具，内置选项注入与钩子禁用防护。"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Literal

from langchain.tools import ToolRuntime, tool

from .files import _path
from .shell import _run_process

GitAction = Literal[
    "status",
    "diff",
    "log",
    "branch",
    "remote",
    "show",
    "blame",
    "stash_list",
    "worktree_list",
    "reflog",
]
_REF_REJECTED_ACTIONS = frozenset({"status", "branch", "remote", "stash_list", "worktree_list"})


def _validate_git_argument(value: str, label: str, *, required: bool = False) -> None:
    if required and not value.strip():
        raise ValueError(f"{label} must not be empty")
    if value.startswith("-") or any(
        ord(character) < 32 or ord(character) == 127 for character in value
    ):
        raise ValueError(f"{label} cannot contain control characters or begin with '-'")


@tool
async def git(
    action: GitAction,
    runtime: ToolRuntime[Any],
    cwd: str = ".",
    ref: str = "",
    paths: list[str] | None = None,
    limit: int = 25,
    staged: bool = False,
    stat: bool = False,
) -> dict[str, Any]:
    """执行只读 Git 查询（写操作请走 execute_command_tool）。

    参数：
        action: 支持 status、diff、log、branch、remote、show、blame、
            stash_list、worktree_list、reflog。
        cwd: 仓库目录（默认 '.'）。
        ref: 用于 diff、show、log、blame 或 reflog 的引用/范围。
        paths: 位于 cwd 内的路径列表（blame 须且仅传 1 个路径）。
        limit: log、stash_list、reflog 的条数上限（1..200，默认 25）。
        staged: action='diff' 时查看暂存区改动（--staged）。
        stat: diff、show 或 log 时输出变更统计（--stat）。

    返回：
        结构化命令结果字典（exit_code、stdout、stderr、输出文件及截断标记）。
    """
    _validate_git_argument(ref, "Git reference")
    if ref and action in _REF_REJECTED_ACTIONS:
        raise ValueError(f"ref is not supported for git action {action!r}")
    if staged and action != "diff":
        raise ValueError("staged is only supported for action='diff'")
    if stat and action not in {"diff", "show", "log"}:
        raise ValueError("stat is only supported for diff, show, and log")
    directory = _path(runtime, cwd)
    safe_paths: list[str] = []
    for value in paths or []:
        candidate = Path(value).expanduser()
        if candidate.is_absolute():
            target = candidate.resolve()
        else:
            from_cwd = (directory / candidate).resolve()
            from_ws = _path(runtime, value)
            target = from_cwd if from_cwd.is_relative_to(directory) else from_ws
        if not target.is_relative_to(directory):
            raise ValueError("Git paths must be within cwd")
        safe_paths.append(str(target.relative_to(directory)))
    bounded_limit = max(1, min(limit, 200))
    args = [
        "git",
        "--no-pager",
        "--no-optional-locks",
        "-c",
        "core.fsmonitor=false",
        "-c",
        f"core.hooksPath={os.devnull}",
        "-c",
        "log.showSignature=false",
    ]
    if action == "stash_list":
        if safe_paths:
            raise ValueError("paths are not supported for stash_list")
        args += ["stash", "list", "-n", str(bounded_limit)]
    elif action == "worktree_list":
        if safe_paths:
            raise ValueError("paths are not supported for worktree_list")
        args += ["worktree", "list", "--porcelain"]
    elif action == "reflog":
        if safe_paths:
            raise ValueError("paths are not supported for reflog")
        args += ["reflog", "-n", str(bounded_limit), "--oneline"]
        if ref:
            args.append(ref)
    elif action == "blame":
        if len(safe_paths) != 1:
            raise ValueError("blame requires exactly one path in paths")
        args += ["blame"]
        if ref:
            args.append(ref)
        args += ["--", safe_paths[0]]
    else:
        args.append(action)
        if action in {"diff", "show", "log"}:
            args += ["--no-ext-diff", "--no-textconv"]
        if action == "status":
            args += ["--short", "--branch"]
        elif action == "log":
            args += [f"-{bounded_limit}", "--oneline"]
            if stat:
                args.append("--stat")
            if ref:
                args.append(ref)
        elif action == "branch":
            args += ["--list", "--all"]
        elif action == "remote":
            args += ["-v"]
        elif action == "diff":
            if staged:
                args.append("--staged")
            if stat:
                args.append("--stat")
            if ref:
                args.append(ref)
        elif action == "show":
            if stat:
                args.append("--stat")
            if ref:
                args.append(ref)
        if safe_paths:
            if action not in {"diff", "show", "log"}:
                raise ValueError("paths are supported for diff, show, log, and blame")
            args += ["--", *safe_paths]
    return await _run_process(args, runtime, cwd, 120)
