"""原生事件流到公开事实的轻量映射。

只做投影转换，不改图状态，不存历史。
调用方按需消费助手增量和工具起止事件。"""

from __future__ import annotations

import ast
import json
from time import perf_counter
from typing import Any

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langgraph.types import Command


def _final_text(state: Any) -> str:
    """从最终状态倒推最后一段助手正文，跳过续写标记。"""
    values = getattr(state, "value", state)
    if isinstance(values, dict):
        messages = values.get("messages", [])
        parts: list[str] = []
        for message in reversed(messages):
            if isinstance(message, AIMessage) and not message.tool_calls:
                parts.append(message.text if hasattr(message, "text") else str(message.content))
                continue
            if (
                parts
                and isinstance(message, HumanMessage)
                and message.additional_kwargs.get("sayacode_continuation")
            ):
                continue
            if parts:
                return "".join(reversed(parts))
            if isinstance(message, dict) and message.get("type") in {"ai", "assistant"}:
                content = message.get("content", "")
                return content if isinstance(content, str) else str(content)
        if parts:
            return "".join(reversed(parts))
    return ""


def public_reasoning_summary(message: Any) -> str | None:
    """只接收模型明确返回的公开摘要块，绝不把原始推理当作摘要。"""
    if not isinstance(message, AIMessage):
        return None
    parts: list[str] = []
    content = message.content
    blocks = list(content) if isinstance(content, list) else []
    # 兼容将 Responses 元数据置于 additional_kwargs 的适配器。
    reasoning = message.additional_kwargs.get("reasoning")
    if isinstance(reasoning, dict):
        blocks.append({"type": "reasoning", "summary": reasoning.get("summary")})
    for block in blocks:
        if not isinstance(block, dict) or block.get("thought"):
            continue
        items = block.get("summary") if block.get("type") == "reasoning" else [block]
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, dict) or item.get("thought") or item.get("type") != "summary_text":
                continue
            text = item.get("text")
            if isinstance(text, str) and text.strip() and text.strip() not in parts:
                parts.append(text.strip())
    return "\n\n".join(parts) or None


def _message_text(message: Any) -> str:
    """取消息正文，兼容字符串和块列表两种形态。"""
    if isinstance(message, Command):
        # 图状态更新可能含 Skill 正文等内部数据；公开事件只呈现工具消息。
        update = message.update
        if isinstance(update, dict):
            return "\n".join(
                _message_text(item)
                for item in update.get("messages", [])
                if isinstance(item, ToolMessage)
            )
        return ""
    value = getattr(message, "content", message)
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        assistant = isinstance(message, AIMessage) or getattr(message, "type", "") in {
            "ai", "assistant"
        }
        parts: list[str] = []
        for item in value:
            if isinstance(item, dict):
                if assistant and (
                    item.get("thought")
                    or item.get("type") in {
                        "reasoning", "thinking", "redacted_thinking", "reasoning_content",
                        "summary_text",
                    }
                ):
                    continue
                parts.append(str(item.get("text", "")))
            else:
                parts.append(str(item))
        return "".join(parts)
    return str(value or "")


def _output_failed(output: Any) -> bool:
    """工具返回值里的「语义失败」信号。

    ``ToolMessage.status`` 只反映「工具抛异常」；``execute_command`` 以
    ``exit_code != 0`` 或 ``timed_out=True`` 正常返回时，status 仍是 success，
    但那次调用实际上失败了。审计若只看 status，会漏掉最常见的一类失败
    （2026-11-07 复盘 R4 §2 实测：3865 次调用 error_type 全为 null）。
    """
    content = getattr(output, "content", output)
    if isinstance(content, str):
        if content.startswith("Tool failed:"):
            return True
        # LangChain 会把 dict 返回值转成字符串再塞进 content，且**两种格式都见过**：
        # Python repr（`{'exit_code': 1}`，实测 ToolMessage(content={...}) 走这条）
        # 与 JSON（`{"exit_code": 1}`）。两种都要能解析。
        stripped = content.strip()
        if stripped.startswith("{") and any(
            marker in stripped for marker in ("exit_code", "timed_out", "ok", "accepted")
        ):
            parsed = _parse_mapping(stripped)
            if isinstance(parsed, dict):
                return _output_failed(parsed)
        return False
    if isinstance(content, dict):
        if content.get("status") == "stopped":
            return False
        exit_code = content.get("exit_code")
        if isinstance(exit_code, int) and exit_code != 0:
            return True
        if content.get("timed_out"):
            return True
        if content.get("ok") is False or content.get("accepted") is False:
            return True
        return False
    if isinstance(content, list):
        return any(_output_failed(item) for item in content)
    return False


def _parse_mapping(text: str) -> dict[str, Any] | None:
    """解析形如 ``{'k': 1}`` 或 ``{"k": 1}`` 的字符串，失败返回 None。"""
    try:
        value = json.loads(text)
    except ValueError:
        try:
            value = ast.literal_eval(text)
        except (ValueError, SyntaxError):
            return None
    return value if isinstance(value, dict) else None


