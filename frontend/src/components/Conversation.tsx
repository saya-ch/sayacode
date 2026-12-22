import { Mark } from "./Mark";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowUp,
  Check,
  Copy,
  CornerUpLeft,
  Command,
  Download,
  FolderClosed,
  Activity,
  MessageSquare,
  Quote,
  RotateCcw,
  Settings2,
  ArrowDown,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CirclePause,
  Clock3,
  ListTodo,
  PanelLeft,
  PanelRight,
  Play,
  ShieldAlert,
  Square,
} from "lucide-react";
import type { AgentMessage, Attachment, Todo } from "../api/types";
import type { WorkspaceState } from "../state/useWorkspace";
import { agentColor, displaySessionTitle, elapsed, roleLabel, statusLabel } from "../lib/format";
import { projectConversationTimeline } from "../lib/conversationTimeline";
import {
  isComposingKeyEvent,
  parseSlashInput,
  resolveCommands,
  searchCommands,
  type ResolvedCommand,
} from "../lib/commands";
import { clearDraftIfVersion, onDraftsCleared, readDraft, saveDraft } from "../lib/drafts";
import { buildThreadMarkdownExport, downloadMarkdownFile } from "../lib/exportMarkdown";
import { descendantTasks } from "../lib/tasks";
import { projectActivity } from "../state/activity";
import shared from "../styles/shared.module.css";
import styles from "./Conversation.module.css";
import { useI18n } from "../i18n";
import { ComposerActions } from "./ComposerActions";
import { ConversationProcess } from "./ConversationProcess";
import { QueueDock } from "./QueueDock";
import { handleSlashMenuKeyDown, SlashMenu } from "./SlashMenu";

const Trajectory = lazy(() =>
  import("./Trajectory").then((module) => ({ default: module.Trajectory })),
);
const MarkdownContent = lazy(() =>
  import("./MarkdownContent").then((module) => ({ default: module.MarkdownContent })),
);

