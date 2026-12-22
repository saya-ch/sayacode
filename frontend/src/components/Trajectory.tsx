import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDownToLine,
  Check,
  ChevronDown,
  ChevronRight,
  CirclePause,
  Clock3,
  Command,
  LoaderCircle,
  Search,
  TriangleAlert,
  X,
} from "lucide-react";
import type { Activity, StreamEvent } from "../api/types";
import { elapsed } from "../lib/format";
import {
  activityTarget,
  projectActivity,
  type ActivityGroup,
  type ActivityKind,
  type ActivityStep,
} from "../state/activity";
import { useI18n, type Translate } from "../i18n";
import shared from "../styles/shared.module.css";
import styles from "./Trajectory.module.css";

type Focus = "all" | ActivityKind | "failed" | "running";

interface GroupStats {
  durationMs: number | null;
  modelCount: number;
  toolCount: number;
  failedCount: number;
  runningCount: number;
}

type VisibleRow =
  | {
      kind: "heading";
      id: string;
      group: ActivityGroup;
      stats: GroupStats;
      visibleCount: number;
      collapsed: boolean;
    }
  | { kind: "step"; id: string; step: ActivityStep };

const PREVIEW_LIMIT = 2400;

const filters: { key: Focus; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "tool", label: "工具" },
  { key: "model", label: "模型" },
  { key: "approval", label: "审批" },
  { key: "task", label: "子 Agent" },
  { key: "failed", label: "失败" },
  { key: "running", label: "运行中" },
];

function label(step: ActivityStep, t: Translate): string {
  if (step.kind === "tool") return step.name ?? t("工具调用");
  if (step.kind === "model") return t("模型请求");
  const names: Record<string, string> = {
    "approval.requested": "等待批准",
    "task.updated": "子 Agent 状态",
    "task.completed": "子 Agent 完成",
    hook: "Hook",
  };
  return t(names[step.type] ?? step.type.replaceAll(".", " · "));
}

function statusLabel(status: ActivityStep["status"], t: Translate): string {
  const names = {
    pending: "待开始",
    running: "运行中",
    completed: "已完成",
    failed: "失败",
    paused: "等待批准",
    stopped: "已停止",
    unknown: "状态待确认",
  };
  return t(names[status]);
}

function icon(step: ActivityStep) {
  if (step.status === "failed") return <TriangleAlert size={15} />;
  if (step.status === "completed") return <Check size={15} />;
  if (step.status === "paused") return <CirclePause size={15} />;
  if (step.status === "running") return <LoaderCircle size={15} />;
  return <Command size={15} />;
}

function time(value: string | null, language: string): string {
  if (!value) return "";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? ""
    : parsed.toLocaleTimeString(language === "en" ? "en-US" : "zh-CN", { hour12: false });
}

function formatDuration(value: number | null): string | null {
  if (value == null || !Number.isFinite(value) || value < 0) return null;
  return value < 1000 ? `${Math.round(value)}ms` : `${(value / 1000).toFixed(1)}s`;
}

function serializeValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function extractUsageSummary(step: ActivityStep, t: Translate): string | null {
  if (step.kind !== "model") return null;
  const usage =
    step.data.usage && typeof step.data.usage === "object" && !Array.isArray(step.data.usage)
      ? (step.data.usage as Record<string, unknown>)
      : null;
  const total =
    usage && typeof usage.total_tokens === "number"
      ? usage.total_tokens
      : typeof step.data.total_tokens === "number"
        ? step.data.total_tokens
        : null;
  const input =
    usage && typeof usage.input_tokens === "number"
      ? usage.input_tokens
      : typeof step.data.input_tokens === "number"
        ? step.data.input_tokens
        : null;
  const output =
    usage && typeof usage.output_tokens === "number"
      ? usage.output_tokens
      : typeof step.data.output_tokens === "number"
        ? step.data.output_tokens
        : null;
  if (total != null) return `${total} tok`;
  if (input != null || output != null) {
    return `${input != null ? input : t("未知")} / ${output != null ? output : t("未知")} tok`;
  }
  return t("用量未知");
}

