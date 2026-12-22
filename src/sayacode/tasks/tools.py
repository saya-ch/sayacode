"""可继续对话子 Agent 的模型可调用工具。"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Literal

from langchain.tools import ToolRuntime, tool
from langchain_core.tools import BaseTool

from ..agent.events import _message_text
from ..tools.files import _limited
from ..tools.metadata import annotate_tool

if TYPE_CHECKING:
    from ..application import SayacodeApp


def parent_tools(app: SayacodeApp) -> list[BaseTool]:
    """创建父 Agent 使用的委派、通信、列表、取消与状态查询工具。"""

    @tool
    async def delegate_to_subagent(
        task: str,
        runtime: ToolRuntime[Any],
        role: Literal["builder", "planner", "reviewer"] = "planner",
        use_worktree: bool | None = None,
        title: str | None = None,
    ) -> dict[str, Any]:
        """派发一个可继续对话的后台子 Agent 并立即返回。

        参数：
            task: 给子 Agent 的自包含任务描述。
            role: 'planner'（默认，只读）、'reviewer'（只读）或 'builder'（可写）。
            use_worktree: 默认随 role 决定（builder 为 True，planner/reviewer 恒为 False）；
                显式传入 False 可让 builder 共享父工作区。
            title: 可选的简短展示标题。

        返回：
            包含 task_id、thread_id、status、workspace、worktree_enabled、
            workspace_mode（'worktree' 或 'shared'）与 title 的字典。
        """
        context = runtime.context
        state = runtime.state if isinstance(runtime.state, dict) else {}
        messages = list(state.get("messages", []))
        user_goal = next(
            (
                _message_text(message)
                for message in reversed(messages)
                if getattr(message, "type", None) == "human"
                and getattr(message, "additional_kwargs", {}).get("sayacode_source")
                != "agent_inbox"
            ),
            "",
        )
        record = await app._spawn_task(
            task,
            role=role,
            parent_thread_id=context.session_id,
            profile_name=context.profile_name,
            use_worktree=use_worktree,
            title=title,
            context_snapshot={
                "user_goal": user_goal[:8_000],
                "parent_plan": list(state.get("todos", [])),
                "delegated_task": task,
                "role": role,
                "title": title,
                "use_worktree": use_worktree if role == "builder" else False,
            },
        )
        return {
            "task_id": record.task_id,
            "thread_id": record.thread_id,
            "status": record.status,
            "workspace": record.task_workspace or record.workspace,
            "worktree_enabled": record.worktree_enabled,
            "workspace_mode": "worktree" if record.worktree_enabled else "shared",
            "title": record.title,
        }

    @tool
    async def send_message_to_subagent(
        task_id: str, message: str, runtime: ToolRuntime[Any]
    ) -> dict[str, Any]:
        """向当前父 Agent 的直接子 Agent 发送追加指令或上下文。

        参数：
            task_id: 由 delegate_to_subagent 返回的直接子任务 ID。
            message: 要投递给子 Agent 的消息文本。

        返回：
            包含 message_id、task_id 和 status（'queued'）的字典。
        """
        record = await app.tasks.get(task_id)
        if record.parent_thread_id != runtime.context.session_id:
            raise ValueError("Task is not a direct child of this Agent")
        if record.delivery_state == "cleaned":
            raise ValueError("Cleaned child cannot receive messages")
        sent = await app.task_inbox.send(
            sender_thread_id=runtime.context.session_id,
            receiver_thread_id=record.thread_id,
            task_id=task_id,
            kind="parent_message",
            content=message,
        )
        return {"message_id": sent.message_id, "task_id": task_id, "status": "queued"}

    @tool
    async def list_tasks(
        runtime: ToolRuntime[Any],
        include_finished: bool = True,
        limit: int = 50,
    ) -> dict[str, Any]:
        """列出当前父会话派发的直接子 Agent 任务。

        参数：
            include_finished: 是否包含已完成/失败/停止的任务（默认 True）。
            limit: 最大返回条数（1..200，默认 50）。

        返回：
            包含总数 total 及精简任务元数据列表 tasks 的字典。
        """
        if not 1 <= limit <= 200:
            raise ValueError("limit must be 1..200")
        parent_id = runtime.context.session_id
        records = [
            record
            for record in await app.tasks.list(workspace=runtime.context.workspace)
            if record.parent_thread_id == parent_id
        ]
        if not include_finished:
            records = [
                record
                for record in records
                if record.status in {"pending", "running", "stopping", "paused"}
            ]
        selected = records[:limit]
        return {
            "total": len(records),
            "tasks": [
                {
                    "task_id": record.task_id,
                    "thread_id": record.thread_id,
                    "role": record.role,
                    "title": record.title,
                    "status": record.status,
                    "last_outcome": record.last_outcome,
                    "workspace_mode": "worktree" if record.worktree_enabled else "shared",
                    "delivery_state": record.delivery_state,
                    "updated_at": record.updated_at,
                }
                for record in selected
            ],
        }

    @tool
    async def task_cancel(
        task_id: str,
        runtime: ToolRuntime[Any],
        reason: str = "cancelled by parent agent",
    ) -> dict[str, Any]:
        """请求优雅停止/取消指定的直接子 Agent 任务。

        参数：
            task_id: 直接子任务 ID。
            reason: 取消原因说明。

        返回：
            包含 task_id、status、stopped_reason 和 auto_wake_suspended 的字典。
        """
        record = await app.tasks.get(task_id)
        if record.parent_thread_id != runtime.context.session_id:
            raise ValueError("Task is not a direct child of this Agent")
        stopped = await app.tasks.stop(task_id, reason=reason)
        return {
            "task_id": stopped.task_id,
            "status": stopped.status,
            "stopped_reason": stopped.stopped_reason,
            "auto_wake_suspended": stopped.auto_wake_suspended,
        }

    def _bounded_record(record_dict: dict[str, Any], runtime: ToolRuntime[Any], task_id: str) -> dict[str, Any]:
        bounded = dict(record_dict)
        if isinstance(bounded.get("result"), str):
            bounded["result"] = _limited(bounded["result"], runtime, f"task-{task_id}-result")
        if isinstance(bounded.get("prompt"), str):
            bounded["prompt"] = _limited(bounded["prompt"], runtime, f"task-{task_id}-prompt")
        return bounded

    @tool
    async def task_status(task_id: str, runtime: ToolRuntime[Any]) -> dict[str, Any]:
        """读取直接子任务的状态、最近结果与交付元数据。

        参数：
            task_id: 直接子任务 ID。

        返回：
            任务元数据字典（过大的 result/prompt 会自动转存至输出文件）。
        """
        record = await app.tasks.get(task_id)
        if record.parent_thread_id != runtime.context.session_id:
            raise ValueError("Task is not a direct child of this Agent")
        await app.task_inbox.acknowledge_task(runtime.context.session_id, task_id)
        return _bounded_record(record.to_dict(), runtime, task_id)

    @tool
    async def task_delivery(task_id: str, runtime: ToolRuntime[Any]) -> dict[str, Any]:
        """只读查看 builder 工作树相对派发快照的差异补丁。

        参数：
            task_id: 具备独立工作树的直接子 builder 任务 ID。

        返回：
            包含 branch、status、stat、patch（超限自动转存）、patch_sha256 和 ignored_paths 的字典。
        """
        record = await app.tasks.get(task_id)
        if record.parent_thread_id != runtime.context.session_id:
            raise ValueError("Task is not a direct child of this Agent")
        delivery = dict(await app.tasks.delivery(task_id))
        if isinstance(delivery.get("patch"), str):
            delivery["patch"] = _limited(delivery["patch"], runtime, f"delivery-{task_id}")
        return delivery

    @tool
    async def task_wait(
        task_id: str, runtime: ToolRuntime[Any], timeout_seconds: float = 30
    ) -> dict[str, Any]:
        """限时等待直接子任务当前轮次结束，超时后返回即时状态。

        参数：
            task_id: 直接子任务 ID。
            timeout_seconds: 最大等待秒数（0..300，默认 30）。

        返回：
            最新任务元数据字典（过大的 result/prompt 会自动转存至输出文件）。
        """
        if not 0 <= timeout_seconds <= 300:
            raise ValueError("timeout_seconds must be between 0 and 300")
        record = await app.tasks.get(task_id)
        if record.parent_thread_id != runtime.context.session_id:
            raise ValueError("Task is not a direct child of this Agent")
        records = await app.tasks.wait_active([task_id], timeout=timeout_seconds)
        settled = records[0]
        if settled.status not in {"pending", "running", "stopping"}:
            await app.task_inbox.acknowledge_task(runtime.context.session_id, task_id)
        return _bounded_record(settled.to_dict(), runtime, task_id)

    return [
        annotate_tool(item)
        for item in (
            delegate_to_subagent,
            send_message_to_subagent,
            list_tasks,
            task_cancel,
            task_status,
            task_delivery,
            task_wait,
        )
    ]


def child_tools(app: SayacodeApp) -> list[BaseTool]:
    """创建供子 Agent 向直接父 Agent 报告关键发现的工具。"""

    @tool
    async def report_to_parent(message: str, runtime: ToolRuntime[Any]) -> dict[str, Any]:
        """向直接父 Agent 发送会影响其下一步决策的自包含发现。

        参数：
            message: 与父任务下一步相关的发现或阻塞说明。

        返回：
            包含 message_id 和 status（'queued'）的字典。
        """
        task = await app._task_by_thread(runtime.context.session_id)
        if task is None or task.parent_thread_id is None:
            raise ValueError("Current Agent has no continuable parent")
        sent = await app.task_inbox.send(
            sender_thread_id=task.thread_id,
            receiver_thread_id=task.parent_thread_id,
            task_id=task.task_id,
            kind="subagent_message",
            content=message,
        )
        return {"message_id": sent.message_id, "status": "queued"}

    return [annotate_tool(report_to_parent)]


__all__ = ["child_tools", "parent_tools"]
