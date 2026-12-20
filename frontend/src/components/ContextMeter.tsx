import { useEffect, useId, useRef, useState } from "react";
import { Minimize2 } from "lucide-react";
import type { ContextUsage } from "../api/types";
import { useI18n } from "../i18n";
import styles from "./ContextMeter.module.css";

interface Props {
  usage: ContextUsage;
  onCompact?: () => void;
}

export function ContextMeter({ usage, onCompact }: Props) {
  const { t, language } = useI18n();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const { used_tokens: used, context_length: limit, summary_trigger_tokens: threshold } = usage;
  const format = (value: number) => value.toLocaleString(language === "zh" ? "zh-CN" : "en-US");
  const fraction = used / limit;
  const fill = Math.min(100, fraction * 100);
  const percent = used > 0 && fraction < 0.01 ? "<1%" : Math.floor((used * 100) / limit) + "%";
  const label = (usage.source === "estimate" ? "≈" : "") + percent;
  const detail = format(used) + " / " + format(limit) + " tokens";
  const tone =
    fraction >= 0.95
      ? "danger"
      : fraction >= 0.8 || (threshold && used >= threshold)
        ? "warning"
        : "normal";

  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div
      ref={root}
      className={styles.meter}
      data-tone={tone}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        className={styles.trigger}
        aria-label={t("上下文占用") + " " + label}
        title={t("上下文占用") + " " + label + " · " + detail}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <svg
          viewBox="0 0 20 20"
          width="17"
          height="17"
          fill="none"
          strokeWidth="2.5"
          aria-hidden="true"
        >
          <circle cx="10" cy="10" r="7.5" stroke="var(--border-strong)" />
          <circle
            cx="10"
            cy="10"
            r="7.5"
            stroke="currentColor"
            pathLength="100"
            strokeDasharray={fill + " 100"}
            transform="rotate(-90 10 10)"
          />
        </svg>
        <span>{label}</span>
      </button>
      {open && (
        <section id={id} aria-label={t("上下文占用")} className={styles.panel}>
          <div className={styles.heading}>
            <strong>{t("上下文占用")}</strong>
            <b>{label}</b>
          </div>
          <div className={styles.bar} aria-hidden="true">
            <div style={{ width: fill + "%" }} />
          </div>
          <div className={styles.counts}>{detail}</div>
          <dl>
            <div>
              <dt>{t("剩余容量")}</dt>
              <dd>{format(Math.max(0, limit - used))}</dd>
            </div>
            <div>
              <dt>{t("单次输出上限")}</dt>
              <dd>{format(usage.max_output_tokens)}</dd>
            </div>
            <div>
              <dt>{t("自动压缩阈值")}</dt>
              <dd>{threshold == null ? t("未启用") : format(threshold)}</dd>
            </div>
          </dl>
          <p>
            {usage.source === "last_call"
              ? t("按最近一次模型调用的输入和输出合计，下一次请求可能不同。")
              : usage.source === "estimate"
                ? t("按当前保留的消息估算，未计入动态提示和工具定义。")
                : t("尚无对话记录。首次调用后更新用量。")}
          </p>
          {onCompact && (
            <button
              type="button"
              className={styles.compact}
              onClick={() => {
                close();
                onCompact();
              }}
            >
              <Minimize2 size={14} aria-hidden="true" />
              {t("压缩上下文")}
            </button>
          )}
        </section>
      )}
    </div>
  );
}
