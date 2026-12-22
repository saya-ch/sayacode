import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { X } from "lucide-react";
import type { StatusResponse } from "./api/types";
import { useWorkspace, type WorkspaceState } from "./state/useWorkspace";
import { I18nProvider, useI18n } from "./i18n";
import {
  applyAppearance,
  clamp,
  clampPanelWidths,
  DEFAULT_LAYOUT,
  INSPECTOR_DEFAULT,
  INSPECTOR_MAX,
  INSPECTOR_MIN,
  loadAppearance,
  loadLayout,
  MAIN_MIN,
  parseAppearance,
  parseLayout,
  PreferencesContext,
  resolveTheme,
  saveAppearance,
  saveLayout,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  systemPrefersDark,
  usePreferences,
  type AppearancePreferences,
  type LayoutPreferences,
} from "./lib/preferences";
import { AppErrorBoundary } from "./components/RecoveryScreen";
import { ApprovalReviewDialog } from "./components/ApprovalDialog";
import { CommandPalette } from "./components/CommandPalette";
import { Sidebar } from "./components/Sidebar";
import { Conversation } from "./components/Conversation";
import { Inspector } from "./components/Inspector";
import {
  isComposingKeyEvent,
  matchesShortcut,
  resolveCommands,
  SHORTCUTS,
  type ResolvedCommand,
} from "./lib/commands";
import { canEditThreadContext } from "./lib/threadContext";
import type { ProductTab } from "./products/ProductDialog";
import shared from "./styles/shared.module.css";
import styles from "./App.module.css";

const ProductDialog = lazy(() =>
  import("./products/ProductDialog").then((module) => ({ default: module.ProductDialog })),
);

const RESIZE_STEP = 16;
const RESIZE_STEP_LARGE = 48;

export function App({ status }: { status: StatusResponse }) {
  const state = useWorkspace(status);
  const [appearance, setAppearance] = useState<AppearancePreferences>(() => loadAppearance());
  const [layout, setLayout] = useState<LayoutPreferences>(() => loadLayout());
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() =>
    resolveTheme(appearance.theme, systemPrefersDark()),
  );

  useEffect(() => {
    setResolvedTheme(applyAppearance(appearance));
  }, [appearance]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (appearance.theme === "auto") {
        setResolvedTheme(applyAppearance(appearance));
      }
    };
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    }
    return undefined;
  }, [appearance]);

  const updateAppearance = useCallback((patch: Partial<AppearancePreferences>) => {
    setAppearance((prev) => {
      const next = parseAppearance({ ...prev, ...patch });
      saveAppearance(next);
      return next;
    });
  }, []);

  const updateLayout = useCallback((patch: Partial<LayoutPreferences>) => {
    setLayout((prev) => {
      const next = parseLayout({ ...prev, ...patch });
      saveLayout(next);
      return next;
    });
  }, []);

  const resetLayout = useCallback(() => {
    const next = { ...DEFAULT_LAYOUT };
    saveLayout(next);
    setLayout(next);
  }, []);

  const preferencesValue = useMemo(
    () => ({
      appearance,
      resolvedTheme,
      updateAppearance,
      layout,
      updateLayout,
      resetLayout,
    }),
    [appearance, resolvedTheme, updateAppearance, layout, updateLayout, resetLayout],
  );

  return (
    <PreferencesContext.Provider value={preferencesValue}>
      <I18nProvider setting={state.settings?.language}>
        <AppErrorBoundary languageSetting={state.settings?.language}>
          <AppLayout state={state} />
        </AppErrorBoundary>
      </I18nProvider>
    </PreferencesContext.Provider>
  );
}

type ResizeSide = "sidebar" | "inspector";