def action_requests(interrupts: list[Any]) -> list[dict[str, Any]]:
    """从中断列表提取待审批的动作请求。

    参数是图返回的中断列表，返回纯字典动作表。
    坑点是非字典载荷直接丢弃，调用方无需再判结构。"""
    actions: list[dict[str, Any]] = []
    for interrupt in interrupts or []:
        value = getattr(interrupt, "value", interrupt)
        if isinstance(value, dict):
            candidate = value.get("action_requests", [])
            if isinstance(candidate, list):
                actions.extend(item for item in candidate if isinstance(item, dict))
    return actions


class EventProjector:
    """仅保存流式分块所需的瞬时名称与角色。

    用线程加运行标识区分并发流，避免串台。
    结束或失败后及时清理，不长期持有状态。"""

    def __init__(self) -> None:
        self._stream_roles: dict[tuple[str, str], str] = {}
        self._stream_tool_names: dict[tuple[str, str], str] = {}
        self._stream_tool_inputs: dict[tuple[str, str], Any] = {}
        self._stream_tool_started_at: dict[tuple[str, str], float] = {}

    def normalize(self, event: dict[str, Any], thread_id: str) -> list[dict[str, Any]]:
        """映射原生信封到精简公开事件协议。

        参数是原生事件字典和线程标识，返回零到多个公开事件。
        调用约束是有状态，同一实例应串行喂同一线程的事件。
        坑点是只透出助手增量和工具起止，未知方法直接返回空。"""
        # 先看消息通道，助手增量才透出，其他角色只维护瞬时状态。
        # 再看工具通道，开始和结束分别映射，错误统一收敛为失败事件。
        method = str(event.get("method") or "")
        params = event.get("params") if isinstance(event.get("params"), dict) else {}
        data = params.get("data") if isinstance(params, dict) else None
        if method == "messages":
            payload, metadata = (
                (data[0], data[1])
                if isinstance(data, (list, tuple)) and len(data) == 2
                else (data, {})
            )
            if isinstance(payload, AIMessage):
                text = _message_text(payload)
                return (
                    [{"type": "assistant.delta", "thread_id": thread_id, "delta": text}]
                    if text
                    else []
                )
            if not isinstance(payload, dict):
                return []
            run_id = str(metadata.get("run_id") or "") if isinstance(metadata, dict) else ""
            key = (thread_id, run_id)
            kind = payload.get("event")
            if kind == "message-start":
                self._stream_roles[key] = str(payload.get("role") or "")
            elif kind == "message-finish":
                self._stream_roles.pop(key, None)
            elif kind == "content-block-delta" and self._stream_roles.get(key) in {
                "ai",
                "assistant",
            }:
                delta = payload.get("delta")
                if isinstance(delta, dict) and delta.get("type") == "text-delta":
                    delta_text = delta.get("text")
                    if isinstance(delta_text, str) and delta_text:
                        return [
                            {"type": "assistant.delta", "thread_id": thread_id, "delta": delta_text}
                        ]
        if method == "tools":
            payload = data if isinstance(data, dict) else {}
            kind = payload.get("event")
            call_id = str(payload.get("tool_call_id") or "")
            key = (thread_id, call_id)
            if kind == "tool-started":
                name = str(payload.get("tool_name") or "tool")
                self._stream_tool_names[key] = name
                self._stream_tool_inputs[key] = payload.get("input", {})
                self._stream_tool_started_at[key] = perf_counter()
                return [
                    {
                        "type": "tool.started",
                        "thread_id": thread_id,
                        "tool_name": name,
                        "tool_call_id": call_id,
                        "tool_input": payload.get("input", {}),
                    }
                ]
            if kind not in {"tool-error", "tool-finished"}:
                return []
            name = self._stream_tool_names.pop(key, str(payload.get("tool_name") or "tool"))
            tool_input = self._stream_tool_inputs.pop(key, {})
            started_at = self._stream_tool_started_at.pop(key, None)
            duration_ms = (
                round((perf_counter() - started_at) * 1000) if started_at is not None else None
            )
            if kind == "tool-error":
                return [
                    {
                        "type": "tool.failed",
                        "thread_id": thread_id,
                        "tool_name": name,
                        "tool_call_id": call_id,
                            "tool_input": tool_input,
                            "duration_ms": duration_ms,
                            "error": str(payload.get("message") or "Tool failed"),
                    }
                ]
            if kind == "tool-finished":
                output = payload.get("output")
                if getattr(output, "status", None) == "error":
                    return [
                        {
                            "type": "tool.failed",
                            "thread_id": thread_id,
                            "tool_name": name,
                            "tool_call_id": call_id,
                                "tool_input": tool_input,
                                "duration_ms": duration_ms,
                                "error": _message_text(output),
                        }
                    ]
                return [
                    {
                        "type": "tool.completed",
                        "thread_id": thread_id,
                        "tool_name": name,
                        "tool_call_id": call_id,
                        "tool_input": tool_input,
                        "duration_ms": duration_ms,
                        "tool_output": _message_text(output),
                        # 结构化失败信号：exit_code≠0 / timed_out / "Tool failed:" 前缀。
                        # status 字段看不出这一类，必须单独带出（R4 §2）。
                        "tool_failed": _output_failed(output),
                    }
                ]
        return []