function computeGroupStats(group: ActivityGroup): GroupStats {
  let modelCount = 0;
  let toolCount = 0;
  let failedCount = 0;
  let runningCount = 0;
  let knownDurationSum = 0;
  let hasKnownStepDuration = false;

  for (const step of group.steps) {
    if (step.kind === "model") modelCount += 1;
    if (step.kind === "tool") toolCount += 1;
    if (step.status === "failed") failedCount += 1;
    if (step.status === "running") runningCount += 1;
    if (
      typeof step.durationMs === "number" &&
      Number.isFinite(step.durationMs) &&
      step.durationMs >= 0
    ) {
      knownDurationSum += step.durationMs;
      hasKnownStepDuration = true;
    }
  }

  let durationMs: number | null = null;
  if (group.at && group.endedAt) {
    const start = new Date(group.at).getTime();
    const end = new Date(group.endedAt).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      durationMs = end - start;
    }
  }
  if (durationMs == null && hasKnownStepDuration) {
    durationMs = knownDurationSum;
  }

  return { durationMs, modelCount, toolCount, failedCount, runningCount };
}

function matchesFocus(step: ActivityStep, focus: Focus): boolean {
  if (focus === "all") return true;
  if (focus === "failed") return step.status === "failed";
  if (focus === "running") return step.status === "running";
  return step.kind === focus;
}

function matchesQuery(step: ActivityStep, query: string, t: Translate): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  const target = activityTarget(step) ?? "";
  const error = typeof step.data.error === "string" ? step.data.error : "";
  const haystack = [step.name ?? "", label(step, t), step.type, step.summary ?? "", target, error]
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

function RunningDuration({ at }: { at: string | null }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <>{elapsed(at, now) || "0s"}</>;
}

function LazyDetailSection({
  title,
  value,
  isExpanded,
  onToggleExpand,
}: {
  title: string;
  value: unknown;
  isExpanded: boolean;
  onToggleExpand: () => void;
}) {
  const { t } = useI18n();
  const raw = useMemo(() => serializeValue(value), [value]);
  const isHuge = raw.length > PREVIEW_LIMIT;
  const displayed = isHuge && !isExpanded ? `${raw.slice(0, PREVIEW_LIMIT)}\n…` : raw;

  return (
    <div className={styles.detailSection}>
      <div className={styles.detailHeader}>
        <strong>{title}</strong>
        {isHuge && (
          <button type="button" className={styles.expandPayload} onClick={onToggleExpand}>
            {isExpanded ? t("收起内容") : t("展开全部（{count} 字符）", { count: raw.length })}
          </button>
        )}
      </div>
      <pre>{displayed}</pre>
    </div>
  );
}

function details(
  step: ActivityStep,
  t: Translate,
): { key: string; title: string; value: unknown }[] {
  const { tool_input, tool_output, error, detail_unavailable, ...other } = step.data;
  const sections: { key: string; title: string; value: unknown }[] = [];
  if (tool_input !== undefined)
    sections.push({ key: "tool_input", title: t("调用参数"), value: tool_input });
  if (tool_output !== undefined)
    sections.push({ key: "tool_output", title: t("工具结果"), value: tool_output });
  if (error !== undefined) sections.push({ key: "error", title: t("错误"), value: error });
  if (detail_unavailable === true)
    sections.push({
      key: "detail_unavailable",
      title: t("详细内容不可用"),
      value: t("工具原文已不在当前检查点中"),
    });
  if (Object.keys(other).length)
    sections.push({ key: "other", title: t("事件数据"), value: other });
  return sections;
}

interface TrajectoryProps {
  activity: Activity[];
  liveEvents: StreamEvent[];
  agentName: string;
  agentColor: string;
}

