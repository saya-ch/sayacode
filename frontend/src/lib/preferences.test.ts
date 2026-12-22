import { describe, expect, it } from "vitest";
import {
  APPEARANCE_KEY,
  clampPanelWidths,
  DEFAULT_APPEARANCE,
  DEFAULT_LAYOUT,
  LAYOUT_KEY,
  loadAppearance,
  loadLayout,
  parseAppearance,
  parseLayout,
  resolveTheme,
  saveAppearance,
  saveLayout,
} from "./preferences";

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => {
      data.delete(key);
    },
    setItem: (key, value) => {
      data.set(key, String(value));
    },
  };
}

describe("preferences", () => {
  it("parses valid and corrupted appearance preferences safely", () => {
    expect(loadAppearance(createMemoryStorage())).toEqual(DEFAULT_APPEARANCE);
    expect(loadAppearance(createMemoryStorage({ [APPEARANCE_KEY]: "{bad-json" }))).toEqual(
      DEFAULT_APPEARANCE,
    );
    expect(
      parseAppearance({
        theme: "dark",
        fontSize: "large",
        readingWidth: "wide",
        density: "compact",
        reducedMotion: "reduce",
      }),
    ).toEqual({
      theme: "dark",
      fontSize: "large",
      readingWidth: "wide",
      density: "compact",
      reducedMotion: "reduce",
    });
    expect(parseAppearance({ theme: "neon", fontSize: "huge" })).toEqual(DEFAULT_APPEARANCE);
  });

  it("clamps layout widths and persists without touching appearance", () => {
    const store = createMemoryStorage();
    saveAppearance({ ...DEFAULT_APPEARANCE, theme: "dark" }, store);
    saveLayout(
      {
        sidebarWidth: 999,
        inspectorWidth: 10,
        collapsed: true,
        docked: true,
        inspectorTab: "changes",
      },
      store,
    );
    expect(loadLayout(store)).toEqual({
      sidebarWidth: 380,
      inspectorWidth: 300,
      collapsed: true,
      docked: true,
      inspectorTab: "changes",
    });
    saveLayout(DEFAULT_LAYOUT, store);
    expect(loadAppearance(store).theme).toBe("dark");
    expect(loadLayout(createMemoryStorage({ [LAYOUT_KEY]: "null" }))).toEqual(DEFAULT_LAYOUT);
  });

  it("prioritizes main column minimum width when viewport shrinks", () => {
    const result = clampPanelWidths(1100, 380, 560, true, true);
    expect(result.sidebarWidth + result.inspectorWidth).toBeLessThanOrEqual(1100 - 480);
    expect(result.inspectorWidth).toBeGreaterThanOrEqual(300);
    expect(result.sidebarWidth).toBeGreaterThanOrEqual(216);
  });

  it("resolves theme mode against system preference", () => {
    expect(resolveTheme("auto", true)).toBe("dark");
    expect(resolveTheme("auto", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("handles disabled storage without throwing", () => {
    const broken: Storage = {
      length: 0,
      clear: () => {},
      getItem: () => {
        throw new Error("denied");
      },
      key: () => null,
      removeItem: () => {},
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(() => saveAppearance(DEFAULT_APPEARANCE, broken)).not.toThrow();
    expect(() => saveLayout(DEFAULT_LAYOUT, broken)).not.toThrow();
    expect(loadAppearance(broken)).toEqual(DEFAULT_APPEARANCE);
    expect(loadLayout(broken)).toEqual(DEFAULT_LAYOUT);
  });
});
