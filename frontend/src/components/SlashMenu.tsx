import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { useI18n } from "../i18n";
import {
  formatShortcut,
  isComposingKeyEvent,
  searchCommands,
  type ResolvedCommand,
} from "../lib/commands";
import styles from "./SlashMenu.module.css";

export interface SlashMenuProps {
  open: boolean;
  query: string;
  commands: ResolvedCommand[];
  activeIndex?: number;
  onActiveIndexChange?: (index: number) => void;
  onSelect: (command: ResolvedCommand) => void;
  onDismiss: () => void;
  id?: string;
}

export function SlashMenu({
  open,
  query,
  commands,
  activeIndex: controlledIndex,
  onActiveIndexChange,
  onSelect,
  onDismiss,
  id,
}: SlashMenuProps) {
  const { t } = useI18n();
  const generatedId = useId();
  const listId = id ?? generatedId;
  const [internalIndex, setInternalIndex] = useState(0);

  const items = useMemo(() => searchCommands(commands, query, t), [commands, query, t]);

  useEffect(() => {
    setInternalIndex(0);
    onActiveIndexChange?.(0);
  }, [query, onActiveIndexChange]);

  if (!open) return null;

  const rawIndex = controlledIndex ?? internalIndex;
  const safeIndex = items.length === 0 ? -1 : Math.min(Math.max(rawIndex, 0), items.length - 1);

  function setActive(index: number) {
    setInternalIndex(index);
    onActiveIndexChange?.(index);
  }

  return (
    <div id={listId} className={styles.menu} role="listbox" aria-label={t("斜杠命令")}>
      <div className={styles.header}>
        <span>{t("斜杠命令")}</span>
        <span>{t("Esc 可取消并按普通消息发送")}</span>
      </div>
      {items.length === 0 ? (
        <div className={styles.empty} role="status">
          {t("没有匹配的斜杠命令")}
        </div>
      ) : (
        items.map((command, index) => {
          const active = index === safeIndex;
          return (
            <button
              key={command.id}
              id={`${listId}-option-${index}`}
              type="button"
              role="option"
              className={styles.item}
              aria-selected={active}
              aria-disabled={command.disabled || undefined}
              data-active={active ? "true" : undefined}
              onMouseDown={(event) => {
                // Keep focus in the composer textarea
                event.preventDefault();
              }}
              onMouseEnter={() => setActive(index)}
              onClick={() => {
                if (!command.disabled) {
                  onSelect(command);
                }
              }}
            >
              <span className={styles.main}>
                <span className={styles.titleRow}>
                  <span className={styles.slash}>{command.slash}</span>
                  <span className={styles.label}>{t(command.labelKey)}</span>
                </span>
                {command.disabledReason ? (
                  <span className={styles.disabledReason}>{t(command.disabledReason)}</span>
                ) : (
                  <span className={styles.description}>{t(command.descriptionKey)}</span>
                )}
              </span>
              {command.shortcut && (
                <span className={styles.shortcut}>{formatShortcut(command.shortcut)}</span>
              )}
            </button>
          );
        })
      )}
    </div>
  );
}

/**
 * 在输入框的 onKeyDown 中处理斜杠菜单导航。
 * 返回 true 表示事件已被菜单消费，不应继续触发发送或外层快捷键。
 */
export function handleSlashMenuKeyDown(
  event: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>,
  options: {
    open: boolean;
    items: ResolvedCommand[];
    activeIndex: number;
    onActiveIndexChange: (index: number) => void;
    onSelect: (command: ResolvedCommand) => void;
    onDismiss: () => void;
  },
): boolean {
  if (!options.open) return false;
  if (isComposingKeyEvent(event.nativeEvent)) return false;

  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    options.onDismiss();
    return true;
  }

  if (event.key === "ArrowDown") {
    if (options.items.length === 0) return false;
    event.preventDefault();
    options.onActiveIndexChange((options.activeIndex + 1) % options.items.length);
    return true;
  }

  if (event.key === "ArrowUp") {
    if (options.items.length === 0) return false;
    event.preventDefault();
    options.onActiveIndexChange(
      (options.activeIndex - 1 + options.items.length) % options.items.length,
    );
    return true;
  }

  if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
    if (options.items.length === 0) return false;
    const clamped = Math.min(Math.max(options.activeIndex, 0), options.items.length - 1);
    const current = options.items[clamped];
    if (!current) return false;
    event.preventDefault();
    if (!current.disabled) {
      options.onSelect(current);
    }
    return true;
  }

  return false;
}
