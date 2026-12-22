import { Mark } from "./Mark";
import { Fragment, useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Command,
  Plus,
  SquarePen,
  Settings,
  MessageSquare,
  FolderClosed,
  PanelLeftClose,
  Pencil,
  Search,
  Trash2,
} from "lucide-react";
import type { WorkspaceState } from "../state/useWorkspace";
import type { Session } from "../api/types";
import { clearDraft } from "../lib/drafts";
import { displaySessionTitle, relativeTime, statusLabel } from "../lib/format";
import { groupSessionsByTime, type SessionGroupKey } from "../lib/sessionGroups";
import { DeleteSessionDialog } from "./DeleteSessionDialog";
import { DirectoryPicker } from "./DirectoryPicker";
import shared from "../styles/shared.module.css";
import styles from "./Sidebar.module.css";
import { useI18n } from "../i18n";

interface SidebarProps {
  state: WorkspaceState;
  onClose: () => void;
  onNavigate: () => void;
  onSettings: () => void;
  onOpenCommandPalette?: () => void;
}

function RenameForm({
  value,
  onChange,
  onSave,
  onCancel,
  busy,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
  busy: boolean;
  label: string;
}) {
  const { t } = useI18n();
  return (
    <form
      className={styles.renameForm}
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <label className={shared.label}>
        {label}
        <input
          className={shared.field}
          autoFocus
          value={value}
          onChange={(event) => onChange(event.target.value)}
          maxLength={160}
          required
        />
      </label>
      <div className={styles.formActions}>
        <button
          className={`${shared.ghostButton} ${shared.small}`}
          type="button"
          onClick={onCancel}
        >
          {t("取消")}
        </button>
        <button className={`${shared.button} ${shared.small}`} disabled={busy || !value.trim()}>
          {t("保存")}
        </button>
      </div>
    </form>
  );
}

