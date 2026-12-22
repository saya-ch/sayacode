import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Braces,
  ChevronRight,
  CirclePlus,
  GitCompare,
  List,
  ListTodo,
  PanelRightClose,
  Play,
  ShieldAlert,
  Square,
  Waypoints,
} from "lucide-react";
import type { Task } from "../api/types";
import type { WorkspaceState } from "../state/useWorkspace";
import { agentColor, relativeTime, roleLabel, shortId, statusLabel } from "../lib/format";
import { indexGitDiff } from "../lib/diffParser";
import { usePreferences, type InspectorTabId } from "../lib/preferences";
import shared from "../styles/shared.module.css";
import styles from "./Inspector.module.css";
import { useI18n } from "../i18n";
import { descendantTasks } from "../lib/tasks";
import { DiffViewer } from "./DiffViewer";

const AgentGraph = lazy(() =>
  import("./AgentGraph").then((module) => ({ default: module.AgentGraph })),
);

type InspectorTab = "agents" | "approvals" | "changes";

interface InspectorProps {
  state: WorkspaceState;
  onClose: () => void;
  onOpenApproval: () => void;
}

function rootSnapshot(state: WorkspaceState) {
  if (!state.sessionId) return null;
  if (state.parentSnapshot?.thread_id === state.sessionId) return state.parentSnapshot;
  if (state.snapshot?.thread_id === state.sessionId) return state.snapshot;
  return null;
}

function TaskRow({ task, active, onClick }: { task: Task; active: boolean; onClick: () => void }) {
  const { t, language } = useI18n();
  return (
    <button
      className={`${styles.taskRow} ${active ? styles.activeTask : ""}`}
      onClick={onClick}
      aria-current={active ? "true" : undefined}
    >
      <span className={styles.taskColor} style={{ background: agentColor(task.thread_id) }} />
      <span className={styles.taskText}>
        <strong>{task.title || roleLabel(task.role, t)}</strong>
        <small>
          {roleLabel(task.role, t)} · {statusLabel(task.status, t)}
          {task.updated_at ? ` · ${relativeTime(task.updated_at, t, language)}` : ""}
        </small>
      </span>
      <span
        className={shared.statusDot}
        data-status={task.status}
        aria-label={statusLabel(task.status, t)}
      />
    </button>
  );
}

