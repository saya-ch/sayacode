"""本地文件系统工具，支持原子写入、显式文本编码与超限结果转存。"""

from __future__ import annotations

import codecs
import hashlib
import json
import os
import re
import shutil
import tempfile
import threading
import uuid
from collections import deque
from collections.abc import Iterator
from itertools import islice
from pathlib import Path
from typing import Any, Literal

from langchain.tools import ToolRuntime, tool
from pydantic import BaseModel, Field

from ..paths import context_value, workspace_path, workspace_write_path

_IGNORED = {
    ".git",
    ".venv",
    "venv",
    "node_modules",
    "__pycache__",
    ".sayacode_outputs",
    ".pytest_cache",
    ".ruff_cache",
    ".mypy_cache",
    ".tox",
    "dist",
    "build",
    "target",
    ".next",
}
_EDIT_LOCK = threading.RLock()
_MAX_READ_FILE_BYTES = 16 * 1024 * 1024
_MAX_MULTI_EDITS = 100
_MAX_DRY_RUN_SAMPLES = 50


def _root(runtime: ToolRuntime) -> Path:
    return workspace_path(runtime.context)


def _path(runtime: ToolRuntime, path: str) -> Path:
    return workspace_path(runtime.context, path)


def _output_dir(runtime: ToolRuntime) -> Path:
    value = context_value(runtime.context, "output_dir")
    result = Path(value) if value else _root(runtime) / ".sayacode_outputs"
    result = result.expanduser().resolve()
    result.mkdir(parents=True, exist_ok=True)
    return result


def _validate_encoding(encoding: str) -> str:
    try:
        codecs.lookup(encoding)
    except LookupError as exc:
        raise ValueError(f"Unknown text encoding: {encoding!r}") from exc
    return encoding


def _is_utf16_or_32(encoding: str) -> bool:
    normalized = encoding.lower().replace("_", "-")
    return normalized.startswith("utf-16") or normalized.startswith("utf-32")


def _atomic_write(path: Path, content: str, encoding: str = "utf-8") -> bytes:
    """先写临时文件再原子替换目标文件，并尽量继承原有文件权限。"""
    encoded = content.encode(encoding)
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(encoded)
        if path.exists():
            shutil.copymode(path, temporary)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return encoded


def _read_exact(path: Path, encoding: str = "utf-8") -> str:
    """按原始字节读取文本，不做通用换行转换，供精确替换使用。"""
    with path.open("rb") as handle:
        raw = handle.read()
    try:
        return raw.decode(encoding)
    except UnicodeDecodeError as exc:
        raise ValueError(
            f"Failed to decode {path} with encoding {encoding!r}; retry with the correct encoding"
        ) from exc


def _check_expected_sha256(target: Path, expected_sha256: str | None) -> None:
    if expected_sha256 is None:
        return
    if not target.is_file():
        raise ValueError(
            "Target file does not exist for expected_sha256 check; read the file again"
        )
    actual = hashlib.sha256(target.read_bytes()).hexdigest()
    if actual.lower() != expected_sha256.strip().lower():
        raise ValueError(
            f"File changed since last read (expected {expected_sha256}, actual {actual}); "
            "read the file again"
        )


def _files(root: Path) -> Iterator[Path]:
    """遍历目录下所有文件，跳过常见构建/缓存目录与符号链接。"""
    for directory, dirs, names in os.walk(root, followlinks=False):
        dirs[:] = sorted(
            name
            for name in dirs
            if name not in _IGNORED and not (Path(directory) / name).is_symlink()
        )
        for name in sorted(names):
            yield Path(directory) / name


def _display_path(path: Path, workspace: Path) -> str:
    return str(path.relative_to(workspace)) if path.is_relative_to(workspace) else str(path)


def _limited(value: Any, runtime: ToolRuntime, source: str) -> Any:
    """未超过字节上限时原样返回；超限则转存到输出目录并返回预览。"""
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    limit = int(context_value(runtime.context, "output_limit_bytes", 64 * 1024))
    if limit <= 0:
        limit = 64 * 1024
    encoded = text.encode("utf-8")
    if len(encoded) <= limit:
        return value
    path = _output_dir(runtime) / f"{source}-{uuid.uuid4().hex}.txt"
    path.write_text(text, encoding="utf-8")
    return {
        "preview": encoded[:limit].decode("utf-8", "ignore"),
        "characters": len(text),
        "bytes": len(encoded),
        "output_file": path.name,
    }


