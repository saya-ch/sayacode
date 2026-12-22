// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { translate } from "../i18n";
import { matchesShortcut, resolveCommands, SHORTCUTS } from "../lib/commands";
import {
  clearAllDrafts,
  createDraftStore,
  DRAFT_MODE_KEY,
  draftKey,
  readDraft,
} from "../lib/drafts";
import { buildThreadMarkdownExport, redactSecrets } from "../lib/exportMarkdown";
import type { WorkspaceState } from "../state/useWorkspace";
import { Conversation } from "./Conversation";
import { Inspector } from "./Inspector";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    setTimeout(callback, 0),
  );
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  vi.spyOn(api, "models").mockResolvedValue({ profiles: [], active_profile: null });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function makeSnapshot(status = "idle", overrides: Record<string, unknown> = {}) {
  return {
    thread_id: "session",
    workspace_id: "workspace",
    title: "测试会话",
    status,
    trust_level: "ask",
    effective_model: "anthropic-model",
    effective_protocol: "anthropic_messages",
    messages: [],
    todos: [],
    tasks: [],
    active_skills: [],
    ...overrides,
  };
}

function makeState(status = "idle", overrides: Record<string, unknown> = {}): WorkspaceState {
  const snap = makeSnapshot(status);
  return {
    status: { protocol: "openai_chat_completions" },
    workspaceId: "workspace",
    sessionId: "session",
    threadId: "session",
    snapshot: snap,
    parentSnapshot: snap,
    settings: { active_profile: "openai-default" },
    workspaces: [{ id: "workspace", name: "项目" }],
    sessions: [],
    tasks: [],
    liveEvents: [],
    liveText: "",
    busy: false,
    connection: "connected",
    contextFeedback: null,
    send: vi.fn().mockResolvedValue(undefined),
    stopSession: vi.fn().mockResolvedValue(undefined),
    resumeSession: vi.fn().mockResolvedValue(undefined),
    taskAction: vi.fn().mockResolvedValue({}),
    compactCurrent: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as WorkspaceState;
}

async function renderConversation(
  current: WorkspaceState,
  extraProps: Partial<Parameters<typeof Conversation>[0]> = {},
) {
  await act(async () =>
    root.render(
      <Conversation
        state={current}
        onOpenSidebar={() => {}}
        onOpenInspector={() => {}}
        onOpenApproval={() => {}}
        onOpenProducts={() => {}}
        {...extraProps}
      />,
    ),
  );
}

async function clickAria(label: string) {
  const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.getAttribute("aria-label") === label,
  );
  expect(button, label).toBeDefined();
  await act(async () => button?.click());
}

const findBtn = (text: string) =>
  [...container.querySelectorAll("button")].find((btn) => btn.textContent?.includes(text))!;

async function pressButton(text: string) {
  const btn = findBtn(text);
  expect(btn, text).toBeTruthy();
  await act(async () => btn.click());
}