export async function validateTextAttachment(file: File): Promise<"ok" | "too_large" | "not_text"> {
  if (file.size > 32 * 1024 * 1024) return "too_large";
  if (/^(image|audio|video)\//.test(file.type) || /^(application\/(pdf|zip|gzip))$/.test(file.type))
    return "not_text";
  try {
    const content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    return content.includes("\0") ? "not_text" : "ok";
  } catch {
    return "not_text";
  }
}

interface ConversationProps {
  state: WorkspaceState;
  sidebarVisible?: boolean;
  inspectorVisible?: boolean;
  onOpenSidebar: () => void;
  onOpenInspector: () => void;
  onOpenApproval: () => void;
  onOpenProducts: (tab?: "models" | "thread" | "global") => void;
  onOpenCommandPalette?: () => void;
  onExecuteCommand?: (command: ResolvedCommand) => void;
  exportTrigger?: number;
  requestedView?: { view: "chat" | "trajectory"; seq: number } | null;
  promptInsert?: {
    text: string;
    seq: number;
    workspaceId?: string | null;
    threadId?: string | null;
  } | null;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function RunElapsed({ startedAt }: { startedAt: string }) {
  const now = useNow(true);
  return <>{elapsed(startedAt, now) || "0s"}</>;
}

export interface ChatMessageProps {
  message: AgentMessage;
  agentName: string;
  scopeKey?: string;
  previousUserText?: string | null;
  onQuote?: (text: string) => void;
  onReusePrompt?: (text: string) => void;
}

export function ChatMessage({
  message,
  agentName,
  scopeKey,
  previousUserText,
  onQuote,
  onReusePrompt,
}: ChatMessageProps) {
  const { t, language } = useI18n();
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
  const resetTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    };
  }, []);

  if (message.role === "system") return null;
  if (message.role === "context_summary") {
    return (
      <article className={styles.contextSummary} aria-label={t("上下文摘要")}>
        <details>
          <summary>{t("上下文摘要")}</summary>
          <div className={styles.markdown}>
            <Suspense fallback={<p>{message.text}</p>}>
              <MarkdownContent text={message.text} scopeKey={scopeKey} />
            </Suspense>
          </div>
        </details>
      </article>
    );
  }
  const user = message.role === "human" || message.role === "user";
  const inbox = message.role === "agent_inbox";
  const author = user ? t("你") : inbox ? t("子 Agent 通知") : agentName;
  const assistant = message.role === "ai" || message.role === "assistant";
  const intermediate = assistant && message.has_tool_calls;
  const summary = assistant ? message.reasoning_summary : null;
  const showActions = (user || assistant) && Boolean(message.text.trim());
  const copyMessage = async () => {
    if (resetTimer.current !== null) {
      window.clearTimeout(resetTimer.current);
      resetTimer.current = null;
    }
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(message.text);
      setCopyState("copied");
      resetTimer.current = window.setTimeout(() => {
        setCopyState("idle");
        resetTimer.current = null;
      }, 1600);
    } catch {
      setCopyState("failed");
      window.requestAnimationFrame(() => fallbackRef.current?.select());
    }
  };
  const body = message.text.trim() && (
    <div className={styles.markdown}>
      {inbox ? (
        <p>{message.text}</p>
      ) : (
        <Suspense fallback={<p>{message.text}</p>}>
          <MarkdownContent text={message.text} scopeKey={scopeKey} />
        </Suspense>
      )}
    </div>
  );
  return (
    <article
      aria-label={author}
      data-intermediate={intermediate || undefined}
      className={`${styles.message} ${user ? styles.userMessage : ""} ${inbox ? styles.inboxMessage : ""}`}
    >
      {showActions && (
        <div
          className={styles.messageActions}
          role="toolbar"
          aria-label={t("消息操作")}
          data-open={copyState === "failed" || undefined}
        >
          <button
            type="button"
            className={`${styles.messageActionButton} ${copyState === "failed" ? styles.messageActionError : ""}`}
            aria-label={t(
              copyState === "copied"
                ? "已复制消息"
                : copyState === "failed"
                  ? "复制失败"
                  : "复制 Markdown",
            )}
            title={t(
              copyState === "copied"
                ? "已复制消息"
                : copyState === "failed"
                  ? "复制失败"
                  : "复制 Markdown",
            )}
            onClick={() => void copyMessage()}
          >
            {copyState === "copied" ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
          </button>
          {onQuote && (
            <button
              type="button"
              className={styles.messageActionButton}
              aria-label={t("引用到输入框")}
              title={t("引用到输入框")}
              onClick={() => onQuote(message.text)}
            >
              <Quote size={14} aria-hidden="true" />
            </button>
          )}
          {user && onReusePrompt && (
            <button
              type="button"
              className={styles.messageActionButton}
              aria-label={t("放回输入框")}
              title={t("放回输入框")}
              onClick={() => onReusePrompt(message.text)}
            >
              <CornerUpLeft size={14} aria-hidden="true" />
            </button>
          )}
          {assistant && onReusePrompt && previousUserText && (
            <button
              type="button"
              className={styles.messageActionButton}
              aria-label={t("把对应提问放回输入框")}
              title={t("把对应提问放回输入框")}
              onClick={() => onReusePrompt(previousUserText)}
            >
              <RotateCcw size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      <div className={styles.messageBody}>
        {inbox && (
          <div className={styles.messageHeader}>
            <strong>{author}</strong>
            {message.created_at && (
              <time dateTime={message.created_at}>
                {new Date(message.created_at).toLocaleTimeString(
                  language === "en" ? "en-US" : "zh-CN",
                  { hour12: false },
                )}
              </time>
            )}
          </div>
        )}
        {summary && (
          <details className={styles.disclosure}>
            <summary>
              <ChevronRight size={14} aria-hidden="true" />
              {t("思考摘要")}
            </summary>
            <div className={styles.markdown}>
              <Suspense fallback={<p>{summary}</p>}>
                <MarkdownContent
                  text={summary}
                  scopeKey={scopeKey ? `${scopeKey}:summary` : undefined}
                />
              </Suspense>
            </div>
          </details>
        )}
        {intermediate && (message.text.length > 360 || message.text.split("\n").length > 6) ? (
          <details className={styles.disclosure}>
            <summary>
              <ChevronRight size={14} aria-hidden="true" />
              {t("过程说明")}
              <span>{message.text.trim().split("\n", 1)[0]}</span>
            </summary>
            {body}
          </details>
        ) : (
          body
        )}
        {copyState === "failed" && (
          <div className={styles.copyFallback} role="alert">
            <div>{t("无法访问剪贴板，请手动全选复制以下内容。")}</div>
            <textarea
              ref={fallbackRef}
              readOnly
              value={message.text}
              rows={Math.min(6, Math.max(2, message.text.split("\n").length))}
              aria-label={t("手动复制消息")}
              onFocus={(event) => event.currentTarget.select()}
            />
          </div>
        )}
      </div>
    </article>
  );
}

function TodoDock({ todos, label = "计划" }: { todos: Todo[]; label?: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (!todos.length) return null;
  const done = todos.filter((item) => item.status === "completed").length;
  const active = todos.find((item) => item.status === "in_progress");
  return (
    <section className={styles.todoDock} aria-label={t("当前计划")}>
      <button
        className={styles.todoToggle}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <ListTodo size={15} aria-hidden="true" />
        <strong>{t(label)}</strong>
        <span>
          {done}/{todos.length}
        </span>
        <span className={styles.todoCurrent}>
          {active?.content ?? t(done === todos.length ? "全部完成" : "等待开始")}
        </span>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>
      {open && (
        <ol className={styles.todoList}>
          {todos.map((todo) => (
            <li key={todo.id} data-status={todo.status}>
              {todo.status === "completed" ? (
                <CircleCheck size={14} />
              ) : todo.status === "in_progress" ? (
                <CircleDashed size={14} className={styles.todoActiveIcon} aria-hidden="true" />
              ) : (
                <CirclePause size={14} />
              )}
              <span>{todo.content}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function Conversation({
  state,
  sidebarVisible,
  inspectorVisible,
  onOpenSidebar,
  onOpenInspector,
  onOpenApproval,
  onOpenProducts,
  onOpenCommandPalette,
  onExecuteCommand,
  exportTrigger,
  requestedView,
  promptInsert,
}: ConversationProps) {
  const { t } = useI18n();
  const [view, setView] = useState<"chat" | "trajectory">("chat");
  const [showJump, setShowJump] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportIncludeReasoning, setExportIncludeReasoning] = useState(false);
  const [exportIncludeTools, setExportIncludeTools] = useState(false);
  const [exportIncludeSummary, setExportIncludeSummary] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftsRef = useRef<Record<string, string>>({});
  const [memoryOnlyKeys, setMemoryOnlyKeys] = useState<Record<string, boolean>>({});
  const draftVersions = useRef<Record<string, number>>({});
  draftsRef.current = drafts;
  const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [attachmentsByThread, setAttachmentsByThread] = useState<Record<string, Attachment[]>>({});
  const [uploadsByThread, setUploadsByThread] = useState<Record<string, number>>({});
  const [submittingByThread, setSubmittingByThread] = useState<Record<string, boolean>>({});
  const submittingThreads = useRef(new Set<string>());
  const selectedThread = useRef(state.threadId);
  const uploadGeneration = useRef(0);
  const retryIds = useRef(new Map<string, { signature: string; id: string }>());
  const chatScroll = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const composer = useRef<HTMLTextAreaElement>(null);
  const selectedTask = state.tasks.find((task) => task.thread_id === state.threadId);
  const name = selectedTask?.title || "SAYA";
  const color = selectedTask ? agentColor(selectedTask.thread_id) : "var(--agent-saya)";
  const currentStatus = state.snapshot?.status ?? "idle";
  const threadId = state.threadId;
  const workspaceId = state.workspaceId;
  const draftMapKey = threadId ? `${workspaceId ?? ""}::${threadId}` : "";
  const submitting = threadId ? Boolean(submittingByThread[threadId]) : false;
  const draft = draftMapKey ? (drafts[draftMapKey] ?? "") : "";
  const draftMemoryOnly = draftMapKey ? Boolean(memoryOnlyKeys[draftMapKey]) : false;
  const attachments = threadId ? (attachmentsByThread[threadId] ?? []) : [];
  const uploading = threadId ? (uploadsByThread[threadId] ?? 0) > 0 : false;
  const hasModel = Boolean(state.snapshot?.effective_model || state.settings?.active_profile);
  const running = currentStatus === "running";
  const runActive = running || currentStatus === "stopping";
  const canCompact = Boolean(
    threadId && !state.busy && !runActive && !state.snapshot?.pending_approval,
  );
  const hasMessages = Boolean(state.snapshot?.messages?.length);
  const slashCommands = useMemo(
    () =>
      resolveCommands({
        hasWorkspace: Boolean(workspaceId),
        hasThread: Boolean(threadId),
        hasMessages,
        hasPendingApproval: Boolean(state.snapshot?.pending_approval),
        canCompact,
        isBusy: state.busy || runActive,
      }),
    [
      workspaceId,
      threadId,
      hasMessages,
      state.snapshot?.pending_approval,
      canCompact,
      state.busy,
      runActive,
    ],
  );
  const parsedSlash = useMemo(() => parseSlashInput(draft), [draft]);
  const slashMenuOpen = Boolean(threadId && parsedSlash !== null && slashDismissedFor !== draft);
  const matchedSlashCommands = useMemo(
    () => (parsedSlash ? searchCommands(slashCommands, parsedSlash.query, t) : []),
    [parsedSlash, slashCommands, t],
  );

  // Sync React draft state when drafts are cleared from Settings -> Appearance.
  useEffect(() => {
    return onDraftsCleared(() => {
      draftsRef.current = {};
      draftVersions.current = {};
      setDrafts({});
      setMemoryOnlyKeys({});
    });
  }, []);

  // Hydrate persisted draft when switching workspace/thread
  useEffect(() => {
    if (!threadId || !workspaceId || !draftMapKey) return;
    if (Object.hasOwn(draftsRef.current, draftMapKey)) return;
    const saved = readDraft(workspaceId, threadId);
    if (!saved) return;
    draftVersions.current[draftMapKey] = saved.version;
    draftsRef.current = { ...draftsRef.current, [draftMapKey]: saved.text };
    setDrafts((current) =>
      Object.hasOwn(current, draftMapKey) ? current : { ...current, [draftMapKey]: saved.text },
    );
  }, [workspaceId, threadId, draftMapKey]);

  // Reset slash dismissal when thread switches or input stops being a slash command
  useEffect(() => {
    setSlashDismissedFor(null);
    setSlashIndex(0);
  }, [draftMapKey]);

  useEffect(() => {
    if (parsedSlash === null && slashDismissedFor !== null) {
      setSlashDismissedFor(null);
    }
  }, [parsedSlash, slashDismissedFor]);

  // Respond to external export trigger from CommandPalette
  const lastExportTrigger = useRef(exportTrigger ?? 0);
  useEffect(() => {
    if (exportTrigger && exportTrigger !== lastExportTrigger.current && state.snapshot) {
      lastExportTrigger.current = exportTrigger;
      setExportOpen(true);
    }
  }, [exportTrigger, state.snapshot]);

  // Respond to external view switch requests from CommandPalette
  const lastViewSeq = useRef(requestedView?.seq ?? 0);
  useEffect(() => {
    if (requestedView && requestedView.seq !== lastViewSeq.current) {
      lastViewSeq.current = requestedView.seq;
      setView(requestedView.view);
    }
  }, [requestedView]);

  // Reset sensitive export options when switching threads or closing the dialog.
  useEffect(() => {
    setExportIncludeReasoning(false);
    setExportIncludeTools(false);
    setExportIncludeSummary(false);
  }, [threadId]);

  const handleExportOpenChange = (nextOpen: boolean) => {
    setExportOpen(nextOpen);
    if (!nextOpen) {
      setExportIncludeReasoning(false);
      setExportIncludeTools(false);
      setExportIncludeSummary(false);
    }
  };

  // Respond to external prompt template insertions from CommandPalette without overwriting draft.
  const lastPromptSeq = useRef(promptInsert?.seq ?? 0);
  useEffect(() => {
    if (!promptInsert || promptInsert.seq === lastPromptSeq.current || !threadId || !draftMapKey) {
      return;
    }
    if (
      (promptInsert.threadId !== undefined && promptInsert.threadId !== threadId) ||
      (promptInsert.workspaceId !== undefined && promptInsert.workspaceId !== workspaceId)
    ) {
      return;
    }
    lastPromptSeq.current = promptInsert.seq;
    const area = composer.current;
    const template = promptInsert.text;
    const existing =
      draftsRef.current[draftMapKey] ??
      (workspaceId ? (readDraft(workspaceId, threadId)?.text ?? "") : "");
    let next: string;
    let nextCursor: number;
    if (
      area &&
      document.activeElement === area &&
      typeof area.selectionStart === "number" &&
      typeof area.selectionEnd === "number"
    ) {
      const start = area.selectionStart;
      const end = area.selectionEnd;
      const before = existing.slice(0, start);
      const after = existing.slice(end);
      const sepBefore = before.length > 0 && !/\s$/.test(before) ? "\n\n" : "";
      const sepAfter = after.length > 0 && !/^\s/.test(after) ? "\n\n" : "";
      next = `${before}${sepBefore}${template}${sepAfter}${after}`;
      nextCursor = before.length + sepBefore.length + template.length;
    } else {
      next = existing.trim() ? `${existing.trimEnd()}\n\n${template}` : template;
      nextCursor = next.length;
    }
    retryIds.current.delete(threadId);
    if (workspaceId) {
      const saved = saveDraft(workspaceId, threadId, next);
      draftVersions.current[draftMapKey] = saved.version;
      const isMemOnly = !saved.persisted && next !== "";
      setMemoryOnlyKeys((prev) =>
        Boolean(prev[draftMapKey]) === isMemOnly ? prev : { ...prev, [draftMapKey]: isMemOnly },
      );
    }
    draftsRef.current = { ...draftsRef.current, [draftMapKey]: next };
    setDrafts((current) => ({ ...current, [draftMapKey]: next }));
    setSlashDismissedFor(null);
    window.requestAnimationFrame(() => {
      const el = composer.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextCursor, nextCursor);
    });
  }, [promptInsert, threadId, workspaceId, draftMapKey]);
  const canSteerQueue =
    !["paused", "stopping", "stopped", "interrupted"].includes(currentStatus) &&
    !state.snapshot?.pending_approval;
  const rootSnapshot =
    state.parentSnapshot?.thread_id === state.sessionId
      ? state.parentSnapshot
      : state.snapshot?.thread_id === state.sessionId
        ? state.snapshot
        : null;
  const descendants = descendantTasks(state.tasks, state.sessionId);
  const childrenRunning = descendants.some((task) =>
    ["pending", "running", "stopping"].includes(task.status),
  );
  const childrenCanStop = descendants.some((task) => ["pending", "running"].includes(task.status));
  const canStopFamily =
    Boolean(state.sessionId) &&
    (["running", "stopping"].includes(rootSnapshot?.status ?? "") || childrenRunning);
  const familyStopping =
    rootSnapshot?.status === "stopping" ||
    (rootSnapshot?.status !== "running" && childrenRunning && !childrenCanStop);
  const hasComposerContent = Boolean(draft.trim() || attachments.length > 0);
  const canResumeChild = Boolean(
    selectedTask &&
    rootSnapshot &&
    !["stopped", "stopping"].includes(rootSnapshot.status) &&
    (["stopped", "interrupted"].includes(selectedTask.status) ||
      (selectedTask.status === "idle" && selectedTask.last_outcome === "stopped")),
  );
  let composerAction: "send" | "stop" | "resume-session" | "resume-child" = "send";
  if (!hasComposerContent) {
    if (rootSnapshot?.status === "stopped") composerAction = "resume-session";
    else if (canStopFamily) composerAction = "stop";
    else if (canResumeChild) composerAction = "resume-child";
  }
  const activeSlashCommand =
    slashMenuOpen && matchedSlashCommands.length > 0
      ? matchedSlashCommands[Math.min(Math.max(slashIndex, 0), matchedSlashCommands.length - 1)]
      : null;
  const canExecuteActiveSlash = Boolean(activeSlashCommand && !activeSlashCommand.disabled);
  const canSend = Boolean(
    threadId && hasComposerContent && !state.busy && !submitting && !uploading && hasModel,
  );

  useLayoutEffect(() => {
    selectedThread.current = threadId;
    uploadGeneration.current += 1;
  }, [threadId]);

  const updateDraft = (value: string) => {
    if (!threadId || !draftMapKey) return;
    retryIds.current.delete(threadId);
    if (workspaceId) {
      const saved = saveDraft(workspaceId, threadId, value);
      draftVersions.current[draftMapKey] = saved.version;
      const isMemOnly = !saved.persisted && value !== "";
      setMemoryOnlyKeys((prev) =>
        Boolean(prev[draftMapKey]) === isMemOnly ? prev : { ...prev, [draftMapKey]: isMemOnly },
      );
    }
    draftsRef.current = { ...draftsRef.current, [draftMapKey]: value };
    setDrafts((current) => ({ ...current, [draftMapKey]: value }));
  };

  const handleSelectSlashCommand = (command: ResolvedCommand) => {
    if (!threadId || !draftMapKey) return;
    if (command.promptTemplateKey) {
      const template = t(command.promptTemplateKey);
      const trailing = parsedSlash?.trailingArgs.trim() ?? "";
      const next = trailing ? `${template}${trailing}` : template;
      updateDraft(next);
      setSlashDismissedFor(null);
      window.requestAnimationFrame(() => composer.current?.focus());
      return;
    }
    if (command.requiresConfirm) {
      // Keep the draft intact so cancelling the confirmation dialog never wipes user input.
      setSlashDismissedFor(draft);
      if (onExecuteCommand) onExecuteCommand(command);
      return;
    }
    // Clear the slash text without sending and delegate action to parent
    updateDraft("");
    setSlashDismissedFor(null);
    if (command.id === "chat") {
      setView("chat");
    } else if (command.id === "trace") {
      setView("trajectory");
    } else if (command.id === "export") {
      if (state.snapshot) setExportOpen(true);
    } else if (onExecuteCommand) {
      onExecuteCommand(command);
    } else if (command.id === "settings") {
      onOpenProducts("global");
    } else if (command.id === "model") {
      onOpenProducts("models");
    }
  };

  const appendQuoteToDraft = (text: string) => {
    if (!threadId || !draftMapKey) return;
    const quoted = text
      .split("\n")
      .map((line) => (line ? `> ${line}` : ">"))
      .join("\n");
    const existing = draftsRef.current[draftMapKey] ?? "";
    const next = existing.trim() ? `${existing.trimEnd()}\n\n${quoted}\n` : `${quoted}\n`;
    updateDraft(next);
    window.requestAnimationFrame(() => composer.current?.focus());
  };

  const reusePromptInDraft = (text: string) => {
    if (!threadId || !draftMapKey) return;
    const existing = draftsRef.current[draftMapKey] ?? "";
    const next = existing.trim() ? `${existing.trimEnd()}\n\n${text}` : text;
    updateDraft(next);
    window.requestAnimationFrame(() => composer.current?.focus());
  };

  const exportPreview = useMemo(() => {
    if (!exportOpen || !state.snapshot) return null;
    return buildThreadMarkdownExport({
      title: selectedTask
        ? `${roleLabel(selectedTask.role, t)} · ${name}`
        : displaySessionTitle(state.snapshot.title, t),
      threadId: state.snapshot.thread_id,
      messages: state.snapshot.messages,
      status: state.snapshot.status,
      includeReasoning: exportIncludeReasoning,
      includeTools: exportIncludeTools,
      includeContextSummary: exportIncludeSummary,
      t,
    });
  }, [
    exportOpen,
    exportIncludeReasoning,
    exportIncludeTools,
    exportIncludeSummary,
    name,
    selectedTask,
    state.snapshot,
    t,
  ]);

  const ownEvents = useMemo(
    () => state.liveEvents.filter((event) => event.thread_id === threadId),
    [state.liveEvents, threadId],
  );
  const activityGroups = useMemo(
    () => projectActivity(state.snapshot?.activity ?? [], ownEvents),
    [state.snapshot?.activity, ownEvents],
  );
  const timelineRows = useMemo(
    () =>
      projectConversationTimeline({
        messages: state.snapshot?.messages ?? [],
        groups: activityGroups,
        activeRun: state.snapshot?.active_run,
        intermediate: state.intermediateReplies,
      }),
    [
      state.snapshot?.messages,
      state.snapshot?.active_run,
      activityGroups,
      state.intermediateReplies,
    ],
  );
  const rowCount = timelineRows.length + (state.liveText ? 1 : 0);
  const previousUserTexts = useMemo(() => {
    const result: (string | null)[] = [];
    let lastUser: string | null = null;
    for (const row of timelineRows) {
      if (row.kind === "message" && (row.message.role === "human" || row.message.role === "user")) {
        lastUser = row.message.text.trim() ? row.message.text : null;
        result.push(null);
      } else {
        result.push(lastUser);
      }
    }
    return result;
  }, [timelineRows]);
  const activeProcessItems = timelineRows.reduce(
    (count, row) => (row.kind === "process" && row.active ? row.items.length : count),
    0,
  );
  const messageVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => chatScroll.current,
    estimateSize: () => 120,
    getItemKey: (index) => timelineRows[index]?.key ?? "live-response",
    overscan: 5,
    useFlushSync: false,
  });

  useEffect(() => {
    if (view !== "chat" || !rowCount || !followLatest.current) return;
    const frame = requestAnimationFrame(() =>
      messageVirtualizer.scrollToIndex(rowCount - 1, { align: "end" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [rowCount, activeProcessItems, state.liveText, view, messageVirtualizer]);

  useEffect(() => {
    followLatest.current = true;
    setShowJump(false);
  }, [threadId, view]);

  useEffect(() => {
    if (view !== "chat" || !followLatest.current) return;
    const frame = requestAnimationFrame(() => {
      const element = chatScroll.current;
      if (element) element.scrollTop = element.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [state.liveEvents.length, view]);

  const submit = () => {
    if (!threadId || !draftMapKey || submittingThreads.current.has(threadId)) return;
    if (slashMenuOpen && matchedSlashCommands.length > 0) {
      const clamped = Math.min(Math.max(slashIndex, 0), matchedSlashCommands.length - 1);
      const current = matchedSlashCommands[clamped];
      if (current && !current.disabled) {
        handleSelectSlashCommand(current);
      }
      return;
    }
    const text = draft.trim();
    if ((!text && !attachments.length) || !canSend) return;
    const ownerWorkspace = workspaceId;
    const ownerThread = threadId;
    const ownerKey = draftMapKey;
    const submittedVersion =
      draftVersions.current[ownerKey] ??
      (ownerWorkspace ? readDraft(ownerWorkspace, ownerThread)?.version : undefined) ??
      0;
    const selected = attachments;
    const signature = JSON.stringify([text, selected.map((item) => item.id)]);
    const retry = retryIds.current.get(ownerThread);
    const messageId = retry?.signature === signature ? retry.id : crypto.randomUUID();
    retryIds.current.set(ownerThread, { signature, id: messageId });
    submittingThreads.current.add(ownerThread);
    setSubmittingByThread((current) => ({ ...current, [ownerThread]: true }));
    setDrafts((current) => ({ ...current, [ownerKey]: "" }));
    setAttachmentsByThread((current) => ({ ...current, [ownerThread]: [] }));
    void state
      .send(
        text,
        selected.map((item) => item.id),
        messageId,
      )
      .then(() => {
        if (retryIds.current.get(ownerThread)?.id === messageId) {
          retryIds.current.delete(ownerThread);
        }
        // Only clear persisted draft if user has not typed a newer version while sending
        if (ownerWorkspace && submittedVersion > 0) {
          clearDraftIfVersion(ownerWorkspace, ownerThread, submittedVersion);
        }
      })
      .catch(() => {
        setDrafts((current) =>
          (current[ownerKey] ?? "") === "" ? { ...current, [ownerKey]: text } : current,
        );
        setAttachmentsByThread((current) => ({ ...current, [ownerThread]: selected }));
      })
      .finally(() => {
        submittingThreads.current.delete(ownerThread);
        setSubmittingByThread((current) => ({ ...current, [ownerThread]: false }));
      });
  };

  const addFiles = async (files: FileList | File[]) => {
    if (!threadId) return;
    const owner = threadId;
    const generation = uploadGeneration.current;
    const discard = state.discardAttachment;
    retryIds.current.delete(owner);
    setUploadsByThread((current) => ({ ...current, [owner]: (current[owner] ?? 0) + 1 }));
    try {
      const chosen = Array.from(files);
      for (const file of chosen) {
        if (selectedThread.current !== owner || uploadGeneration.current !== generation) return;
        const result = await validateTextAttachment(file);
        if (result !== "ok") {
          throw new Error(
            `${file.name}：${t(
              result === "too_large" ? "单个文件不能超过 32 MiB" : "只支持 UTF-8 文本文件",
            )}`,
          );
        }
      }
      for (const file of chosen) {
        if (selectedThread.current !== owner || uploadGeneration.current !== generation) break;
        const uploaded = await state.uploadAttachment(file);
        if (selectedThread.current !== owner || uploadGeneration.current !== generation) {
          await discard(uploaded.id).catch(() => {});
          continue;
        }
        setAttachmentsByThread((current) => ({
          ...current,
          [owner]: [...(current[owner] ?? []), uploaded],
        }));
      }
    } finally {
      setUploadsByThread((current) => ({
        ...current,
        [owner]: Math.max(0, (current[owner] ?? 1) - 1),
      }));
    }
  };
  const removeAttachment = async (id: string) => {
    if (!threadId) return;
    const owner = threadId;
    await state.discardAttachment(id);
    retryIds.current.delete(owner);
    setAttachmentsByThread((current) => ({
      ...current,
      [owner]: (current[owner] ?? []).filter((item) => item.id !== id),
    }));
  };

  const activityCount =
    (state.snapshot?.activity?.length ?? 0) +
    state.liveEvents.filter((item) => item.type !== "assistant.delta").length;
  const activeChildren = descendants.filter((task) => task.status === "running").length;
  const landing =
    view === "chat" &&
    !rowCount &&
    !selectedTask &&
    currentStatus === "idle" &&
    (!threadId || !!state.snapshot);
  return (
    <main className={styles.main} data-landing={landing} aria-label={t("Agent 对话")}>
      <header className={styles.header}>
        {!sidebarVisible && (
          <button
            className={shared.iconButton}
            data-control="open-sidebar"
            onClick={onOpenSidebar}
            aria-label={t("打开工作区列表")}
          >
            <PanelLeft size={19} />
          </button>
        )}
        <div className={styles.headerTitle}>
          <div className={styles.breadcrumb}>
            <FolderClosed size={15} aria-hidden="true" />
            <span>
              {state.workspaces.find((item) => item.id === state.workspaceId)?.name ?? t("未选择")}
            </span>
            {selectedTask && (
              <>
                <ChevronRight size={13} />
                <span>SAYA</span>
              </>
            )}
          </div>
          <h1>
            <ChevronRight size={14} />
            <span>
              {selectedTask
                ? roleLabel(selectedTask.role, t) + " · " + name
                : displaySessionTitle(state.snapshot?.title, t)}
            </span>
          </h1>
        </div>
        <div className={styles.viewTabs} role="tablist" aria-label={t("对话视图")}>
          <button
            role="tab"
            aria-selected={view === "chat"}
            className={view === "chat" ? styles.selectedTab : ""}
            onClick={() => setView("chat")}
          >
            <MessageSquare aria-hidden="true" size={15} />
            {t("对话")}
          </button>
          <button
            role="tab"
            aria-selected={view === "trajectory"}
            className={view === "trajectory" ? styles.selectedTab : ""}
            onClick={() => setView("trajectory")}
          >
            <Activity aria-hidden="true" size={15} />
            {t("运行轨迹")}
            {activityCount > 0 && <span>{activityCount}</span>}
          </button>
        </div>

        <div className={styles.headerActions}>
          {currentStatus !== "idle" && (
            <span className={styles.runBadge} data-status={currentStatus}>
              <span className={shared.statusDot} data-status={currentStatus} />
              {statusLabel(currentStatus, t)}
              {runActive && state.snapshot?.active_run?.started_at && (
                <b>
                  <RunElapsed startedAt={state.snapshot.active_run.started_at} />
                </b>
              )}
            </span>
          )}
          {onOpenCommandPalette && (
            <button
              type="button"
              className={shared.iconButton}
              aria-label={t("打开命令面板")}
              title={t("打开命令面板")}
              onClick={onOpenCommandPalette}
            >
              <Command size={17} />
            </button>
          )}
          {state.snapshot && (
            <button
              type="button"
              className={shared.iconButton}
              aria-label={t("导出当前线程")}
              title={t("导出当前线程")}
              onClick={() => handleExportOpenChange(true)}
            >
              <Download size={17} />
            </button>
          )}
          <button
            className={shared.iconButton}
            aria-label={t("打开设置")}
            title={t("当前会话设置")}
            onClick={() => onOpenProducts()}
          >
            <Settings2 size={17} />
          </button>
          <button
            className={`${shared.iconButton} ${styles.inspectorButton}`}
            data-control="open-inspector"
            onClick={onOpenInspector}
            aria-expanded={!!inspectorVisible}
            title={t("任务检查器")}
            aria-label={t("打开 Agent 检查器")}
          >
            <PanelRight size={19} />
          </button>
        </div>
      </header>

      <div className={styles.contentArea}>
        {view === "chat" ? (
          <div className={styles.chatPane}>
            <div
              ref={chatScroll}
              className={styles.chatScroll}
              role="tabpanel"
              aria-label={t("对话")}
              onScroll={(event) => {
                const element = event.currentTarget;
                const atBottom =
                  element.scrollHeight - element.scrollTop - element.clientHeight < 120;
                followLatest.current = atBottom;
                setShowJump(!atBottom);
              }}
            >
              <div className={styles.chatContent}>
                {landing ? null : !state.snapshot ? (
                  <div className={shared.empty}>{t("正在读取会话…")}</div>
                ) : (
                  <div
                    className={styles.virtualCanvas}
                    style={{ height: messageVirtualizer.getTotalSize() }}
                  >
                    {messageVirtualizer.getVirtualItems().map((item) => {
                      const row = timelineRows[item.index];
                      return (
                        <div
                          key={item.key}
                          ref={messageVirtualizer.measureElement}
                          data-index={item.index}
                          className={styles.virtualRow}
                          style={{ transform: `translateY(${item.start}px)` }}
                        >
                          {row?.kind === "message" ? (
                            <ChatMessage
                              message={row.message}
                              agentName={name}
                              scopeKey={`${threadId}:${row.message.id}`}
                              previousUserText={previousUserTexts[item.index] ?? null}
                              onQuote={appendQuoteToDraft}
                              onReusePrompt={reusePromptInDraft}
                            />
                          ) : row?.kind === "process" ? (
                            <ConversationProcess
                              row={row}
                              activeRun={state.snapshot?.active_run}
                              runStatus={currentStatus}
                            />
                          ) : (
                            <article
                              className={styles.streamingText}
                              aria-live="polite"
                              aria-label={runActive ? name + " · " + t("正在回复") : name}
                            >
                              {state.liveText}
                            </article>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
            {showJump && rowCount > 0 && (
              <button
                type="button"
                className={styles.jumpToLatest}
                onClick={() => {
                  followLatest.current = true;
                  setShowJump(false);
                  const element = chatScroll.current;
                  if (element) element.scrollTop = element.scrollHeight;
                }}
              >
                <ArrowDown size={14} aria-hidden="true" /> {t("回到最新")}
              </button>
            )}
          </div>
        ) : (
          <div role="tabpanel" className={styles.trajectoryPane}>
            <Suspense fallback={<div className={shared.empty}>{t("正在读取轨迹…")}</div>}>
              <Trajectory
                activity={state.snapshot?.activity ?? []}
                liveEvents={state.liveEvents}
                agentName={name}
                agentColor={color}
              />
            </Suspense>
          </div>
        )}
      </div>

      <div className={styles.bottom}>
        {landing && (
          <div className={styles.intro}>
            <Mark />
            {!threadId && (
              <button
                className={shared.button}
                disabled={state.busy}
                onClick={() =>
                  state.workspaceId ? void state.newSession().catch(() => {}) : onOpenSidebar()
                }
              >
                {t(state.workspaceId ? "新建会话" : "打开工作区列表")}
              </button>
            )}
          </div>
        )}
        <div className={styles.bottomExtras}>
          {state.streamResynced && (
            <div className={styles.streamNotice} role="status">
              {t("实时片段已重同步，完整回答以检查点为准。")}
            </div>
          )}
          {state.snapshot?.pending_approval && (
            <button className={styles.approvalCallout} onClick={onOpenApproval}>
              <ShieldAlert size={18} />
              <span>
                <strong>
                  {t("{count} 个操作等待批准", {
                    count: state.snapshot.pending_approval.actions.length,
                  })}
                </strong>
                <small>{t("逐项查看工具名称与参数后继续")}</small>
              </span>
              <ChevronRight size={16} />
            </button>
          )}
          <TodoDock
            todos={
              state.parentSnapshot?.thread_id === state.sessionId
                ? state.parentSnapshot.todos
                : state.snapshot?.thread_id === state.sessionId
                  ? state.snapshot.todos
                  : []
            }
            label="SAYA 计划"
          />
          {selectedTask && Boolean(state.snapshot?.todos.length) && (
            <TodoDock todos={state.snapshot?.todos ?? []} label={t("{name} 计划", { name })} />
          )}
          <QueueDock
            rows={state.snapshot?.queued_messages ?? []}
            busy={state.busy}
            canSteer={canSteerQueue}
            blockedReason={
              !canSteerQueue ? t("会话已暂停或停止，处理审批或恢复后才会发送。") : undefined
            }
            onSteer={state.steerQueuedMessage}
            onEdit={state.editQueuedMessage}
            onDelete={state.removeQueuedMessage}
          />
        </div>
        <div className={styles.composerFrame} style={{ position: "relative" }}>
          <SlashMenu
            id="composer-slash-menu"
            open={slashMenuOpen}
            query={parsedSlash?.query ?? ""}
            commands={slashCommands}
            activeIndex={slashIndex}
            onActiveIndexChange={setSlashIndex}
            onSelect={handleSelectSlashCommand}
            onDismiss={() => setSlashDismissedFor(draft)}
          />
          <label className={styles.composerLabel} htmlFor="agent-composer">
            {t("发送给")} <strong style={{ color }}>{name}</strong>
            {selectedTask && <span>· {t("子 Agent 后续指令")}</span>}
          </label>
          <textarea
            id="agent-composer"
            title={t("描述任务，Enter 发送 · Shift+Enter 换行")}
            ref={composer}
            value={draft}
            aria-controls={slashMenuOpen ? "composer-slash-menu" : undefined}
            aria-expanded={slashMenuOpen || undefined}
            onChange={(event) => updateDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                handleSlashMenuKeyDown(event, {
                  open: slashMenuOpen,
                  items: matchedSlashCommands,
                  activeIndex: slashIndex,
                  onActiveIndexChange: setSlashIndex,
                  onSelect: handleSelectSlashCommand,
                  onDismiss: () => setSlashDismissedFor(draft),
                })
              ) {
                return;
              }
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !isComposingKeyEvent(event.nativeEvent)
              ) {
                event.preventDefault();
                submit();
              }
            }}
            placeholder={t(
              !state.threadId
                ? "请先选择会话"
                : currentStatus === "stopping"
                  ? "正在停止；发送后会先进入队列"
                  : state.snapshot?.pending_approval
                    ? "等待审批；发送后会先进入队列"
                    : currentStatus === "stopped"
                      ? "会话已停止；恢复后处理排队消息"
                      : running
                        ? "运行中发送会先进入队列"
                        : "描述任务，或添加文件作为上下文…",
            )}
            disabled={!state.threadId || submitting}
            rows={2}
          />
          {draftMemoryOnly && (
            <p className={styles.uploadStatus} role="status">
              {t("草稿当前仅保存在内存中，刷新页面后可能丢失。")}
            </p>
          )}
          {uploading && (
            <p className={styles.uploadStatus} role="status">
              {t("正在上传文件…")}
            </p>
          )}
          <div className={styles.composerBottom}>
            <ComposerActions
              state={state}
              attachments={attachments}
              onAddFiles={addFiles}
              onRemoveAttachment={removeAttachment}
              onOpenSettings={() => onOpenProducts("models")}
            />
            {composerAction === "stop" ? (
              <button
                type="button"
                className={`${shared.dangerButton} ${styles.sendButton}`}
                onClick={() => void state.stopSession().catch(() => {})}
                disabled={state.busy || familyStopping}
                aria-label={t("停止本会话及全部子 Agent")}
                title={t("停止本会话及全部子 Agent")}
              >
                <Square size={16} strokeWidth={2.5} aria-hidden="true" />
              </button>
            ) : composerAction === "resume-session" ? (
              <button
                type="button"
                className={`${shared.button} ${styles.sendButton}`}
                onClick={() => void state.resumeSession().catch(() => {})}
                disabled={state.busy}
                aria-label={t(rootSnapshot?.pending_steps ? "继续原运行" : "恢复会话")}
                title={t(rootSnapshot?.pending_steps ? "继续原运行" : "恢复会话")}
              >
                <Play size={17} strokeWidth={2.5} aria-hidden="true" />
              </button>
            ) : composerAction === "resume-child" && selectedTask ? (
              <button
                type="button"
                className={`${shared.button} ${styles.sendButton}`}
                onClick={() => void state.taskAction(selectedTask.id, "resume").catch(() => {})}
                disabled={state.busy}
                aria-label={t("恢复子 Agent")}
                title={`${t("恢复子 Agent")}：${name}`}
              >
                <Play size={17} strokeWidth={2.5} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className={`${shared.button} ${styles.sendButton}`}
                onClick={submit}
                disabled={!(canSend || canExecuteActiveSlash)}
                aria-label={t("发送消息")}
                title={running ? t("排队发送") : t("发送消息")}
              >
                <ArrowUp size={17} strokeWidth={2.5} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        {landing && threadId && (
          <div className={styles.starters}>
            {(
              [
                ["</>", "了解项目", "梳理当前项目的目录结构、核心模块和运行入口。"],
                ["[!]", "排查问题", "请帮我定位并修复以下问题："],
                ["+/-", "审查改动", "审查当前工作区的代码改动，指出潜在问题和缺失的测试。"],
              ] as const
            ).map(([glyph, label, prompt]) => (
              <button
                key={label}
                disabled={!!draft}
                onClick={() => {
                  updateDraft(t(prompt));
                  composer.current?.focus();
                }}
              >
                <span className={shared.glyph} aria-hidden="true">
                  {glyph}
                </span>
                {t(label)}
              </button>
            ))}
          </div>
        )}
        <div className={styles.statusBar}>
          {(!sidebarVisible || state.connection !== "connected") && (
            <span role="status" aria-live="polite" aria-atomic="true">
              <span
                className={shared.statusDot}
                data-status={state.connection === "connected" ? "connected" : "paused"}
                aria-hidden="true"
              />
              {t(state.connection === "connected" ? "事件已连接" : "事件重连中")}
            </span>
          )}
          {activeChildren > 0 && (
            <span>{t("{count} 个子 Agent 运行中", { count: activeChildren })}</span>
          )}
          <span className={styles.protocol}>
            {state.snapshot?.effective_protocol ?? t("未配置协议")}
          </span>
          {runActive && state.snapshot?.active_run?.started_at && (
            <span>
              <Clock3 size={12} /> {t("本轮运行")}{" "}
              <RunElapsed startedAt={state.snapshot.active_run.started_at} />
            </span>
          )}
        </div>
      </div>
      <Dialog.Root open={exportOpen} onOpenChange={handleExportOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className={styles.exportOverlay} />
          <Dialog.Content className={styles.exportDialog}>
            <Dialog.Title>{t("导出当前线程")}</Dialog.Title>
            <Dialog.Description className={styles.exportDescription}>
              {t("仅导出当前线程已确认的快照记录，在本地生成 Markdown 文件。")}
            </Dialog.Description>
            <div className={styles.exportOptions}>
              <label className={styles.exportOption}>
                <input
                  type="checkbox"
                  checked={exportIncludeReasoning}
                  onChange={(event) => setExportIncludeReasoning(event.target.checked)}
                />
                <span>{t("包含公开思考摘要")}</span>
              </label>
              <label className={styles.exportOption}>
                <input
                  type="checkbox"
                  checked={exportIncludeTools}
                  onChange={(event) => setExportIncludeTools(event.target.checked)}
                />
                <span>{t("包含工具调用记录")}</span>
              </label>
              <label className={styles.exportOption}>
                <input
                  type="checkbox"
                  checked={exportIncludeSummary}
                  onChange={(event) => setExportIncludeSummary(event.target.checked)}
                />
                <span>{t("包含上下文摘要")}</span>
              </label>
            </div>
            {exportPreview && (
              <>
                <div className={styles.exportWarnings} role="note">
                  <ul>
                    {exportPreview.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
                <p className={styles.exportMeta}>
                  {exportPreview.filename} ·{" "}
                  {t("{count} 条记录", { count: exportPreview.messageCount })}
                </p>
              </>
            )}
            <div className={styles.exportFooter}>
              <button
                type="button"
                className={shared.secondaryButton}
                onClick={() => setExportOpen(false)}
              >
                {t("取消")}
              </button>
              <button
                type="button"
                className={shared.button}
                disabled={!exportPreview}
                onClick={() => {
                  if (!exportPreview) return;
                  downloadMarkdownFile(exportPreview.filename, exportPreview.markdown);
                  setExportOpen(false);
                }}
              >
                <Download size={14} aria-hidden="true" />
                {t("导出 Markdown")}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
}