def _replace_with_line(content: str, old: str, new: str, replace_all: bool) -> tuple[str, int, int]:
    """执行字面量替换（含 CRLF 回退匹配），返回 (新文本, 命中数, 首次命中行号)。"""
    if not old:
        raise ValueError("old_text must not be empty")
    search_old = old
    search_new = new
    matches = content.count(search_old)
    if not matches and "\r\n" in content and "\r\n" not in old and "\n" in old:
        search_old = old.replace("\n", "\r\n")
        search_new = new.replace("\r\n", "\n").replace("\n", "\r\n")
        matches = content.count(search_old)
    if not matches:
        raise ValueError("old_text was not found; read the file again")
    if matches != 1 and not replace_all:
        raise ValueError(
            f"old_text matches {matches} locations; provide more context or replace_all"
        )
    first_index = content.find(search_old)
    first_line = content.count("\n", 0, first_index) + 1
    return content.replace(search_old, search_new, -1 if replace_all else 1), matches, first_line


def _replace(content: str, old: str, new: str, replace_all: bool) -> tuple[str, int]:
    updated, matches, _ = _replace_with_line(content, old, new, replace_all)
    return updated, matches


class FileEditItem(BaseModel):
    """multi_edit 批量替换中的单条字面量编辑项。"""

    path: str = Field(description="工作区相对路径或绝对路径。")
    old_text: str = Field(description="需要替换的精确原文本。")
    new_text: str = Field(description="替换后的新文本。")
    replace_all: bool = Field(
        default=False, description="存在多处匹配时是否全部替换。"
    )
    expected_sha256: str | None = Field(
        default=None,
        description="可选，来自 read_file 的 SHA-256，用于乐观并发校验。",
    )


@tool
def read_file(
    path: str,
    runtime: ToolRuntime[Any],
    offset: int = 1,
    limit: int = 250,
    encoding: str = "utf-8-sig",
) -> dict[str, Any]:
    """读取 UTF-8 或指定编码的文本文件，并返回带 1 起始行号的内容。

    支持工作区相对路径与绝对路径（含工作区外文件）；拒绝二进制文件及超过 16 MiB 的文件。

    参数：
        path: 待读取文件路径。
        offset: 起始行号（从 1 开始，须 >= 1）。
        limit: 最大返回行数（1..2000）。
        encoding: 文本编码名，例如 'utf-8-sig'、'gbk' 或 'utf-16'。

    返回：
        包含 path、total_lines、offset、sha256、encoding 及带行号 content
        （超限时为转存预览对象）的字典。
    """
    if offset < 1 or not 1 <= limit <= 2000:
        raise ValueError("offset must be positive and limit must be 1..2000")
    _validate_encoding(encoding)
    target = _path(runtime, path)
    size = target.stat().st_size
    if size > _MAX_READ_FILE_BYTES:
        raise ValueError(
            f"File is too large to read directly ({size:,} bytes; max {_MAX_READ_FILE_BYTES:,})"
        )
    original = target.read_bytes()
    if not _is_utf16_or_32(encoding) and b"\x00" in original[:8192]:
        raise ValueError("Binary file cannot be read as text")
    try:
        lines = original.decode(encoding).splitlines()
    except UnicodeDecodeError as exc:
        raise ValueError(
            f"Failed to decode {path} with encoding {encoding!r}; retry with an explicit encoding "
            "(for example 'gbk', 'latin-1', or 'utf-16')"
        ) from exc
    selected = lines[offset - 1 : offset - 1 + limit]
    return {
        "path": path,
        "total_lines": len(lines),
        "offset": offset,
        "sha256": hashlib.sha256(original).hexdigest(),
        "encoding": encoding,
        "content": _limited(
            "\n".join(f"{i}: {line}" for i, line in enumerate(selected, offset)), runtime, "read"
        ),
    }


@tool
def write_file(
    path: str,
    content: str,
    runtime: ToolRuntime[Any],
    encoding: str = "utf-8",
    expected_sha256: str | None = None,
) -> dict[str, Any]:
    """创建或原子覆盖文本文件，并自动创建缺失的父目录。

    覆盖不会自动备份；可传入 read_file 返回的 expected_sha256 防止并发覆盖。

    参数：
        path: 目标文件路径（工作区相对或绝对路径）。
        content: 完整文件内容。
        encoding: 文本编码名（默认 'utf-8'）。
        expected_sha256: 可选，写入前校验现有文件 SHA-256。

    返回：
        包含 path、写入字节数 bytes 及新内容 sha256 的字典。
    """
    _validate_encoding(encoding)
    with _EDIT_LOCK:
        target = workspace_write_path(runtime.context, path)
        _check_expected_sha256(target, expected_sha256)
        encoded = _atomic_write(target, content, encoding=encoding)
    return {
        "path": path,
        "bytes": len(encoded),
        "sha256": hashlib.sha256(encoded).hexdigest(),
    }


