"""Shell 执行工具，支持超时控制、进程树清理与后台长任务管理。"""

from __future__ import annotations

import asyncio
import locale
import os
import platform
import shutil
import subprocess
import sys
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import IO, Any

from langchain.tools import ToolRuntime, tool

from ..paths import context_value
from ..process import (
    attach_process_tree,
    close_process_tree,
    process_creation_options,
    stop_process_tree,
)
from .files import _output_dir, _path

_MAX_BACKGROUND_JOBS_PER_SESSION = 8
_MAX_RETAINED_FINISHED_JOBS_PER_SESSION = 64


def runtime_shell_info() -> tuple[str, str]:
    """返回当前宿主机平台的 (系统名, Shell 说明)。"""
    if sys.platform == "win32":
        if shutil.which("pwsh"):
            return "Windows", "pwsh (PowerShell 7+)"
        if shutil.which("powershell"):
            return "Windows", "powershell (Windows PowerShell 5.1; use ';' instead of '&&')"
        return "Windows", "PowerShell (not found)"
    os_name = "macOS" if sys.platform == "darwin" else platform.system() or "Unix"
    return os_name, "/bin/sh (POSIX sh)"


def _shell_args(command: str) -> list[str]:
    if sys.platform == "win32":
        shell = shutil.which("pwsh") or shutil.which("powershell")
        if shell is None:
            raise RuntimeError("PowerShell is not installed")
        return [shell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command]
    return ["/bin/sh", "-c", command]


def _decode_bytes(raw: bytes) -> str:
    """优先按 UTF-8 解码，失败时回退到宿主首选编码（如 Windows GBK）。"""
    if not raw:
        return ""
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        preferred = locale.getpreferredencoding(False) or "utf-8"
        if preferred.lower().replace("-", "").replace("_", "") == "utf8":
            return raw.decode("utf-8", errors="replace")
        return raw.decode(preferred, errors="replace")