function AgentPanel({ state, onOpenApproval }: Pick<InspectorProps, "state" | "onOpenApproval">) {
  const { t } = useI18n();
  const [view, setView] = useState<"graph" | "list">("graph");
  const [spawning, setSpawning] = useState(false);
  const [role, setRole] = useState("builder");
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [worktree, setWorktree] = useState(true);
  const [, refreshRelativeTime] = useState(0);
  const selected = state.tasks.find((task) => task.thread_id === state.threadId);
  const currentTasks = descendantTasks(state.tasks, state.sessionId);
  const activeCount = currentTasks.filter((task) => task.status === "running").length;
  const rootStatus =
    rootSnapshot(state)?.status ??
    state.sessions.find((session) => session.id === state.sessionId)?.status ??
    null;
  useEffect(() => {
    const timer = window.setInterval(() => refreshRelativeTime((value) => value + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!prompt.trim()) return;
    void state
      .spawnTask({
        role,
        prompt: prompt.trim(),
        title: title.trim() || undefined,
        worktree_enabled: role === "builder" ? worktree : undefined,
      })
      .then(() => {
        setSpawning(false);
        setPrompt("");
        setTitle("");
      })
      .catch(() => {});
  };
  return (
    <div className={styles.panelScroll}>
      <div className={styles.sectionTitle}>
        <span>
          <Waypoints size={16} /> {t("Agent 协作")}
        </span>
        <span className={styles.softCount}>
          {t("{active} 运行中 / {total} 子任务", {
            active: activeCount,
            total: currentTasks.length,
          })}
        </span>
      </div>
      <div className={styles.segmented} role="tablist" aria-label={t("Agent 展示形式")}>
        <button
          role="tab"
          aria-selected={view === "graph"}
          className={view === "graph" ? styles.activeSegment : ""}
          onClick={() => setView("graph")}
        >
          <Waypoints size={13} />
          {t("关系图")}
        </button>
        <button
          role="tab"
          aria-selected={view === "list"}
          className={view === "list" ? styles.activeSegment : ""}
          onClick={() => setView("list")}
        >
          <List size={13} />
          {t("列表")}
        </button>
      </div>
      {view === "graph" && state.sessionId && (
        <Suspense fallback={<div className={styles.inlineEmpty}>{t("正在绘制 Agent 关系…")}</div>}>
          <AgentGraph
            rootThreadId={state.sessionId}
            rootStatus={rootStatus}
            tasks={currentTasks}
            selectedThreadId={state.threadId}
            onSelect={state.selectThread}
          />
        </Suspense>
      )}
      <div className={styles.taskList}>
        <button
          className={`${styles.taskRow} ${state.threadId === state.sessionId ? styles.activeTask : ""}`}
          onClick={() => {
            if (state.sessionId) state.selectThread(state.sessionId);
          }}
        >
          <span className={styles.taskColor} style={{ background: "var(--agent-saya)" }} />
          <span className={styles.taskText}>
            <strong>SAYA</strong>
            <small>
              {t("主 Agent")}
              {rootStatus && ` · ${statusLabel(rootStatus, t)}`}
            </small>
          </span>
          <ChevronRight size={14} />
        </button>
        {currentTasks.map((task) => (
          <TaskRow
            key={task.id}
            task={task}
            active={task.thread_id === state.threadId}
            onClick={() => state.selectThread(task.thread_id)}
          />
        ))}
        {!currentTasks.length && (
          <div className={styles.inlineEmpty}>
            {t("暂无子 Agent。主 Agent 可以自主派发，你也可以手动创建。")}
          </div>
        )}
      </div>
      <button
        className={`${shared.secondaryButton} ${styles.wideButton}`}
        onClick={() => setSpawning((value) => !value)}
        disabled={!state.threadId}
      >
        <CirclePlus size={15} />
        {t("创建子 Agent")}
      </button>
      {spawning && (
        <form className={styles.spawnForm} onSubmit={submit}>
          <label className={shared.label} htmlFor="spawn-role">
            {t("角色")}
          </label>
          <select
            className={shared.select}
            id="spawn-role"
            value={role}
            onChange={(event) => setRole(event.target.value)}
          >
            <option value="builder">{t("构建")}</option>
            <option value="planner">{t("规划")}</option>
            <option value="reviewer">{t("审查")}</option>
          </select>
          <label className={shared.label} htmlFor="spawn-title">
            {t("标题（可选）")}
          </label>
          <input
            className={shared.field}
            id="spawn-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t("例如：检查后端 API")}
          />
          <label className={shared.label} htmlFor="spawn-prompt">
            {t("任务")}
          </label>
          <textarea
            className={shared.textarea}
            id="spawn-prompt"
            rows={4}
            required
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder={t("说明子 Agent 要完成的工作")}
          />
          {role === "builder" && (
            <label className={styles.checkbox}>
              <input
                type="checkbox"
                checked={worktree}
                onChange={(event) => setWorktree(event.target.checked)}
              />
              {t("使用独立 Git worktree")}
            </label>
          )}
          <button className={shared.button} disabled={state.busy || !prompt.trim()} type="submit">
            {t("派发任务")}
          </button>
        </form>
      )}
      {selected && (
        <section className={styles.detailCard}>
          <div className={styles.detailHead}>
            <span
              className={styles.taskColor}
              style={{ background: agentColor(selected.thread_id) }}
            />
            <strong>{selected.title}</strong>
          </div>
          <div className={styles.detailGrid}>
            <span>{t("角色")}</span>
            <b>{roleLabel(selected.role, t)}</b>
            <span>{t("状态")}</span>
            <b>{statusLabel(selected.status, t)}</b>
            <span>{t("线程")}</span>
            <b className={shared.mono}>{shortId(selected.thread_id, 16)}</b>
            <span>{t("工作树")}</span>
            <b>{t(selected.worktree_enabled ? "独立" : "共享")}</b>
            {selected.last_outcome && (
              <>
                <span>{t("本轮结果")}</span>
                <b>{statusLabel(selected.last_outcome, t)}</b>
              </>
            )}
          </div>
          {selected.stopped_reason && (
            <p className={styles.taskResult}>
              {t("停止原因")}：{selected.stopped_reason}
            </p>
          )}
          {selected.unconfirmed_effects && (
            <p className={styles.taskError} role="alert">
              {t("在途操作可能未确认，恢复前请先检查工作树。")}
              {selected.recovery_note && ` ${selected.recovery_note}`}
            </p>
          )}
          {selected.result && <p className={styles.taskResult}>{selected.result}</p>}
          {selected.error && <p className={styles.taskError}>{selected.error}</p>}
          <div className={styles.taskActions}>
            {selected.status === "running" && (
              <button
                className={`${shared.secondaryButton} ${shared.small}`}
                onClick={() => {
                  void state.taskAction(selected.id, "stop").catch(() => {});
                }}
                disabled={state.busy}
              >
                <Square size={13} />
                {t("停止")}
              </button>
            )}
            {(["stopped", "interrupted"].includes(selected.status) ||
              (selected.status === "idle" && selected.last_outcome === "stopped")) && (
              <button
                className={`${shared.secondaryButton} ${shared.small}`}
                onClick={() => {
                  void state.taskAction(selected.id, "resume").catch(() => {});
                }}
                disabled={state.busy}
              >
                <Play size={13} />
                {t("恢复")}
              </button>
            )}
            {selected.status === "paused" && (
              <button
                className={`${shared.secondaryButton} ${shared.small}`}
                onClick={onOpenApproval}
              >
                <ShieldAlert size={13} />
                {t("处理审批")}
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function ApprovalsPanel({
  state,
  onOpenApproval,
}: Pick<InspectorProps, "state" | "onOpenApproval">) {
  const { t } = useI18n();
  const paused = descendantTasks(state.tasks, state.sessionId).filter(
    (task) => task.status === "paused",
  );
  const rootApproval = rootSnapshot(state)?.pending_approval;
  return (
    <div className={styles.panelScroll}>
      <div className={styles.sectionTitle}>
        <span>
          <ShieldAlert size={16} /> {t("待批准")}
        </span>
        <span className={styles.softCount}>
          {t("{count} 项线程", {
            count: paused.length + (rootApproval ? 1 : 0),
          })}
        </span>
      </div>
      {state.snapshot?.pending_approval && (
        <section className={styles.approvalCard}>
          <strong>
            {state.threadId === state.sessionId
              ? "SAYA"
              : (state.tasks.find((task) => task.thread_id === state.threadId)?.title ??
                t("子 Agent"))}
          </strong>
          <span>
            {t("{count} 个待执行操作", { count: state.snapshot.pending_approval.actions.length })}
          </span>
          {state.snapshot.pending_approval.actions.map((action, index) => (
            <code key={index}>{action.name}</code>
          ))}
          <button className={shared.button} onClick={onOpenApproval}>
            {t("逐项审查")} <ArrowRight size={14} />
          </button>
        </section>
      )}
      {rootApproval && state.threadId !== state.sessionId && (
        <button
          className={styles.pendingTask}
          onClick={() => {
            if (state.sessionId) state.selectThread(state.sessionId);
          }}
        >
          <span>SAYA</span>
          <small>{t("选择后查看待批准操作")}</small>
          <ChevronRight size={14} />
        </button>
      )}
      {paused
        .filter((task) => task.thread_id !== state.threadId)
        .map((task) => (
          <button
            key={task.id}
            className={styles.pendingTask}
            onClick={() => state.selectThread(task.thread_id)}
          >
            <span>{task.title}</span>
            <small>{t("选择后查看待批准操作")}</small>
            <ChevronRight size={14} />
          </button>
        ))}
      {!paused.length && !rootApproval && !state.snapshot?.pending_approval && (
        <div className={shared.empty}>
          <ShieldAlert size={24} strokeWidth={1.4} />
          <strong>{t("没有待批准操作")}</strong>
          <p>{t("Agent 遇到需要你决定的调用时，会在这里停下。")}</p>
        </div>
      )}
    </div>
  );
}

function taskSignature(task: Task | undefined): string {
  if (!task) return "";
  return `${task.status}|${task.delivery_state ?? ""}|${task.updated_at ?? ""}`;
}

function toInspectorTab(value: InspectorTabId): InspectorTab {
  if (value === "approvals" || value === "changes") return value;
  return "agents";
}

function ChangesPanel({ state }: Pick<InspectorProps, "state">) {
  const { t } = useI18n();
  const [taskId, setTaskId] = useState<string | null>(null);
  const [diff, setDiff] = useState<unknown>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadedSignature, setLoadedSignature] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const requestIdRef = useRef(0);
  const activeTaskIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  const deliverables = descendantTasks(state.tasks, state.sessionId).filter(
    (task) => task.worktree_enabled && task.delivery_state !== "cleaned",
  );
  const chosen = deliverables.find((task) => task.id === taskId);
  const currentSignature = taskSignature(chosen);
  const diffDoc = useMemo(() => (diff == null ? null : indexGitDiff(diff)), [diff]);
  const worktreeChanged =
    diff != null && loadedSignature !== null && currentSignature !== loadedSignature;

  useEffect(() => {
    activeTaskIdRef.current = taskId;
    requestIdRef.current += 1;
    setDiff(null);
    setLoadingDiff(false);
    setLoadError(null);
    setLoadedSignature(null);
    setConfirming(false);
    setCleaning(false);
  }, [taskId, state.sessionId]);

  useEffect(() => {
    if (worktreeChanged) {
      setConfirming(false);
    }
  }, [worktreeChanged, currentSignature]);

  const loadDiff = useCallback(
    (target: Task) => {
      const requestedTaskId = target.id;
      const requestedSignature = taskSignature(target);
      const requestId = ++requestIdRef.current;
      activeTaskIdRef.current = requestedTaskId;
      setLoadingDiff(true);
      setLoadError(null);
      setConfirming(false);

      void state
        .taskAction(requestedTaskId, "diff")
        .then((value) => {
          if (!mountedRef.current) return;
          if (requestIdRef.current !== requestId) return;
          if (activeTaskIdRef.current !== requestedTaskId) return;
          setDiff(value.diff ?? value);
          setLoadedSignature(requestedSignature);
          setLoadingDiff(false);
        })
        .catch((err: unknown) => {
          if (!mountedRef.current) return;
          if (requestIdRef.current !== requestId) return;
          if (activeTaskIdRef.current !== requestedTaskId) return;
          setDiff(null);
          setLoadedSignature(null);
          setLoadingDiff(false);
          setLoadError(err instanceof Error ? err.message : t("加载差异失败，请重试。"));
        });
    },
    [state, t],
  );

  const canApply =
    chosen != null &&
    chosen.delivery_state !== "applied" &&
    !["pending", "running", "stopping"].includes(chosen.status) &&
    !chosen.unconfirmed_effects;

  const applyDisabled =
    state.busy ||
    loadingDiff ||
    loadError != null ||
    diff == null ||
    !diffDoc ||
    diffDoc.isEmpty ||
    worktreeChanged;

  return (
    <div className={styles.panelScroll}>
      <div className={styles.sectionTitle}>
        <span>
          <GitCompare size={16} /> {t("变更交付")}
        </span>
        <span className={styles.softCount}>{t("{count} 项", { count: deliverables.length })}</span>
      </div>
      {deliverables.map((task) => (
        <button
          className={`${styles.changeRow} ${task.id === taskId ? styles.activeTask : ""}`}
          key={task.id}
          onClick={() => setTaskId(task.id)}
        >
          <strong>{task.title}</strong>
          <small>
            {t(task.delivery_state === "applied" ? "已应用" : "待应用")} ·{" "}
            {statusLabel(task.status, t)}
          </small>
        </button>
      ))}
      {!deliverables.length && (
        <div className={shared.empty}>
          <GitCompare size={24} strokeWidth={1.4} />
          <strong>{t("暂无可交付变更")}</strong>
          <p>{t("使用独立 worktree 的子 Agent 完成后，可在此检查和应用差异。")}</p>
        </div>
      )}
      {chosen && (
        <section className={styles.deliveryCard}>
          <div className={styles.detailHead}>
            <strong>{chosen.title}</strong>
          </div>
          <button
            className={shared.secondaryButton}
            disabled={state.busy || loadingDiff}
            onClick={() => loadDiff(chosen)}
          >
            <Braces size={14} />
            {diff != null ? t("重新加载差异") : t("查看差异")}
          </button>
          {(diff != null || loadingDiff || loadError != null) && (
            <DiffViewer
              diff={diff}
              document={diffDoc ?? undefined}
              title={chosen.title}
              loading={loadingDiff}
              error={loadError}
              worktreeChanged={worktreeChanged}
              onReload={() => loadDiff(chosen)}
            />
          )}
          {canApply && (
            <>
              <p className={styles.deliveryCaveat}>
                {t(
                  "应用操作以整份交付补丁为单位执行；筛选或预览单个文件不会缩小应用范围。前端无法保证审阅后工作树未被外部修改。",
                )}
              </p>
              {worktreeChanged && (
                <p className={styles.deliveryCaveat} role="alert">
                  {t("工作树已变化，旧差异预览已失效，请重新加载差异后再审阅。")}
                </p>
              )}
              {confirming && !worktreeChanged ? (
                <div className={styles.confirmRow}>
                  <p>{t("确定应用全部变更到主工作区？发生冲突时不会部分应用。")}</p>
                  <button
                    className={`${shared.ghostButton} ${shared.small}`}
                    onClick={() => setConfirming(false)}
                  >
                    {t("取消")}
                  </button>
                  <button
                    className={`${shared.button} ${shared.small}`}
                    disabled={applyDisabled}
                    onClick={() => {
                      const targetId = chosen.id;
                      if (
                        applyDisabled ||
                        loadedSignature === null ||
                        taskSignature(chosen) !== loadedSignature
                      ) {
                        setConfirming(false);
                        return;
                      }
                      void state
                        .taskAction(targetId, "apply")
                        .then(() => {
                          if (!mountedRef.current || activeTaskIdRef.current !== targetId) return;
                          setConfirming(false);
                        })
                        .catch(() => {});
                    }}
                  >
                    {t("应用全部变更")}
                  </button>
                </div>
              ) : (
                <button
                  className={shared.button}
                  disabled={applyDisabled}
                  onClick={() => {
                    if (applyDisabled) return;
                    setConfirming(true);
                  }}
                >
                  {t("应用全部变更")}
                </button>
              )}
            </>
          )}
          {chosen.delivery_state === "applied" &&
            ["completed", "stopped", "failed", "interrupted"].includes(chosen.status) &&
            (cleaning ? (
              <div className={styles.confirmRow}>
                <p>{t("确认清理已应用交付的独立工作树？不会删除主工作区中的已应用变更。")}</p>
                <button
                  className={`${shared.ghostButton} ${shared.small}`}
                  onClick={() => setCleaning(false)}
                >
                  {t("取消")}
                </button>
                <button
                  className={`${shared.dangerButton} ${shared.small}`}
                  disabled={state.busy}
                  onClick={() => {
                    const targetId = chosen.id;
                    void state
                      .taskAction(targetId, "cleanup")
                      .then(() => {
                        if (!mountedRef.current || activeTaskIdRef.current !== targetId) return;
                        setCleaning(false);
                      })
                      .catch(() => {});
                  }}
                >
                  {t("确认清理")}
                </button>
              </div>
            ) : (
              <button className={shared.secondaryButton} onClick={() => setCleaning(true)}>
                {t("清理独立工作树")}
              </button>
            ))}
        </section>
      )}
    </div>
  );
}

export function Inspector({ state, onClose, onOpenApproval }: InspectorProps) {
  const { t } = useI18n();
  const { layout, updateLayout } = usePreferences();
  const [tab, setTab] = useState<InspectorTab>(() => toInspectorTab(layout.inspectorTab));
  useEffect(() => {
    setTab(toInspectorTab(layout.inspectorTab));
  }, [layout.inspectorTab]);
  const selectTab = (next: InspectorTab) => {
    setTab(next);
    updateLayout({ inspectorTab: next });
  };
  const currentTasks = descendantTasks(state.tasks, state.sessionId);
  const rootApproval = rootSnapshot(state)?.pending_approval;
  const tabs: { key: InspectorTab; label: string; icon: React.ReactNode; count?: number }[] = [
    { key: "agents", label: "协作", icon: <Waypoints size={15} />, count: currentTasks.length },
    {
      key: "approvals",
      label: "审批",
      icon: <ShieldAlert size={15} />,
      count:
        currentTasks.filter((task) => task.status === "paused").length + (rootApproval ? 1 : 0),
    },
    { key: "changes", label: "变更", icon: <GitCompare size={15} /> },
  ];
  return (
    <aside className={styles.inspector} aria-label={t("任务检查器")}>
      <div className={styles.header}>
        <div>
          <span className={shared.eyebrow}>RUN INSPECTOR</span>
          <strong>{t("任务检查器")}</strong>
        </div>
        <button className={shared.iconButton} onClick={onClose} aria-label={t("关闭检查器")}>
          <PanelRightClose size={18} />
        </button>
      </div>
      <nav className={styles.tabs} aria-label={t("检查器视图")}>
        {tabs.map((item) => (
          <button
            key={item.key}
            onClick={() => selectTab(item.key)}
            className={tab === item.key ? styles.selectedTab : ""}
            aria-current={tab === item.key ? "page" : undefined}
            title={t(item.label)}
          >
            {item.icon}
            <span>{t(item.label)}</span>
            {item.count ? <b>{item.count}</b> : null}
          </button>
        ))}
      </nav>
      {tab === "agents" && <AgentPanel state={state} onOpenApproval={onOpenApproval} />}
      {tab === "approvals" && <ApprovalsPanel state={state} onOpenApproval={onOpenApproval} />}
      {tab === "changes" && <ChangesPanel state={state} />}
      <div className={styles.footer}>
        <ListTodo size={14} /> {t("当前线程")} {shortId(state.threadId ?? "—", 15)}
      </div>
    </aside>
  );
}
