import { RotateCcw } from "lucide-react";
import { useI18n } from "../i18n";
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

const shortcuts = [
  { keys: "Ctrl / Cmd + K", label: "聚焦工作区与会话搜索" },
  { keys: "Ctrl / Cmd + Shift + P", label: "打开命令面板" },
  { keys: "Ctrl / Cmd + B", label: "展开或收起工作区侧栏" },
  { keys: "Ctrl / Cmd + ,", label: "打开设置" },
  { keys: "Ctrl / Cmd + /", label: "打开快捷键帮助" },
  { keys: "Esc", label: "关闭最上层浮层或抽屉" },
  { keys: "Enter / Shift + Enter", label: "发送消息 / 换行（候选打开时优先处理候选）" },
];

export function AppearancePanel() {
  const { t } = useI18n();
  const { appearance, updateAppearance, resetLayout } = usePreferences();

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
        {shortcuts.map((item) => (
          <div className={styles.settingRow} key={item.keys}>
            <div>
              <strong>{t(item.label)}</strong>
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
                {item.keys}
              </kbd>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
