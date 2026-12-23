"""进程内任务句柄与存储元数据，是任务状态机的执行者。

状态机分三段看，创建时是待定，执行中是运行中或正在停止。
执行结束落到终态，完成失败暂停停止都会涨完成序号。
中断是特殊终态，只表示上个进程没收尾，不代表工具没生效。
并发分组规则很简单，本进程只跟踪活跃表，等待只等表内任务。
持久化记录只做查询和恢复依据，从不拿来做等待条件。"""

from __future__ import annotations

import asyncio
import logging
import os
import sys
from collections.abc import Awaitable, Callable
from copy import deepcopy
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import uuid4
from weakref import WeakSet

from langchain_core.messages import HumanMessage
from langgraph.errors import GraphDrained
from langgraph.runtime import RunControl

from ..agent.events import _final_text
from ..config import Profile
from ..prompts import build_delegated_task_prompt, normalize_agent_role
from ..tools.shell import close_background_commands
from .records import SettlementNoticeStatus, TaskError, TaskPaused, TaskRecord, task_title
from .worktree import WorktreeManager

if TYPE_CHECKING:
    from ..application import SayacodeApp

TASK_NAMESPACE = ("sayacode", "tasks")
TaskRunner = Callable[[TaskRecord, RunControl], Awaitable[str | None]]
TaskNotice = Callable[[TaskRecord], Awaitable[SettlementNoticeStatus]]
TaskIdle = Callable[[TaskRecord], Awaitable[None]]
_logger = logging.getLogger(__name__)
_LIVE_MANAGERS: WeakSet["TaskManager"] = WeakSet()


def _pid_alive(pid: int) -> bool:
    """判断其他进程是否仍存活；Windows 不使用会误杀进程的 os.kill(pid, 0)。"""
    if pid <= 0:
        return False
    try:
        import psutil
    except ImportError:
        psutil = None
    if psutil is not None:
        try:
            return bool(psutil.pid_exists(pid))
        except Exception:
            return False
    if sys.platform == "win32":
        import ctypes

        handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        ctypes.windll.kernel32.CloseHandle(handle)
        return True
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


