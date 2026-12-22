import { createContext, useContext } from "react";

export type ThemeMode = "auto" | "light" | "dark";
export type FontSizeMode = "small" | "normal" | "large";
export type ReadingWidthMode = "normal" | "wide" | "full";
export type DensityMode = "comfortable" | "compact";
export type ReducedMotionMode = "auto" | "reduce" | "no-preference";
export type InspectorTabId = "agents" | "plan" | "approvals" | "changes";

export interface AppearancePreferences {
  theme: ThemeMode;
  fontSize: FontSizeMode;
  readingWidth: ReadingWidthMode;
  density: DensityMode;
  reducedMotion: ReducedMotionMode;
}

export interface LayoutPreferences {
  sidebarWidth: number;
  inspectorWidth: number;
  collapsed: boolean;
  docked: boolean;
  inspectorTab: InspectorTabId;
}

export const SIDEBAR_MIN = 216;
export const SIDEBAR_MAX = 380;
export const SIDEBAR_DEFAULT = 258;
export const INSPECTOR_MIN = 300;
export const INSPECTOR_MAX = 560;
export const INSPECTOR_DEFAULT = 360;
export const MAIN_MIN = 480;

export const APPEARANCE_KEY = "sayacode:appearance:v1";
export const LAYOUT_KEY = "sayacode:layout:v1";

export const DEFAULT_APPEARANCE: AppearancePreferences = {
  theme: "auto",
  fontSize: "normal",
  readingWidth: "normal",
  density: "comfortable",
  reducedMotion: "auto",
};

export const DEFAULT_LAYOUT: LayoutPreferences = {
  sidebarWidth: SIDEBAR_DEFAULT,
  inspectorWidth: INSPECTOR_DEFAULT,
  collapsed: false,
  docked: false,
  inspectorTab: "agents",
};

const VALID_THEMES = new Set<string>(["auto", "light", "dark"]);
const VALID_FONT_SIZES = new Set<string>(["small", "normal", "large"]);
const VALID_READING_WIDTHS = new Set<string>(["normal", "wide", "full"]);
const VALID_DENSITIES = new Set<string>(["comfortable", "compact"]);
const VALID_MOTIONS = new Set<string>(["auto", "reduce", "no-preference"]);
const VALID_TABS = new Set<string>(["agents", "plan", "approvals", "changes"]);

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function clampPanelWidths(
  viewportWidth: number,
  sidebarWidth: number,
  inspectorWidth: number,
  showSidebar: boolean,
  showInspector: boolean,
): { sidebarWidth: number; inspectorWidth: number } {
  let nav = showSidebar ? clamp(sidebarWidth, SIDEBAR_MIN, SIDEBAR_MAX) : 0;
  let details = showInspector ? clamp(inspectorWidth, INSPECTOR_MIN, INSPECTOR_MAX) : 0;
  const maxPanels = Math.max(0, viewportWidth - MAIN_MIN);
  if (nav + details > maxPanels) {
    let overflow = nav + details - maxPanels;
    if (showInspector && details > INSPECTOR_MIN) {
      const shrink = Math.min(overflow, details - INSPECTOR_MIN);
      details -= shrink;
      overflow -= shrink;
    }
    if (overflow > 0 && showSidebar && nav > SIDEBAR_MIN) {
      const shrink = Math.min(overflow, nav - SIDEBAR_MIN);
      nav -= shrink;
    }
  }
  return {
    sidebarWidth: showSidebar ? nav : clamp(sidebarWidth, SIDEBAR_MIN, SIDEBAR_MAX),
    inspectorWidth: showInspector ? details : clamp(inspectorWidth, INSPECTOR_MIN, INSPECTOR_MAX),
  };
}

function getStorage(provided?: Storage | null): Storage | null {
  if (provided !== undefined) return provided;
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function parseAppearance(raw: unknown): AppearancePreferences {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    theme: VALID_THEMES.has(String(input.theme)) ? (input.theme as ThemeMode) : "auto",
    fontSize: VALID_FONT_SIZES.has(String(input.fontSize))
      ? (input.fontSize as FontSizeMode)
      : "normal",
    readingWidth: VALID_READING_WIDTHS.has(String(input.readingWidth))
      ? (input.readingWidth as ReadingWidthMode)
      : "normal",
    density: VALID_DENSITIES.has(String(input.density))
      ? (input.density as DensityMode)
      : "comfortable",
    reducedMotion: VALID_MOTIONS.has(String(input.reducedMotion))
      ? (input.reducedMotion as ReducedMotionMode)
      : "auto",
  };
}