@tool
def search_replace(
    path: str,
    old_text: str,
    new_text: str,
    runtime: ToolRuntime[Any],
    replace_all: bool = False,
    encoding: str = "utf-8",
    expected_sha256: str | None = None,
) -> dict[str, Any]:
    """在单个文件中执行精确字面量替换（不支持正则）。

    保留原有换行符；若目标文件为 CRLF 而 old_text 使用 LF，会自动回退匹配 CRLF。

    参数：
        path: 目标文件路径。
        old_text: 待替换的精确文本（未开 replace_all 时须唯一命中）。
        new_text: 替换文本。
        replace_all: 是否替换全部匹配项。
        encoding: 文本编码名（默认 'utf-8'）。
        expected_sha256: 可选，编辑前校验现有文件 SHA-256。

    返回：
        包含 path、replacements、first_line（1 起始）和新 sha256 的字典。
    """
    _validate_encoding(encoding)
    with _EDIT_LOCK:
        target = workspace_write_path(runtime.context, path)
        _check_expected_sha256(target, expected_sha256)
        content, count, first_line = _replace_with_line(
            _read_exact(target, encoding=encoding), old_text, new_text, replace_all
        )
        encoded = _atomic_write(target, content, encoding=encoding)
    return {
        "path": path,
        "replacements": count,
        "first_line": first_line,
        "sha256": hashlib.sha256(encoded).hexdigest(),
    }


@tool
def multi_edit(
    edits: list[FileEditItem],
    runtime: ToolRuntime[Any],
    encoding: str = "utf-8",
) -> dict[str, Any]:
    """原子应用跨一个或多个文件的多处字面量替换。

    所有编辑先在内存中校验并暂存，任一项失败都不会写入磁盘。

    参数：
        edits: 有序的 1..100 条编辑项列表（可对同一文件连续多次编辑）。
        encoding: 读写使用的文本编码名（默认 'utf-8'）。

    返回：
        包含 files_modified、total_replacements 及每项 results 的字典。
    """
    if not edits:
        raise ValueError("edits must not be empty")
    if len(edits) > _MAX_MULTI_EDITS:
        raise ValueError(f"edits cannot exceed {_MAX_MULTI_EDITS} items")
    _validate_encoding(encoding)
    items = [
        item if isinstance(item, FileEditItem) else FileEditItem.model_validate(item)
        for item in edits
    ]
    with _EDIT_LOCK:
        staged_content: dict[Path, str] = {}
        target_map: dict[Path, str] = {}
        initial_sha: dict[Path, str] = {}
        checked_sha: set[Path] = set()
        results: list[dict[str, Any]] = []
        total_replacements = 0
        for item in items:
            target = workspace_write_path(runtime.context, item.path)
            if target not in staged_content:
                if item.expected_sha256 is not None:
                    _check_expected_sha256(target, item.expected_sha256)
                    checked_sha.add(target)
                raw_bytes = target.read_bytes()
                initial_sha[target] = hashlib.sha256(raw_bytes).hexdigest()
                try:
                    staged_content[target] = raw_bytes.decode(encoding)
                except UnicodeDecodeError as exc:
                    raise ValueError(
                        f"Failed to decode {target} with encoding {encoding!r}; "
                        "retry with the correct encoding"
                    ) from exc
                target_map[target] = item.path
            elif item.expected_sha256 is not None and target not in checked_sha:
                actual = initial_sha[target]
                if actual.lower() != item.expected_sha256.strip().lower():
                    raise ValueError(
                        f"File changed since last read (expected {item.expected_sha256}, "
                        f"actual {actual}); read the file again"
                    )
                checked_sha.add(target)
            updated, count, first_line = _replace_with_line(
                staged_content[target], item.old_text, item.new_text, item.replace_all
            )
            staged_content[target] = updated
            total_replacements += count
            results.append(
                {
                    "path": item.path,
                    "replacements": count,
                    "first_line": first_line,
                }
            )
        final_sha: dict[Path, str] = {}
        for target, updated in staged_content.items():
            encoded = _atomic_write(target, updated, encoding=encoding)
            final_sha[target] = hashlib.sha256(encoded).hexdigest()
        for row, item in zip(results, items):
            row["sha256"] = final_sha[workspace_write_path(runtime.context, item.path)]
    return {
        "files_modified": list(target_map.values()),
        "total_replacements": total_replacements,
        "results": results,
    }


