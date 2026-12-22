"""维护模型可见的唯一工具清单，不承担调用分发。

清单是单例表，构造只拷贝不新建，并发调用共用同一套定义。
展示用投影只拿名字、描述、参数表和安全元数据，不暴露实现。"""

from __future__ import annotations

from typing import Any

from langchain_core.tools import BaseTool

from .analysis import analyze_project, list_symbols
from .files import (
    delete_file,
    list_directory,
    multi_edit,
    read_file,
    read_output_file,
    search_replace,
    write_file,
)
from .git import git
from .metadata import annotate_tool, tool_safety
from .shell import (
    execute_command_tool,
    poll_background_command,
    start_background_command,
    stop_background_command,
)
from .web import web_fetch, web_search

TOOLS: list[BaseTool] = [
    annotate_tool(item)
    for item in (
        read_file,
        write_file,
        search_replace,
        multi_edit,
        delete_file,
        list_directory,
        execute_command_tool,
        start_background_command,
        poll_background_command,
        stop_background_command,
        read_output_file,
        git,
        analyze_project,
        list_symbols,
        web_search,
        web_fetch,
    )
]


def build_tools(_context: Any = None) -> list[BaseTool]:
    """返回内置工具清单的浅拷贝，避免调用方修改污染全局表。"""
    return list(TOOLS)


def tool_catalog(tools: list[BaseTool] | None = None) -> list[dict[str, Any]]:
    """将工具名称、描述、参数 schema 及安全元数据投影给界面展示。"""
    selected = TOOLS if tools is None else tools
    rows: list[dict[str, Any]] = []
    for item in selected:
        safety = tool_safety(item.name, item)
        rows.append(
            {
                "name": item.name,
                "description": item.description,
                "schema": item.tool_call_schema.model_json_schema()
                if hasattr(item.tool_call_schema, "model_json_schema")
                else item.tool_call_schema,
                "effect": safety.effect,
                "read_only": safety.read_only,
                "destructive": safety.destructive,
                "workspace_scoped_auto": safety.workspace_scoped_auto,
            }
        )
    return rows