async function typeComposer(value: string) {
  const input = container.querySelector<HTMLTextAreaElement>("#agent-composer")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("acceptance rework regressions (R1-R6 & appendix A-G)", () => {
  it("A. command palette preserves both current and persisted draft text", async () => {
    const current = makeState();
    await renderConversation(current);
    await typeComposer("keep-original-draft");
    const plan = resolveCommands({}).find((item) => item.id === "plan")!;
    await renderConversation(current, {
      promptInsert: {
        text: plan.promptTemplateKey!,
        seq: 1,
        workspaceId: "workspace",
        threadId: "session",
      },
    });
    const input = container.querySelector<HTMLTextAreaElement>("#agent-composer")!;
    expect(input.value).toContain("keep-original-draft");
    expect(input.value).toContain(plan.promptTemplateKey!);
    expect(readDraft("workspace", "session")?.text).toContain("keep-original-draft");
    expect(readDraft("workspace", "session")?.text).toContain(plan.promptTemplateKey!);
  });

  it("A2. late promptInsert for another thread does not pollute active draft", async () => {
    const current = makeState();
    await renderConversation(current);
    await typeComposer("stay-clean");
    await renderConversation(current, {
      promptInsert: {
        text: "injected-template",
        seq: 2,
        workspaceId: "workspace",
        threadId: "other-thread",
      },
    });
    const input = container.querySelector<HTMLTextAreaElement>("#agent-composer")!;
    expect(input.value).toBe("stay-clean");
    expect(readDraft("workspace", "session")?.text).toBe("stay-clean");
  });

  it("B. active slash command click never sends the command as a prompt", async () => {
    const current = makeState();
    await renderConversation(current);
    await typeComposer("/compact");
    expect(container.querySelector("[role=listbox]")).toBeTruthy();
    await clickAria("发送消息");
    expect(current.send).not.toHaveBeenCalled();
  });

  it("B2. Esc dismisses slash menu so raw slash text can be sent normally", async () => {
    const current = makeState();
    await renderConversation(current);
    await typeComposer("/review");
    const area = container.querySelector<HTMLTextAreaElement>("#agent-composer")!;
    await act(async () => {
      area.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(container.querySelector("[role=listbox]")).toBeNull();
    await clickAria("发送消息");
    expect(current.send).toHaveBeenCalledTimes(1);
    expect(current.send).toHaveBeenCalledWith("/review", [], expect.any(String));
  });

  it("C. changed worktree invalidates preview and blocks final apply", async () => {
    const diff = "diff --git a/demo b/demo\n--- a/demo\n+++ b/demo\n@@ -1 +1 @@\n-old\n+new\n";
    const action = vi.fn(async () => ({ diff }));
    const task = {
      id: "T",
      thread_id: "child",
      parent_thread_id: "session",
      title: "Demo Task",
      status: "completed",
      role: "builder",
      workspace_id: "workspace",
      worktree_enabled: true,
      updated_at: "2026-12-01T11:00:00.000Z",
      delivery_state: "pending",
    };
    const draw = async (updatedAt: string) =>
      act(async () =>
        root.render(
          <Inspector
            state={makeState("idle", {
              taskAction: action,
              tasks: [{ ...task, updated_at: updatedAt }],
            })}
            onClose={() => {}}
            onOpenApproval={() => {}}
          />,
        ),
      );
    await draw(task.updated_at);
    await pressButton("变更");
    await pressButton("Demo Task");
    await pressButton("查看差异");
    await pressButton("应用全部变更");
    await draw("2026-12-01T12:00:00.000Z");
    expect(container.textContent).toContain("工作树已变化");
    const confirm = findBtn("应用全部变更");
    expect(confirm?.disabled).toBe(true);
    if (confirm) await act(async () => confirm.click());
    expect(action.mock.calls.map((row: unknown[]) => row[1])).toEqual(["diff"]);
  });

  it("D. markdown export redacts synthetic secrets across title, filename, URL fragment, and quoted fields", () => {
    const val = "synthetic_unit_value_987654321";
    const second = "synthetic_second_secret_555666";
    const result = buildThreadMarkdownExport({
      title: `api_key=${val}`,
      threadId: "t",
      messages: [
        {
          id: "msg",
          role: "human",
          text: `http://127.0.0.1:8765/#token=${val}&other=ok\nconst cfg = { "api_key": "${second}", name: "sayacode" };`,
        },
        { id: "pending-1", role: "human", text: "optimistic unconfirmed draft" },
        { id: "sum-1", role: "context_summary", text: "summarized earlier turn" },
      ],
    });
    expect(result.filename.includes(val)).toBe(false);
    expect(result.markdown.split("\n")[0]?.includes(val)).toBe(false);
    expect(result.markdown.includes(`#token=${val}`)).toBe(false);
    expect(result.markdown.includes(second)).toBe(false);
    expect(result.markdown).toContain('name: "sayacode"');
    expect(result.markdown).not.toContain("optimistic unconfirmed draft");
    expect(result.markdown).not.toContain("summarized earlier turn");
  });

  it("D2. markdown export supports English localization and opt-in context summary", () => {
    const result = buildThreadMarkdownExport({
      title: "Demo",
      threadId: "t1",
      status: "running",
      includeContextSummary: true,
      t: (key, values) => translate("en", key, values),
      messages: [
        { id: "s1", role: "context_summary", text: "Earlier context" },
        { id: "m1", role: "human", text: "Hello" },
      ],
    });
    expect(result.markdown).toContain("## Context summary");
    expect(result.markdown).toContain("Earlier context");
    expect(result.markdown).toContain("## User");
    expect(result.markdown).toContain("Exported at:");
    expect(result.warnings.some((item) => item.includes("running"))).toBe(true);
  });

  it("E. failed storage write never masks the newer in-memory draft or resurrects cleared drafts", () => {
    const helper = createDraftStore();
    const storage = {
      getItem: () => JSON.stringify({ text: "old", version: 1, updatedAt: 1 }),
      setItem() {
        throw new Error("quota");
      },
      removeItem() {
        throw new Error("readonly");
      },
    } as unknown as Storage;
    expect(helper.save("w", "t", "new", { storage }).persisted).toBe(false);
    expect(helper.read("w", "t", { storage })?.text).toBe("new");

    helper.clear("w", "t", { storage });
    expect(helper.read("w", "t", { storage })).toBeNull();
  });

  it("F. mode migration retains source when destination rejects draft", () => {
    const helper = createDraftStore();
    helper.save("w", "t", "keep");
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (this === window.localStorage && key !== DRAFT_MODE_KEY) throw new Error("quota");
      original.call(this, key, value);
    });
    const res = helper.setMode("local");
    expect(res.ok).toBe(false);
    expect(res.mode).toBe("session");
    expect(createDraftStore().read("w", "t", { mode: "session" })?.text).toBe("keep");
  });

  it("F2. mode migration retains source when preference storage rejects mode key", () => {
    const helper = createDraftStore();
    helper.save("w", "t", "keep-pref");
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === DRAFT_MODE_KEY) throw new Error("blocked");
      original.call(this, key, value);
    });
    const res = helper.setMode("local");
    expect(res.ok).toBe(false);
    expect(createDraftStore().read("w", "t", { mode: "session" })?.text).toBe("keep-pref");
  });

  it("G. slash menu Enter fills template without sending model request", async () => {
    const current = makeState();
    await renderConversation(current);
    await typeComposer("/review");
    const area = container.querySelector<HTMLTextAreaElement>("#agent-composer")!;
    await act(async () => {
      area.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(area.value).toContain("请审查");
    expect(current.send).not.toHaveBeenCalled();
  });

  it("H. shared shortcuts match Mod specs cleanly", () => {
    const palette = SHORTCUTS.find((item) => item.id === "palette")!;
    expect(matchesShortcut({ key: "P", ctrlKey: true, shiftKey: true }, palette.spec)).toBe(true);
    expect(matchesShortcut({ key: "p", ctrlKey: true, shiftKey: false }, palette.spec)).toBe(false);
  });

  it("I. redactSecrets preserves redacted flag, ignores already redacted values, and skips TS types", () => {
    const mixed = redactSecrets("http://127.0.0.1/#token=real_secret_123 api_key=[REDACTED]");
    expect(mixed.redacted).toBe(true);
    expect(mixed.text).toContain("#token=[REDACTED]");
    expect(mixed.text).not.toContain("real_secret_123");

    const already = redactSecrets("http://127.0.0.1/#token=[REDACTED] api_key=[REDACTED]");
    expect(already.redacted).toBe(false);

    const tsCode = redactSecrets("function f(secret: string, token: number) { return secret; }");
    expect(tsCode.redacted).toBe(false);
    expect(tsCode.text).toBe("function f(secret: string, token: number) { return secret; }");
  });

  it("J. clearAllDrafts clears live Conversation composer immediately", async () => {
    const current = makeState();
    await renderConversation(current);
    await typeComposer("unsent-live-draft");
    expect(readDraft("workspace", "session")?.text).toBe("unsent-live-draft");
    await act(async () => clearAllDrafts());
    const area = container.querySelector<HTMLTextAreaElement>("#agent-composer")!;
    expect(area.value).toBe("");
    expect(readDraft("workspace", "session")).toBeNull();
  });

  it("K. clearWorkspace and clearAll shadow stale storage with tombstones when removeItem throws", () => {
    const helper = createDraftStore();
    const map = new Map<string, string>([
      [draftKey("w1", "t1"), JSON.stringify({ text: "stale1", version: 2, updatedAt: 1 })],
      [draftKey("w2", "t2"), JSON.stringify({ text: "stale2", version: 3, updatedAt: 1 })],
    ]);
    const readonlyStorage = {
      get length() {
        return map.size;
      },
      key: (i: number) => [...map.keys()][i] ?? null,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: () => {
        throw new Error("readonly");
      },
      removeItem: () => {
        throw new Error("readonly");
      },
      clear: () => {
        throw new Error("readonly");
      },
    } as unknown as Storage;

    helper.clearWorkspace("w1", { storage: readonlyStorage });
    expect(helper.read("w1", "t1", { storage: readonlyStorage })).toBeNull();
    expect(helper.read("w2", "t2", { storage: readonlyStorage })?.text).toBe("stale2");

    helper.clearAll({ storage: readonlyStorage });
    expect(helper.read("w2", "t2", { storage: readonlyStorage })).toBeNull();
  });

  it("L. setMode rolls back newly written destination keys on partial migration failure", () => {
    const helper = createDraftStore();
    helper.save("w1", "a", "first");
    helper.save("w1", "b", "second");
    const original = Storage.prototype.setItem;
    const keyB = draftKey("w1", "b");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (this === window.localStorage && key === keyB) throw new Error("quota");
      original.call(this, key, value);
    });
    const res = helper.setMode("local");
    expect(res.ok).toBe(false);
    expect(res.mode).toBe("session");
    expect(localStorage.getItem(draftKey("w1", "a"))).toBeNull();
    expect(sessionStorage.getItem(draftKey("w1", "a"))).toBeTruthy();
    expect(sessionStorage.getItem(keyB)).toBeTruthy();
  });

  it("M. slash command requiring confirm preserves draft and stays intercepted on retry Enter", async () => {
    const onExecuteCommand = vi.fn();
    const current = makeState();
    await renderConversation(current, { onExecuteCommand });
    await typeComposer("/compact");
    const area = container.querySelector<HTMLTextAreaElement>("#agent-composer")!;
    await act(async () => {
      area.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(onExecuteCommand).toHaveBeenCalledTimes(1);
    expect(area.value).toBe("/compact");
    expect(current.send).not.toHaveBeenCalled();

    // After cancelling confirmation dialog, pressing Enter again must NOT send raw "/compact".
    await act(async () => {
      area.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(onExecuteCommand).toHaveBeenCalledTimes(2);
    expect(current.send).not.toHaveBeenCalled();
  });

  it("N. no-model state still allows clicking Send to run non-model slash command", async () => {
    const onExecuteCommand = vi.fn();
    const noModel = makeState("idle", {
      settings: { active_profile: null },
      snapshot: makeSnapshot("idle", { effective_model: null }),
    });
    await renderConversation(noModel, { onExecuteCommand });
    await typeComposer("/settings");
    const sendBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.getAttribute("aria-label") === "发送消息",
    )!;
    expect(sendBtn.disabled).toBe(false);
    await act(async () => sendBtn.click());
    expect(onExecuteCommand).toHaveBeenCalledTimes(1);
    expect(noModel.send).not.toHaveBeenCalled();
  });
});
