"""把原生图快照和任务元数据投影为浏览器可读的公开视图。"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from langchain_core.messages.utils import count_tokens_approximately

from ..agent import AgentHandle
from ..agent.events import _message_text, public_reasoning_summary
from ..agent.graph import summary_trigger_for
from ..config import Profile
from ..tasks.records import TaskRecord


def context_usage_view(
    messages: list[Any], profile: Profile, handle: AgentHandle | None, *, edited: bool
) -> dict[str, Any]:
    """只计算当前窗口。上一轮的输入通常已经包含更早的历史，不能累加各轮用量。"""
    used = 0
    source = "empty"
    if messages:
        # 手动压缩可能保留最后一条旧回复，此时它的用量仍指向压缩前的上下文。
        last = messages[-1]
        usage = getattr(last, "usage_metadata", None)
        if not edited and getattr(last, "type", "") == "ai" and isinstance(usage, Mapping):
            incoming = usage.get("input_tokens")
            outgoing = usage.get("output_tokens")
            if type(incoming) is int and incoming > 0 and type(outgoing) is int and outgoing >= 0:
                used = incoming + outgoing
                source = "last_call"
        if not used:
            source = "estimate"
            try:
                used = count_tokens_approximately(messages)
            except (TypeError, ValueError, KeyError, AttributeError):
                # 旧版或第三方消息可能无法计数，不能影响历史读取。
                used = sum((len(_message_text(msg)) + 3) // 4 + 3 for msg in messages)
    return {
        "used_tokens": used,
        "context_length": profile.context_length,
        "max_output_tokens": profile.max_output_tokens,
        "summary_trigger_tokens": summary_trigger_for(profile, handle.model if handle else None),
        "source": source,
    }


def session_view(row: Mapping[str, Any], workspace_id: str) -> dict[str, Any]:
    return {
        "id": str(row["thread_id"]),
        "workspace_id": workspace_id,
        "title": str(row.get("title") or "新会话"),
        "status": str(row.get("status") or "idle"),
        "updated_at": row.get("updated_at"),
    }


def task_view(record: TaskRecord, workspace_id: str) -> dict[str, Any]:
    """白名单投影，不能把模型密钥或完整私有任务快照送入页面。"""
    return {
        "id": record.task_id,
        "thread_id": record.thread_id,
        "parent_thread_id": record.parent_thread_id,
        "title": record.title,
        "role": record.role,
        "status": record.status,
        "last_outcome": record.last_outcome,
        "workspace_id": workspace_id,
        "created_at": record.created_at,
        "updated_at": record.updated_at,
        "result": record.result,
        "error": record.error,
        "stopped_reason": record.stopped_reason,
        "unconfirmed_effects": record.unconfirmed_effects,
        "recovery_note": record.recovery_note,
        "delivery_state": record.delivery_state,
        "worktree_enabled": record.worktree_enabled,
    }


def message_view(
    message: Any, index: int, tool_calls: Mapping[str, Mapping[str, Any]] | None = None
) -> dict[str, Any]:
    extras = getattr(message, "additional_kwargs", {})
    role = getattr(message, "type", type(message).__name__)
    if isinstance(extras, dict) and extras.get("sayacode_source") == "agent_inbox":
        role = "agent_inbox"
    elif isinstance(extras, dict) and extras.get("lc_source") == "summarization":
        role = "context_summary"
    call_id = str(getattr(message, "tool_call_id", "") or "")
    call = (tool_calls or {}).get(call_id, {})
    return {
        "id": str(getattr(message, "id", None) or f"message-{index}"),
        "role": str(role),
        "text": _message_text(message),
        "reasoning_summary": public_reasoning_summary(message),
        "tool_call_ids": [
            str(item["id"]) for item in getattr(message, "tool_calls", []) or []
            if isinstance(item, Mapping) and item.get("id")
        ],
        "created_at": extras.get("created_at") if isinstance(extras, dict) else None,
        "tool_call_id": call_id or None,
        "tool_name": getattr(message, "name", None) or call.get("name"),
        "tool_input": call.get("args") if role == "tool" else None,
        "status": getattr(message, "status", None) if role == "tool" else None,
        "has_tool_calls": bool(getattr(message, "tool_calls", None)),
    }


def activity_view(
    row: Mapping[str, Any],
    tool_calls: Mapping[str, Mapping[str, Any]],
    tool_results: Mapping[str, Any],
) -> dict[str, Any]:
    """用官方消息补齐审计中的调用参数和结果，不在审计复制正文。"""
    details = dict(row.get("details") or {}) if isinstance(row.get("details"), dict) else {}
    call_id = str(details.get("tool_call_id") or "")
    event_type = str(row.get("event") or "event")
    if call_id:
        call = tool_calls.get(call_id, {})
        if call.get("args") is not None:
            details["tool_input"] = call["args"]
        result = tool_results.get(call_id)
        if result is not None and event_type in {"tool.completed", "tool.failed"}:
            text = _message_text(result)
            details["tool_output"] = text[:6000] + ("…" if len(text) > 6000 else "")
            if getattr(result, "status", None) == "error":
                event_type = "tool.failed"
        elif event_type in {"tool.completed", "tool.failed"}:
            details["detail_unavailable"] = True
        details["tool_name"] = details.get("tool_name") or call.get("name")
    return {
        "id": str(row["id"]),
        "type": event_type,
        "at": row.get("at"),
        "summary": event_type,
        "tool_name": details.get("tool_name") or details.get("name"),
        "duration_ms": details.get("duration_ms"),
        "run_id": row.get("run_id"),
        "task_id": row.get("task_id"),
        "data": details,
    }


def todo_view(todo: Any, index: int) -> dict[str, str]:
    if isinstance(todo, Mapping):
        return {
            "id": str(todo.get("id") or f"todo-{index}"),
            "content": str(todo.get("content") or todo.get("task") or ""),
            "status": str(todo.get("status") or "pending"),
        }
    return {"id": f"todo-{index}", "content": str(todo), "status": "pending"}


__all__ = [
    "activity_view", "context_usage_view", "message_view", "session_view", "task_view", "todo_view"
]