class TaskManager:
    """进程内跟踪活跃任务，任务元数据持久化到存储。

    做什么，管创建执行停止等待恢复，外加交付查看和清理。
    参数与返回，构造时绑定存储工作树管理和状态回调。
    调用约束，活跃表只在当前进程有效，跨进程靠存储恢复。
    坑点是活跃表和存储可能不一致，以活跃表判断是否在跑。"""

    def __init__(
        self,
        store: Any,
        worktrees: WorktreeManager,
        *,
        on_update: Callable[[TaskRecord], Awaitable[None] | None] | None = None,
        on_settled: TaskNotice | None = None,
        on_idle: TaskIdle | None = None,
        on_cleanup: Callable[[TaskRecord], Awaitable[None] | None] | None = None,
    ) -> None:
        self.store = store
        self.worktrees = worktrees
        self.on_update = on_update
        self.on_settled = on_settled
        self.on_idle = on_idle
        self.on_cleanup = on_cleanup
        self.instance_id = f"{os.getpid()}-{uuid4().hex}"
        _LIVE_MANAGERS.add(self)
        self._active: dict[str, tuple[asyncio.Task[None], RunControl]] = {}
        self._resume_lock = asyncio.Lock()

    async def spawn(
        self,
        *,
        parent_thread_id: str | None,
        role: str,
        prompt: str,
        workspace: Path,
        worktree_enabled: bool,
        title: str | None = None,
        runner: TaskRunner,
        profile_name: str | None = None,
        profile_snapshot: dict[str, Any] | None = None,
        context_snapshot: dict[str, Any] | None = None,
        trust_level: str = "ask",
    ) -> TaskRecord:
        """做什么，建档并起一个后台协程跑任务，初始态是待定。

        参数与返回，入参含父线程角色提示词工作区和运行器，返回新建档案。
        调用约束，只有建造者角色且是代码仓库才建隔离工作树。
        坑点是工作树建好后才落盘，建失败不会留下半截档案。"""
        workspace = workspace.expanduser().resolve()
        worktree_enabled = (
            role == "builder" and worktree_enabled and self.worktrees.is_git_workspace(workspace)
        )
        task_id = uuid4().hex[:12]
        thread_id = f"task-{task_id}"
        record = TaskRecord(
            task_id=task_id,
            thread_id=thread_id,
            parent_thread_id=parent_thread_id,
            role=role,
            prompt=prompt,
            pending_input=prompt,
            workspace=str(workspace),
            worktree_enabled=worktree_enabled,
            title=task_title(prompt, title),
            profile_name=profile_name,
            profile_snapshot=deepcopy(profile_snapshot) if profile_snapshot is not None else None,
            context_snapshot=deepcopy(context_snapshot) if context_snapshot is not None else None,
            trust_level=trust_level,
            owner_id=self.instance_id,
            owner_pid=os.getpid(),
        )
        if worktree_enabled:
            snapshot = self.worktrees.create(task_id, workspace)
            record.worktree_root = str(snapshot.root)
            record.task_workspace = str(snapshot.workspace)
            record.branch = snapshot.branch
            record.snapshot_commit = snapshot.snapshot_commit
        await self._save(record)
        control = RunControl()
        task = asyncio.create_task(
            self._execute(record, control, runner), name=f"sayacode-{task_id}"
        )
        self._active[task_id] = (task, control)
        return record

    async def resume(
        self, task_id: str, runner: TaskRunner, *, prompt: str | None = None
    ) -> TaskRecord:
        """做什么，在当前进程恢复已存档任务，再起一个后台协程。

        参数与返回，入参是任务编号运行器和可选追问，返回更新后档案。
        调用约束，运行中任务不可重复恢复，已清理的建造者不可恢复。
        坑点是待定运行中和正在停止会被先标为中断，再按中断路径恢复。"""
        # 存储读取会让出事件循环；检查和登记必须在同一个临界区。
        async with self._resume_lock:
            if task_id in self._active:
                raise TaskError("Task is already running")
            record = await self.get(task_id)
            if record.status in {"pending", "running", "stopping"}:
                record = await self._mark_orphaned(record)
            if record.status not in {"paused", "idle", "interrupted", "failed", "stopped"}:
                raise TaskError(f"Task cannot be resumed from state: {record.status}")
            if record.worktree_enabled and record.delivery_state == "cleaned":
                raise TaskError("Cleaned builder worktree cannot be resumed")
            if record.worktree_enabled and record.worktree_root:
                root = Path(record.worktree_root).resolve()
                self.worktrees._assert_managed(root)
                if not root.is_dir():
                    raise TaskError("Builder worktree is missing; its task cannot be resumed")
            # 上一轮通知尚未持久化时，不能先覆盖结果再启动下一轮。
            await self._repair_missing_settled(record, require_notice=True)
            if prompt is not None:
                record.pending_input = prompt
            record.auto_wake_suspended = False
            record.owner_id = self.instance_id
            record.owner_pid = os.getpid()
            # 新轮次已经占用任务，旧 idle 只属于上一轮，不能在这里推进队列。
            record.status = "pending"
            await self._save(record)
            control = RunControl()
            task = asyncio.create_task(
                self._execute(record, control, runner), name=f"sayacode-{task_id}"
            )
            self._active[task_id] = (task, control)
            return record

    async def _execute(self, record: TaskRecord, control: RunControl, runner: TaskRunner) -> None:
        """无论存储或状态回调在哪一步失败，都释放进程内运行句柄。"""
        try:
            await self._execute_body(record, control, runner)
        finally:
            self._active.pop(record.task_id, None)

    async def _execute_body(
        self, record: TaskRecord, control: RunControl, runner: TaskRunner
    ) -> None:
        """后台协程的唯一出口，负责把运行结果翻译成终态。

        分三步走，先置运行中并落盘，再调运行器拿结果，最后按异常定终态。
        正常返回记完成，排空记停止，暂停异常记暂停，取消记中断，其余记失败。
        只有完成失败暂停停止四种终态会涨完成序号，序号是父线程去重的依据。"""
        record.status = "running"
        record.error = None
        record.result = None
        try:
            await self._save(record)
        except Exception as exc:
            # runner 尚未启动；即使 running 已落盘，也要收成可恢复的失败终态。
            record.status = "failed"
            record.last_outcome = "failed"
            record.error = f"Task failed before execution: {exc}"
            record.turn_seq += 1
            try:
                await self._save(record)
            except Exception:
                # Store 持续故障时，旧 pending/running 记录由启动协调标为中断。
                pass
            raise
        try:
            record.result = await runner(record, control)
            record.status = "idle"
            record.last_outcome = "completed"
            record.stopped_reason = None
        except GraphDrained:
            record.status = "stopped"
            record.last_outcome = "stopped"
            record.stopped_reason = control.drain_reason or "graph drained"
        except TaskPaused as paused:
            record.status = "paused"
            record.last_outcome = "paused"
            record.result = str(paused) or None
        except asyncio.CancelledError:
            record.status = "interrupted"
            record.stopped_reason = "forced cancellation"
            record.unconfirmed_effects = True
            record.recovery_note = (
                "进程强制中断后，最后检查点之后的操作效果尚未确认；恢复前请检查工作区及任务工作树。"
            )
            raise
        except Exception as exc:
            record.status = "failed"
            record.last_outcome = "failed"
            record.error = str(exc)
        finally:
            latest = await self.get(record.task_id)
            if latest.auto_wake_suspended:
                record.auto_wake_suspended = True
                if latest.status == "stopping" and record.status == "idle":
                    # 模型可能恰在排空前自然结束；停止请求仍须压住后续自动唤醒。
                    record.status = "stopped"
                    record.last_outcome = "stopped"
                    record.stopped_reason = latest.stopped_reason or control.drain_reason
            if record.status in {"idle", "failed", "paused", "stopped"}:
                record.turn_seq += 1
            await self._save(record)
            if record.status == "idle" and not record.auto_wake_suspended:
                if self.on_idle is not None:
                    try:
                        await self.on_idle(record)
                    except Exception as exc:
                        # 任务终态已经持久化；队列推进是观察/唤醒副作用，
                        # 暂时失败时保留 Inbox，后续重装配可以再次调度。
                        _logger.warning(
                            "任务空闲后续调度失败：task_id=%s error_type=%s",
                            record.task_id,
                            type(exc).__name__,
                        )

    async def stop(self, task_id: str, reason: str = "user requested stop") -> TaskRecord:
        """做什么，请求正在跑的任务优雅停下，不强杀进程。

        参数与返回，入参是任务编号和原因，返回置为正在停止的档案。
        调用约束，停止只是发排空信号，真停要等运行器配合退出。
        坑点是不在活跃表的任务走孤儿标记路径，不会凭空建停止态。"""
        record = await self.get(task_id)
        active = self._active.get(task_id)
        if active is None:
            if record.status in {"pending", "running", "stopping"}:
                return await self._mark_orphaned(record)
            if record.status == "idle":
                record.status = "stopped"
                record.stopped_reason = reason
                record.auto_wake_suspended = True
                await self._save(record)
            return record
        record.status = "stopping"
        record.auto_wake_suspended = True
        record.stopped_reason = reason
        await self._save(record)
        active[1].request_drain(reason)
        return record

    async def wait(self, task_id: str) -> TaskRecord:
        """做什么，等单个进程内任务结束，再返回存储中的元数据。

        参数与返回，入参是任务编号，返回最新档案。
        调用约束，不在活跃表就直接读存储，不会空等。
        坑点是等待只看后台协程是否结束，不校验终态是否合法。"""
        active = self._active.get(task_id)
        if active is not None:
            await active[0]
        return await self.get(task_id)

    def active_task_ids(self) -> list[str]:
        """做什么，返回本进程正在跑的任务编号。

        参数与返回，无入参，返回活跃表键列表快照。
        调用约束，只反映本进程，不含已落盘但无人跑的任务。
        坑点是返回的是拷贝，改它不会影响管理器。"""
        return list(self._active)

    async def wait_active(
        self,
        task_ids: list[str] | None = None,
        *,
        timeout: float | None = None,
    ) -> list[TaskRecord]:
        """做什么，等选定的进程内任务，不轮询持久化记录。

        参数与返回，入参是任务编号组和超时秒数，返回每任务最新档案。
        调用约束，分组规则是只等仍在活跃表的，不在表的直接读存储返回。
        坑点是超时不会报错，只返回当前快照，调用方要自己看状态。"""
        selected = task_ids if task_ids is not None else self.active_task_ids()
        tasks = [self._active[task_id][0] for task_id in selected if task_id in self._active]
        if tasks:
            await asyncio.wait(tasks, timeout=timeout)
        return [await self.get(task_id) for task_id in selected]

    async def reconcile_orphans(self) -> list[TaskRecord]:
        """做什么，把上个进程遗留的未完成记录标为待确认。

        参数与返回，无入参，返回被标为中断的档案列表。
        调用约束，只改任务元数据，不重跑图，不重复工具效果。
        坑点是用户需显式恢复，恢复前要先看工作树是否脏了。
        """
        stored_records: list[dict[str, Any]] = []
        offset = 0
        while True:
            items = await self.store.asearch(TASK_NAMESPACE, limit=100, offset=offset)
            if not items:
                break
            stored_records.extend(item.value for item in items)
            offset += len(items)
        records = [await self._restore_record(data) for data in stored_records]
        recovered: list[TaskRecord] = []
        for record in records:
            if record.task_id in self._active or record.status not in {
                "pending",
                "running",
                "stopping",
            }:
                continue
            if self._owner_alive(record):
                continue
            recovered.append(await self._mark_orphaned(record))
        return recovered

    def _owner_alive(self, record: TaskRecord) -> bool:
        """其他存活实例拥有的任务不标为孤儿；无归属记录的旧任务照常回收。"""
        if not record.owner_id or record.owner_pid is None:
            return False
        if record.owner_id == self.instance_id:
            return False
        if record.owner_pid == os.getpid():
            for manager in list(_LIVE_MANAGERS):
                if manager.instance_id == record.owner_id:
                    return record.task_id in manager._active
            return False
        return _pid_alive(record.owner_pid)

    async def reconcile_settled_notifications(
        self, *, workspace: Path | None = None
    ) -> list[TaskRecord]:
        """补发已保存终态但尚未进入父 Inbox 的通知，不恢复图运行。"""
        if self.on_settled is None:
            return []
        expected_workspace = str(workspace.resolve()) if workspace is not None else None
        repaired: list[TaskRecord] = []
        offset = 0
        while True:
            items = await self.store.asearch(TASK_NAMESPACE, limit=100, offset=offset)
            if not items:
                break
            offset += len(items)
            for item in items:
                record = await self._restore_record(item.value)
                if record.task_id in self._active or (
                    expected_workspace is not None and record.workspace != expected_workspace
                ):
                    continue
                if await self._repair_missing_settled(record):
                    repaired.append(record)
        return repaired

    async def _repair_missing_settled(
        self, record: TaskRecord, *, require_notice: bool = False
    ) -> bool:
        """以确定的消息 ID 补上父通知；已送达的旧消息不会再次发送。"""
        if (
            record.parent_thread_id is None
            or record.status not in {"idle", "failed", "paused"}
            or record.turn_seq <= 0
        ):
            return False
        if self.on_settled is None:
            if require_notice:
                raise TaskError("Task completion notice has no delivery handler")
            return False
        status = await self.on_settled(record)
        if status == "skipped" and require_notice:
            raise TaskError("Task completion notice was not stored")
        return status == "created"

    async def _mark_orphaned(self, record: TaskRecord) -> TaskRecord:
        """把没收尾的档案标为中断，并写下恢复提示。

        只改状态和备注，不碰工作树，不重跑任务。
        中断后工具效果是否落地是未知的，恢复前必须人工检查。"""
        record.status = "interrupted"
        record.unconfirmed_effects = True
        record.recovery_note = (
            "Previous CLI process ended before completion. Effects after the last "
            "checkpoint are unconfirmed; inspect the task worktree before resuming."
        )
        record.stopped_reason = "previous CLI process ended"
        await self._save(record)
        return record

    async def shutdown(self, timeout: float = 10.0) -> list[TaskRecord]:
        """做什么，退出前先发排空信号，再等活跃任务收尾。

        参数与返回，入参是等待秒数，返回收尾时仍活跃的档案。
        调用约束，分两步走，超时还没完的会被取消并等待。
        坑点是取消后状态由执行协程收尾写，这里不直接写终态。"""
        active = list(self._active.items())
        for _, (_, control) in active:
            control.request_drain("CLI exit")
        if active:
            tasks = [pair[0] for _, pair in active]
            _, pending = await asyncio.wait(tasks, timeout=timeout)
            for task in pending:
                task.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
        return [await self.get(task_id) for task_id, _ in active]

    async def get(self, task_id: str) -> TaskRecord:
        """做什么，按编号从存储读回一条任务档案。

        参数与返回，入参是任务编号，返回重建后的档案对象。
        调用约束，编号不存在直接报错，不返回空值。
        坑点是读到的是快照，改完要调更新才会落盘。"""
        item = await self.store.aget(TASK_NAMESPACE, task_id)
        if item is None:
            raise TaskError(f"Unknown task: {task_id}")
        return await self._restore_record(item.value)

    async def update(self, record: TaskRecord) -> TaskRecord:
        """做什么，落盘产品侧元数据改动，供后续恢复使用。

        参数与返回，入参是改过的档案，返回同一档案。
        调用约束，调用即刷新更新时间并触发状态回调。
        坑点是并发改同一任务会后写覆盖先写，不要两边同时改。"""
        await self._save(record)
        return record

    async def list(self, *, workspace: Path | None = None) -> list[TaskRecord]:
        """做什么，列出存储里的任务档案，默认按更新时间倒序。

        参数与返回，入参是可选工作区过滤，返回档案列表。
        调用约束，给工作区就只留路径完全匹配的，不做子目录模糊匹配。
        坑点是按批分页读取全部任务，任务很多时内存占用随之增长。"""
        result: list[TaskRecord] = []
        offset = 0
        while True:
            entries = await self.store.asearch(TASK_NAMESPACE, limit=500, offset=offset)
            if not entries:
                break
            for entry in entries:
                result.append(await self._restore_record(entry.value))
            if len(entries) < 500:
                break
            offset += len(entries)
        if workspace is not None:
            expected = str(workspace.resolve())
            result = [record for record in result if record.workspace == expected]
        return sorted(result, key=lambda record: record.updated_at, reverse=True)

    def is_active(self, task_id: str) -> bool:
        """做什么，判断该任务是否还在本进程活跃表里。

        参数与返回，入参是任务编号，返回是否在跑。
        调用约束，只看内存表，不读存储，跨进程结果不可用。
        坑点是刚结束的任务会立刻离表，不要拿它判断终态。"""
        return task_id in self._active

    async def delivery(self, task_id: str) -> dict[str, Any]:
        """做什么，查看该任务工作树相对快照的差异，不自动应用。

        参数与返回，入参是任务编号，返回分支状态统计补丁和忽略文件。
        调用约束，只读不写，但会暂存新增文件的占位以便算差异。
        坑点是没有工作树的任务会直接报错，规划类任务无交付。"""
        return self.worktrees.inspect(await self.get(task_id))

    async def apply_delivery(self, task_id: str) -> dict[str, Any]:
        """做什么，把任务工作树差异合到原仓库，只走补丁应用。

        参数与返回，入参是任务编号，返回是否应用成功和差异原文。
        调用约束，运行中和未确认的任务不可应用，已清理的无交付可合。
        坑点是重复应用靠补丁哈希去重，合后工作树再改会拒绝合。"""
        if task_id in self._active:
            raise TaskError("Stop or wait for the builder before applying its delivery")
        record = await self.get(task_id)
        if record.status in {"pending", "running", "stopping"}:
            raise TaskError("Task completion is unconfirmed; reconcile it before delivery")
        if record.delivery_state == "cleaned":
            raise TaskError("Cleaned worktree has no delivery to apply")
        result = self.worktrees.apply_delivery(record)
        if result.get("applied"):
            record.delivery_state = "applied"
            record.applied_patch_sha256 = str(result["delivery"]["patch_sha256"])
            await self._save(record)
        return result

    async def remove_worktree(self, task_id: str) -> TaskRecord:
        """做什么，删掉该任务的隔离工作树并标记为已清理。

        参数与返回，入参是任务编号，返回清理后的档案。
        调用约束，运行中和未确认的任务不可清理，有未合差异不可清理。
        坑点是清理不可逆，清理后该任务永远不可再恢复执行。"""
        record = await self.get(task_id)
        if task_id in self._active:
            raise TaskError("Stop a running task before removing its worktree")
        if record.status in {"pending", "running", "stopping"}:
            raise TaskError("Task completion is unconfirmed; reconcile it before cleanup")
        self.worktrees.ensure_removable(record)
        try:
            await close_background_commands(
                session_id=record.thread_id,
                task_id=record.task_id,
                workspace=record.task_workspace or record.worktree_root,
            )
        except Exception as exc:
            _logger.warning(
                "清理任务工作区后台命令失败：task_id=%s error_type=%s",
                record.task_id,
                type(exc).__name__,
            )
        if self.on_cleanup is not None:
            try:
                result = self.on_cleanup(record)
                if result is not None:
                    await result
            except Exception as exc:
                _logger.warning(
                    "清理任务工作区资源失败：task_id=%s error_type=%s",
                    record.task_id,
                    type(exc).__name__,
                )
        self.worktrees.remove(record)
        record.delivery_state = "cleaned"
        record.task_workspace = None
        record.worktree_root = None
        await self._save(record)
        return record

    async def _restore_record(self, data: dict[str, Any]) -> TaskRecord:
        """读取旧任务时只迁移信任档，不触发任务状态回调。"""
        record = TaskRecord.from_dict(data)
        if data.get("trust_level") != record.trust_level:
            await self.store.aput(
                TASK_NAMESPACE, record.task_id, record.to_store_dict(), index=False
            )
        return record

    async def _save(self, record: TaskRecord) -> None:
        """先保存任务与必要的父通知；审计和界面观察失败不影响执行。"""
        record.updated_at = datetime.now(UTC).isoformat()
        await self.store.aput(TASK_NAMESPACE, record.task_id, record.to_store_dict(), index=False)
        if self.on_settled is not None and (
            record.status in {"idle", "failed", "paused"}
            and record.turn_seq > 0
        ):
            await self.on_settled(record)
        if self.on_update is not None:
            try:
                result = self.on_update(record)
                if result is not None:
                    await result
            except Exception as exc:
                # 观察失败不应改变已持久化的任务状态，更不能阻止 runner 启动。
                _logger.warning(
                    "任务状态观察失败：task_id=%s error_type=%s",
                    record.task_id,
                    type(exc).__name__,
                )


