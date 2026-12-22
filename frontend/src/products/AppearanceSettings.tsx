import { useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { useI18n } from "../i18n";
import { formatShortcut, SHORTCUTS } from "../lib/commands";
import {
  clearAllDrafts,
  getDraftStorageMode,
  setDraftStorageMode,
  type DraftStorageMode,
} from "../lib/drafts";
import {
  usePreferences,
  type DensityMode,
  type FontSizeMode,
  type ReadingWidthMode,
  type ReducedMotionMode,
  type ThemeMode,
} from "../lib/preferences";
import shared from "../styles/shared.module.css";
import styles from "./SettingsPreferences.module.css";

export function AppearancePanel() {
  const { t } = useI18n();
  const { appearance, updateAppearance, resetLayout } = usePreferences();
  const [draftMode, setDraftMode] = useState<DraftStorageMode>(() => getDraftStorageMode());
  const [draftFeedback, setDraftFeedback] = useState<string | null>(null);

  const handleDraftModeChange = (nextMode: DraftStorageMode) => {
    const result = setDraftStorageMode(nextMode);
    setDraftMode(result.mode);
    if (!result.ok) {
      setDraftFeedback(t("草稿存储模式切换失败，已保留原有草稿和模式。"));
    } else if (nextMode === "local") {
      setDraftFeedback(t("已切换为跨标签页保留草稿。"));
    } else {
      setDraftFeedback(t("已切换为仅当前标签页保留草稿。"));
    }
  };

  const handleClearDrafts = () => {
    clearAllDrafts();
    setDraftFeedback(t("已清除全部本地草稿。"));
  };

  return (
    <section>
      <div className={styles.scopeHead}>
        <span className={styles.scopeTag}>{t("本机界面")}</span>
        <h2>{t("外观与布局")}</h2>
        <p>{t("仅保存在当前浏览器本机，即时生效，不触发模型调用或改写宿主配置。")}</p>
      </div>
      <div className={styles.settingList}>
        <div className={styles.settingRow}>
          <div>
            <label htmlFor="pref-theme">{t("主题模式")}</label>
            <p>{t("支持跟随系统、浅色和深色三种模式。")}</p>
          </div>
          <select
            id="pref-theme"
            className={shared.select}
            value={appearance.theme}
            onChange={(event) => updateAppearance({ theme: event.target.value as ThemeMode })}
          >
            <option value="auto">{t("跟随系统")}</option>
            <option value="light">{t("浅色")}</option>
            <option value="dark">{t("深色")}</option>
          </select>
        </div>
        <div className={styles.settingRow}>
          <div>
            <label htmlFor="pref-font-size">{t("正文字号")}</label>
            <p>{t("调整对话与界面基础字号。")}</p>
          </div>
          <select
            id="pref-font-size"
            className={shared.select}
            value={appearance.fontSize}
            onChange={(event) => updateAppearance({ fontSize: event.target.value as FontSizeMode })}
          >
            <option value="small">{t("较小")}</option>
            <option value="normal">{t("标准")}</option>
            <option value="large">{t("较大")}</option>
          </select>
        </div>
        <div className={styles.settingRow}>
          <div>
            <label htmlFor="pref-reading-width">{t("阅读宽度")}</label>
            <p>{t("控制对话正文与输入区的最大宽度。")}</p>
          </div>
          <select
            id="pref-reading-width"
            className={shared.select}
            value={appearance.readingWidth}
            onChange={(event) =>
              updateAppearance({ readingWidth: event.target.value as ReadingWidthMode })
            }
          >
            <option value="normal">{t("标准")}</option>
            <option value="wide">{t("宽版")}</option>
            <option value="full">{t("铺满")}</option>
          </select>
        </div>
        <div className={styles.settingRow}>
          <div>
            <label htmlFor="pref-density">{t("界面密度")}</label>
            <p>{t("切换舒适或紧凑间距。")}</p>
          </div>
          <select
            id="pref-density"
            className={shared.select}
            value={appearance.density}
            onChange={(event) => updateAppearance({ density: event.target.value as DensityMode })}
          >
            <option value="comfortable">{t("舒适")}</option>
            <option value="compact">{t("紧凑")}</option>
          </select>
        </div>
        <div className={styles.settingRow}>
          <div>
            <label htmlFor="pref-motion">{t("减少动态效果")}</label>
            <p>{t("关闭非必要动画与三维字标动态响应。")}</p>
          </div>
          <select
            id="pref-motion"
            className={shared.select}
            value={appearance.reducedMotion}
            onChange={(event) =>
              updateAppearance({ reducedMotion: event.target.value as ReducedMotionMode })
            }
          >
            <option value="auto">{t("跟随系统")}</option>
            <option value="reduce">{t("减少动效")}</option>
            <option value="no-preference">{t("完整动效")}</option>
          </select>
        </div>
        <div className={styles.settingRow}>
          <div>
            <label htmlFor="pref-draft-mode">{t("草稿存储")}</label>
            <p>
              {t(
                "默认仅保存在当前标签页；开启长期保留后仍仅在同一访问地址下生效，随机端口重启不会跨地址恢复。",
              )}
            </p>
          </div>
          <select
            id="pref-draft-mode"
            className={shared.select}
            value={draftMode}
            onChange={(event) => handleDraftModeChange(event.target.value as DraftStorageMode)}
          >
            <option value="session">{t("仅当前标签页（默认）")}</option>
            <option value="local">{t("关闭后保留")}</option>
          </select>
        </div>
        <div className={styles.settingRow}>
          <div>
            <strong>{t("清除全部草稿")}</strong>
            <p>{draftFeedback ?? t("仅删除未发送的本地草稿文本，不影响会话历史。")}</p>
          </div>
          <button type="button" className={shared.secondaryButton} onClick={handleClearDrafts}>
            <Trash2 size={14} />
            <span>{t("清除草稿")}</span>
          </button>
        </div>
        <div className={styles.settingRow}>
          <div>
            <strong>{t("布局复位")}</strong>
            <p>{t("仅恢复左右侧栏宽度、折叠和停靠状态，不会清除主题或草稿。")}</p>
          </div>
          <button type="button" className={shared.secondaryButton} onClick={resetLayout}>
            <RotateCcw size={14} />
            <span>{t("恢复默认布局")}</span>
          </button>
        </div>
      </div>
    </section>
  );
}

export function ShortcutsPanel() {
  const { t } = useI18n();
  return (
    <section>
      <div className={styles.scopeHead}>
        <span className={styles.scopeTag}>{t("键盘操作")}</span>
        <h2>{t("快捷键")}</h2>
        <p>{t("若部分组合键被浏览器或系统占用，仍可通过界面上的可见入口操作。")}</p>
      </div>
      <div className={styles.settingList}>
        {SHORTCUTS.map((item) => (
          <div className={styles.settingRow} key={item.id}>
            <div>
              <strong>{t(item.labelKey)}</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <kbd
                style={{
                  fontFamily: "var(--mono)",
                  fontSize: "12px",
                  padding: "4px 8px",
                  borderRadius: "6px",
                  border: "1px solid var(--border-strong)",
                  background: "var(--surface-elevated)",
                  color: "var(--text)",
                }}
              >
                {formatShortcut(item.spec)}
              </kbd>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
