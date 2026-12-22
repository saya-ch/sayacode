"""只读项目概览与基于 AST/tree-sitter 的符号检索工具。"""

from __future__ import annotations

import ast
import fnmatch
from pathlib import Path
from typing import Any, Literal

from langchain.tools import ToolRuntime, tool

from .files import _display_path, _files, _limited, _path, _root

_SUPPORTED_SYMBOL_EXTENSIONS: dict[
    str, Literal["python", "javascript", "typescript", "tsx", "rust", "go", "java"]
] = {
    ".py": "python",
    ".js": "javascript",
    ".jsx": "javascript",
    ".ts": "typescript",
    ".tsx": "tsx",
    ".rs": "rust",
    ".go": "go",
    ".java": "java",
}
_MANIFEST_NAMES = (
    "package.json",
    "pyproject.toml",
    "Cargo.toml",
    "go.mod",
    "pom.xml",
    "requirements.txt",
)
_MANIFEST_PREVIEW_CHARS = 4_000
_MAX_SIGNATURE_CHARS = 160


def _signature(content: bytes, start_byte: int) -> str:
    line_end = content.find(b"\n", start_byte)
    raw = content[start_byte:] if line_end == -1 else content[start_byte:line_end]
    text = " ".join(raw.decode("utf-8", "replace").strip().split())
    return text[:_MAX_SIGNATURE_CHARS]


def _project(root: Path) -> dict[str, Any]:
    file_count = 0
    extensions: dict[str, int] = {}
    for path in _files(root):
        file_count += 1
        extensions[path.suffix or "(none)"] = extensions.get(path.suffix or "(none)", 0) + 1
    manifests = {}
    for name in _MANIFEST_NAMES:
        path = root / name
        if path.is_file():
            manifests[name] = path.read_text(encoding="utf-8", errors="replace")[
                :_MANIFEST_PREVIEW_CHARS
            ]
    return {
        "root": str(root),
        "file_count": file_count,
        "extensions": extensions,
        "manifests": manifests,
    }


@tool
def analyze_project(runtime: ToolRuntime[Any], root_dir: str = ".") -> Any:
    """汇总项目目录的文件数、扩展名分布与常见依赖清单（不包含源码文件列表或正文）。

    参数：
        root_dir: 待分析目录（相对工作区或绝对路径，默认 '.'）。

    返回：
        包含 root、file_count、extensions 及截断后 manifests 的字典。
    """
    return _limited(_project(_path(runtime, root_dir)), runtime, "project")


def _python_ast_symbols(content: bytes) -> list[dict[str, Any]]:
    tree = ast.parse(content)
    rows: list[dict[str, Any]] = []

    def visit(node: ast.AST, parent: str | None) -> None:
        if isinstance(node, ast.ClassDef):
            rows.append(
                {
                    "name": node.name,
                    "kind": "class",
                    "line": node.lineno,
                    "parent": parent,
                    "signature": f"class {node.name}",
                }
            )
            for child in node.body:
                visit(child, node.name)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
            rows.append(
                {
                    "name": node.name,
                    "kind": "function",
                    "line": node.lineno,
                    "parent": parent,
                    "signature": f"{prefix} {node.name}(...)"[:_MAX_SIGNATURE_CHARS],
                }
            )
            for child in node.body:
                visit(child, node.name)
        else:
            for subnode in ast.iter_child_nodes(node):
                visit(subnode, parent)

    visit(tree, None)
    rows.sort(key=lambda item: item["line"])
    return rows


def _node_name(node: Any, content: bytes) -> str | None:
    name_node = node.child_by_field_name("name")
    if name_node is None and node.type == "impl_item":
        type_node = node.child_by_field_name("type")
        name_node = type_node
    if name_node is None:
        return None
    return content[name_node.start_byte : name_node.end_byte].decode("utf-8", "replace")