export function parseLayout(raw: unknown): LayoutPreferences {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    sidebarWidth: clamp(
      typeof input.sidebarWidth === "number" ? input.sidebarWidth : SIDEBAR_DEFAULT,
      SIDEBAR_MIN,
      SIDEBAR_MAX,
    ),
    inspectorWidth: clamp(
      typeof input.inspectorWidth === "number" ? input.inspectorWidth : INSPECTOR_DEFAULT,
      INSPECTOR_MIN,
      INSPECTOR_MAX,
    ),
    collapsed: typeof input.collapsed === "boolean" ? input.collapsed : false,
    docked: typeof input.docked === "boolean" ? input.docked : false,
    inspectorTab: VALID_TABS.has(String(input.inspectorTab))
      ? (input.inspectorTab as InspectorTabId)
      : "agents",
  };
}

export function loadAppearance(storage?: Storage | null): AppearancePreferences {
  const store = getStorage(storage);
  if (!store) return { ...DEFAULT_APPEARANCE };
  try {
    const text = store.getItem(APPEARANCE_KEY);
    if (!text) return { ...DEFAULT_APPEARANCE };
    return parseAppearance(JSON.parse(text));
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

export function saveAppearance(next: AppearancePreferences, storage?: Storage | null): void {
  const store = getStorage(storage);
  if (!store) return;
  try {
    store.setItem(APPEARANCE_KEY, JSON.stringify(parseAppearance(next)));
  } catch {
    // 存储禁用或已满时静默退回内存偏好。
  }
}

export function loadLayout(storage?: Storage | null): LayoutPreferences {
  const store = getStorage(storage);
  if (!store) return { ...DEFAULT_LAYOUT };
  try {
    const text = store.getItem(LAYOUT_KEY);
    if (!text) return { ...DEFAULT_LAYOUT };
    return parseLayout(JSON.parse(text));
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
}

export function saveLayout(next: LayoutPreferences, storage?: Storage | null): void {
  const store = getStorage(storage);
  if (!store) return;
  try {
    store.setItem(LAYOUT_KEY, JSON.stringify(parseLayout(next)));
  } catch {
    // 存储禁用或已满时静默退回内存布局。
  }
}

export function resolveTheme(setting: ThemeMode, systemPrefersDark: boolean): "light" | "dark" {
  if (setting === "light" || setting === "dark") return setting;
  return systemPrefersDark ? "dark" : "light";
}

export function systemPrefersDark(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false;
  } catch {
    return false;
  }
}

export function applyAppearance(
  prefs: AppearancePreferences,
  root: HTMLElement | null = typeof document !== "undefined" ? document.documentElement : null,
): "light" | "dark" {
  const resolved = resolveTheme(prefs.theme, systemPrefersDark());
  if (!root) return resolved;
  root.dataset.theme = resolved;
  root.dataset.fontSize = prefs.fontSize;
  root.dataset.readingWidth = prefs.readingWidth;
  root.dataset.density = prefs.density;
  root.dataset.reducedMotion = prefs.reducedMotion;
  root.style.colorScheme = resolved;
  return resolved;
}

export interface PreferencesContextValue {
  appearance: AppearancePreferences;
  resolvedTheme: "light" | "dark";
  updateAppearance: (patch: Partial<AppearancePreferences>) => void;
  layout: LayoutPreferences;
  updateLayout: (patch: Partial<LayoutPreferences>) => void;
  resetLayout: () => void;
}

const noop = () => {};

export const PreferencesContext = createContext<PreferencesContextValue>({
  appearance: DEFAULT_APPEARANCE,
  resolvedTheme: "light",
  updateAppearance: noop,
  layout: DEFAULT_LAYOUT,
  updateLayout: noop,
  resetLayout: noop,
});

export function usePreferences(): PreferencesContextValue {
  return useContext(PreferencesContext);
}