def _preview_file(path: Path, size: int, preview_limit: int) -> tuple[str, bool]:
    """小文件直接全量读取；超限时返回头尾预览与截断提示。"""
    if size <= preview_limit:
        return _decode_bytes(path.read_bytes()), False
    half = max(1, preview_limit // 2)
    tail_size = max(1, preview_limit - half)
    with path.open("rb") as handle:
        head = handle.read(half)
        handle.seek(max(0, size - tail_size))
        tail = handle.read(tail_size)
    marker = (
        f"\n... [truncated {size} bytes; use read_output_file(path=\"{path.name}\", "
        'mode="tail"|"grep") for full output] ...\n'
    )
    return f"{_decode_bytes(head)}{marker}{_decode_bytes(tail)}", True


def _tail_file(path: Path, tail_bytes: int) -> tuple[str, int, bool]:
    size = path.stat().st_size if path.exists() else 0
    if size == 0:
        return "", 0, False
    truncated = size > tail_bytes
    with path.open("rb") as handle:
        if truncated:
            handle.seek(size - tail_bytes)
        raw = handle.read(tail_bytes)
    return _decode_bytes(raw), size, truncated


def _subprocess_env() -> dict[str, str]:
    return {
        **os.environ,
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_PAGER": "cat",
        "PAGER": "cat",
        "PYTHONIOENCODING": "utf-8",
    }


async def _run_process(
    args: list[str], runtime: ToolRuntime, cwd: str, timeout: float, input_text: str | None = None
) -> dict[str, Any]:
    if not 0 < timeout <= 3600:
        raise ValueError("timeout must be between 0 and 3600 seconds")
    directory = _path(runtime, cwd)
    output_dir = _output_dir(runtime)
    identifier = uuid.uuid4().hex
    stdout_path, stderr_path = (
        output_dir / f"{identifier}.stdout.txt",
        output_dir / f"{identifier}.stderr.txt",
    )
    environment = _subprocess_env()
    timed_out = False
    with stdout_path.open("wb") as stdout, stderr_path.open("wb") as stderr:
        process = await asyncio.create_subprocess_exec(
            *args,
            cwd=directory,
            env=environment,
            stdout=stdout,
            stderr=stderr,
            stdin=subprocess.PIPE if input_text is not None else subprocess.DEVNULL,
            **process_creation_options(),
        )
        job = None
        try:
            job = attach_process_tree(process)
            await asyncio.wait_for(
                process.communicate(input_text.encode("utf-8") if input_text is not None else None),
                timeout,
            )
        except TimeoutError:
            timed_out = True
            await stop_process_tree(process, job)
        except asyncio.CancelledError:
            await asyncio.shield(stop_process_tree(process, job))
            raise
        except BaseException:
            await stop_process_tree(process, job)
            raise
        finally:
            if sys.platform == "win32":
                close_process_tree(job)
            else:
                await stop_process_tree(process)
    result: dict[str, Any] = {"exit_code": process.returncode, "timed_out": timed_out}
    preview_limit = int(context_value(runtime.context, "output_limit_bytes", 64 * 1024))
    if preview_limit <= 0:
        preview_limit = 64 * 1024
    for name, path in (("stdout", stdout_path), ("stderr", stderr_path)):
        size = path.stat().st_size
        text, truncated = _preview_file(path, size, preview_limit)
        result[name] = text
        result[f"{name}_file"] = path.name
        result[f"{name}_bytes"] = size
        result[f"{name}_truncated"] = truncated
    return result


@dataclass
class _BackgroundJob:
    job_id: str
    session_id: str
    task_id: str
    workspace: str
    command: str
    cwd: str
    started_at: str
    process: asyncio.subprocess.Process
    job_handle: Any
    stdout_path: Path
    stderr_path: Path
    stdout_fh: IO[bytes]
    stderr_fh: IO[bytes]
    watcher_task: asyncio.Task[None] | None = field(default=None)
    exit_code: int | None = None
    stopped: bool = False
    _handles_closed: bool = False

    def close_handles(self) -> None:
        if self._handles_closed:
            return
        self._handles_closed = True
        for handle in (self.stdout_fh, self.stderr_fh):
            try:
                handle.close()
            except OSError:
                pass
        close_process_tree(self.job_handle)
        self.job_handle = None

    @property
    def running(self) -> bool:
        return self.process.returncode is None and not self.stopped


class BackgroundCommandManager:
    """进程内后台 Shell 任务注册表，按会话隔离管理。"""

    def __init__(self) -> None:
        self._jobs: dict[str, _BackgroundJob] = {}

    def _active_count(self, session_id: str) -> int:
        return sum(1 for item in self._jobs.values() if item.session_id == session_id and item.running)

    def _require_job(self, job_id: str, session_id: str) -> _BackgroundJob:
        item = self._jobs.get(job_id)
        if item is None or item.session_id != session_id:
            raise KeyError(f"Unknown background command job: {job_id}")
        return item

    def _prune_finished(self, session_id: str) -> None:
        finished = [
            item
            for item in self._jobs.values()
            if item.session_id == session_id and not item.running
        ]
        overflow = len(finished) - _MAX_RETAINED_FINISHED_JOBS_PER_SESSION
        if overflow <= 0:
            return
        finished.sort(key=lambda item: item.started_at)
        for old in finished[:overflow]:
            old.close_handles()
            self._jobs.pop(old.job_id, None)

    async def start(self, command: str, runtime: ToolRuntime[Any], cwd: str = ".") -> dict[str, Any]:
        session_id = str(context_value(runtime.context, "session_id", ""))
        task_id = str(context_value(runtime.context, "task_id", "") or "")
        if not session_id:
            raise ValueError("session_id is required to start a background command")
        if self._active_count(session_id) >= _MAX_BACKGROUND_JOBS_PER_SESSION:
            raise RuntimeError(
                f"Maximum active background jobs ({_MAX_BACKGROUND_JOBS_PER_SESSION}) reached"
            )
        workspace = str(_path(runtime, "."))
        directory = _path(runtime, cwd)
        output_dir = _output_dir(runtime)
        job_id = f"bg-{uuid.uuid4().hex[:12]}"
        stdout_path = output_dir / f"{job_id}.stdout.txt"
        stderr_path = output_dir / f"{job_id}.stderr.txt"
        args = _shell_args(command)
        stdout_fh = stdout_path.open("wb")
        stderr_fh = stderr_path.open("wb")
        try:
            process = await asyncio.create_subprocess_exec(
                *args,
                cwd=directory,
                env=_subprocess_env(),
                stdout=stdout_fh,
                stderr=stderr_fh,
                stdin=subprocess.DEVNULL,
                **process_creation_options(),
            )
            handle = attach_process_tree(process)
        except BaseException:
            stdout_fh.close()
            stderr_fh.close()
            raise
        record = _BackgroundJob(
            job_id=job_id,
            session_id=session_id,
            task_id=task_id,
            workspace=workspace,
            command=command,
            cwd=str(directory),
            started_at=datetime.now(UTC).isoformat(),
            process=process,
            job_handle=handle,
            stdout_path=stdout_path,
            stderr_path=stderr_path,
            stdout_fh=stdout_fh,
            stderr_fh=stderr_fh,
        )

        async def _watch() -> None:
            try:
                code = await record.process.wait()
                record.exit_code = code
            finally:
                record.close_handles()

        record.watcher_task = asyncio.create_task(_watch(), name=f"sayacode-{job_id}")
        self._jobs[job_id] = record
        self._prune_finished(session_id)
        return {
            "job_id": job_id,
            "pid": process.pid,
            "status": "running",
            "cwd": str(directory),
            "stdout_file": stdout_path.name,
            "stderr_file": stderr_path.name,
            "started_at": record.started_at,
        }

    async def poll(
        self,
        job_id: str,
        runtime: ToolRuntime[Any],
        wait_seconds: float = 0.0,
        tail_bytes: int = 8192,
    ) -> dict[str, Any]:
        if not 0 <= wait_seconds <= 30:
            raise ValueError("wait_seconds must be between 0 and 30")
        if not 1 <= tail_bytes <= 65536:
            raise ValueError("tail_bytes must be between 1 and 65536")
        session_id = str(context_value(runtime.context, "session_id", ""))
        record = self._require_job(job_id, session_id)
        if wait_seconds > 0 and record.watcher_task is not None and not record.watcher_task.done():
            await asyncio.wait({record.watcher_task}, timeout=wait_seconds)
        if record.process.returncode is not None:
            record.exit_code = record.process.returncode
        stdout, stdout_bytes, stdout_truncated = _tail_file(record.stdout_path, tail_bytes)
        stderr, stderr_bytes, stderr_truncated = _tail_file(record.stderr_path, tail_bytes)
        return {
            "job_id": job_id,
            "status": "running" if record.running else ("stopped" if record.stopped else "exited"),
            "running": record.running,
            "exit_code": record.exit_code,
            "stdout": stdout,
            "stdout_bytes": stdout_bytes,
            "stdout_truncated": stdout_truncated,
            "stdout_file": record.stdout_path.name,
            "stderr": stderr,
            "stderr_bytes": stderr_bytes,
            "stderr_truncated": stderr_truncated,
            "stderr_file": record.stderr_path.name,
        }

    async def stop(self, job_id: str, runtime: ToolRuntime[Any]) -> dict[str, Any]:
        session_id = str(context_value(runtime.context, "session_id", ""))
        record = self._require_job(job_id, session_id)
        return await self._stop_record(record)

    async def _stop_record(self, record: _BackgroundJob) -> dict[str, Any]:
        if record.process.returncode is None:
            record.stopped = True
            await stop_process_tree(record.process, record.job_handle)
        if record.watcher_task is not None and not record.watcher_task.done():
            await asyncio.gather(record.watcher_task, return_exceptions=True)
        record.close_handles()
        record.exit_code = record.process.returncode
        return {
            "job_id": record.job_id,
            "status": "stopped" if record.stopped else "exited",
            "running": False,
            "exit_code": record.exit_code,
            "stdout_file": record.stdout_path.name,
            "stderr_file": record.stderr_path.name,
        }

    async def close(
        self,
        session_id: str | None = None,
        workspace: Path | str | None = None,
        task_id: str | None = None,
    ) -> None:
        workspace_key = str(Path(workspace).expanduser().resolve()) if workspace is not None else None
        no_filter = session_id is None and workspace_key is None and task_id is None
        targets = [
            item
            for item in list(self._jobs.values())
            if no_filter
            or (session_id is not None and item.session_id == session_id)
            or (task_id is not None and item.task_id == task_id)
            or (workspace_key is not None and item.workspace == workspace_key)
        ]
        for item in targets:
            try:
                await self._stop_record(item)
            finally:
                self._jobs.pop(item.job_id, None)


_BACKGROUND_COMMANDS = BackgroundCommandManager()


async def close_background_commands(
    session_id: str | None = None,
    workspace: Path | str | None = None,
    task_id: str | None = None,
) -> None:
    """停止并清理指定会话、任务、工作区或全部的后台命令进程。"""
    await _BACKGROUND_COMMANDS.close(
        session_id=session_id, workspace=workspace, task_id=task_id
    )


@tool
async def execute_command_tool(
    command: str,
    runtime: ToolRuntime[Any],
    cwd: str = ".",
    timeout: float = 120,
    input_text: str | None = None,
) -> dict[str, Any]:
    """运行非交互 Shell 命令（Windows 为 PowerShell，其余平台为 /bin/sh）。

    完整 stdout/stderr 会写入输出目录文件；输出超限时返回头尾预览及
    stdout_truncated/stderr_truncated 标记，便于用 read_output_file 查看全文。

    参数：
        command: 待执行的命令字符串。
        cwd: 工作目录（相对工作区或绝对路径，默认 '.'）。
        timeout: 超时秒数（0 < timeout <= 3600，默认 120）。
        input_text: 可选的一次性 UTF-8 标准输入文本（非交互）。

    返回：
        包含 exit_code、timed_out、stdout/stderr 及对应文件、字节数和截断标记的字典。
    """
    return await _run_process(_shell_args(command), runtime, cwd, timeout, input_text)


@tool
async def start_background_command(
    command: str,
    runtime: ToolRuntime[Any],
    cwd: str = ".",
) -> dict[str, Any]:
    """在后台启动长期运行的非交互 Shell 命令。

    配合 poll_background_command 查看状态与尾部日志，用 stop_background_command 终止进程树。

    参数：
        command: 待执行的命令字符串。
        cwd: 工作目录（相对工作区或绝对路径，默认 '.'）。

    返回：
        包含 job_id、pid、status、cwd、stdout_file、stderr_file 和 started_at 的字典。
    """
    return await _BACKGROUND_COMMANDS.start(command, runtime, cwd=cwd)


@tool
async def poll_background_command(
    job_id: str,
    runtime: ToolRuntime[Any],
    wait_seconds: float = 0.0,
    tail_bytes: int = 8192,
) -> dict[str, Any]:
    """查询当前会话启动的后台命令状态，并读取最新尾部输出。

    参数：
        job_id: 由 start_background_command 返回的任务 ID。
        wait_seconds: 可选等待退出时间（0..30 秒）。
        tail_bytes: stdout/stderr 最大尾部读取字节数（1..65536）。

    返回：
        包含 job_id、status、running、exit_code、尾部输出、字节数、截断标记和文件名的字典。
    """
    return await _BACKGROUND_COMMANDS.poll(
        job_id, runtime, wait_seconds=wait_seconds, tail_bytes=tail_bytes
    )


@tool
async def stop_background_command(
    job_id: str,
    runtime: ToolRuntime[Any],
) -> dict[str, Any]:
    """终止当前会话启动的后台命令进程树。

    参数：
        job_id: 由 start_background_command 返回的任务 ID。

    返回：
        包含 job_id、status、running（False）、exit_code 及输出文件名的字典。
    """
    return await _BACKGROUND_COMMANDS.stop(job_id, runtime)
