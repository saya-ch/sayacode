"""记忆中间件直接验证来源识别与首条用户消息顺序。"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

from sayacode.config import MemoryConfig, Profile
from sayacode.memory.middleware import MemoryRetrievalMiddleware
from sayacode.memory.records import MemoryRecord, MemoryScope
from sayacode.memory.turns import MemoryTurnMiddleware


class _Repository:
    def __init__(self, records: list[MemoryRecord]) -> None:
        self.records = records

    async def alist(self, scope: MemoryScope, include_inactive: bool = False) -> list[MemoryRecord]:
        return [record for record in self.records if record.scope == scope]


def _record() -> MemoryRecord:
    timestamp = datetime.now(UTC).isoformat()
    return MemoryRecord(
        id="memory-1",
        version=1,
        subject="注释语言",
        text="以后代码注释使用中文",
        scope=MemoryScope("user", "owner-1"),
        state="active",
        sources=(),
        applicability={},
        created_at=timestamp,
        updated_at=timestamp,
        source_order="1",
    )


class _Request:
    def __init__(self, messages: list[Any], *, state_messages: list[Any] | None = None) -> None:
        context = SimpleNamespace(
            memory_use_enabled=True,
            memory_owner_id="owner-1",
            memory_project_id="project-1",
            workspace=Path("."),
            session_id="session-1",
        )
        self.runtime = SimpleNamespace(context=context)
        self.messages = messages
        self.state = {"messages": state_messages if state_messages is not None else messages}

    def override(self, *, messages: list[Any]) -> "_Request":
        clone = _Request(messages, state_messages=self.state["messages"])
        clone.runtime = self.runtime
        return clone


async def test_retrieval_keeps_first_message_as_user_and_builds_valid_anthropic_payload(
    tmp_path: Path,
) -> None:
    profile = Profile(
        name="test",
        protocol="anthropic_messages",
        base_url="https://unused.test",
        api_key="test-key",
        model_id="test",
        context_length=8192,
        max_output_tokens=512,
    )
    middleware = MemoryRetrievalMiddleware(
        _Repository([_record()]),  # type: ignore[arg-type]
        lambda: MemoryConfig(enabled=True, max_context_tokens=500),
        profile,
    )
    user = HumanMessage(content="检查文件", id="user-1")
    captured: list[Any] = []

    async def handler(request: Any) -> Any:
        captured.extend(request.messages)
        return "ok"

    result = await middleware.awrap_model_call(_Request([user]), handler)
    assert result == "ok"
    assert isinstance(captured[0], HumanMessage)
    assert isinstance(captured[1], AIMessage)
    assert captured[1].tool_calls[0]["name"] == "search_memory"
    assert isinstance(captured[2], ToolMessage)
    assert "历史说明" in str(captured[2].content) or "以后代码注释使用中文" in str(captured[2].content)

    from langchain_anthropic import ChatAnthropic

    model = ChatAnthropic(model="claude-test", api_key="test-key")
    payload = model._get_request_payload([SystemMessage(content="system"), *captured])
    assert payload["messages"][0]["role"] == "user"


async def test_memory_turn_treats_web_queue_as_real_user_and_skips_agent_inbox(
    tmp_path: Path,
) -> None:
    context = SimpleNamespace(
        session_id="session-1",
        memory_learning_enabled=True,
        trust_level="ask",
        is_background=False,
        task_id=None,
        memory_project_id="project-1",
        memory_owner_id="owner-1",
        memory_profile_name="test",
        memory_model_identity_sha256="digest",
    )
    runtime = SimpleNamespace(context=context)
    middleware = MemoryTurnMiddleware()
    queued = HumanMessage(
        content="记住偏好",
        id="message-queued",
        additional_kwargs={"sayacode_source": "user_queue"},
    )
    marker = await middleware.abefore_agent({"messages": [queued]}, runtime)  # type: ignore[arg-type]
    assert marker is not None and marker["memory_turn"]["message_id"] == "message-queued"
    assert marker["memory_turn"]["eligible"] is True

    internal = HumanMessage(
        content="子 Agent 结果",
        id="message-internal",
        additional_kwargs={"sayacode_source": "agent_inbox"},
    )
    assert await middleware.abefore_agent({"messages": [internal]}, runtime) is None  # type: ignore[arg-type]
