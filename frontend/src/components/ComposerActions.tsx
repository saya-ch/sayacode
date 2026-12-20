import { useEffect, useId, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  Check,
  FilePlus2,
  LibraryBig,
  Minimize2,
  Plus,
  ShieldCheck,
  Box,
  ArrowUpRight,
  X,
} from "lucide-react";
import { api } from "../api/client";
import type { Attachment, Skill, TrustLevel } from "../api/types";
import { trustLevels } from "../lib/trust";
import type { WorkspaceState } from "../state/useWorkspace";
import { useI18n } from "../i18n";
import { useProduct } from "../products/useProduct";
import { canEditThreadContext } from "../lib/threadContext";
import { ThreadContextStatus } from "./ThreadContextStatus";
import { ContextMeter } from "./ContextMeter";
import styles from "./ComposerActions.module.css";

export interface ComposerActionsProps {
  state: WorkspaceState;
  attachments: Attachment[];
  onAddFiles: (files: FileList | File[]) => Promise<void>;
  onRemoveAttachment: (id: string) => Promise<void>;
  onOpenSettings: () => void;
}

const textFileTypes =
  "text/*,.md,.txt,.json,.jsonl,.yaml,.yml,.toml,.py,.js,.jsx,.ts,.tsx,.css,.html,.xml,.csv,.log,.sql,.sh,.ps1,.java,.go,.rs,.c,.cpp,.h,.hpp";