export function Sidebar({
  state,
  onClose,
  onNavigate,
  onSettings,
  onOpenCommandPalette,
}: SidebarProps) {
  const { t, language } = useI18n();
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Session | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<SessionGroupKey>>(() => new Set());
  const [, refreshRelativeTime] = useState(0);
  const [renaming, setRenaming] = useState<{
    kind: "workspace" | "session";
    id: string;
    value: string;
  } | null>(null);
  useEffect(() => {
    const timer = window.setInterval(() => refreshRelativeTime((value) => value + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const filteredWorkspaces = state.workspaces.filter((item) =>
    `${item.name} ${item.path}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  const isSearching = search.trim().length > 0;
  const filteredSessions = state.sessions.filter((item) =>
    item.title.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  const sessionGroups = groupSessionsByTime(filteredSessions);

  function toggleGroup(key: SessionGroupKey) {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return (
    <aside className={styles.sidebar} aria-label={t("工作区与会话")}>
      <div className={styles.brandRow}>
        <Mark compact />
        <button
          className={`${shared.iconButton} ${styles.mobileClose}`}
          onClick={onClose}
          aria-label={t("关闭工作区列表")}
        >
          <PanelLeftClose size={18} />
        </button>
      </div>

      <button
        className={styles.newChat}
        onClick={() => {
          void state
            .newSession()
            .then(onNavigate)
            .catch(() => {});
        }}
        disabled={!state.workspaceId || state.busy}
        aria-label={t("新建会话")}
        title={t("新建会话")}
      >
        <SquarePen size={17} aria-hidden="true" />
        {t("新建会话")}
      </button>
      <div className={styles.searchWrap}>
        <Search size={17} aria-hidden="true" />
        <input
          aria-label={t("搜索工作区和当前会话")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          type="search"
          aria-keyshortcuts="Control+k Meta+k"
          placeholder={t("搜索")}
        />
        {!search && (
          <kbd aria-hidden="true">{/Mac/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd>
        )}
      </div>

      <div className={styles.sectionHead}>
        <span>{t("工作区")}</span>
        <button
          className={shared.iconButton}
          onClick={() => setAdding((value) => !value)}
          aria-label={t("添加工作区")}
          title={t("添加工作区")}
        >
          <Plus size={16} />
        </button>
      </div>
      {adding && (
        <form
          className={styles.addForm}
          onSubmit={(event) => {
            event.preventDefault();
            if (!path.trim()) return;
            void state
              .addWorkspace(path.trim(), name.trim() || undefined)
              .then(() => {
                setAdding(false);
                setPath("");
                setName("");
              })
              .catch(() => {});
          }}
        >
          <button
            type="button"
            className={`${shared.secondaryButton} ${styles.browseButton}`}
            onClick={() => setPickerOpen(true)}
          >
            <FolderClosed size={16} /> {t("浏览本机目录")}
          </button>
          <label className={shared.label} htmlFor="workspace-path">
            {t("本机目录路径（也可粘贴）")}
          </label>
          <input
            id="workspace-path"
            className={shared.field}
            value={path}
            onChange={(event) => setPath(event.target.value)}
            placeholder="C:\\projects\\example"
            required
          />
          <label className={shared.label} htmlFor="workspace-name">
            {t("显示名称（可选）")}
          </label>
          <input
            id="workspace-name"
            className={shared.field}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("项目名称")}
          />
          <div className={styles.formActions}>
            <button
              type="button"
              className={`${shared.ghostButton} ${shared.small}`}
              onClick={() => setAdding(false)}
            >
              {t("取消")}
            </button>
            <button
              type="submit"
              className={`${shared.button} ${shared.small}`}
              disabled={state.busy}
            >
              {t("添加")}
            </button>
          </div>
        </form>
      )}
      <div className={styles.workspaceList}>
        {filteredWorkspaces.map((workspace) => (
          <Fragment key={workspace.id}>
            <div className={styles.listRow}>
              <button
                className={`${styles.workspaceItem} ${workspace.id === state.workspaceId ? styles.activeWorkspace : ""}`}
                onClick={() => state.selectWorkspace(workspace.id)}
                aria-current={workspace.id === state.workspaceId ? "true" : undefined}
                title={workspace.path}
              >
                <FolderClosed size={16} aria-hidden="true" />
                <span className={styles.workspaceName}>{workspace.name}</span>
                {workspace.id === state.workspaceId && <Check size={15} aria-hidden="true" />}
              </button>
              <button
                className={`${shared.iconButton} ${styles.renameButton}`}
                aria-label={t("重命名工作区")}
                title={t("重命名工作区")}
                onClick={() =>
                  setRenaming({ kind: "workspace", id: workspace.id, value: workspace.name })
                }
              >
                <Pencil size={14} />
              </button>
            </div>
            {renaming?.kind === "workspace" && renaming.id === workspace.id && (
              <RenameForm
                label={t("工作区名称")}
                value={renaming.value}
                onChange={(value) => setRenaming({ ...renaming, value })}
                onSave={() => {
                  void state
                    .renameWorkspace(workspace.id, renaming.value.trim())
                    .then(() => setRenaming(null))
                    .catch(() => {});
                }}
                onCancel={() => setRenaming(null)}
                busy={state.busy}
              />
            )}
          </Fragment>
        ))}
        {filteredWorkspaces.length === 0 && (
          <div className={styles.listEmpty}>
            {t(state.workspaces.length ? "没有匹配的工作区" : "尚未添加工作区")}
          </div>
        )}
      </div>

      <div className={styles.sectionHead}>
        <span>{t("项目会话")}</span>
      </div>
      <nav className={styles.sessionList} aria-label={t("当前工作区会话")}>
        {sessionGroups.map((group) => {
          const isCollapsed = !isSearching && collapsedGroups.has(group.key);
          return (
            <section className={styles.sessionGroup} key={group.key}>
              <button
                type="button"
                className={styles.groupHeader}
                aria-expanded={!isCollapsed}
                onClick={() => {
                  if (!isSearching) toggleGroup(group.key);
                }}
              >
                {isCollapsed ? (
                  <ChevronRight size={13} aria-hidden="true" />
                ) : (
                  <ChevronDown size={13} aria-hidden="true" />
                )}
                <span>{t(group.labelKey)}</span>
                <span className={styles.groupCount}>{group.items.length}</span>
              </button>
              {!isCollapsed &&
                group.items.map((session) => (
                  <Fragment key={session.id}>
                    <div className={styles.listRow}>
                      <button
                        className={`${styles.sessionItem} ${session.id === state.sessionId ? styles.selectedSession : ""}`}
                        onClick={() => {
                          state.selectSession(session.id);
                          onNavigate();
                        }}
                        aria-current={session.id === state.sessionId ? "page" : undefined}
                      >
                        {session.status === "idle" ? (
                          <MessageSquare size={15} aria-hidden="true" />
                        ) : (
                          <span
                            className={shared.statusDot}
                            data-status={session.status}
                            aria-hidden="true"
                          />
                        )}
                        <span
                          className={styles.sessionBody}
                          title={displaySessionTitle(session.title, t)}
                        >
                          {displaySessionTitle(session.title, t)}
                        </span>
                        <small>
                          {session.status === "idle" && session.updated_at
                            ? relativeTime(session.updated_at, t, language)
                            : statusLabel(session.status, t)}
                        </small>
                      </button>
                      <button
                        className={`${shared.iconButton} ${styles.renameButton}`}
                        aria-label={t("重命名会话")}
                        title={t("重命名会话")}
                        onClick={() =>
                          setRenaming({ kind: "session", id: session.id, value: session.title })
                        }
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        className={`${shared.iconButton} ${styles.deleteButton}`}
                        aria-label={t("删除会话")}
                        title={t("删除会话")}
                        onClick={() => setDeleteTarget(session)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    {renaming?.kind === "session" && renaming.id === session.id && (
                      <RenameForm
                        label={t("会话标题")}
                        value={renaming.value}
                        onChange={(value) => setRenaming({ ...renaming, value })}
                        onSave={() => {
                          void state
                            .renameSession(session.id, renaming.value.trim())
                            .then(() => setRenaming(null))
                            .catch(() => {});
                        }}
                        onCancel={() => setRenaming(null)}
                        busy={state.busy}
                      />
                    )}
                  </Fragment>
                ))}
            </section>
          );
        })}
        {filteredSessions.length === 0 && (
          <div className={styles.listEmpty}>
            {t(state.sessions.length ? "没有匹配的会话" : "还没有会话，可以新建一个。")}
          </div>
        )}
      </nav>

      <div className={styles.sidebarFooter}>
        <button className={styles.settings} onClick={onSettings}>
          <Settings size={17} />
          {t("设置")}
        </button>
        {onOpenCommandPalette && (
          <button
            type="button"
            className={shared.iconButton}
            onClick={onOpenCommandPalette}
            aria-label={t("打开命令面板")}
            title={t("打开命令面板")}
          >
            <Command size={16} />
          </button>
        )}
        <span
          className={styles.localTag}
          title={t(state.connection === "connected" ? "已连接本机运行时" : "正在重连事件流")}
        >
          <span
            className={shared.statusDot}
            data-status={state.connection === "connected" ? "connected" : "paused"}
            aria-hidden="true"
          />
          {t(state.connection === "connected" ? "本机已连接" : "正在重连")}
        </span>
      </div>
      {pickerOpen && (
        <DirectoryPicker
          initialPath={
            path.trim() || state.workspaces.find((item) => item.id === state.workspaceId)?.path
          }
          onSelect={(selected) => {
            setPath(selected);
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}
      {deleteTarget && (
        <DeleteSessionDialog
          session={deleteTarget}
          onDelete={async (threadId) => {
            await state.deleteSession(threadId);
            const workspaceId = deleteTarget.workspace_id || state.workspaceId;
            if (workspaceId) clearDraft(workspaceId, threadId);
          }}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </aside>
  );
}
