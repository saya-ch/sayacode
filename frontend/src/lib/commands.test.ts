import { describe, expect, it } from "vitest";
import {
  COMMAND_REGISTRY,
  SHORTCUTS,
  formatShortcut,
  isComposingKeyEvent,
  parseSlashInput,
  resolveCommands,
  searchCommands,
} from "./commands";

describe("command registry", () => {
  it("contains all 17 required commands with unique ids and slash names", () => {
    const expected = [
      "/new",
      "/plan",
      "/review",
      "/test",
      "/chat",
      "/trace",
      "/agents",
      "/approvals",
      "/diff",
      "/model",
      "/skills",
      "/memory",
      "/settings",
      "/compact",
      "/theme",
      "/export",
      "/help",
    ];
    const slashes = COMMAND_REGISTRY.map((c) => c.slash);
    expect(slashes).toEqual(expected);
    expect(new Set(COMMAND_REGISTRY.map((c) => c.id)).size).toBe(17);
    for (const command of COMMAND_REGISTRY) {
      expect(command.aliases.length).toBeGreaterThan(0);
      expect(command.labelKey.length).toBeGreaterThan(0);
      expect(command.descriptionKey.length).toBeGreaterThan(0);
    }
  });

  it("computes availability and disabled reasons from context", () => {
    const noWorkspace = resolveCommands({
      hasWorkspace: false,
      hasThread: false,
      hasMessages: false,
    });
    const byId = new Map(noWorkspace.map((c) => [c.id, c]));

    expect(byId.get("new")?.disabled).toBe(true);
    expect(byId.get("new")?.disabledReason).toBe("请先添加或选择工作区");
    expect(byId.get("trace")?.disabled).toBe(true);
    expect(byId.get("compact")?.disabled).toBe(true);
    expect(byId.get("export")?.disabled).toBe(true);
    expect(byId.get("plan")?.disabled).toBe(false);
    expect(byId.get("settings")?.disabled).toBe(false);

    const busy = resolveCommands({ hasThread: true, isBusy: true, canCompact: true });
    expect(busy.find((c) => c.id === "compact")?.disabled).toBe(true);
    expect(busy.find((c) => c.id === "compact")?.disabledReason).toBe("线程运行中，暂时不能压缩");

    const custom = resolveCommands({
      hasWorkspace: true,
      customDisabled: { export: "当前不可导出" },
    });
    expect(custom.find((c) => c.id === "export")?.disabled).toBe(true);
    expect(custom.find((c) => c.id === "export")?.disabledReason).toBe("当前不可导出");
  });

  it("searches by slash prefix, Chinese alias, and English alias", () => {
    const resolved = resolveCommands();
    expect(searchCommands(resolved, "/re")[0]?.slash).toBe("/review");
    expect(searchCommands(resolved, "轨迹")[0]?.slash).toBe("/trace");
    expect(searchCommands(resolved, "dark")[0]?.slash).toBe("/theme");
    expect(searchCommands(resolved, "definitely-unknown-cmd")).toEqual([]);
    expect(searchCommands(resolved, "")).toHaveLength(17);
  });
});

describe("parseSlashInput", () => {
  it("activates only for valid slash commands at the start of input", () => {
    expect(parseSlashInput("/")).toEqual({ raw: "/", query: "", trailingArgs: "" });
    expect(parseSlashInput("/re")).toEqual({ raw: "/re", query: "re", trailingArgs: "" });
    expect(parseSlashInput("/review")).toEqual({
      raw: "/review",
      query: "review",
      trailingArgs: "",
    });
    expect(parseSlashInput("/review check auth")).toEqual({
      raw: "/review check auth",
      query: "review",
      trailingArgs: "check auth",
    });
  });

  it("ignores URLs, absolute paths, pasted code, comments, and mid-sentence slashes", () => {
    expect(parseSlashInput("https://example.com/review")).toBeNull();
    expect(parseSlashInput("http://localhost:8000/test")).toBeNull();
    expect(parseSlashInput("/usr/bin")).toBeNull();
    expect(parseSlashInput("/etc/hosts")).toBeNull();
    expect(parseSlashInput("/a/b/c")).toBeNull();
    expect(parseSlashInput("// comment")).toBeNull();
    expect(parseSlashInput("/review\nconst x = 1;")).toBeNull();
    expect(parseSlashInput("please run /review")).toBeNull();
    expect(parseSlashInput("foo/bar")).toBeNull();
    expect(parseSlashInput(" /review")).toBeNull();
    expect(parseSlashInput("/ ")).toBeNull();
    expect(parseSlashInput("/.env")).toBeNull();
    expect(parseSlashInput("/!bang")).toBeNull();
  });
});

describe("shortcuts and IME helpers", () => {
  it("formats shortcuts for Mac and non-Mac platforms", () => {
    expect(formatShortcut("Mod+Shift+P", true)).toBe("⌘⇧P");
    expect(formatShortcut("Mod+Shift+P", false)).toBe("Ctrl+Shift+P");
    expect(formatShortcut("Escape", false)).toBe("Esc");
    expect(SHORTCUTS.some((s) => s.spec === "Mod+Shift+P")).toBe(true);
    expect(SHORTCUTS.some((s) => s.spec === "Mod+K")).toBe(true);
  });

  it("detects IME composition events", () => {
    expect(isComposingKeyEvent({ isComposing: true })).toBe(true);
    expect(isComposingKeyEvent({ keyCode: 229 })).toBe(true);
    expect(isComposingKeyEvent({ isComposing: false, keyCode: 13 })).toBe(false);
  });
});