def _input_reached_checkpoint(before: Any, after: Any, content: str) -> bool:
    """仅在本轮的新用户消息进入图状态后，才视为已提交输入。"""
    previous = (getattr(before, "values", None) or {}).get("messages", ())
    current = (getattr(after, "values", None) or {}).get("messages", ())
    previous_ids = {item.id for item in previous if isinstance(item, HumanMessage)}
    return any(
        isinstance(item, HumanMessage) and item.id not in previous_ids and item.content == content
        for item in current
    )


async def run_task(app: SayacodeApp, record: TaskRecord, control: RunControl) -> str | None:
    """在子 Agent 原线程执行初始任务或 Inbox 触发的后续轮次。"""
    workspace = Path(record.task_workspace or record.workspace)
    profile = (
        Profile.from_dict(record.profile_snapshot)
        if record.profile_snapshot is not None
        else app.config.profile(record.profile_name)
        if record.profile_name in app.config.profiles
        else app.profile_override
    )
    async with app._thread_lock(record.thread_id):
        handle, context = await app._get_handle(
            thread_id=record.thread_id,
            trust_level=record.trust_level,
            workspace=workspace,
            task_id=record.task_id,
            agent_role=normalize_agent_role(record.role),
            background=True,
            include_team_tools=False,
            profile_override=profile,
        )
        message = record.pending_input
        if message:
            context_snapshot = record.context_snapshot if message == record.prompt else None
            message = build_delegated_task_prompt(message, context_snapshot)
        snapshot = await app.runtime.get_state(handle, record.thread_id)
        run_finished = False
        try:
            run = await app.runtime.open_event_stream_v3(
                handle,
                context,
                message,
                thread_id=record.thread_id,
                internal_trigger=message is None and not snapshot.next,
                control=control,
                callbacks=[
                    app._audit_callback(record.thread_id, record.task_id, record_tools=False)
                ],
            )
            final: Any = None
            async with run:
                async for event in run:
                    for public in app.events.normalize(event, record.thread_id):
                        await app._record_tool_event(public, record.thread_id, record.task_id)
                        public.update(
                            task_id=record.task_id,
                            agent_role=record.role,
                            agent_title=record.title,
                        )
                        await app._notifications.put(public)
                interrupted = await run.interrupted()
                final = await run.output()
                interrupts = await run.interrupts()
            run_finished = True
        finally:
            if message is not None:
                # 排空可能发生在首个检查点之前，届时输入仍需留给显式恢复。
                if run_finished:
                    record.pending_input = None
                else:
                    try:
                        current = await app.runtime.get_state(handle, record.thread_id)
                    except Exception:
                        current = None
                    if _input_reached_checkpoint(snapshot, current, message):
                        record.pending_input = None
    if interrupted or interrupts:
        raise TaskPaused("Task requires approval")
    return _final_text(final)