def _dry_run_summary(path: str, lexical: Path, target: Path, recursive: bool) -> dict[str, Any]:
    if lexical.is_symlink():
        return {
            "path": path,
            "dry_run": True,
            "exists": True,
            "is_dir": False,
            "is_symlink": True,
            "entry_count": 1,
            "sample_paths": [path],
        }
    if not target.exists():
        return {
            "path": path,
            "dry_run": True,
            "exists": False,
            "is_dir": False,
            "is_symlink": False,
            "entry_count": 0,
            "sample_paths": [],
        }
    if not target.is_dir():
        return {
            "path": path,
            "dry_run": True,
            "exists": True,
            "is_dir": False,
            "is_symlink": False,
            "entry_count": 1,
            "sample_paths": [path],
        }
    samples: list[str] = []
    count = 0
    if recursive:
        for directory, dirs, names in os.walk(target, followlinks=False):
            for name in sorted([*dirs, *names]):
                count += 1
                if len(samples) < _MAX_DRY_RUN_SAMPLES:
                    entry = Path(directory) / name
                    samples.append(str(entry.relative_to(target)))
    else:
        for entry in sorted(target.iterdir()):
            count += 1
            if len(samples) < _MAX_DRY_RUN_SAMPLES:
                samples.append(entry.name)
    return {
        "path": path,
        "dry_run": True,
        "exists": True,
        "is_dir": True,
        "is_symlink": False,
        "entry_count": count,
        "sample_paths": samples,
    }


@tool
def delete_file(
    path: str,
    runtime: ToolRuntime[Any],
    recursive: bool = False,
    dry_run: bool = False,
) -> dict[str, Any]:
    """永久删除文件、符号链接或目录（不进回收站）。

    禁止删除工作区根目录；删除目录树前可先设 dry_run=True 预览影响范围。

    参数：
        path: 待删除的文件或目录路径。
        recursive: 删除非空目录树时必须显式设为 True。
        dry_run: 仅预览待删除条目而不实际修改磁盘。

    返回：
        删除结果字典，或 dry_run 预览摘要（entry_count、sample_paths 等）。
    """
    lexical = Path(path).expanduser()
    lexical = lexical if lexical.is_absolute() else _root(runtime) / lexical
    with _EDIT_LOCK:
        # 先校验目标路径（禁止删工作区根目录）；符号链接还需同时校验父目录。
        target = workspace_write_path(runtime.context, path, deleting=True)
        workspace_write_path(runtime.context, lexical.parent)
        if dry_run:
            return _dry_run_summary(path, lexical, target, recursive)
        if lexical.is_symlink():
            lexical.unlink()
        elif target.is_dir():
            shutil.rmtree(target) if recursive else target.rmdir()
        else:
            target.unlink()
    return {"path": path, "deleted": True}


@tool
def list_directory(path: str, runtime: ToolRuntime[Any]) -> Any:
    """列出目录直接子项的类型与字节大小。

    支持工作区相对路径与绝对路径（含工作区外目录）。

    参数：
        path: 目标目录路径。

    返回：
        按目录优先排序的 {name, directory, bytes} 列表，超限时返回转存预览。
    """
    target = _path(runtime, path)
    rows = []
    for entry in sorted(target.iterdir(), key=lambda item: (not item.is_dir(), item.name.lower())):
        rows.append(
            {"name": entry.name, "directory": entry.is_dir(), "bytes": entry.stat().st_size}
        )
    return _limited(rows, runtime, "directory")


@tool
def read_output_file(
    path: str,
    runtime: ToolRuntime[Any],
    mode: Literal["head", "tail", "grep"] = "tail",
    lines: int = 100,
    pattern: str = "",
) -> Any:
    """按工具返回的文件名读取完整转存输出文件。

    参数：
        path: 输出目录内的文件名（禁止路径穿越）。
        mode: 'head'、'tail' 或 'grep' 正则筛选（默认 'tail'）。
        lines: 最大返回行数（1..2000）。
        pattern: mode='grep' 时使用的正则表达式。

    返回：
        选中的文本行；若仍超字节上限则返回转存预览。
    """
    if not 1 <= lines <= 2000:
        raise ValueError("lines must be 1..2000")
    root = _output_dir(runtime)
    target = (root / path).resolve()
    if not target.is_relative_to(root):
        raise PermissionError("Output path escapes the artifact directory")
    with target.open(encoding="utf-8", errors="replace") as handle:
        if mode == "tail":
            selected = list(deque(handle, maxlen=lines))
        elif mode == "head":
            selected = list(islice(handle, lines))
        else:
            matcher = re.compile(pattern)
            selected = list(islice((line for line in handle if matcher.search(line)), lines))
    return _limited("".join(selected), runtime, "output")
