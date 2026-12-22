"""工作区文件检索工具，统一返回工作区内真实绝对路径。

LangChain 官方 FilesystemFileSearchMiddleware 把工作区根映射为虚拟 `/`，
会返回 `/lib/...` 这类不可直接传给 read_file 的路径。本子类在输出端还原真实
工作区路径、在输入端支持真实绝对路径，并补充排除、上下文行、行数上限与超限转存。
"""

from __future__ import annotations

import fnmatch
import re
import uuid
from collections import defaultdict
from pathlib import Path
from typing import Annotated, Literal

from langchain.agents.middleware import FilesystemFileSearchMiddleware
from langchain.tools import InjectedToolArg, ToolRuntime, tool

from ..paths import context_value
from .files import _output_dir

MAX_SEARCH_OUTPUT_CHARS = 20_000
_CONTENT_LINE_RE = re.compile(r"^(.*?):(\d+):(.*)$")


def _real_path_line(line: str, root: Path) -> str:
    """将虚拟根开头的路径行还原为工作区真实绝对路径。"""
    if not line.startswith("/"):
        return line
    head, separator, tail = line.partition(":")
    return f"{root / head.lstrip('/')}{separator}{tail}"


def _real_paths(text: str, root: Path) -> str:
    if not text:
        return text
    return "\n".join(_real_path_line(line, root) for line in text.splitlines())


def _line_path(line: str) -> str:
    """从 glob 或 grep 输出行中提取文件路径部分。"""
    match = _CONTENT_LINE_RE.match(line)
    if match:
        return match.group(1)
    # count 模式输出 `路径:计数`，需避开 Windows 盘符冒号。
    if ":" in line:
        head, _, tail = line.rpartition(":")
        if tail.isdigit() and head:
            return head
    return line


def _matches_glob(path_str: str, root: Path, pattern: str) -> bool:
    candidate = Path(path_str)
    rel = candidate.relative_to(root).as_posix() if candidate.is_relative_to(root) else path_str
    rel_clean = rel.replace("\\", "/")
    name = candidate.name
    return fnmatch.fnmatch(name, pattern) or fnmatch.fnmatch(rel_clean, pattern) or fnmatch.fnmatch(
        f"/{rel_clean}", pattern
    )


def _filter_exclude(text: str, root: Path, exclude: str | None) -> str:
    if not exclude or not text or text in {"No files found", "No matches found"}:
        return text
    kept = [
        line
        for line in text.splitlines()
        if not _matches_glob(_line_path(line), root, exclude)
    ]
    return "\n".join(kept)


def _expand_context_lines(text: str, root: Path, context_lines: int) -> str:
    if context_lines <= 0 or not text or text == "No matches found":
        return text
    matches_by_file: dict[str, set[int]] = defaultdict(set)
    order: list[str] = []
    for line in text.splitlines():
        match = _CONTENT_LINE_RE.match(line)
        if not match:
            continue
        file_path, lineno_str = match.group(1), match.group(2)
        if file_path not in matches_by_file:
            order.append(file_path)
        matches_by_file[file_path].add(int(lineno_str))
    if not order:
        return text
    rendered: list[str] = []
    for file_path in order:
        candidate = Path(file_path).resolve()
        if not candidate.is_relative_to(root) or not candidate.is_file():
            continue
        try:
            lines = candidate.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        total = len(lines)
        matched = matches_by_file[file_path]
        intervals: list[tuple[int, int]] = []
        for lineno in sorted(matched):
            start = max(1, lineno - context_lines)
            end = min(total, lineno + context_lines)
            if intervals and start <= intervals[-1][1] + 1:
                intervals[-1] = (intervals[-1][0], max(intervals[-1][1], end))
            else:
                intervals.append((start, end))
        for idx, (start, end) in enumerate(intervals):
            if idx > 0:
                rendered.append("--")
            for num in range(start, end + 1):
                sep = ":" if num in matched else "-"
                rendered.append(f"{file_path}{sep}{num}{sep}{lines[num - 1]}")
    return "\n".join(rendered) if rendered else text