def _symbols(path: Path) -> list[dict[str, Any]]:
    """提取文件内的类/类型与函数/方法声明，包含所属父级与单行签名。"""
    language = _SUPPORTED_SYMBOL_EXTENSIONS.get(path.suffix)
    if language is None:
        return []
    content = path.read_bytes()
    try:
        from tree_sitter_language_pack import get_parser
    except ImportError:
        if language != "python":
            raise RuntimeError(
                f"Install tree-sitter-language-pack for {language} symbols"
            )
        return _python_ast_symbols(content)
    tree = get_parser(language).parse(content)
    rows: list[dict[str, Any]] = []
    class_types = {
        "class_definition",
        "class_declaration",
        "interface_declaration",
        "struct_item",
        "enum_item",
        "trait_item",
        "type_spec",
    }
    func_types = {
        "function_definition",
        "function_declaration",
        "method_definition",
        "method_signature",
        "function_item",
        "method_declaration",
    }
    scope_types = class_types | {"impl_item"}
    stack: list[tuple[Any, str | None]] = [(tree.root_node, None)]
    while stack:
        node, parent = stack.pop()
        kind: str | None = None
        if node.type in class_types:
            kind = "class"
        elif node.type in func_types:
            kind = "function"
        elif node.type == "variable_declarator":
            value = node.child_by_field_name("value")
            if value and value.type in {"arrow_function", "function_expression"}:
                kind = "function"
        name = _node_name(node, content) if (kind or node.type in scope_types) else None
        if kind and name is not None:
            rows.append(
                {
                    "name": name,
                    "kind": kind,
                    "line": node.start_point[0] + 1,
                    "parent": parent,
                    "signature": _signature(content, node.start_byte),
                }
            )
        next_parent = name if (node.type in scope_types and name is not None) else parent
        for child in reversed(node.children):
            stack.append((child, next_parent))
    return rows


def _matches_include(path: Path, workspace: Path, include: str | None) -> bool:
    if not include:
        return True
    rel = _display_path(path, workspace).replace("\\", "/")
    return fnmatch.fnmatch(path.name, include) or fnmatch.fnmatch(rel, include)


@tool
def list_symbols(
    runtime: ToolRuntime[Any],
    root_dir: str = ".",
    query: str = "",
    kind: Literal["", "class", "function"] = "",
    include: str | None = None,
    limit: int = 100,
) -> Any:
    """在源码文件中定位类/类型与函数/方法声明。

    支持 Python、JavaScript、TypeScript、TSX、Rust、Go 与 Java。

    参数：
        root_dir: 要扫描的目录或单个文件路径（默认 '.'）。
        query: 可选的符号名子串过滤（不区分大小写）。
        kind: 可选类型过滤：''、'class' 或 'function'。
        include: 可选的文件名或相对路径 glob 过滤（如 '*.rs'）。
        limit: 最大返回符号数（1..2000，默认 100）。

    返回：
        包含 symbols（name、kind、line、parent、signature、path）、skipped 和 truncated 的字典。
    """
    return _list_symbols(runtime, root_dir, query, kind, include, limit)


def _list_symbols(
    runtime: ToolRuntime[Any],
    root_dir: str,
    query: str,
    kind: str,
    include: str | None,
    limit: int,
) -> Any:
    if not 1 <= limit <= 2000:
        raise ValueError("limit must be 1..2000")
    root = _path(runtime, root_dir)
    workspace = _root(runtime)
    candidates = [root] if root.is_file() else _files(root)
    rows: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []
    truncated = False
    for path in candidates:
        if path.suffix not in _SUPPORTED_SYMBOL_EXTENSIONS:
            continue
        if not _matches_include(path, workspace, include):
            continue
        try:
            for item in _symbols(path):
                if query.lower() not in item["name"].lower() or (kind and kind != item["kind"]):
                    continue
                if len(rows) >= limit:
                    truncated = True
                    return _limited(
                        {"symbols": rows, "skipped": skipped, "truncated": truncated},
                        runtime,
                        "symbols",
                    )
                rows.append({**item, "path": _display_path(path, workspace)})
        except (OSError, SyntaxError, UnicodeError) as exc:
            skipped.append({"path": str(path), "reason": str(exc)})
    return _limited(
        {"symbols": rows, "skipped": skipped, "truncated": truncated}, runtime, "symbols"
    )
