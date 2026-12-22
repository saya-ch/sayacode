import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Folder, MessageSquare, Search, Terminal, X } from "lucide-react";
import type { Session, Workspace } from "../api/types";
import { useI18n } from "../i18n";
import {
  formatShortcut,
  isComposingKeyEvent,
  searchCommands,
  type ResolvedCommand,
} from "../lib/commands";
import { displaySessionTitle, shortId, statusLabel } from "../lib/format";
import shared from "../styles/shared.module.css";
import styles from "./CommandPalette.module.css";

type PaletteItem =
  | {
      kind: "command";
      key: string;
      command: ResolvedCommand;
      disabled: boolean;
      disabledReason: string | null;
    }
  | {
      kind: "session";
      key: string;
      session: Session;
      disabled: false;
      disabledReason: null;
    }
  | {
      kind: "workspace";
      key: string;
      workspace: Workspace;
      disabled: false;
      disabledReason: null;
    };

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commands: ResolvedCommand[];
  sessions?: Session[];
  workspaces?: Workspace[];
  activeSessionId?: string | null;
  activeWorkspaceId?: string | null;
  onExecuteCommand: (command: ResolvedCommand) => void;
  onSelectSession?: (session: Session) => void;
  onSelectWorkspace?: (workspace: Workspace) => void;
  returnFocusTo?: HTMLElement | null;
}