def _apply_head_limit(text: str, head_limit: int | None) -> str:
    if head_limit is None or not text or text in {"No files found", "No matches found"}:
        return text
    if not 1 <= head_limit <= 2000:
        raise ValueError("head_limit must be 1..2000")
    lines = text.splitlines()
    if len(lines) <= head_limit:
        return text
    kept = lines[:head_limit]
    omitted = len(lines) - head_limit
    kept.append(f"... [{omitted} more lines omitted by head_limit={head_limit}]")
    return "\n".join(kept)


def _has_output_target(runtime: ToolRuntime | None) -> bool:
    if runtime is None:
        return False
    ctx = runtime.context
    return bool(context_value(ctx, "output_dir") or context_value(ctx, "workspace"))


def _bounded_output(text: str, runtime: ToolRuntime | None, source: str) -> str:
    """按 20k 字符及运行时字节上限截断检索结果，超限时把全文转存为输出文件。"""
    limit_bytes = 64 * 1024
    if runtime is not None:
        configured = int(context_value(runtime.context, "output_limit_bytes", 64 * 1024))
        if configured > 0:
            limit_bytes = configured
    encoded = text.encode("utf-8")
    over_chars = len(text) > MAX_SEARCH_OUTPUT_CHARS
    over_bytes = len(encoded) > limit_bytes
    if not over_chars and not over_bytes:
        return text
    spill_note = ""
    if runtime is not None and _has_output_target(runtime):
        path = _output_dir(runtime) / f"{source}-{uuid.uuid4().hex}.txt"
        path.write_text(text, encoding="utf-8")
        spill_note = f"\n完整输出已保存至 {path.name}（可用 read_output_file 查看）。"
    head = text[:MAX_SEARCH_OUTPUT_CHARS]
    base_trailer = (
        f"\n\n[输出已截断] {source} 本次共返回 {len(text):,} 字符，"
        f"只显示前 {len(head):,} 字符。请缩小范围后重试："
        "加 include/exclude 过滤文件类型、用更精确的 pattern，或先用 output_mode=count 定位文件。"
        f"{spill_note}"
    )
    if len(head.encode("utf-8")) + len(base_trailer.encode("utf-8")) > limit_bytes:
        budget = max(0, limit_bytes - len(base_trailer.encode("utf-8")))
        head = head.encode("utf-8")[:budget].decode("utf-8", "ignore")
    trailer = (
        f"\n\n[输出已截断] {source} 本次共返回 {len(text):,} 字符，"
        f"只显示前 {len(head):,} 字符。请缩小范围后重试："
        "加 include/exclude 过滤文件类型、用更精确的 pattern，或先用 output_mode=count 定位文件。"
        f"{spill_note}"
    )
    return f"{head}{trailer}"


def _truncate_output(text: str, *, tool: str, limit: int = MAX_SEARCH_OUTPUT_CHARS) -> str:
    """将过长检索文本截断到 ``limit`` 字符，并附带可执行的缩小范围提示。"""
    if not text or len(text) <= limit:
        return text
    head = text[:limit]
    return (
        f"{head}\n\n[输出已截断] {tool} 本次共返回 {len(text):,} 字符，"
        f"只显示前 {limit:,} 字符。请缩小范围后重试："
        "加 include 过滤文件类型、用更精确的 pattern，或先用 output_mode=count 定位文件。"
    )


