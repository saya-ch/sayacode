"""本地追加式审计记录。每行一个事件，只记元数据不记正文，密钥类字段写入前脱敏。真相在图状态里，这里只是可查投影。"""

from __future__ import annotations

import asyncio
import json
import os
import re
from collections import deque
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock
from time import perf_counter
from typing import Any
from uuid import uuid4

from langchain_core.callbacks import BaseCallbackHandler

_SECRET = re.compile(r"(?:api[_-]?key|secret|password|credential|authorization|token)$", re.I)
_WRITE_LOCK = Lock()
_MAX_AUDIT_BYTES = 8 * 1024 * 1024


def _redact(value: Any, key: str = "") -> Any:
    # 键名命中密钥规则就遮住，容器逐层递归，标量原样保留，非标量转成字符串再记。
    if _SECRET.search(key):
        return "***"
    if isinstance(value, dict):
        return {str(name): _redact(item, str(name)) for name, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_redact(item) for item in value]
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    return str(value)


class AuditLog:
    """轻量可查的审计投影，执行真相仍在图状态中。文件是按行追加的流水，一个事件一行。字段含义是编号加时间加事件名加会话加任务加运行编号加脱敏后的详情。"""

    def __init__(self, path: str | Path, *, max_bytes: int = _MAX_AUDIT_BYTES) -> None:
        """记住审计文件位置，不建文件。传入路径，返回无。真正建目录写文件在追加时做。"""
        self.path = Path(path).expanduser().resolve()
        self.max_bytes = max_bytes

    async def append(
        self,
        event: str,
        *,
        thread_id: str | None = None,
        task_id: str | None = None,
        details: Any = None,
        run_id: str | None = None,
    ) -> dict[str, Any]:
        """异步追加一条审计事件。传入事件名和会话任务运行编号加详情，返回写下的那行。写入走后台线程，不堵事件循环。"""
        row = self._row(event, thread_id=thread_id, task_id=task_id, details=details, run_id=run_id)

        await asyncio.to_thread(self._append_row, row)
        return row

    def _append_row(self, row: dict[str, Any]) -> None:
        """同一进程内串行追加，超限时轮转到单个备份文件避免无限增长。"""
        line = json.dumps(row, ensure_ascii=False, default=str) + "\n"
        with _WRITE_LOCK:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            try:
                if (
                    self.max_bytes > 0
                    and self.path.exists()
                    and self.path.stat().st_size + len(line.encode("utf-8")) > self.max_bytes
                ):
                    os.replace(self.path, self.path.with_name(self.path.name + ".1"))
            except OSError:
                pass
            with self.path.open("a", encoding="utf-8") as handle:
                handle.write(line)

    def append_sync(
        self,
        event: str,
        *,
        thread_id: str | None = None,
        task_id: str | None = None,
        details: Any = None,
        run_id: str | None = None,
    ) -> dict[str, Any]:
        """从同步回调接口写入一条回调事件。传入事件名和会话任务运行编号加详情，返回写下的那行。回调里不能等事件循环，只能用同步写。"""
        row = self._row(event, thread_id=thread_id, task_id=task_id, details=details, run_id=run_id)
        self._append_row(row)
        return row

    @staticmethod
    def _row(
        event: str,
        *,
        thread_id: str | None,
        task_id: str | None,
        details: Any,
        run_id: str | None,
    ) -> dict[str, Any]:
        # 组装一行记录，编号随机，时间用世界时，详情先脱敏再存，坏行不写这里处理。
        return {
            "id": uuid4().hex,
            "at": datetime.now(UTC).isoformat(),
            "event": event,
            "thread_id": thread_id,
            "task_id": task_id,
            "run_id": run_id,
            "details": _redact(details),
        }

    async def list(self, *, thread_id: str | None = None, limit: int = 100) -> list[dict[str, Any]]:
        """按会话读取最近的有效 UTF-8 审计行；损坏行不影响会话展示。"""
        if limit <= 0 or not self.path.is_file():
            return []

        def read() -> list[dict[str, Any]]:
            """按字节分行，跳过不能解码或不是 JSON 对象的旧行。"""
            rows: deque[dict[str, Any]] = deque(maxlen=limit)
            try:
                handle = self.path.open("rb")
            except OSError:
                return []
            with handle:
                for raw_line in handle:
                    try:
                        row = json.loads(raw_line.decode("utf-8-sig"))
                    except (UnicodeError, ValueError):
                        continue
                    if (
                        not isinstance(row, dict)
                        or not isinstance(row.get("id"), str)
                        or not isinstance(row.get("event"), str)
                    ):
                        continue
                    if thread_id is None or row.get("thread_id") == thread_id:
                        rows.append(row)
            return list(rows)

        return await asyncio.to_thread(read)


