"""收件箱中间件凭据与大批量投递的行为测试。"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from sayacode.tasks.inbox import AgentMessage
from sayacode.tasks.middleware import TaskInboxMiddleware


class _Inbox:
    def __init__(self, messages: list[AgentMessage]) -> None:
        self.messages = messages
        self.acked: set[str] = set()

    async def loader(self, thread_id: str) -> list[AgentMessage]:
        return [item for item in self.messages if item.message_id not in self.acked]

    async def acknowledge(self, message_ids: list[str]) -> None:
        self.acked.update(message_ids)


@pytest.mark.asyncio
async def test_inbox_ack_clears_receipts_and_prevents_duplicate_injection() -> None:
    messages = [
        AgentMessage(
            message_id=f"message-{index}",
            sender_thread_id="sender",
            receiver_thread_id="thread-1",
            task_id="task-1",
            kind="user_prompt",
            content=f"消息 {index}",
        )
        for index in range(1200)
    ]
    inbox = _Inbox(messages)
    middleware = TaskInboxMiddleware(inbox.loader, inbox.acknowledge)
    runtime = SimpleNamespace(context=SimpleNamespace(session_id="thread-1"))
    update = await middleware.abefore_agent({"messages": [], "inbox_receipts": []}, runtime)
    assert update is not None
    assert len(update["messages"]) == 1200
    assert len(update["inbox_receipts"]) == 1200

    state: dict[str, Any] = {
        "messages": update["messages"],
        "inbox_receipts": update["inbox_receipts"],
    }
    cleared = await middleware.aafter_model(state, runtime)
    assert cleared == {"inbox_receipts": []}
    assert len(inbox.acked) == 1200

    state["inbox_receipts"] = cleared["inbox_receipts"]
    assert await middleware.abefore_model(state, runtime) is None
    assert len(state["messages"]) == 1200