export function ComposerActions({
  state,
  attachments,
  onAddFiles,
  onRemoveAttachment,
  onOpenSettings,
}: ComposerActionsProps) {
  const { t } = useI18n();
  const menuId = useId();
  const modelId = useId();
  const trustId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"actions" | "skills">("actions");
  const [skills, setSkills] = useState<Skill[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const skillRequest = useRef(0);
  const actionRequest = useRef(0);
  const catalog = useProduct(
    "composer-models:" + (state.settings?.active_profile ?? ""),
    api.models,
  );
  const snapshot = state.snapshot?.thread_id === state.threadId ? state.snapshot : null;
  const effectiveModel = snapshot?.effective_model ?? null;
  const profileExists = catalog.data?.profiles.some((item) => item.name === effectiveModel);
  const canThreadAction = canEditThreadContext(state);
  const activeSkills = snapshot?.active_skills ?? [];

  useEffect(() => {
    skillRequest.current += 1;
    actionRequest.current += 1;
    setOpen(false);
    setView("actions");
    setSkills([]);
    setSkillsLoading(false);
    setActionBusy(false);
    setError(null);
    return () => {
      skillRequest.current += 1;
      actionRequest.current += 1;
    };
  }, [state.workspaceId, state.threadId]);
  useEffect(() => {
    if (!open) return;
    const closeOnOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) {
        setOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);
  useEffect(() => {
    if (open)
      requestAnimationFrame(() =>
        menu.current?.querySelector<HTMLElement>("button:not([disabled])")?.focus(),
      );
  }, [open, view, skillsLoading]);

  const closeMenu = () => {
    setOpen(false);
    setView("actions");
    trigger.current?.focus();
  };
  const run = async (work: () => Promise<void>) => {
    const version = ++actionRequest.current;
    setActionBusy(true);
    setError(null);
    try {
      await work();
      if (actionRequest.current === version) closeMenu();
    } catch (reason) {
      if (actionRequest.current === version)
        setError(reason instanceof Error ? reason.message : t("操作失败"));
    } finally {
      if (actionRequest.current === version) setActionBusy(false);
    }
  };
  const openSkills = async () => {
    if (!state.workspaceId) return;
    const version = ++skillRequest.current;
    setView("skills");
    setSkills([]);
    setSkillsLoading(true);
    setError(null);
    try {
      const result = await api.skills(state.workspaceId, state.threadId);
      if (skillRequest.current === version) setSkills(result);
    } catch (reason) {
      if (skillRequest.current === version)
        setError(reason instanceof Error ? reason.message : t("读取失败"));
    } finally {
      if (skillRequest.current === version) setSkillsLoading(false);
    }
  };
  const chooseFiles = (files: FileList | null) => {
    if (!files?.length) return;
    const chosen = Array.from(files);
    if (fileInput.current) fileInput.current.value = "";
    setOpen(false);
    void run(() => onAddFiles(chosen));
  };

  return (
    <div className={styles.root}>
      {activeSkills.length > 0 && (
        <ul className={styles.skills} aria-label={t("当前线程已激活的 Skill")}>
          {activeSkills.map((name) => (
            <li key={name}>
              <LibraryBig size={12} aria-hidden="true" />
              <span title={name}>{name}</span>
              <button
                type="button"
                aria-label={t("解除 Skill：{name}", { name })}
                title={t("解除 Skill：{name}", { name })}
                disabled={!canThreadAction || actionBusy}
                onClick={() => void run(() => state.deactivateSkill(name))}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {attachments.length > 0 && (
        <ul className={styles.attachments} aria-label={t("待发送附件")}>
          {attachments.map((item) => (
            <li key={item.id}>
              <span title={item.name}>{item.name}</span>
              <button
                type="button"
                aria-label={t("移除附件") + ": " + item.name}
                title={t("移除附件")}
                disabled={Boolean(removingId) || state.busy}
                onClick={() => {
                  setRemovingId(item.id);
                  setError(null);
                  void onRemoveAttachment(item.id)
                    .catch((reason: unknown) =>
                      setError(reason instanceof Error ? reason.message : t("操作失败")),
                    )
                    .finally(() => setRemovingId(null));
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className={styles.controls}>
        <div className={styles.addWrap}>
          <button
            ref={trigger}
            type="button"
            className={styles.addButton}
            aria-label={t("添加操作")}
            title={t("添加操作")}
            aria-expanded={open}
            aria-haspopup="dialog"
            aria-controls={menuId}
            disabled={!state.threadId || actionBusy}
            onClick={() => {
              setError(null);
              setOpen((value) => !value);
              setView("actions");
            }}
          >
            <Plus size={17} aria-hidden="true" />
          </button>
          <input
            ref={fileInput}
            className={styles.fileInput}
            type="file"
            multiple
            accept={textFileTypes}
            tabIndex={-1}
            aria-label={t("添加文件")}
            onChange={(event) => chooseFiles(event.currentTarget.files)}
          />
          {open && (
            <div
              id={menuId}
              ref={menu}
              className={styles.menu}
              role="dialog"
              aria-label={t("快捷操作")}
            >
              {view === "actions" ? (
                <>
                  <strong className={styles.menuHeading}>{t("快捷操作")}</strong>
                  <button
                    type="button"
                    onClick={() => fileInput.current?.click()}
                    disabled={actionBusy}
                  >
                    <FilePlus2 size={16} aria-hidden="true" />
                    <span>
                      <b>{t("添加文件")}</b>
                      <small>{t("附在下一条消息中")}</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={!canThreadAction || actionBusy}
                    title={!canThreadAction ? t("请在当前线程空闲时压缩上下文") : undefined}
                    onClick={() => void run(() => state.compactCurrent())}
                  >
                    <Minimize2 size={16} aria-hidden="true" />
                    <span>
                      <b>{t("压缩上下文")}</b>
                      <small>{t("整理较早消息为摘要")}</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={!state.workspaceId || !canThreadAction || actionBusy}
                    onClick={() => void openSkills()}
                  >
                    <LibraryBig size={16} aria-hidden="true" />
                    <span>
                      <b>{t("选择 Skill")}</b>
                      <small>{t("为当前线程激活 Skill")}</small>
                    </span>
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className={styles.back} onClick={() => setView("actions")}>
                    <ArrowLeft size={15} aria-hidden="true" /> {t("返回")}
                  </button>
                  <strong className={styles.menuHeading}>{t("选择 Skill")}</strong>
                  {skillsLoading ? (
                    <p className={styles.empty}>{t("正在读取 Skills…")}</p>
                  ) : error ? (
                    <p className={styles.error} role="alert">
                      {error}
                    </p>
                  ) : skills.length ? (
                    <div className={styles.skillList}>
                      {skills.map((skill) => (
                        <button
                          type="button"
                          key={skill.source + ":" + skill.name}
                          disabled={actionBusy || !canThreadAction}
                          aria-pressed={activeSkills.includes(skill.name)}
                          onClick={() =>
                            void run(() =>
                              activeSkills.includes(skill.name)
                                ? state.deactivateSkill(skill.name)
                                : state.activateSkill(skill.name),
                            )
                          }
                        >
                          <span>
                            <b>{skill.name}</b>
                            <small>{skill.description || skill.source}</small>
                          </span>
                          {activeSkills.includes(skill.name) && (
                            <Check size={15} aria-hidden="true" />
                          )}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className={styles.empty}>{t("当前工作区没有可用 Skill。")}</p>
                  )}
                </>
              )}
              {view === "actions" && error && (
                <p className={styles.error} role="alert">
                  {error}
                </p>
              )}
            </div>
          )}
        </div>
        <div className={styles.selectWrap}>
          <div className={styles.selectFrame}>
            <ShieldCheck size={15} aria-hidden="true" />
            <select
              id={trustId}
              value={snapshot?.trust_level ?? ""}
              aria-label={t("当前线程信任档")}
              title={t(
                snapshot?.pending_approval
                  ? "先处理当前审批，再切换信任档。"
                  : (trustLevels.find((level) => level.value === snapshot?.trust_level)?.detail ??
                      "信任"),
              )}
              disabled={
                !snapshot ||
                state.busy ||
                actionBusy ||
                Boolean(snapshot.pending_approval || snapshot.active_run || snapshot.pending_steps)
              }
              onChange={(event) => {
                void state.setTrust(event.target.value as TrustLevel).catch(() => {});
              }}
            >
              {!snapshot && <option value="">{t("正在读取")}</option>}
              {trustLevels.map((level) => (
                <option key={level.value} value={level.value}>
                  {t(level.label)}
                </option>
              ))}
            </select>
            <ChevronDown size={12} aria-hidden="true" />
          </div>
        </div>
        {!effectiveModel && !state.settings?.active_profile && !catalog.data?.profiles.length ? (
          <button
            type="button"
            className={styles.connect}
            title={t("打开模型设置")}
            onClick={() => {
              setOpen(false);
              onOpenSettings();
            }}
          >
            <Box size={15} aria-hidden="true" />
            {t("连接模型")}
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
        ) : (
          <div className={styles.selectWrap}>
            <div className={styles.selectFrame}>
              <Box size={15} aria-hidden="true" />
              <select
                id={modelId}
                value={effectiveModel ?? ""}
                aria-label={t("当前线程模型")}
                disabled={
                  !snapshot || state.busy || actionBusy || (catalog.loading && !catalog.data)
                }
                onFocus={() => void catalog.refresh()}
                onChange={(event) => {
                  void state.setThreadModel(event.target.value).catch(() => {});
                }}
              >
                {!effectiveModel && <option value="">{t("请选择模型")}</option>}
                {effectiveModel && !profileExists && (
                  <option value={effectiveModel}>
                    {effectiveModel}
                    {catalog.data ? ` · ${t("配置已移除")}` : ""}
                  </option>
                )}
                {catalog.data?.profiles.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name}
                  </option>
                ))}
              </select>
              <ChevronDown size={12} aria-hidden="true" />
            </div>
          </div>
        )}
        {snapshot?.context_usage && (
          <ContextMeter
            key={snapshot.thread_id}
            usage={snapshot.context_usage}
            onCompact={
              canThreadAction && !actionBusy && snapshot.messages.length >= 2
                ? () => void run(() => state.compactCurrent())
                : undefined
            }
          />
        )}
      </div>
      <ThreadContextStatus feedback={state.contextFeedback} className={styles.feedback} />
      {(catalog.error || (!open && error)) && (
        <p className={styles.error} role="alert">
          {catalog.error || error}
        </p>
      )}
    </div>
  );
}