export function CommandPalette({
  open,
  onOpenChange,
  commands,
  sessions = [],
  workspaces = [],
  activeSessionId,
  activeWorkspaceId,
  onExecuteCommand,
  onSelectSession,
  onSelectWorkspace,
  returnFocusTo,
}: CommandPaletteProps) {
  const { t } = useI18n();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      previousFocusRef.current =
        returnFocusTo ??
        (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      setQuery("");
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (!open && wasOpenRef.current) {
      const target = returnFocusTo ?? previousFocusRef.current;
      previousFocusRef.current = null;
      if (target && target.isConnected) {
        requestAnimationFrame(() => target.focus());
      }
    }
    wasOpenRef.current = open;
  }, [open, returnFocusTo]);

  const workspaceNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const workspace of workspaces) {
      map.set(workspace.id, workspace.name || workspace.path);
    }
    return map;
  }, [workspaces]);

  const groups = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    const matchedCommands = searchCommands(commands, query, t);
    const matchedSessions = sessions.filter((session) => {
      if (!trimmed) return true;
      const title = displaySessionTitle(session.title, t).toLowerCase();
      return (
        title.includes(trimmed) ||
        session.title.toLowerCase().includes(trimmed) ||
        session.id.toLowerCase().includes(trimmed)
      );
    });
    const matchedWorkspaces = workspaces.filter((workspace) => {
      if (!trimmed) return true;
      return (
        workspace.name.toLowerCase().includes(trimmed) ||
        workspace.path.toLowerCase().includes(trimmed) ||
        workspace.id.toLowerCase().includes(trimmed)
      );
    });

    const result: {
      id: "commands" | "sessions" | "workspaces";
      label: string;
      items: PaletteItem[];
    }[] = [];

    if (matchedCommands.length > 0) {
      result.push({
        id: "commands",
        label: t("命令"),
        items: matchedCommands.map((command) => ({
          kind: "command",
          key: `cmd:${command.id}`,
          command,
          disabled: command.disabled,
          disabledReason: command.disabledReason,
        })),
      });
    }
    if (onSelectSession && matchedSessions.length > 0) {
      result.push({
        id: "sessions",
        label: t("会话"),
        items: matchedSessions.map((session) => ({
          kind: "session",
          key: `session:${session.id}`,
          session,
          disabled: false,
          disabledReason: null,
        })),
      });
    }
    if (onSelectWorkspace && matchedWorkspaces.length > 0) {
      result.push({
        id: "workspaces",
        label: t("工作区"),
        items: matchedWorkspaces.map((workspace) => ({
          kind: "workspace",
          key: `workspace:${workspace.id}`,
          workspace,
          disabled: false,
          disabledReason: null,
        })),
      });
    }
    return result;
  }, [commands, onSelectSession, onSelectWorkspace, query, sessions, t, workspaces]);

  const flatItems = useMemo(() => groups.flatMap((group) => group.items), [groups]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  const safeActiveIndex =
    flatItems.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), flatItems.length - 1);

  const duplicateSessionTitles = useMemo(() => {
    const counts = new Map<string, number>();
    for (const session of sessions) {
      const title = displaySessionTitle(session.title, t);
      counts.set(title, (counts.get(title) ?? 0) + 1);
    }
    return counts;
  }, [sessions, t]);

  function activateItem(item: PaletteItem) {
    if (item.disabled) return;
    if (item.kind === "command") {
      onExecuteCommand(item.command);
      onOpenChange(false);
    } else if (item.kind === "session") {
      onSelectSession?.(item.session);
      onOpenChange(false);
    } else if (item.kind === "workspace") {
      onSelectWorkspace?.(item.workspace);
      onOpenChange(false);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (isComposingKeyEvent(event.nativeEvent)) {
      if (event.key === "Escape") {
        event.stopPropagation();
      }
      return;
    }

    if (event.key === "ArrowDown") {
      if (flatItems.length === 0) return;
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % flatItems.length);
      return;
    }
    if (event.key === "ArrowUp") {
      if (flatItems.length === 0) return;
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length);
      return;
    }
    if (event.key === "Enter") {
      if (safeActiveIndex < 0) return;
      event.preventDefault();
      const current = flatItems[safeActiveIndex];
      if (current && !current.disabled) {
        activateItem(current);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
    }
  }

  let runningIndex = -1;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content
          className={styles.content}
          aria-label={t("命令面板")}
          onEscapeKeyDown={(event) => {
            if (isComposingKeyEvent(event)) {
              event.preventDefault();
            }
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            inputRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = returnFocusTo ?? previousFocusRef.current;
            if (target && target.isConnected) {
              target.focus();
            }
          }}
        >
          <Dialog.Title className={styles.srOnly}>{t("命令面板")}</Dialog.Title>
          <Dialog.Description className={styles.srOnly}>
            {t("搜索命令、当前项目会话与已登记工作区")}
          </Dialog.Description>

          <div className={styles.searchBar}>
            <Search size={16} className={styles.searchIcon} aria-hidden="true" />
            <input
              ref={inputRef}
              type="text"
              className={styles.searchInput}
              role="combobox"
              aria-expanded={open}
              aria-controls={listId}
              aria-activedescendant={
                safeActiveIndex >= 0 ? `${listId}-item-${safeActiveIndex}` : undefined
              }
              value={query}
              placeholder={t("搜索命令、会话或工作区…")}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleKeyDown}
            />
            <Dialog.Close asChild>
              <button type="button" className={shared.iconButton} aria-label={t("关闭命令面板")}>
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          <div id={listId} className={styles.list} role="listbox" aria-label={t("命令面板结果")}>
            {flatItems.length === 0 ? (
              <div className={styles.empty} role="status">
                {t("没有匹配的命令、会话或工作区")}
              </div>
            ) : (
              groups.map((group) => (
                <div key={group.id} className={styles.group} role="group" aria-label={group.label}>
                  <div className={styles.groupLabel}>{group.label}</div>
                  {group.items.map((item) => {
                    runningIndex += 1;
                    const itemIndex = runningIndex;
                    const active = itemIndex === safeActiveIndex;

                    if (item.kind === "command") {
                      const { command } = item;
                      return (
                        <button
                          key={item.key}
                          id={`${listId}-item-${itemIndex}`}
                          type="button"
                          role="option"
                          className={styles.item}
                          aria-selected={active}
                          aria-disabled={item.disabled || undefined}
                          data-active={active ? "true" : undefined}
                          onMouseEnter={() => setActiveIndex(itemIndex)}
                          onClick={() => activateItem(item)}
                        >
                          <span className={styles.itemIcon} aria-hidden="true">
                            <Terminal size={14} />
                          </span>
                          <span className={styles.itemMain}>
                            <span className={styles.itemTitleRow}>
                              <span className={styles.itemTitle}>{t(command.labelKey)}</span>
                              <span className={styles.itemSlash}>{command.slash}</span>
                            </span>
                            {item.disabledReason ? (
                              <span className={styles.itemDisabledReason}>
                                {t(item.disabledReason)}
                              </span>
                            ) : (
                              <span className={styles.itemMeta}>{t(command.descriptionKey)}</span>
                            )}
                          </span>
                          {command.shortcut && (
                            <span className={styles.shortcut}>
                              {formatShortcut(command.shortcut)}
                            </span>
                          )}
                        </button>
                      );
                    }

                    if (item.kind === "session") {
                      const { session } = item;
                      const title = displaySessionTitle(session.title, t);
                      const isDuplicate = (duplicateSessionTitles.get(title) ?? 0) > 1;
                      const wsName = workspaceNames.get(session.workspace_id);
                      return (
                        <button
                          key={item.key}
                          id={`${listId}-item-${itemIndex}`}
                          type="button"
                          role="option"
                          className={styles.item}
                          aria-selected={active}
                          data-active={active ? "true" : undefined}
                          onMouseEnter={() => setActiveIndex(itemIndex)}
                          onClick={() => activateItem(item)}
                        >
                          <span className={styles.itemIcon} aria-hidden="true">
                            <MessageSquare size={14} />
                          </span>
                          <span className={styles.itemMain}>
                            <span className={styles.itemTitleRow}>
                              <span className={styles.itemTitle}>{title}</span>
                              {session.id === activeSessionId && (
                                <span className={styles.itemBadge}>{t("当前")}</span>
                              )}
                            </span>
                            <span className={styles.itemMeta}>
                              {[
                                statusLabel(session.status, t),
                                isDuplicate ? shortId(session.id, 6) : null,
                                wsName ?? null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          </span>
                        </button>
                      );
                    }

                    const { workspace } = item;
                    return (
                      <button
                        key={item.key}
                        id={`${listId}-item-${itemIndex}`}
                        type="button"
                        role="option"
                        className={styles.item}
                        aria-selected={active}
                        data-active={active ? "true" : undefined}
                        onMouseEnter={() => setActiveIndex(itemIndex)}
                        onClick={() => activateItem(item)}
                      >
                        <span className={styles.itemIcon} aria-hidden="true">
                          <Folder size={14} />
                        </span>
                        <span className={styles.itemMain}>
                          <span className={styles.itemTitleRow}>
                            <span className={styles.itemTitle}>{workspace.name}</span>
                            {workspace.id === activeWorkspaceId && (
                              <span className={styles.itemBadge}>{t("当前")}</span>
                            )}
                          </span>
                          <span className={styles.itemMeta}>{workspace.path}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          <div className={styles.footer}>
            <div className={styles.footerHints}>
              <span>
                <kbd>↑</kbd> <kbd>↓</kbd> {t("选择")}
              </span>
              <span>
                <kbd>Enter</kbd> {t("执行")}
              </span>
              <span>
                <kbd>Esc</kbd> {t("关闭")}
              </span>
            </div>
            <span>{t("{count} 项结果", { count: flatItems.length })}</span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