export function Trajectory({ activity, liveEvents, agentName, agentColor }: TrajectoryProps) {
  const { t, language } = useI18n();
  const scroller = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<Focus>("all");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [expandedPayloads, setExpandedPayloads] = useState<Set<string>>(new Set());
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [following, setFollowing] = useState(true);
  const [pendingJumpId, setPendingJumpId] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const trimmedQuery = query.trim();
  const groups = useMemo(() => projectActivity(activity, liveEvents), [activity, liveEvents]);

  const counts = useMemo(() => {
    const result: Record<Focus | "other", number> = {
      all: 0,
      tool: 0,
      model: 0,
      approval: 0,
      task: 0,
      other: 0,
      failed: 0,
      running: 0,
    };
    for (const group of groups) {
      for (const step of group.steps) {
        result.all += 1;
        result[step.kind] += 1;
        if (step.status === "failed") result.failed += 1;
        if (step.status === "running") result.running += 1;
      }
    }
    return result;
  }, [groups]);

  const latestFailure = useMemo(() => {
    let found: { groupId: string; stepId: string } | null = null;
    for (const group of groups) {
      for (const step of group.steps) {
        if (step.status === "failed") {
          found = { groupId: group.id, stepId: step.id };
        }
      }
    }
    return found;
  }, [groups]);

  const { rows, matchedSteps } = useMemo(() => {
    const visible: VisibleRow[] = [];
    let matched = 0;
    const isFiltering = focus !== "all" || trimmedQuery.length > 0;

    for (const group of groups) {
      const steps = group.steps.filter(
        (step) => matchesFocus(step, focus) && matchesQuery(step, trimmedQuery, t),
      );
      matched += steps.length;
      if (!steps.length && isFiltering) continue;
      const collapsed = collapsedGroups.has(group.id);
      visible.push({
        kind: "heading",
        id: group.id,
        group,
        stats: computeGroupStats(group),
        visibleCount: steps.length,
        collapsed,
      });
      if (!collapsed) {
        for (const step of steps) {
          visible.push({ kind: "step", id: step.id, step });
        }
      }
    }
    return { rows: visible, matchedSteps: matched };
  }, [collapsedGroups, focus, groups, t, trimmedQuery]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => (rows[index]?.kind === "heading" ? 44 : 50),
    getItemKey: (index) => rows[index]?.id ?? index,
    overscan: 10,
    useFlushSync: false,
  });

  const handleScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setFollowing(distanceFromBottom <= 64);
  }, []);

  // Follow latest rows only when user has not scrolled away.
  useEffect(() => {
    if (!following || pendingJumpId || rows.length === 0) return;
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight });
  }, [following, pendingJumpId, rows.length, counts.all]);

  // Execute pending jump to a specific step after filters/collapses settle.
  useEffect(() => {
    if (!pendingJumpId) return;
    const index = rows.findIndex((row) => row.kind === "step" && row.id === pendingJumpId);
    if (index === -1) {
      setPendingJumpId(null);
      return;
    }
    virtualizer.scrollToIndex(index, { align: "center" });
    setHighlightedId(pendingJumpId);
    setPendingJumpId(null);
  }, [pendingJumpId, rows, virtualizer]);

  // Clear highlight on its own effect so clearing pendingJumpId never cancels the timer.
  useEffect(() => {
    if (!highlightedId) return;
    const timer = window.setTimeout(() => setHighlightedId(null), 2200);
    return () => window.clearTimeout(timer);
  }, [highlightedId]);

  const toggle = (id: string) =>
    setExpanded((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const togglePayload = (payloadKey: string) =>
    setExpandedPayloads((old) => {
      const next = new Set(old);
      if (next.has(payloadKey)) next.delete(payloadKey);
      else next.add(payloadKey);
      return next;
    });

  const toggleGroup = (groupId: string) =>
    setCollapsedGroups((old) => {
      const next = new Set(old);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });

  const jumpToLatestFailure = () => {
    if (!latestFailure) return;
    setFollowing(false);
    setCollapsedGroups((old) => {
      if (!old.has(latestFailure.groupId)) return old;
      const next = new Set(old);
      next.delete(latestFailure.groupId);
      return next;
    });
    const visibleAlready = rows.some(
      (row) => row.kind === "step" && row.id === latestFailure.stepId,
    );
    if (!visibleAlready && focus !== "all" && focus !== "failed") {
      setFocus("all");
    }
    if (!visibleAlready && trimmedQuery) {
      setQuery("");
    }
    setExpanded((old) => {
      const next = new Set(old);
      next.add(latestFailure.stepId);
      return next;
    });
    setPendingJumpId(latestFailure.stepId);
  };

  const resumeFollow = () => {
    setFollowing(true);
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  if (!groups.length)
    return (
      <div className={shared.empty}>
        <Command size={25} strokeWidth={1.4} />
        <strong>{t("暂无运行轨迹")}</strong>
        <p>{t("模型、工具和审批事件会在运行时显示在这里。")}</p>
      </div>
    );

  const isFiltering = focus !== "all" || trimmedQuery.length > 0;

  return (
    <section className={styles.layout} aria-label={t("{name} 的运行轨迹", { name: agentName })}>
      <div className={styles.toolbar}>
        <div className={styles.filters} role="group" aria-label={t("筛选运行事件")}>
          {filters.map((filter) => (
            <button
              key={filter.key}
              type="button"
              aria-pressed={focus === filter.key}
              className={`${focus === filter.key ? styles.activeFilter : ""} ${
                filter.key === "failed" && counts.failed > 0 ? styles.failedFilter : ""
              }`}
              onClick={() => {
                setFocus(filter.key);
                scroller.current?.scrollTo({ top: 0 });
              }}
            >
              {t(filter.label)} <span>{counts[filter.key]}</span>
            </button>
          ))}
        </div>
        <div className={styles.controls}>
          <label className={styles.searchBox}>
            <Search size={13} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("搜索工具名或路径")}
              aria-label={t("搜索工具名或路径")}
            />
            {query && (
              <button
                type="button"
                className={styles.clearSearch}
                onClick={() => setQuery("")}
                aria-label={t("清除搜索")}
              >
                <X size={12} />
              </button>
            )}
          </label>
          <span className={styles.matchCount} aria-live="polite">
            {isFiltering
              ? t("命中 {matched} / {total}", { matched: matchedSteps, total: counts.all })
              : t("共 {total} 条", { total: counts.all })}
          </span>
          <button
            type="button"
            className={styles.actionButton}
            disabled={!latestFailure}
            onClick={jumpToLatestFailure}
          >
            <TriangleAlert size={13} aria-hidden="true" />
            {t("跳至最近失败")}
          </button>
          {!following && (
            <button type="button" className={styles.followButton} onClick={resumeFollow}>
              <ArrowDownToLine size={13} aria-hidden="true" />
              {t("恢复跟随")}
            </button>
          )}
        </div>
      </div>

      <div
        className={styles.scroller}
        ref={scroller}
        onScroll={handleScroll}
        role="region"
        aria-label={t("事件列表")}
      >
        {rows.length === 0 ? (
          <div className={styles.noMatch}>{t("没有匹配的运行事件")}</div>
        ) : (
          <div className={styles.canvas} style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const row = rows[item.index];
              if (!row) return null;
              if (row.kind === "heading") {
                const { group, stats, collapsed, visibleCount } = row;
                const groupDur = formatDuration(stats.durationMs);
                return (
                  <div
                    key={row.id}
                    ref={virtualizer.measureElement}
                    data-index={item.index}
                    className={styles.runHeading}
                    style={{ transform: `translateY(${item.start}px)` }}
                  >
                    <button
                      type="button"
                      className={styles.runToggle}
                      onClick={() => toggleGroup(group.id)}
                      aria-expanded={!collapsed}
                    >
                      {collapsed ? (
                        <ChevronRight size={14} aria-hidden="true" />
                      ) : (
                        <ChevronDown size={14} aria-hidden="true" />
                      )}
                      <strong>{t("第 {number} 轮", { number: group.number })}</strong>
                      <span className={styles.runTime}>{time(group.at, language)}</span>
                      <span className={styles.runMetrics}>
                        <span>{t("耗时 {value}", { value: groupDur ?? t("未知") })}</span>
                        <span>{t("模型 {count}", { count: stats.modelCount })}</span>
                        <span>{t("工具 {count}", { count: stats.toolCount })}</span>
                        {stats.failedCount > 0 && (
                          <span className={styles.metricFailed}>
                            {t("失败 {count}", { count: stats.failedCount })}
                          </span>
                        )}
                        {collapsed && (
                          <span className={styles.collapsedHint}>
                            {t("{count} 条已折叠", { count: visibleCount })}
                          </span>
                        )}
                      </span>
                      <span className={styles.runStatus} data-status={group.status}>
                        {statusLabel(group.status, t)}
                      </span>
                    </button>
                  </div>
                );
              }
              const { step } = row;
              const open = expanded.has(step.id);
              const target = activityTarget(step);
              const sections = open ? details(step, t) : [];
              const error = typeof step.data.error === "string" ? step.data.error : null;
              const stepDur = formatDuration(step.durationMs);
              const usageSummary = extractUsageSummary(step, t);
              return (
                <article
                  key={row.id}
                  ref={virtualizer.measureElement}
                  data-index={item.index}
                  className={`${styles.row} ${highlightedId === step.id ? styles.highlightedRow : ""}`}
                  data-status={step.status}
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  <button
                    type="button"
                    className={styles.rowHead}
                    onClick={() => toggle(step.id)}
                    aria-expanded={open}
                  >
                    <span className={styles.stepIcon} aria-hidden="true">
                      {icon(step)}
                    </span>
                    <span className={styles.agentBadge} style={{ color: agentColor }}>
                      {agentName}
                    </span>
                    <strong className={styles.rowTitle}>{label(step, t)}</strong>
                    {target && (
                      <span className={styles.target} title={target}>
                        {target}
                      </span>
                    )}
                    <span className={styles.stepStatus}>{statusLabel(step.status, t)}</span>
                    <span
                      className={`${styles.duration} ${
                        step.status !== "running" && stepDur == null ? styles.unknownMetric : ""
                      }`}
                      title={
                        step.status !== "running" && stepDur == null ? t("未记录耗时") : undefined
                      }
                    >
                      {step.status === "running" ? (
                        <RunningDuration at={step.at} />
                      ) : (
                        (stepDur ?? t("未知"))
                      )}
                    </span>
                    {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                  {open && (
                    <div className={styles.details}>
                      {error && <p className={styles.error}>{error}</p>}
                      <div className={styles.meta}>
                        <Clock3 size={12} aria-hidden="true" />
                        <span>{time(step.at, language) || t("未知")}</span>
                        {step.endedAt && <span>→ {time(step.endedAt, language)}</span>}
                        <span>
                          {t("耗时 {value}", {
                            value: stepDur ?? t("未知"),
                          })}
                        </span>
                        {usageSummary && <span>{usageSummary}</span>}
                        <span className={styles.metaType}>{step.type}</span>
                      </div>
                      {sections.map((section) => {
                        const payloadKey = `${step.id}:${section.key}`;
                        return (
                          <LazyDetailSection
                            key={section.key}
                            title={section.title}
                            value={section.value}
                            isExpanded={expandedPayloads.has(payloadKey)}
                            onToggleExpand={() => togglePayload(payloadKey)}
                          />
                        );
                      })}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