async def wait_for_tasks(app: SayacodeApp) -> list[dict[str, Any]]:
    """等待本轮新建子 Agent 与由其触发的父线程处理完成。"""
    selected: set[str] = set()
    while True:
        fresh = sorted(app._spawned_task_ids - selected)
        if fresh:
            await app.tasks.wait_active(fresh)
            selected.update(fresh)
        wakes = list(app._wake_runs.values())
        if wakes:
            await asyncio.gather(*wakes, return_exceptions=True)
            await asyncio.sleep(0)
        if not app._spawned_task_ids - selected and not app._wake_runs:
            break
    app._spawned_task_ids.difference_update(selected)
    records = [await app.tasks.get(task_id) for task_id in sorted(selected)]
    result: list[dict[str, Any]] = []
    for record in records:
        item = record.to_dict()
        message_id = f"settled:{record.task_id}:{record.turn_seq}"
        if wake := app.consume_wake_result(message_id):
            item["parent_wake"] = dict(wake)
        result.append(item)
    return result


async def task_by_thread(app: SayacodeApp, thread_id: str) -> TaskRecord | None:
    """按独立图线程查询子 Agent 档案。"""
    for record in await app.tasks.list(workspace=app.workspace):
        if record.thread_id == thread_id:
            return record
    return None
