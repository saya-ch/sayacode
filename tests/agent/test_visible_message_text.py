"""公开消息投影只展示助手正文，不把推理块混进页面或最终回答。"""

from langchain_core.messages import AIMessage

from sayacode.agent.events import _final_text, _message_text
from sayacode.host.views import message_view
from sayacode.web.contracts import MessageView
from sayacode.web.security import redact_api


def test_assistant_reasoning_block_is_not_public_text() -> None:
    message = AIMessage(
        content=[
            {"type": "reasoning", "text": "private chain"},
            {"type": "thinking", "text": "private thoughts"},
            {"type": "text", "text": "公开回答"},
        ]
    )
    assert _message_text(message) == "公开回答"
    assert _final_text({"messages": [message]}) == "公开回答"
    assert message_view(message, 0)["reasoning_summary"] is None


def test_public_summary_and_intermediate_body_are_separate() -> None:
    message = AIMessage(
        content=[
            {"type": "reasoning", "text": "private", "summary": [
                {"type": "summary_text", "text": "先确认测试范围"},
                {"type": "thinking", "text": "private"},
            ]},
            {"type": "text", "text": "private", "thought": True},
            {"type": "text", "text": "我会检查相关文件。"},
        ],
        additional_kwargs={"reasoning_content": "private", "reasoning": {
            "summary": [{"type": "summary_text", "text": "先确认测试范围"}]
        }},
        tool_calls=[{"name": "read_file", "args": {"path": "test.py"}, "id": "a"}],
    )
    view = MessageView.model_validate(redact_api(message_view(message, 0)))
    assert view.reasoning_summary == "先确认测试范围"
    assert view.text == "我会检查相关文件。"
    assert view.tool_call_ids == ["a"]
    assert "private" not in view.model_dump_json()