class WorkspaceFileSearchMiddleware(FilesystemFileSearchMiddleware):
    """工作区范围内的 glob 与 grep 检索中间件，统一使用真实绝对路径。"""

    def __init__(
        self,
        *,
        root_path: str,
        use_ripgrep: bool = True,
        max_file_size_mb: int = 10,
    ) -> None:
        super().__init__(
            root_path=root_path,
            use_ripgrep=use_ripgrep,
            max_file_size_mb=max_file_size_mb,
        )
        root = self.root_path
        glob_inner = self.glob_search
        grep_inner = self.grep_search

        @tool
        def glob_search(
            pattern: str,
            path: str = "/",
            exclude: str | None = None,
            head_limit: int | None = None,
            runtime: Annotated[ToolRuntime | None, InjectedToolArg] = None,
        ) -> str:
            """按 glob 模式查找文件，按最近修改时间倒序排列。

            参数：
                pattern: glob 模式，如 '**/*.py' 或 'src/**/*.ts'。
                path: 搜索目录（工作区绝对路径、相对路径或 '/'）。
                exclude: 可选的排除 glob 模式，匹配文件名或相对路径。
                head_limit: 可选的最大返回行数（1..2000）。

            返回：
                换行分隔的绝对文件路径列表；无命中时返回 'No files found'。
            """
            raw = _real_paths(glob_inner.invoke({"pattern": pattern, "path": path}), root)
            filtered = _filter_exclude(raw, root, exclude)
            if exclude and not filtered:
                return "No files found"
            limited = _apply_head_limit(filtered, head_limit)
            return _bounded_output(limited, runtime, "glob_search")

        @tool
        def grep_search(
            pattern: str,
            path: str = "/",
            include: str | None = None,
            exclude: str | None = None,
            output_mode: Literal["files_with_matches", "content", "count"] = (
                "files_with_matches"
            ),
            context_lines: int = 0,
            head_limit: int | None = None,
            runtime: Annotated[ToolRuntime | None, InjectedToolArg] = None,
        ) -> str:
            """使用正则表达式检索文件内容。

            参数：
                pattern: 待匹配的正则表达式。
                path: 搜索目录（工作区绝对路径、相对路径或 '/'）。
                include: 可选的包含文件 glob 模式（如 '*.py'、'*.{ts,tsx}'）。
                exclude: 可选的排除文件 glob 模式。
                output_mode: 'files_with_matches'（默认）、'content' 或 'count'。
                context_lines: output_mode='content' 时的前后上下文行数（0..20）。
                head_limit: 可选的最大返回行数（1..2000）。

            返回：
                带工作区绝对路径的格式化命中结果；无命中时返回 'No matches found'。
            """
            if not 0 <= context_lines <= 20:
                raise ValueError("context_lines must be 0..20")
            raw = _real_paths(
                grep_inner.invoke(
                    {
                        "pattern": pattern,
                        "path": path,
                        "include": include,
                        "output_mode": output_mode,
                    }
                ),
                root,
            )
            filtered = _filter_exclude(raw, root, exclude)
            if exclude and not filtered:
                return "No matches found"
            if output_mode == "content" and context_lines > 0:
                filtered = _expand_context_lines(filtered, root, context_lines)
            limited = _apply_head_limit(filtered, head_limit)
            return _bounded_output(limited, runtime, "grep_search")

        self.glob_search = glob_search
        self.grep_search = grep_search
        self.tools = [glob_search, grep_search]

    def _validate_and_resolve_path(self, path: str) -> Path:
        """安全解析工作区绝对路径、虚拟路径或相对路径。"""
        text = str(path or "/")
        parts = Path(text).parts
        if ".." in parts or text.startswith("~") or "~" in parts:
            msg = "Path traversal not allowed"
            raise ValueError(msg)
        candidate = Path(text)
        if candidate.is_absolute():
            resolved = candidate.resolve()
            if resolved.is_relative_to(self.root_path):
                return resolved
        relative = text.lstrip("/")
        full = (self.root_path / relative).resolve()
        if not full.is_relative_to(self.root_path):
            msg = f"Path outside root directory: {text}"
            raise ValueError(msg)
        return full


__all__ = ["MAX_SEARCH_OUTPUT_CHARS", "WorkspaceFileSearchMiddleware"]