class LangChainAuditCallback(BaseCallbackHandler):
    """把模型和工具生命周期元数据投影为本地审计记录。只记开始结束失败和耗时用量，不记正文。失败也不抛错，避免审计拖垮主流程。"""

    raise_error = False

    def __init__(
        self,
        audit: AuditLog,
        *,
        thread_id: str,
        task_id: str | None = None,
        on_model_event: Callable[[dict[str, Any]], None] | None = None,
        record_tools: bool = True,
    ) -> None:
        self.audit = audit
        self.thread_id = thread_id
        self.task_id = task_id
        self.on_model_event = on_model_event
        self.record_tools = record_tools
        self._started: dict[str, float] = {}

    def _start(
        self, kind: str, run_id: Any, details: dict[str, Any], parent_run_id: Any = None
    ) -> None:
        # 记开始事件并留下开始时间，后续结束失败用它算耗时，父编号有就一起存。
        identifier = str(run_id)
        self._started[identifier] = perf_counter()
        if parent_run_id is not None:
            details = {**details, "parent_run_id": str(parent_run_id)}
        row = self.audit.append_sync(
            kind + ".started",
            thread_id=self.thread_id,
            task_id=self.task_id,
            run_id=identifier,
            details=details,
        )
        self._emit_model(row)

    def _finish(self, kind: str, run_id: Any, details: dict[str, Any]) -> None:
        # 记完成事件，能对上开始时间就补耗时，对不上也照记不丢事件。
        identifier = str(run_id)
        started = self._started.pop(identifier, None)
        if started is not None:
            details = {**details, "duration_ms": round((perf_counter() - started) * 1000)}
        row = self.audit.append_sync(
            kind + ".completed",
            thread_id=self.thread_id,
            task_id=self.task_id,
            run_id=identifier,
            details=details,
        )
        self._emit_model(row)

    def _emit_model(self, row: dict[str, Any]) -> None:
        """复用官方 callback 产生的模型事实，不推测模型是否仍在思考。"""
        if self.on_model_event is None or not str(row["event"]).startswith("model."):
            return
        self.on_model_event(
            {
                "type": row["event"],
                "thread_id": self.thread_id,
                "task_id": self.task_id,
                "model_run_id": row["run_id"],
                **(row["details"] if isinstance(row["details"], dict) else {}),
            }
        )

    def on_chat_model_start(
        self,
        serialized: dict[str, Any],
        messages: Any,
        *,
        run_id: Any,
        parent_run_id: Any = None,
        **_: Any,
    ) -> None:
        """模型调用开始时记一条审计。"""
        self._start(
            "model",
            run_id,
            {"name": serialized.get("name") or serialized.get("id")},
            parent_run_id,
        )

    def on_llm_end(self, response: Any, *, run_id: Any, **_: Any) -> None:
        """模型调用结束时记用量审计。"""
        usage: dict[str, int] | None = None
        try:
            raw_usage = response.generations[0][0].message.usage_metadata
            if isinstance(raw_usage, dict):
                numeric = {
                    key: value
                    for key in ("input_tokens", "output_tokens", "total_tokens")
                    if isinstance(value := raw_usage.get(key), int) and not isinstance(value, bool)
                }
                # 提供商可能复用相同前缀的 prompt 缓存；记录命中量才能还原真实成本。
                details = raw_usage.get("input_token_details")
                if isinstance(details, dict):
                    cache_read = details.get("cache_read")
                    if isinstance(cache_read, int) and not isinstance(cache_read, bool):
                        numeric["cache_read_tokens"] = cache_read
                usage = numeric or None
        except (AttributeError, IndexError, TypeError):
            pass
        self._finish("model", run_id, {"usage": usage})

    def on_llm_error(self, error: BaseException, *, run_id: Any, **_: Any) -> None:
        """模型调用出错时记一条审计。"""
        self._failed("model", run_id, error)

    def on_tool_start(
        self,
        serialized: dict[str, Any],
        input_str: str,
        *,
        run_id: Any,
        parent_run_id: Any = None,
        **_: Any,
    ) -> None:
        """工具调用开始时记一条审计。"""
        if not self.record_tools:
            return
        self._start(
            "tool",
            run_id,
            {"name": serialized.get("name"), "input_characters": len(input_str)},
            parent_run_id,
        )

    def on_tool_end(self, output: Any, *, run_id: Any, **_: Any) -> None:
        """工具调用结束时记一条审计。"""
        if not self.record_tools:
            return
        self._finish("tool", run_id, {"output_characters": len(str(output))})

    def on_tool_error(self, error: BaseException, *, run_id: Any, **_: Any) -> None:
        """工具调用出错时记一条审计。"""
        if not self.record_tools:
            return
        self._failed("tool", run_id, error)

    def _failed(self, kind: str, run_id: Any, error: BaseException) -> None:
        # 提供商异常可能回显正文或凭据；仅提取有限的类型链和数值 HTTP 状态。
        identifier = str(run_id)
        started = self._started.pop(identifier, None)
        details: dict[str, Any] = {"error_type": type(error).__name__}
        chain: list[str] = []
        seen: set[int] = set()
        current: BaseException | None = error
        while current is not None and len(chain) < 5 and id(current) not in seen:
            seen.add(id(current))
            chain.append(type(current).__name__)
            try:
                status = getattr(current, "status_code", None)
            except Exception:
                status = None
            if type(status) is int and 100 <= status <= 599:
                details.setdefault("status_code", status)
            cause = current.__cause__
            current = cause if cause is not None else current.__context__
        details["error_chain"] = chain
        if started is not None:
            details["duration_ms"] = round((perf_counter() - started) * 1000)
        row = self.audit.append_sync(
            kind + ".failed",
            thread_id=self.thread_id,
            task_id=self.task_id,
            run_id=identifier,
            details=details,
        )
        self._emit_model(row)


__all__ = ["AuditLog", "LangChainAuditCallback"]
