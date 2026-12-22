// @vitest-environment jsdom
import { act, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session, Workspace } from "../api/types";
import { resolveCommands, type ResolvedCommand } from "../lib/commands";
import { CommandPalette } from "./CommandPalette";
import { SlashMenu, handleSlashMenuKeyDown } from "./SlashMenu";

const workspaces: Workspace[] = [
  { id: "ws-1", name: "Sayacode", path: "C:/develop/sayacode" },
  { id: "ws-2", name: "Docs", path: "C:/develop/docs" },
];

const sessions: Session[] = [
  {
    id: "sess-123456",
    title: "Refactor UI",
    status: "idle",
    updated_at: "2026-12-22T00:00:00Z",
    workspace_id: "ws-1",
  },
  {
    id: "sess-abcdef",
    title: "Refactor UI",
    status: "running",
    updated_at: "2026-12-22T01:00:00Z",
    workspace_id: "ws-2",
  },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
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

describe("CommandPalette", () => {
  it("groups commands, sessions, and workspaces, and disambiguates duplicate session names", async () => {
    const onExecute = vi.fn();
    const onSelectSession = vi.fn();
    const onSelectWorkspace = vi.fn();
    const onOpenChange = vi.fn();

    await act(async () => {
      root.render(
        <CommandPalette
          open
          onOpenChange={onOpenChange}
          commands={resolveCommands({ hasWorkspace: true, hasThread: true })}
          sessions={sessions}
          workspaces={workspaces}
          activeSessionId="sess-123456"
          activeWorkspaceId="ws-1"
          onExecuteCommand={onExecute}
          onSelectSession={onSelectSession}
          onSelectWorkspace={onSelectWorkspace}
        />,
      );
    });

    const groups = [...document.body.querySelectorAll('[role="group"]')].map((el) =>
      el.getAttribute("aria-label"),
    );
    expect(groups).toEqual(["命令", "会话", "工作区"]);
    expect(document.body.textContent).toContain("sess-1…");
    expect(document.body.textContent).toContain("sess-a…");
  });

  it("navigates with ArrowDown/ArrowUp and executes enabled command on Enter", async () => {
    const onExecute = vi.fn();
    const onOpenChange = vi.fn();
    const commands = resolveCommands({ hasWorkspace: true, hasThread: true });

    await act(async () => {
      root.render(
        <CommandPalette
          open
          onOpenChange={onOpenChange}
          commands={commands}
          onExecuteCommand={onExecute}
        />,
      );
    });

    const input = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    expect(onExecute).toHaveBeenCalledTimes(1);
    expect(onExecute.mock.calls[0]?.[0].id).toBe("plan");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("prevents executing disabled commands via click or Enter and shows disabled reason", async () => {
    const onExecute = vi.fn();
    const onOpenChange = vi.fn();
    const commands = resolveCommands({ hasWorkspace: false, hasThread: false });

    await act(async () => {
      root.render(
        <CommandPalette
          open
          onOpenChange={onOpenChange}
          commands={commands}
          onExecuteCommand={onExecute}
        />,
      );
    });

    const newBtn = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (el) => el.textContent?.includes("/new"),
    )!;
    expect(newBtn.getAttribute("aria-disabled")).toBe("true");
    expect(newBtn.textContent).toContain("请先添加或选择工作区");

    await act(async () => {
      newBtn.click();
    });
    expect(onExecute).not.toHaveBeenCalled();

    const input = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onExecute).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("ignores IME composition Enter/Escape and restores focus on close", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open palette";
    document.body.append(trigger);
    trigger.focus();

    try {
      const onExecute = vi.fn();
      const onOpenChange = vi.fn();
      const commands = resolveCommands({ hasWorkspace: true, hasThread: true });

      await act(async () => {
        root.render(
          <CommandPalette
            open
            onOpenChange={onOpenChange}
            commands={commands}
            onExecuteCommand={onExecute}
            returnFocusTo={trigger}
          />,
        );
      });

      const input = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
      await act(async () => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            isComposing: true,
            bubbles: true,
            cancelable: true,
          }),
        );
        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            isComposing: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(onExecute).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();

      await act(async () => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });
      expect(onOpenChange).toHaveBeenCalledWith(false);

      await act(async () => {
        root.render(
          <CommandPalette
            open={false}
            onOpenChange={onOpenChange}
            commands={commands}
            onExecuteCommand={onExecute}
            returnFocusTo={trigger}
          />,
        );
      });
      expect(document.activeElement).toBe(trigger);
    } finally {
      trigger.remove();
    }
  });

  it("shows empty state when no results match", async () => {
    await act(async () => {
      root.render(
        <CommandPalette
          open
          onOpenChange={() => {}}
          commands={resolveCommands()}
          sessions={sessions}
          workspaces={workspaces}
          onExecuteCommand={() => {}}
        />,
      );
    });

    const input = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "no-such-item-xyz");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("没有匹配的命令、会话或工作区");
  });
});

describe("SlashMenu", () => {
  it("renders filtered slash commands and blocks disabled item clicks", async () => {
    const onSelect = vi.fn();
    const commands = resolveCommands({ hasWorkspace: false });

    await act(async () => {
      root.render(
        <SlashMenu open query="new" commands={commands} onSelect={onSelect} onDismiss={() => {}} />,
      );
    });

    const option = container.querySelector<HTMLButtonElement>('[role="option"]')!;
    expect(option.textContent).toContain("/new");
    expect(option.getAttribute("aria-disabled")).toBe("true");
    await act(async () => option.click());
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("handles Arrow/Enter/Escape while ignoring IME composition and Shift+Enter", () => {
    const items: ResolvedCommand[] = resolveCommands({ hasWorkspace: true }).slice(0, 2);
    const onActiveIndexChange = vi.fn();
    const onSelect = vi.fn();
    const onDismiss = vi.fn();

    const makeEvent = (overrides: Partial<KeyboardEvent>) =>
      ({
        key: overrides.key ?? "",
        shiftKey: overrides.shiftKey ?? false,
        nativeEvent: { isComposing: overrides.isComposing ?? false, keyCode: 0 },
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      }) as unknown as ReactKeyboardEvent<HTMLTextAreaElement>;

    const shiftEnter = makeEvent({ key: "Enter", shiftKey: true });
    expect(
      handleSlashMenuKeyDown(shiftEnter, {
        open: true,
        items,
        activeIndex: 0,
        onActiveIndexChange,
        onSelect,
        onDismiss,
      }),
    ).toBe(false);

    const imeEnter = makeEvent({ key: "Enter", isComposing: true });
    expect(
      handleSlashMenuKeyDown(imeEnter, {
        open: true,
        items,
        activeIndex: 0,
        onActiveIndexChange,
        onSelect,
        onDismiss,
      }),
    ).toBe(false);

    const enter = makeEvent({ key: "Enter" });
    expect(
      handleSlashMenuKeyDown(enter, {
        open: true,
        items,
        activeIndex: 1,
        onActiveIndexChange,
        onSelect,
        onDismiss,
      }),
    ).toBe(true);
    expect(onSelect).toHaveBeenCalledWith(items[1]);

    const esc = makeEvent({ key: "Escape" });
    expect(
      handleSlashMenuKeyDown(esc, {
        open: true,
        items,
        activeIndex: 0,
        onActiveIndexChange,
        onSelect,
        onDismiss,
      }),
    ).toBe(true);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
