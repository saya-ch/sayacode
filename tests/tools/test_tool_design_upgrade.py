"""工具设计升级的回归与契约测试。"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from langchain.tools import ToolRuntime
from langchain_core.messages import HumanMessage
from langchain_core.tools import tool as lc_tool

from sayacode.agent.events import _output_failed
from sayacode.agent.graph import _is_retryable_tool_error
from sayacode.approvals import Policy
from sayacode.extensions.mcp import MCPOutputMiddleware, namespace_mcp_tools
from sayacode.prompts import build_system_prompt
from sayacode.tools import (
    RETRYABLE_QUERY_TOOLS,
    build_tools,
    delete_file,
    execute_command_tool,
    git,
    list_symbols,
    multi_edit,
    poll_background_command,
    read_file,
    search_replace,
    start_background_command,
    stop_background_command,
    tool_catalog,
    tool_safety,
    web_fetch,
    write_file,
)
from sayacode.tools import files as files_mod
from sayacode.tools import web as web_mod
from sayacode.tools.analysis import _python_ast_symbols, analyze_project
from sayacode.tools.search import (
    MAX_SEARCH_OUTPUT_CHARS,
    WorkspaceFileSearchMiddleware,
    _bounded_output,
)
from sayacode.tools.shell import _decode_bytes, _preview_file, runtime_shell_info
from tests.support import contract_app


def _ctx(
    root: Path,
    trust_level: str = "ask",
    policy: Policy | None = None,
    session_id: str = "s-test",
    output_limit_bytes: int = 64 * 1024,
) -> Any:
    return SimpleNamespace(
        workspace=root,
        output_dir=root / ".outputs",
        trust_level=trust_level,
        policy=policy or Policy(trust_level=trust_level),
        session_id=session_id,
        output_limit_bytes=output_limit_bytes,
    )


def _rt(
    root: Path,
    trust_level: str = "ask",
    session_id: str = "s-test",
    output_limit_bytes: int = 64 * 1024,
) -> ToolRuntime:
    return ToolRuntime(
        state={},
        context=_ctx(
            root,
            trust_level=trust_level,
            session_id=session_id,
            output_limit_bytes=output_limit_bytes,
        ),
        config={},
        stream_writer=lambda _: None,
        tool_call_id="tool-upgrade-test",
        store=None,
    )


def test_tool_catalog_exposes_safety_metadata() -> None:
    entries = {item["name"]: item for item in tool_catalog(build_tools())}
    assert entries["read_file"]["effect"] == "read_only"
    assert entries["read_file"]["read_only"] is True
    assert entries["read_file"]["destructive"] is False
    assert entries["delete_file"]["effect"] == "destructive"
    assert entries["delete_file"]["destructive"] is True
    assert entries["write_file"]["workspace_scoped_auto"] is True
    assert entries["execute_command_tool"]["effect"] == "exec"
    assert entries["web_fetch"]["effect"] == "network"
    assert entries["web_fetch"]["read_only"] is True
    assert entries["multi_edit"]["effect"] == "write"
    assert "load_skill" not in RETRYABLE_QUERY_TOOLS
    assert tool_safety("unknown_external").effect == "external"


def test_workspace_auto_protects_config_and_workspace_root(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    policy = Policy(trust_level="workspace_auto")
    ctx = _ctx(workspace, "workspace_auto", policy)
    assert policy.decide("delete_file", {"path": ".", "recursive": True}, ctx).action == "deny"
    assert policy.decide("write_file", {"path": ".git/config"}, ctx).action == "ask"
    assert policy.decide("write_file", {"path": ".sayacode/hooks.json"}, ctx).action == "ask"
    assert policy.decide("write_file", {"path": ".mcp.json"}, ctx).action == "ask"
    assert (
        policy.decide(
            "multi_edit",
            {"edits": [{"path": "ok.py", "old_text": "a", "new_text": "b"}]},
            ctx,
        ).action
        == "allow"
    )
    assert (
        policy.decide(
            "multi_edit",
            {"edits": [{"path": ".sayacode/hooks.json", "old_text": "a", "new_text": "b"}]},
            ctx,
        ).action
        == "ask"
    )
    assert (
        policy.decide(
            "multi_edit",
            {"edits": [{"path": "../outside.py", "old_text": "a", "new_text": "b"}]},
            ctx,
        ).action
        == "deny"
    )
    with pytest.raises(PermissionError, match="根目录"):
        delete_file.func(path=".", recursive=True, runtime=_rt(workspace, "workspace_auto"))


def test_call_key_normalizes_default_shell_arguments(tmp_path: Path) -> None:
    policy = Policy(trust_level="ask")
    ctx = _ctx(tmp_path, "ask", policy)
    policy.grant_call("execute_command_tool", {"command": "echo ok"}, ctx)
    assert (
        policy.decide(
            "execute_command_tool",
            {"command": "echo ok", "cwd": ".", "timeout": 120, "input_text": None},
            ctx,
        ).action
        == "allow"
    )


def test_retry_filter_skips_deterministic_errors() -> None:
    assert _is_retryable_tool_error(ValueError("bad arg")) is False
    assert _is_retryable_tool_error(FileNotFoundError("missing")) is False
    assert _is_retryable_tool_error(PermissionError("denied")) is False
    assert _is_retryable_tool_error(re.error("bad regex")) is False
    assert _is_retryable_tool_error(TimeoutError("transient")) is True
    assert _is_retryable_tool_error(ConnectionError("reset")) is True


def test_file_encoding_binary_size_and_sha256_guard(tmp_path: Path, monkeypatch) -> None:
    rt = _rt(tmp_path)
    write_file.func(path="gbk.txt", content="你好世界\n第二行", runtime=rt, encoding="gbk")
    read = read_file.func(path="gbk.txt", runtime=rt, encoding="gbk")
    assert read["encoding"] == "gbk"
    assert "你好世界" in read["content"]
    assert len(read["sha256"]) == 64

    with pytest.raises(ValueError, match="encoding"):
        read_file.func(path="gbk.txt", runtime=rt, encoding="utf-8")

    with pytest.raises(ValueError, match="File changed"):
        write_file.func(
            path="gbk.txt",
            content="stale",
            runtime=rt,
            encoding="gbk",
            expected_sha256="0" * 64,
        )

    binary = tmp_path / "bin.dat"
    binary.write_bytes(b"\x00\x01\x02hello")
    with pytest.raises(ValueError, match="Binary"):
        read_file.func(path="bin.dat", runtime=rt)

    monkeypatch.setattr(files_mod, "_MAX_READ_FILE_BYTES", 8)
    with pytest.raises(ValueError, match="too large"):
        read_file.func(path="gbk.txt", runtime=rt, encoding="gbk")


def test_search_replace_crlf_and_multi_edit_atomicity(tmp_path: Path) -> None:
    rt = _rt(tmp_path)
    (tmp_path / "crlf.txt").write_bytes(b"line1\r\nline2\r\nline3\r\n")
    replaced = search_replace.func(
        path="crlf.txt", old_text="line1\nline2", new_text="ONE\nTWO", runtime=rt
    )
    assert replaced["replacements"] == 1
    assert replaced["first_line"] == 1
    assert (tmp_path / "crlf.txt").read_bytes() == b"ONE\r\nTWO\r\nline3\r\n"

    (tmp_path / "a.txt").write_text("alpha = 1\nbeta = 2\n", encoding="utf-8")
    (tmp_path / "b.txt").write_text("gamma = 3\n", encoding="utf-8")
    with pytest.raises(ValueError, match="not found"):
        multi_edit.func(
            edits=[
                {"path": "a.txt", "old_text": "alpha = 1", "new_text": "alpha = 10"},
                {"path": "b.txt", "old_text": "MISSING", "new_text": "x"},
            ],
            runtime=rt,
        )
    assert (tmp_path / "a.txt").read_text(encoding="utf-8") == "alpha = 1\nbeta = 2\n"

    batch = multi_edit.func(
        edits=[
            {"path": "a.txt", "old_text": "alpha = 1", "new_text": "alpha = 10"},
            {"path": "a.txt", "old_text": "beta = 2", "new_text": "beta = 20"},
            {"path": "b.txt", "old_text": "gamma = 3", "new_text": "gamma = 30"},
        ],
        runtime=rt,
    )
    assert batch["total_replacements"] == 3
    assert set(batch["files_modified"]) == {"a.txt", "b.txt"}
    assert "alpha = 10" in (tmp_path / "a.txt").read_text(encoding="utf-8")
    assert "gamma = 30" in (tmp_path / "b.txt").read_text(encoding="utf-8")


def test_delete_file_dry_run_previews_without_deleting(tmp_path: Path) -> None:
    folder = tmp_path / "tree"
    (folder / "sub").mkdir(parents=True)
    (folder / "sub" / "f.txt").write_text("keep", encoding="utf-8")
    preview = delete_file.func(path="tree", recursive=True, dry_run=True, runtime=_rt(tmp_path))
    assert preview["dry_run"] is True
    assert preview["is_dir"] is True
    assert preview["entry_count"] == 2
    assert (folder / "sub" / "f.txt").exists()


async def test_shell_truncation_marker_decoding_and_background_lifecycle(tmp_path: Path) -> None:
    os_name, shell_desc = runtime_shell_info()
    assert os_name and shell_desc
    assert f"Environment: {os_name} | Shell: {shell_desc}" in build_system_prompt(str(tmp_path))

    sample = tmp_path / "big.stdout.txt"
    sample.write_text("HEAD_" + ("x" * 200) + "_TAIL", encoding="utf-8")
    preview, truncated = _preview_file(sample, sample.stat().st_size, 80)
    assert truncated is True
    assert "HEAD_" in preview and "_TAIL" in preview
    assert "read_output_file" in preview
    assert _decode_bytes("你好".encode("utf-8")) == "你好"

    rt = _rt(tmp_path, session_id="bg-owner")
    cmd = "Write-Output 'line1'; Start-Sleep -Milliseconds 150; Write-Output 'done'"
    if os.name != "nt":
        cmd = "echo line1; sleep 0.15; echo done"
    res = await execute_command_tool.coroutine(command=cmd, runtime=rt)
    assert res["stdout_truncated"] is False and res["stderr_truncated"] is False

    bg_cmd = "Start-Sleep -Seconds 30" if os.name == "nt" else "sleep 30"
    started = await start_background_command.coroutine(command=bg_cmd, runtime=rt)
    job_id = started["job_id"]
    try:
        with pytest.raises(KeyError):
            await poll_background_command.coroutine(
                job_id=job_id, runtime=_rt(tmp_path, session_id="other-session")
            )
        polled = await poll_background_command.coroutine(
            job_id=job_id, runtime=rt, wait_seconds=0.0
        )
        assert polled["running"] is True
    finally:
        stopped = await stop_background_command.coroutine(job_id=job_id, runtime=rt)
        assert stopped["running"] is False and stopped["status"] == "stopped"


def test_search_filenames_exclude_context_head_limit_and_spill(tmp_path: Path) -> None:
    (tmp_path / "foo..bar.ts").write_text("NEEDLE\n", encoding="utf-8")
    (tmp_path / "[...slug].tsx").write_text("a\nb\nNEEDLE\nc\nd\n", encoding="utf-8")
    (tmp_path / "ignore.log").write_text("NEEDLE\n", encoding="utf-8")
    search = WorkspaceFileSearchMiddleware(root_path=str(tmp_path), use_ripgrep=False)

    found = search.glob_search.invoke({"pattern": "**/*", "exclude": "*.log"})
    assert "foo..bar.ts" in found
    assert "[...slug].tsx" in found
    assert "ignore.log" not in found

    with pytest.raises(ValueError, match="Path traversal"):
        search._validate_and_resolve_path("../outside")

    ctx_out = search.grep_search.invoke(
        {
            "pattern": "NEEDLE",
            "output_mode": "content",
            "exclude": "*.log",
            "context_lines": 1,
        }
    )
    assert "-2-b" in ctx_out and ":3:NEEDLE" in ctx_out and "-4-c" in ctx_out
    assert "ignore.log" not in ctx_out

    limited = search.glob_search.invoke({"pattern": "**/*", "head_limit": 1})
    assert "more lines omitted by head_limit=1" in limited

    big = "中" * (MAX_SEARCH_OUTPUT_CHARS + 200)
    spilled = _bounded_output(big, _rt(tmp_path, output_limit_bytes=8192), "grep_search")
    assert isinstance(spilled, str)
    assert len(spilled.encode("utf-8")) <= 8192
    assert "输出已截断" in spilled and "read_output_file" in spilled
    assert list((tmp_path / ".outputs").glob("grep_search-*.txt"))


def _run_git(root: Path, *args: str) -> str:
    result = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    return result.stdout


async def test_git_log_ref_staged_blame_stash_worktree_reflog(tmp_path: Path) -> None:
    _run_git(tmp_path, "init")
    _run_git(tmp_path, "config", "user.name", "Test")
    _run_git(tmp_path, "config", "user.email", "test@example.invalid")
    f = tmp_path / "a.txt"
    f.write_text("one\n", encoding="utf-8")
    _run_git(tmp_path, "add", "a.txt")
    _run_git(tmp_path, "commit", "-m", "first")
    first = _run_git(tmp_path, "rev-parse", "HEAD").strip()
    f.write_text("one\ntwo\n", encoding="utf-8")
    _run_git(tmp_path, "add", "a.txt")
    _run_git(tmp_path, "commit", "-m", "second")
    f.write_text("one\ntwo\nthree\n", encoding="utf-8")
    _run_git(tmp_path, "add", "a.txt")

    rt = _rt(tmp_path)
    log = await git.coroutine(action="log", ref=first, runtime=rt)
    assert "first" in log["stdout"] and "second" not in log["stdout"]
    with pytest.raises(ValueError, match="ref is not supported"):
        await git.coroutine(action="status", ref="HEAD", runtime=rt)
    staged = await git.coroutine(action="diff", staged=True, stat=True, runtime=rt)
    assert staged["exit_code"] == 0 and "a.txt" in staged["stdout"]
    blame = await git.coroutine(action="blame", paths=["a.txt"], runtime=rt)
    assert blame["exit_code"] == 0 and "one" in blame["stdout"]
    assert (await git.coroutine(action="stash_list", runtime=rt))["exit_code"] == 0
    assert (await git.coroutine(action="worktree_list", runtime=rt))["exit_code"] == 0
    assert (await git.coroutine(action="reflog", runtime=rt))["exit_code"] == 0


def test_analysis_top_level_and_multilang_symbols(tmp_path: Path) -> None:
    (tmp_path / "src").mkdir()
    (tmp_path / "pyproject.toml").write_text("a" * 5_000, encoding="utf-8")
    (tmp_path / "src" / "app.py").write_text(
        "class Service:\n    def run(self):\n        pass\n", encoding="utf-8"
    )
    (tmp_path / "src" / "lib.rs").write_text(
        "pub struct Engine {}\nimpl Engine {\n    pub fn start(&self) {}\n}\n", encoding="utf-8"
    )
    rt = _rt(tmp_path)
    project = analyze_project.func(runtime=rt)
    assert project["file_count"] == 3
    assert len(project["manifests"]["pyproject.toml"]) == 4_000

    syms = list_symbols.func(runtime=rt, include="*.rs")
    names = {item["name"] for item in syms["symbols"]}
    assert {"Engine", "start"} <= names
    start = next(item for item in syms["symbols"] if item["name"] == "start")
    assert start["parent"] == "Engine"
    assert "fn start" in start["signature"]
    assert syms["truncated"] is False

    capped = list_symbols.func(runtime=rt, limit=1)
    assert capped["truncated"] is True and len(capped["symbols"]) == 1

    py_ast = _python_ast_symbols(b"def first():\n    pass\nclass Box:\n    def method(self):\n        pass\n")
    assert [item["line"] for item in py_ast] == sorted(item["line"] for item in py_ast)


async def test_web_fetch_blocks_private_addresses_and_extracts_html(
    tmp_path: Path, monkeypatch
) -> None:
    rt = _rt(tmp_path)
    for bad_url in ("http://127.0.0.1/admin", "http://169.254.169.254/latest", "http://10.0.0.1/"):
        with pytest.raises(PermissionError, match="non-public"):
            await web_fetch.coroutine(url=bad_url, runtime=rt)

    class _FakeStream:
        def get_extra_info(self, name: str):
            return ("93.184.216.34", 443) if name == "server_addr" else None

    class _FakeResponse:
        is_redirect = False
        headers = {"content-type": "text/html; charset=utf-8"}
        status_code = 200
        encoding = "utf-8"
        extensions = {"network_stream": _FakeStream()}

        def raise_for_status(self) -> None:
            return None

        async def aiter_bytes(self):
            yield b"<html><head><title>Hello</title><script>bad()</script></head><body><p>Body text</p></body></html>"

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

    class _FakeClient:
        def __init__(self, **kwargs):
            pass

        def stream(self, method: str, url: str):
            return _FakeResponse()

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

    async def _allow_public(_url: str) -> None:
        return None

    import httpx

    monkeypatch.setattr(web_mod, "_assert_public_url", _allow_public)
    monkeypatch.setattr(httpx, "AsyncClient", _FakeClient)
    fetched = await web_fetch.coroutine(url="https://example.com/doc", runtime=rt)
    assert fetched["title"] == "Hello"
    assert "Body text" in fetched["content"]
    assert "bad()" not in fetched["content"]


async def test_subagent_list_cancel_and_bounded_delivery(tmp_path: Path) -> None:
    app = await contract_app(tmp_path)
    try:
        tools = {item.name: item for item in app._team_tools()}
        delegate = tools["delegate_to_subagent"]
        list_tool = tools["list_tasks"]
        cancel_tool = tools["task_cancel"]
        status_tool = tools["task_status"]
        delivery_tool = tools["task_delivery"]
        rt = ToolRuntime(
            state={"messages": [HumanMessage(content="goal")]},
            context=app._context(app.session_id, "ask"),
            config={},
            stream_writer=lambda _: None,
            tool_call_id="team-upgrade",
            store=app.runtime.store,
            tools=list(tools.values()),
        )
        created = await delegate.coroutine(task="inspect", role="planner", runtime=rt)
        listing = await list_tool.coroutine(runtime=rt)
        assert listing["total"] == 1
        assert listing["tasks"][0]["task_id"] == created["task_id"]

        cancelled = await cancel_tool.coroutine(
            task_id=created["task_id"], reason="no longer needed", runtime=rt
        )
        assert cancelled["task_id"] == created["task_id"]
        assert cancelled["auto_wake_suspended"] is True

        await app.tasks.wait(created["task_id"])
        rec = await app.tasks.get(created["task_id"])
        rec.result = "R" * 100_000
        await app.tasks.update(rec)
        status = await status_tool.coroutine(task_id=created["task_id"], runtime=rt)
        assert isinstance(status["result"], dict) and "output_file" in status["result"]

        original_delivery = app.tasks.delivery

        async def _huge_delivery(_task_id: str) -> dict[str, Any]:
            return {"task_id": _task_id, "patch": "+" * 100_000, "patch_sha256": "abc"}

        app.tasks.delivery = _huge_delivery  # type: ignore[method-assign]
        try:
            delivered = await delivery_tool.coroutine(task_id=created["task_id"], runtime=rt)
            assert isinstance(delivered["patch"], dict) and "output_file" in delivered["patch"]
        finally:
            app.tasks.delivery = original_delivery  # type: ignore[method-assign]
    finally:
        await app.aclose()


def test_mcp_collision_disambiguation_and_events_failure_signal() -> None:
    @lc_tool
    def search(q: str) -> str:
        """Search."""
        return q

    t1 = search.model_copy(update={"metadata": {"mcp_server": "srv_a"}})
    t2 = search.model_copy(update={"metadata": {"mcp_server": "srv_b"}})
    namespaced = namespace_mcp_tools([t1, t2])
    assert len({item.name for item in namespaced}) == 2
    assert namespaced[0].name == "mcp__search"
    assert namespaced[1].name.startswith("mcp__")
    assert all(len(item.name) <= 64 for item in namespaced)

    assert _output_failed({"ok": False, "error": "nope"}) is True
    assert _output_failed({"accepted": False, "reason": "secret"}) is True
    assert _output_failed('{"ok": false, "error": "nope"}') is True
    assert _output_failed('{"accepted": false, "reason": "bad"}') is True
    assert _output_failed({"ok": True}) is False
    assert _output_failed({"accepted": True}) is False
    assert MCPOutputMiddleware(Path("."), limit=10).limit == 10
    assert sys.version_info >= (3, 11)


def test_skill_registry_reads_global_dot_agent_and_agents_skills(
    tmp_path: Path, monkeypatch
) -> None:
    from sayacode.extensions.skills import SkillRegistry
    from sayacode.paths import AppPaths

    def _write_skill(root: Path, name: str, body: str, desc: str = "desc") -> None:
        skill_dir = root / name
        skill_dir.mkdir(parents=True, exist_ok=True)
        (skill_dir / "SKILL.md").write_text(
            f"---\nname: {name}\ndescription: {desc}\n---\n\n{body}\n", encoding="utf-8"
        )

    fake_home = tmp_path / "home"
    sayacode_home = fake_home / ".sayacode"
    global_agent = fake_home / ".agent" / "skills"
    global_agents = fake_home / ".agents" / "skills"
    user_skills = sayacode_home / "skills"
    workspace = tmp_path / "workspace"
    ws_agent = workspace / ".agent" / "skills"
    ws_agents = workspace / ".agents" / "skills"

    monkeypatch.delenv("SAYACODE_GLOBAL_SKILL_DIRS", raising=False)
    paths = AppPaths.resolve(sayacode_home)
    assert paths.global_skill_roots == (global_agent.resolve(), global_agents.resolve())
    assert AppPaths.resolve(tmp_path / "isolated-state").global_skill_roots == ()

    _write_skill(global_agent, "only-agent", "from global .agent")
    _write_skill(global_agents, "only-agents", "from global .agents")
    _write_skill(global_agent, "shared", "level-1")
    _write_skill(global_agents, "shared", "level-2")
    _write_skill(user_skills, "shared", "level-3")
    _write_skill(ws_agent, "shared", "level-4")
    _write_skill(ws_agents, "shared", "level-5")

    registry = SkillRegistry(user_skills, workspace, extra_user_roots=paths.global_skill_roots)
    found = {item.name: item for item in registry.list()}
    assert found["only-agent"].source == "user"
    assert found["only-agents"].source == "user"
    assert found["shared"].source == "project"
    assert registry.activate("shared").content == "level-5"
    assert registry.activate("only-agent").content == "from global .agent"
    assert registry.activate("only-agents").content == "from global .agents"


async def test_review_fixes_sha256_ipv6_content_type_stopped_git_and_tool_view(
    tmp_path: Path, monkeypatch
) -> None:
    from sayacode.tools.shell import close_background_commands
    from sayacode.tools.web import _is_public_ip
    from sayacode.web.session_operations import ToolView

    # 1. ToolView 保留安全元数据
    view = ToolView.model_validate(
        {
            "name": "delete_file",
            "description": "del",
            "effect": "destructive",
            "read_only": False,
            "destructive": True,
            "workspace_scoped_auto": True,
        }
    )
    assert view.effect == "destructive" and view.destructive is True

    # 2. write_file 传 expected_sha256 时目标不存在应拒绝；multi_edit 后续项也要校验 initial_sha
    rt = _rt(tmp_path)
    with pytest.raises(ValueError, match="does not exist"):
        write_file.func(
            path="missing.txt", content="x", runtime=rt, expected_sha256="a" * 64
        )
    (tmp_path / "m.txt").write_text("alpha\nbeta\n", encoding="utf-8")
    with pytest.raises(ValueError, match="File changed"):
        multi_edit.func(
            edits=[
                {"path": "m.txt", "old_text": "alpha", "new_text": "ALPHA"},
                {
                    "path": "m.txt",
                    "old_text": "beta",
                    "new_text": "BETA",
                    "expected_sha256": "0" * 64,
                },
            ],
            runtime=rt,
        )
    assert (tmp_path / "m.txt").read_text(encoding="utf-8") == "alpha\nbeta\n"

    # 3. IPv4 映射 IPv6 私有地址被拒绝；非文本 content-type 被拒绝
    assert _is_public_ip("::ffff:127.0.0.1") is False
    assert _is_public_ip("::ffff:10.0.0.1") is False
    assert _is_public_ip("::ffff:8.8.8.8") is True

    class _BinaryStream:
        def get_extra_info(self, name: str):
            return ("93.184.216.34", 443) if name == "server_addr" else None

    class _BinaryResponse:
        is_redirect = False
        headers = {"content-type": "application/octet-stream"}
        status_code = 200
        encoding = None
        extensions = {"network_stream": _BinaryStream()}

        def raise_for_status(self) -> None:
            return None

        async def aiter_bytes(self):
            yield b"\x89PNG"

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

    class _BinaryClient:
        def __init__(self, **kwargs):
            pass

        def stream(self, method: str, url: str):
            return _BinaryResponse()

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

    async def _allow(_url: str) -> None:
        return None

    import httpx

    monkeypatch.setattr(web_mod, "_assert_public_url", _allow)
    monkeypatch.setattr(httpx, "AsyncClient", _BinaryClient)
    with pytest.raises(ValueError, match="non-text content-type"):
        await web_fetch.coroutine(url="https://example.com/file.bin", runtime=rt)

    # 4. 主动停止的后台命令不视为失败；按 workspace 清理后台命令
    assert _output_failed({"status": "stopped", "exit_code": 1}) is False
    assert _output_failed({"status": "exited", "exit_code": 1}) is True
    bg_cmd = "Start-Sleep -Seconds 30" if os.name == "nt" else "sleep 30"
    started = await start_background_command.coroutine(command=bg_cmd, runtime=rt)
    await close_background_commands(workspace=tmp_path)
    with pytest.raises(KeyError):
        await poll_background_command.coroutine(job_id=started["job_id"], runtime=rt)

    # 5. _bounded_output 截断提示报告实际显示字符数
    big = "中" * (MAX_SEARCH_OUTPUT_CHARS + 200)
    spilled = _bounded_output(big, _rt(tmp_path, output_limit_bytes=4096), "grep_search")
    assert f"只显示前 {MAX_SEARCH_OUTPUT_CHARS:,} 字符" not in spilled
    assert "只显示前 " in spilled

    # 6. git 在非根 cwd 下解析相对 paths
    sub = tmp_path / "repo"
    sub.mkdir()
    _run_git(sub, "init")
    _run_git(sub, "config", "user.name", "Test")
    _run_git(sub, "config", "user.email", "test@example.invalid")
    (sub / "note.txt").write_text("hello\n", encoding="utf-8")
    _run_git(sub, "add", "note.txt")
    _run_git(sub, "commit", "-m", "init")
    blame = await git.coroutine(action="blame", cwd="repo", paths=["note.txt"], runtime=rt)
    assert blame["exit_code"] == 0 and "hello" in blame["stdout"]




async def test_web_fetch_rejects_private_peer_and_disables_environment_proxy(
    tmp_path: Path, monkeypatch
) -> None:
    rt = _rt(tmp_path)

    class _PrivateStream:
        def get_extra_info(self, name: str):
            return ("127.0.0.1", 80) if name == "server_addr" else None

    class _Response:
        is_redirect = False
        headers = {"content-type": "text/html"}
        status_code = 200
        encoding = "utf-8"
        extensions = {"network_stream": _PrivateStream()}

        def raise_for_status(self) -> None:
            return None

        async def aiter_bytes(self):
            yield b"<html></html>"

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

    captured: dict[str, Any] = {}

    class _Client:
        def __init__(self, **kwargs):
            captured.update(kwargs)

        def stream(self, method: str, url: str):
            return _Response()

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

    async def _allow(_url: str) -> None:
        return None

    import httpx

    monkeypatch.setattr(web_mod, "_assert_public_url", _allow)
    monkeypatch.setattr(httpx, "AsyncClient", _Client)
    with pytest.raises(PermissionError, match="non-public peer"):
        await web_fetch.coroutine(url="https://example.com/doc", runtime=rt)
    assert captured.get("trust_env") is False



def _local_http_server():
    import threading
    from contextlib import contextmanager
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    @contextmanager
    def serve():
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                body = b"<html><head><title>Local</title></head><body><p>real peer ok</p></body></html>"
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format: str, *args: Any) -> None:
                return

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.daemon_threads = True
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/"
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)

    return serve()


async def test_web_fetch_reads_real_httpcore_server_addr_peer(tmp_path: Path, monkeypatch) -> None:
    rt = _rt(tmp_path)
    seen: list[str] = []

    async def _allow(_url: str) -> None:
        return None

    def _allow_loopback(address: str) -> bool:
        seen.append(address)
        return True

    monkeypatch.setattr(web_mod, "_assert_public_url", _allow)
    monkeypatch.setattr(web_mod, "_is_public_ip", _allow_loopback)
    with _local_http_server() as url:
        fetched = await web_fetch.coroutine(url=url, runtime=rt)
    assert fetched["title"] == "Local"
    assert "real peer ok" in fetched["content"]
    assert "127.0.0.1" in seen


async def test_web_fetch_rejects_real_private_peer(tmp_path: Path, monkeypatch) -> None:
    rt = _rt(tmp_path)

    async def _allow(_url: str) -> None:
        return None

    monkeypatch.setattr(web_mod, "_assert_public_url", _allow)
    with _local_http_server() as url:
        with pytest.raises(PermissionError, match="non-public peer"):
            await web_fetch.coroutine(url=url, runtime=rt)