function AppLayout({ state }: { state: WorkspaceState }) {
  const { t } = useI18n();
  const { layout, updateLayout } = usePreferences();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [compactConfirmOpen, setCompactConfirmOpen] = useState(false);
  const [products, setProducts] = useState<ProductTab | null>(null);
  const [exportTrigger, setExportTrigger] = useState(0);
  const [requestedView, setRequestedView] = useState<{
    view: "chat" | "trajectory";
    seq: number;
  } | null>(null);
  const [promptInsert, setPromptInsert] = useState<{
    text: string;
    seq: number;
    workspaceId?: string | null;
    threadId?: string | null;
  } | null>(null);
  const actionSeq = useRef(0);
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  const [dragging, setDragging] = useState<ResizeSide | null>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const dragRef = useRef<{
    side: ResizeSide;
    startX: number;
    startWidth: number;
    oppositeWidth: number;
    lastWidth: number;
  } | null>(null);
  const sidebarSlot = useRef<HTMLDivElement>(null);
  const inspectorSlot = useRef<HTMLDivElement>(null);
  const collapsed = layout.collapsed;
  const docked = layout.docked;
  useEffect(() => {
    if (!sidebarOpen && !inspectorOpen) return;
    const target = sidebarOpen ? sidebarSlot.current : inspectorSlot.current;
    const focusFrame = requestAnimationFrame(() =>
      target?.querySelector<HTMLElement>(sidebarOpen ? 'input[type="search"]' : "button")?.focus(),
    );
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSidebarOpen(false);
        setInspectorOpen(false);
        const control = sidebarOpen ? "open-sidebar" : "open-inspector";
        requestAnimationFrame(() =>
          document.querySelector<HTMLElement>(`[data-control="${control}"]`)?.focus(),
        );
      }
      if (event.key === "Tab" && target) {
        const focusable = [
          ...target.querySelectorAll<HTMLElement>(
            "button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex='0']",
          ),
        ];
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    window.addEventListener("keydown", escape);
    return () => {
      cancelAnimationFrame(focusFrame);
      window.removeEventListener("keydown", escape);
    };
  }, [sidebarOpen, inspectorOpen]);
  useEffect(() => {
    const sync = () => {
      setViewportWidth(window.innerWidth);
      if (window.innerWidth > 900) setSidebarOpen(false);
      if (window.innerWidth > 1180) setInspectorOpen(false);
    };
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);
  const closeSidebar = useCallback(() => {
    if (viewportWidth > 900) updateLayout({ collapsed: true });
    setSidebarOpen(false);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-control="open-sidebar"]')?.focus(),
    );
  }, [viewportWidth, updateLayout]);
  const closeInspector = useCallback(() => {
    if (viewportWidth > 1180) updateLayout({ docked: false });
    setInspectorOpen(false);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-control="open-inspector"]')?.focus(),
    );
  }, [viewportWidth, updateLayout]);
  const openSidebar = useCallback(() => {
    setInspectorOpen(false);
    if (viewportWidth > 900) updateLayout({ collapsed: false });
    else setSidebarOpen(true);
  }, [viewportWidth, updateLayout]);
  const openInspectorTab = useCallback(
    (tab: "agents" | "plan" | "approvals" | "changes") => {
      updateLayout({ inspectorTab: tab, ...(viewportWidth > 1180 ? { docked: true } : {}) });
      if (viewportWidth <= 1180) {
        setSidebarOpen(false);
        setInspectorOpen(true);
      }
    },
    [viewportWidth, updateLayout],
  );
  const toggleSidebar = useCallback(() => {
    if (viewportWidth > 900) {
      updateLayout({ collapsed: !collapsed });
    } else {
      setInspectorOpen(false);
      setSidebarOpen((open) => !open);
    }
  }, [viewportWidth, collapsed, updateLayout]);
  const canCompactThread = canEditThreadContext(state);
  const resolvedCommands = useMemo(() => {
    const status = state.snapshot?.status ?? "idle";
    const runActive = status === "running" || status === "stopping";
    return resolveCommands({
      hasWorkspace: Boolean(state.workspaceId),
      hasThread: Boolean(state.threadId),
      hasMessages: Boolean(state.snapshot?.messages?.length),
      hasPendingApproval: Boolean(state.snapshot?.pending_approval),
      canCompact: canCompactThread,
      isBusy: state.busy || runActive,
    });
  }, [
    state.workspaceId,
    state.threadId,
    state.snapshot?.messages?.length,
    state.snapshot?.pending_approval,
    state.snapshot?.status,
    canCompactThread,
    state.busy,
  ]);
  const executeCommand = useCallback(
    (command: ResolvedCommand) => {
      if (command.disabled) return;
      if (command.promptTemplateKey) {
        actionSeq.current += 1;
        setPromptInsert({
          text: t(command.promptTemplateKey),
          seq: actionSeq.current,
          workspaceId: state.workspaceId,
          threadId: state.threadId,
        });
        return;
      }
      switch (command.id) {
        case "new":
          if (state.workspaceId) void state.newSession().catch(() => {});
          break;
        case "chat":
          actionSeq.current += 1;
          setRequestedView({ view: "chat", seq: actionSeq.current });
          break;
        case "trace":
          actionSeq.current += 1;
          setRequestedView({ view: "trajectory", seq: actionSeq.current });
          break;
        case "agents":
          openInspectorTab("agents");
          break;
        case "approvals":
          openInspectorTab("approvals");
          break;
        case "diff":
          openInspectorTab("changes");
          break;
        case "model":
          setProducts("models");
          break;
        case "skills":
          setProducts("skills");
          break;
        case "memory":
          setProducts("memory");
          break;
        case "settings":
          setProducts("global");
          break;
        case "compact":
          if (canEditThreadContext(state)) {
            setCompactConfirmOpen(true);
          }
          break;
        case "theme":
          setProducts("appearance");
          break;
        case "export":
          setExportTrigger((seq) => seq + 1);
          break;
        case "help":
          setProducts("shortcuts");
          break;
      }
    },
    [state, t, openInspectorTab],
  );
  useEffect(() => {
    function handleGlobalShortcuts(event: KeyboardEvent) {
      if (event.repeat || isComposingKeyEvent(event)) return;
      if (
        products ||
        approvalOpen ||
        paletteOpen ||
        compactConfirmOpen ||
        document.querySelector(
          '[data-state="open"][role="dialog"], [data-state="open"][role="alertdialog"]',
        )
      ) {
        return;
      }
      const match = SHORTCUTS.find(
        (item) => item.spec.includes("Mod+") && matchesShortcut(event, item.spec),
      );
      if (!match) return;
      event.preventDefault();
      switch (match.id) {
        case "search":
          openSidebar();
          requestAnimationFrame(() => sidebarSlot.current?.querySelector("input")?.focus());
          break;
        case "palette":
          setPaletteOpen(true);
          break;
        case "sidebar":
          toggleSidebar();
          break;
        case "settings":
          setProducts("global");
          break;
        case "help":
          setProducts("shortcuts");
          break;
      }
    }
    window.addEventListener("keydown", handleGlobalShortcuts);
    return () => window.removeEventListener("keydown", handleGlobalShortcuts);
  }, [openSidebar, toggleSidebar, products, approvalOpen, paletteOpen, compactConfirmOpen]);
  const showSidebar = viewportWidth > 900 ? !collapsed : sidebarOpen;
  const showInspector = viewportWidth > 1180 ? docked : inspectorOpen;
  const desktopSidebar = viewportWidth > 900 && !collapsed;
  const desktopInspector = viewportWidth > 1180 && docked;
  const rawSidebarWidth =
    dragging === "sidebar" && dragWidth !== null ? dragWidth : layout.sidebarWidth;
  const rawInspectorWidth =
    dragging === "inspector" && dragWidth !== null ? dragWidth : layout.inspectorWidth;
  const effectiveWidths = clampPanelWidths(
    viewportWidth,
    rawSidebarWidth,
    rawInspectorWidth,
    desktopSidebar,
    desktopInspector,
  );
  const sidebarMax = Math.min(
    SIDEBAR_MAX,
    Math.max(
      SIDEBAR_MIN,
      viewportWidth - MAIN_MIN - (desktopInspector ? effectiveWidths.inspectorWidth : 0),
    ),
  );
  const inspectorMax = Math.min(
    INSPECTOR_MAX,
    Math.max(
      INSPECTOR_MIN,
      viewportWidth - MAIN_MIN - (desktopSidebar ? effectiveWidths.sidebarWidth : 0),
    ),
  );

  const startResize = (side: ResizeSide) => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startWidth =
      side === "sidebar" ? effectiveWidths.sidebarWidth : effectiveWidths.inspectorWidth;
    const oppositeWidth =
      side === "sidebar"
        ? desktopInspector
          ? effectiveWidths.inspectorWidth
          : 0
        : desktopSidebar
          ? effectiveWidths.sidebarWidth
          : 0;
    dragRef.current = {
      side,
      startX: event.clientX,
      startWidth,
      oppositeWidth,
      lastWidth: startWidth,
    };
    setDragging(side);
    setDragWidth(startWidth);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  useEffect(() => {
    if (!dragging) return;
    const onMove = (event: PointerEvent) => {
      const active = dragRef.current;
      if (!active) return;
      const delta = event.clientX - active.startX;
      const candidate =
        active.side === "sidebar" ? active.startWidth + delta : active.startWidth - delta;
      const min = active.side === "sidebar" ? SIDEBAR_MIN : INSPECTOR_MIN;
      const maxCap = active.side === "sidebar" ? SIDEBAR_MAX : INSPECTOR_MAX;
      const max = Math.min(maxCap, Math.max(min, viewportWidth - MAIN_MIN - active.oppositeWidth));
      const clamped = clamp(candidate, min, max);
      active.lastWidth = clamped;
      setDragWidth(clamped);
    };
    const onFinish = () => {
      const active = dragRef.current;
      dragRef.current = null;
      setDragging(null);
      setDragWidth(null);
      if (!active) return;
      if (active.side === "sidebar") {
        updateLayout({ sidebarWidth: active.lastWidth });
      } else {
        updateLayout({ inspectorWidth: active.lastWidth });
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onFinish);
    window.addEventListener("pointercancel", onFinish);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onFinish);
      window.removeEventListener("pointercancel", onFinish);
    };
  }, [dragging, viewportWidth, updateLayout]);

  const handleResizeKeyDown = (side: ResizeSide) => (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? RESIZE_STEP_LARGE : RESIZE_STEP;
    const current =
      side === "sidebar" ? effectiveWidths.sidebarWidth : effectiveWidths.inspectorWidth;
    const min = side === "sidebar" ? SIDEBAR_MIN : INSPECTOR_MIN;
    const max = side === "sidebar" ? sidebarMax : inspectorMax;
    let next: number | null = null;
    if (event.key === "ArrowLeft") {
      next = side === "sidebar" ? current - step : current + step;
    } else if (event.key === "ArrowRight") {
      next = side === "sidebar" ? current + step : current - step;
    } else if (event.key === "Home") {
      next = min;
    } else if (event.key === "End") {
      next = max;
    }
    if (next === null) return;
    event.preventDefault();
    const clamped = clamp(next, min, max);
    if (side === "sidebar") updateLayout({ sidebarWidth: clamped });
    else updateLayout({ inspectorWidth: clamped });
  };

  const resetSideWidth = (side: ResizeSide) => {
    if (side === "sidebar") {
      updateLayout({ sidebarWidth: clamp(SIDEBAR_DEFAULT, SIDEBAR_MIN, sidebarMax) });
    } else {
      updateLayout({ inspectorWidth: clamp(INSPECTOR_DEFAULT, INSPECTOR_MIN, inspectorMax) });
    }
  };

  const shellStyle = {
    "--nav-width": desktopSidebar ? `${effectiveWidths.sidebarWidth}px` : "0px",
    "--details-width": desktopInspector ? `${effectiveWidths.inspectorWidth}px` : "0px",
  } as CSSProperties;

  return (
    <div
      className={styles.shell}
      style={shellStyle}
      data-collapsed={collapsed}
      data-docked={docked}
      data-dragging={dragging ?? undefined}
    >
      {(sidebarOpen || inspectorOpen) && (
        <button
          className={styles.scrim}
          onClick={sidebarOpen ? closeSidebar : closeInspector}
          aria-label={t("关闭侧边栏")}
        />
      )}
      <div
        ref={sidebarSlot}
        role={sidebarOpen ? "dialog" : undefined}
        aria-label={sidebarOpen ? t("工作区与会话") : undefined}
        aria-modal={sidebarOpen ? true : undefined}
        className={`${styles.sidebarSlot} ${sidebarOpen ? styles.sidebarOpen : ""}`}
      >
        {showSidebar && (
          <Sidebar
            state={state}
            onClose={closeSidebar}
            onOpenCommandPalette={() => {
              if (viewportWidth <= 900) setSidebarOpen(false);
              setPaletteOpen(true);
            }}
            onSettings={() => {
              if (viewportWidth <= 900) setSidebarOpen(false);
              setProducts("global");
            }}
            onNavigate={() => {
              if (viewportWidth <= 900) closeSidebar();
            }}
          />
        )}
      </div>
      {desktopSidebar && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t("调整侧栏宽度")}
          aria-valuemin={SIDEBAR_MIN}
          aria-valuemax={sidebarMax}
          aria-valuenow={effectiveWidths.sidebarWidth}
          className={`${styles.resizeHandle} ${styles.resizeSidebar} ${dragging === "sidebar" ? styles.resizeActive : ""}`}
          data-resize-handle="sidebar"
          onPointerDown={startResize("sidebar")}
          onKeyDown={handleResizeKeyDown("sidebar")}
          onDoubleClick={() => resetSideWidth("sidebar")}
        />
      )}
      <div className={styles.mainSlot} inert={sidebarOpen || inspectorOpen}>
        <Conversation
          state={state}
          sidebarVisible={showSidebar}
          inspectorVisible={showInspector}
          onOpenSidebar={() => {
            openSidebar();
            if (viewportWidth > 900)
              requestAnimationFrame(() => sidebarSlot.current?.querySelector("input")?.focus());
          }}
          onOpenInspector={() => {
            if (viewportWidth > 1180) return updateLayout({ docked: !docked });
            setSidebarOpen(false);
            setInspectorOpen(true);
          }}
          onOpenApproval={() => setApprovalOpen(true)}
          onOpenProducts={(tab) => setProducts(tab ?? (state.threadId ? "thread" : "global"))}
          onOpenCommandPalette={() => setPaletteOpen(true)}
          onExecuteCommand={executeCommand}
          exportTrigger={exportTrigger}
          requestedView={requestedView}
          promptInsert={promptInsert}
        />
      </div>
      {desktopInspector && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t("调整检查器宽度")}
          aria-valuemin={INSPECTOR_MIN}
          aria-valuemax={inspectorMax}
          aria-valuenow={effectiveWidths.inspectorWidth}
          className={`${styles.resizeHandle} ${styles.resizeInspector} ${dragging === "inspector" ? styles.resizeActive : ""}`}
          data-resize-handle="inspector"
          onPointerDown={startResize("inspector")}
          onKeyDown={handleResizeKeyDown("inspector")}
          onDoubleClick={() => resetSideWidth("inspector")}
        />
      )}
      <div
        ref={inspectorSlot}
        role={inspectorOpen ? "dialog" : undefined}
        aria-label={inspectorOpen ? t("任务检查器") : undefined}
        aria-modal={inspectorOpen ? true : undefined}
        className={`${styles.inspectorSlot} ${inspectorOpen ? styles.inspectorOpen : ""}`}
      >
        {showInspector && (
          <Inspector
            state={state}
            onClose={closeInspector}
            onOpenApproval={() => setApprovalOpen(true)}
          />
        )}
      </div>
      {state.error && (
        <div className={styles.error} role="alert">
          <strong>{t("操作未完成")}</strong>
          <span>{state.error}</span>
          <button
            className={shared.iconButton}
            onClick={state.clearError}
            aria-label={t("关闭错误提示")}
          >
            <X size={15} />
          </button>
        </div>
      )}
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        commands={resolvedCommands}
        sessions={state.sessions}
        workspaces={state.workspaces}
        activeSessionId={state.sessionId}
        activeWorkspaceId={state.workspaceId}
        onExecuteCommand={executeCommand}
        onSelectSession={(session) => {
          state.selectSession(session.id);
          if (viewportWidth <= 900) closeSidebar();
        }}
        onSelectWorkspace={(workspace) => {
          state.selectWorkspace(workspace.id);
          if (viewportWidth <= 900) closeSidebar();
        }}
      />
      <ApprovalReviewDialog
        open={approvalOpen}
        approval={state.snapshot?.pending_approval}
        trustLevel={state.snapshot?.trust_level}
        busy={state.busy}
        onClose={() => setApprovalOpen(false)}
        onSubmit={state.approve}
      />
      <AlertDialog.Root open={compactConfirmOpen} onOpenChange={setCompactConfirmOpen}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={styles.scrim} style={{ display: "block", zIndex: 40 }} />
          <AlertDialog.Content
            style={{
              position: "fixed",
              zIndex: 41,
              top: "50%",
              left: "50%",
              transform: "translate(-50%, -50%)",
              width: "min(calc(100vw - 28px), 420px)",
              padding: "20px",
              borderRadius: "12px",
              border: "1px solid var(--border-strong)",
              background: "var(--surface-panel)",
              color: "var(--text)",
              boxShadow: "0 20px 60px var(--shadow-color)",
            }}
          >
            <AlertDialog.Title style={{ margin: "0 0 8px", fontSize: "16px" }}>
              {t("确认压缩上下文")}
            </AlertDialog.Title>
            <AlertDialog.Description
              style={{
                margin: "0 0 18px",
                fontSize: "13px",
                color: "var(--text-muted)",
                lineHeight: 1.6,
              }}
            >
              {t("将整理当前线程较早的消息为摘要，不会修改草稿。")}
            </AlertDialog.Description>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <AlertDialog.Cancel asChild>
                <button type="button" className={shared.secondaryButton}>
                  {t("取消")}
                </button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <button
                  type="button"
                  className={shared.button}
                  disabled={!canCompactThread}
                  onClick={() => {
                    if (!canEditThreadContext(state)) return;
                    void state.compactCurrent().catch(() => {});
                  }}
                >
                  {t("确认压缩")}
                </button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
      {products && (
        <Suspense fallback={null}>
          <ProductDialog
            open
            initialTab={products}
            onClose={() => {
              setProducts(null);
              void state.refresh().catch(() => {});
            }}
            state={state}
            onChanged={state.refresh}
          />
        </Suspense>
      )}
    </div>
  );
}
