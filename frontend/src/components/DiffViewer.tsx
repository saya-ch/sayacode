import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Code2,
  Columns2,
  Download,
  FileCode2,
  FileMinus2,
  FilePlus2,
  FileQuestion,
  FileWarning,
  Maximize2,
  RefreshCw,
  Rows3,
  Search,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import {
  buildSideBySideRows,
  indexGitDiff,
  parseDiffFile,
  type DiffDocument,
  type DiffFileIndex,
  type DiffFileStatus,
  type DiffLine,
} from "../lib/diffParser";
import shared from "../styles/shared.module.css";
import styles from "./DiffViewer.module.css";

export interface DiffViewerProps {
  diff: unknown;
  document?: DiffDocument;
  title?: string;
  loading?: boolean;
  error?: string | null;
  worktreeChanged?: boolean;
  onReload?: () => void;
}

type ViewMode = "unified" | "split";

function sanitizeFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned ? `${cleaned.slice(0, 64)}.patch` : "changes.patch";
}

function downloadRawPatch(rawText: string, title?: string): void {
  const blob = new Blob([rawText], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = sanitizeFilename(title ?? "changes");
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function statusMeta(
  status: DiffFileStatus,
  t: (key: string, values?: Record<string, string | number>) => string,
): { code: string; label: string; className: string; icon: React.ReactNode } {
  switch (status) {
    case "added":
      return {
        code: "A",
        label: t("新增"),
        className: styles.statusAdded ?? "",
        icon: <FilePlus2 size={13} />,
      };
    case "deleted":
      return {
        code: "D",
        label: t("删除"),
        className: styles.statusDeleted ?? "",
        icon: <FileMinus2 size={13} />,
      };
    case "renamed":
      return {
        code: "R",
        label: t("重命名"),
        className: styles.statusRenamed ?? "",
        icon: <FileCode2 size={13} />,
      };
    case "copied":
      return {
        code: "C",
        label: t("复制"),
        className: styles.statusRenamed ?? "",
        icon: <FileCode2 size={13} />,
      };
    case "mode":
      return {
        code: "M*",
        label: t("权限"),
        className: styles.statusMode ?? "",
        icon: <FileCode2 size={13} />,
      };
    case "binary":
      return {
        code: "BIN",
        label: t("二进制"),
        className: styles.statusBinary ?? "",
        icon: <FileWarning size={13} />,
      };
    case "unknown":
      return {
        code: "?",
        label: t("未知"),
        className: styles.statusModified ?? "",
        icon: <FileQuestion size={13} />,
      };
    default:
      return {
        code: "M",
        label: t("修改"),
        className: styles.statusModified ?? "",
        icon: <FileCode2 size={13} />,
      };
  }
}

function useNarrowViewport(breakpoint = 768): boolean {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth <= breakpoint : false,
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const update = () => setNarrow(window.innerWidth <= breakpoint);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [breakpoint]);
  return narrow;
}

function lineClass(line: DiffLine): string {
  if (line.type === "add") return styles.lineAdd ?? "";
  if (line.type === "del") return styles.lineDel ?? "";
  if (line.type === "meta") return styles.lineMeta ?? "";
  return styles.lineContext ?? "";
}

function DiffFileBody({
  doc,
  file,
  mode,
  isNarrow,
  expandLongLines,
  onToggleExpandLongLines,
  hunkRefs,
}: {
  doc: DiffDocument;
  file: DiffFileIndex;
  mode: ViewMode;
  isNarrow: boolean;
  expandLongLines: boolean;
  onToggleExpandLongLines: () => void;
  hunkRefs: React.MutableRefObject<(HTMLDivElement | null)[]>;
}) {
  const { t } = useI18n();
  const parsed = useMemo(
    () => parseDiffFile(doc, file, { expandLongLines }),
    [doc, file, expandLongLines],
  );
  const meta = statusMeta(file.status, t);
  const effectiveMode: ViewMode = isNarrow ? "unified" : mode;

  if (file.isBinary) {
    return (
      <div className={styles.noticeCard}>
        <FileWarning size={20} />
        <div>
          <strong>{t("二进制文件，未展开编码正文")}</strong>
          <p>
            {file.displayPath}
            {file.binarySummary ? ` · ${file.binarySummary}` : ""}
          </p>
        </div>
      </div>
    );
  }

  if (parsed.hunks.length === 0) {
    return (
      <div className={styles.noticeCard}>
        <FileCode2 size={20} />
        <div>
          <strong>
            {meta.label} · {file.displayPath}
          </strong>
          {file.oldMode && file.newMode ? (
            <p className={shared.mono}>
              {file.oldMode} → {file.newMode}
            </p>
          ) : (
            <p>{t("该文件没有文本差异区块。")}</p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.hunkStack}>
      {file.oldMode && file.newMode && (
        <div className={styles.modeNote}>
          {t("权限变更")}：<span className={shared.mono}>{file.oldMode}</span> →{" "}
          <span className={shared.mono}>{file.newMode}</span>
        </div>
      )}
      {file.hasLongLine && (
        <div className={styles.longLineBanner}>
          <span>
            {parsed.hasTruncatedLines
              ? t("检测到超长单行，已降级为截断预览。")
              : t("已展开超长单行。")}
          </span>
          <button
            type="button"
            className={`${shared.secondaryButton} ${shared.small}`}
            onClick={onToggleExpandLongLines}
          >
            {parsed.hasTruncatedLines ? t("展开超长行") : t("折叠超长行")}
          </button>
        </div>
      )}
      {parsed.hunks.map((hunk, hunkIdx) => (
        <div
          key={hunk.id}
          ref={(el) => {
            hunkRefs.current[hunkIdx] = el;
          }}
          className={styles.hunkBlock}
        >
          <div className={styles.hunkHeader}>{hunk.header}</div>
          {effectiveMode === "unified" ? (
            <div className={styles.tableScroll}>
              <table className={styles.diffTable}>
                <tbody>
                  {hunk.lines.map((line, lineIdx) => (
                    <tr key={lineIdx} className={lineClass(line)}>
                      <td className={styles.gutter}>{line.oldLine ?? ""}</td>
                      <td className={styles.gutter}>{line.newLine ?? ""}</td>
                      <td className={styles.sign} aria-hidden="true">
                        {line.prefix}
                      </td>
                      <td className={styles.codeCell}>
                        <span>{line.content}</span>
                        {line.truncated && (
                          <span className={styles.truncatedTag}>
                            {t("（已截断，原长 {length} 字符）", { length: line.originalLength })}
                          </span>
                        )}
                        {line.noNewline && (
                          <span className={styles.noNewlineTag}>{t("无文件末尾换行")}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className={styles.tableScroll}>
              <table className={styles.splitTable}>
                <tbody>
                  {buildSideBySideRows(hunk.lines).map((row, rowIdx) => (
                    <tr key={rowIdx}>
                      <td
                        className={`${styles.gutter} ${row.left ? lineClass(row.left) : styles.cellEmpty}`}
                      >
                        {row.left?.oldLine ?? ""}
                      </td>
                      <td
                        className={`${styles.sign} ${row.left ? lineClass(row.left) : styles.cellEmpty}`}
                        aria-hidden="true"
                      >
                        {row.left ? row.left.prefix : ""}
                      </td>
                      <td
                        className={`${styles.splitCode} ${row.left ? lineClass(row.left) : styles.cellEmpty}`}
                      >
                        {row.left ? (
                          <>
                            <span>{row.left.content}</span>
                            {row.left.noNewline && (
                              <span className={styles.noNewlineTag}>{t("无文件末尾换行")}</span>
                            )}
                          </>
                        ) : null}
                      </td>
                      <td
                        className={`${styles.gutter} ${styles.splitDivider} ${row.right ? lineClass(row.right) : styles.cellEmpty}`}
                      >
                        {row.right?.newLine ?? ""}
                      </td>
                      <td
                        className={`${styles.sign} ${row.right ? lineClass(row.right) : styles.cellEmpty}`}
                        aria-hidden="true"
                      >
                        {row.right ? row.right.prefix : ""}
                      </td>
                      <td
                        className={`${styles.splitCode} ${row.right ? lineClass(row.right) : styles.cellEmpty}`}
                      >
                        {row.right ? (
                          <>
                            <span>{row.right.content}</span>
                            {row.right.noNewline && (
                              <span className={styles.noNewlineTag}>{t("无文件末尾换行")}</span>
                            )}
                          </>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {hunk.truncatedLines > 0 && (
            <div className={styles.modeNote}>
              {t("为保证性能，此区块另有 {count} 行未展开，可下载原始补丁查看。", {
                count: hunk.truncatedLines,
              })}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function DiffViewer({
  diff,
  document: providedDoc,
  title,
  loading = false,
  error = null,
  worktreeChanged = false,
  onReload,
}: DiffViewerProps) {
  const { t } = useI18n();
  const isNarrow = useNarrowViewport(768);
  const doc = useMemo(() => providedDoc ?? indexGitDiff(diff), [providedDoc, diff]);
  const [filter, setFilter] = useState("");
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);
  const [mode, setMode] = useState<ViewMode>("unified");
  const [expandLongLines, setExpandLongLines] = useState(false);
  const [activeHunkIndex, setActiveHunkIndex] = useState(0);
  const hunkRefs = useRef<(HTMLDivElement | null)[]>([]);

  const filteredFiles = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return doc.files;
    return doc.files.filter(
      (file) =>
        file.displayPath.toLowerCase().includes(query) ||
        (file.oldPath?.toLowerCase().includes(query) ?? false) ||
        (file.newPath?.toLowerCase().includes(query) ?? false),
    );
  }, [doc.files, filter]);

  const activeFile = useMemo(() => {
    if (!doc.files.length) return null;
    if (selectedFileId) {
      const pool = filter.trim() ? filteredFiles : doc.files;
      const found = pool.find((f) => f.id === selectedFileId);
      if (found) return found;
    }
    return filteredFiles[0] ?? (filter.trim() ? null : doc.files[0]);
  }, [doc.files, filteredFiles, filter, selectedFileId]);

  // Reset file selection, filter, and raw toggle when a new diff document is loaded.
  const docSignature = `${doc.metadata.patchSha256 ?? ""}:${doc.rawText.length}:${doc.files.length}:${doc.files[0]?.displayPath ?? ""}`;
  useEffect(() => {
    setSelectedFileId(null);
    setFilter("");
    setRawOpen(doc.malformed && doc.files.length === 0);
    setActiveHunkIndex(0);
    setExpandLongLines(false);
    hunkRefs.current = [];
  }, [docSignature, doc.malformed, doc.files.length]);

  useEffect(() => {
    setActiveHunkIndex(0);
    setExpandLongLines(false);
    hunkRefs.current = [];
  }, [activeFile?.id]);

  const openFileDialog = (fileId: string) => {
    setSelectedFileId(fileId);
    setRawOpen(false);
    setDialogOpen(true);
  };

  const jumpHunk = (delta: number) => {
    if (!activeFile || activeFile.hunks.length === 0) return;
    const total = activeFile.hunks.length;
    const next = (activeHunkIndex + delta + total) % total;
    setActiveHunkIndex(next);
    const el = hunkRefs.current[next];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  if (loading) {
    return <div className={styles.stateBox}>{t("正在加载差异…")}</div>;
  }

  if (error) {
    return (
      <div className={styles.errorBanner} role="alert">
        <AlertTriangle size={16} />
        <div>
          <strong>{t("加载差异失败")}</strong>
          <p>{error}</p>
        </div>
        {onReload && (
          <button
            type="button"
            className={`${shared.secondaryButton} ${shared.small}`}
            onClick={onReload}
          >
            <RefreshCw size={13} />
            {t("重试")}
          </button>
        )}
      </div>
    );
  }

  if (doc.isEmpty) {
    return (
      <div className={styles.stateBox}>
        {worktreeChanged && (
          <div className={styles.warningBanner} role="alert">
            <AlertTriangle size={14} />
            <span>{t("工作树状态已变化，请重新加载差异后再审阅。")}</span>
          </div>
        )}
        <span>{t("当前没有可应用的文本或文件变更。")}</span>
      </div>
    );
  }

  return (
    <div className={styles.root}>
      {worktreeChanged && (
        <div className={styles.warningBanner} role="alert">
          <AlertTriangle size={14} />
          <span>{t("工作树状态已变化，旧差异预览可能已过期，请重新加载审阅。")}</span>
          {onReload && (
            <button
              type="button"
              className={`${shared.ghostButton} ${shared.small}`}
              onClick={onReload}
            >
              <RefreshCw size={12} />
              {t("重新加载")}
            </button>
          )}
        </div>
      )}

      {doc.malformed && (
        <div className={styles.warningBanner} role="alert">
          <AlertTriangle size={14} />
          <div className={styles.bannerBody}>
            <strong>{t("补丁格式异常，已启用降级查看")}</strong>
            <span>{t("仍可查看原始文本或下载补丁到本地。")}</span>
          </div>
          <div className={styles.bannerActions}>
            <button
              type="button"
              className={`${shared.secondaryButton} ${shared.small}`}
              onClick={() => {
                setRawOpen(true);
                setDialogOpen(true);
              }}
            >
              <Code2 size={13} />
              {t("查看原文")}
            </button>
            <button
              type="button"
              className={`${shared.secondaryButton} ${shared.small}`}
              onClick={() => downloadRawPatch(doc.rawText, title)}
            >
              <Download size={13} />
              {t("下载补丁")}
            </button>
          </div>
        </div>
      )}

      {doc.metadata.ignoredPaths.length > 0 && (
        <div className={styles.infoNote}>
          {t("存在 {count} 个被忽略的未跟踪路径，应用前不会包含它们。", {
            count: doc.metadata.ignoredPaths.length,
          })}
        </div>
      )}

      <div className={styles.summaryBar}>
        <div className={styles.summaryStats}>
          <span>{t("{count} 个文件", { count: doc.files.length })}</span>
          <span className={styles.statAdd}>+{doc.totalAdditions}</span>
          <span className={styles.statDel}>-{doc.totalDeletions}</span>
          {doc.binaryCount > 0 && (
            <span className={styles.statMeta}>
              {t("{count} 二进制", { count: doc.binaryCount })}
            </span>
          )}
        </div>
        <div className={styles.summaryActions}>
          <button
            type="button"
            className={`${shared.ghostButton} ${shared.small}`}
            onClick={() => {
              setRawOpen(false);
              setDialogOpen(true);
            }}
            title={t("展开差异视图")}
          >
            <Maximize2 size={13} />
          </button>
          <button
            type="button"
            className={`${shared.ghostButton} ${shared.small}`}
            onClick={() => downloadRawPatch(doc.rawText, title)}
            title={t("下载原始补丁")}
          >
            <Download size={13} />
          </button>
        </div>
      </div>

      {doc.files.length > 0 && (
        <>
          <div className={styles.filterBox}>
            <Search size={13} className={styles.filterIcon} />
            <input
              type="search"
              className={styles.filterInput}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder={t("按路径过滤文件…")}
              aria-label={t("按路径过滤文件")}
            />
          </div>
          {filter.trim() && (
            <div className={styles.filterHint}>
              {t("仅过滤浏览列表（{shown}/{total}），不会缩小应用范围。", {
                shown: filteredFiles.length,
                total: doc.files.length,
              })}
            </div>
          )}
          <div className={styles.fileList} role="list">
            {filteredFiles.map((file) => {
              const meta = statusMeta(file.status, t);
              const selected = activeFile?.id === file.id;
              return (
                <button
                  type="button"
                  key={file.id}
                  role="listitem"
                  className={`${styles.fileRow} ${selected ? styles.fileRowActive : ""}`}
                  onClick={() => openFileDialog(file.id)}
                >
                  <span className={`${styles.statusBadge} ${meta.className}`} title={meta.label}>
                    {meta.code}
                  </span>
                  <span className={styles.filePath} title={file.displayPath}>
                    {file.displayPath}
                  </span>
                  <span className={styles.fileCounts}>
                    {file.isBinary ? (
                      <span className={styles.statMeta}>{meta.label}</span>
                    ) : (
                      <>
                        {file.additions > 0 && (
                          <span className={styles.statAdd}>+{file.additions}</span>
                        )}
                        {file.deletions > 0 && (
                          <span className={styles.statDel}>-{file.deletions}</span>
                        )}
                        {file.additions === 0 && file.deletions === 0 && (
                          <span className={styles.statMeta}>{meta.label}</span>
                        )}
                      </>
                    )}
                  </span>
                </button>
              );
            })}
            {filteredFiles.length === 0 && (
              <div className={styles.emptyFilter}>{t("没有匹配该路径过滤条件的文件。")}</div>
            )}
          </div>
        </>
      )}

      {!doc.files.length && doc.malformed && (
        <pre className={styles.rawPreviewInline}>{doc.rawText.slice(0, 4000)}</pre>
      )}

      <Dialog.Root open={dialogOpen} onOpenChange={setDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className={styles.dialogOverlay} />
          <Dialog.Content className={styles.dialogContent} aria-describedby={undefined}>
            <div className={styles.dialogHeader}>
              <div className={styles.dialogTitleWrap}>
                <Dialog.Title className={styles.dialogTitle}>
                  {title ? `${title} · ${t("差异审阅")}` : t("差异审阅")}
                </Dialog.Title>
                <span className={styles.dialogSubtitle}>
                  {rawOpen
                    ? t("原始补丁文本")
                    : activeFile
                      ? activeFile.displayPath
                      : t("无选中文件")}
                </span>
              </div>
              <div className={styles.dialogControls}>
                {!rawOpen && activeFile && activeFile.hunks.length > 0 && (
                  <div className={styles.hunkNav}>
                    <button
                      type="button"
                      className={`${shared.ghostButton} ${shared.small}`}
                      onClick={() => jumpHunk(-1)}
                      aria-label={t("上一处变更")}
                      title={t("上一处变更")}
                    >
                      <ChevronUp size={14} />
                    </button>
                    <span className={shared.mono}>
                      {activeHunkIndex + 1}/{activeFile.hunks.length}
                    </span>
                    <button
                      type="button"
                      className={`${shared.ghostButton} ${shared.small}`}
                      onClick={() => jumpHunk(1)}
                      aria-label={t("下一处变更")}
                      title={t("下一处变更")}
                    >
                      <ChevronDown size={14} />
                    </button>
                  </div>
                )}
                {!rawOpen && !isNarrow && (
                  <div className={styles.modeToggle} role="group" aria-label={t("差异展示模式")}>
                    <button
                      type="button"
                      className={mode === "unified" ? styles.modeActive : ""}
                      onClick={() => setMode("unified")}
                      title={t("统一视图")}
                    >
                      <Rows3 size={13} />
                      <span>{t("统一视图")}</span>
                    </button>
                    <button
                      type="button"
                      className={mode === "split" ? styles.modeActive : ""}
                      onClick={() => setMode("split")}
                      title={t("左右对照")}
                    >
                      <Columns2 size={13} />
                      <span>{t("左右对照")}</span>
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className={`${shared.secondaryButton} ${shared.small}`}
                  disabled={rawOpen && doc.files.length === 0}
                  onClick={() => setRawOpen((value) => !value)}
                >
                  <Code2 size={13} />
                  {rawOpen ? t("结构化视图") : t("查看原文")}
                </button>
                <button
                  type="button"
                  className={`${shared.secondaryButton} ${shared.small}`}
                  onClick={() => downloadRawPatch(doc.rawText, title)}
                >
                  <Download size={13} />
                  {t("下载补丁")}
                </button>
                <Dialog.Close asChild>
                  <button
                    type="button"
                    className={shared.iconButton}
                    aria-label={t("关闭差异审阅")}
                  >
                    <X size={18} />
                  </button>
                </Dialog.Close>
              </div>
            </div>

            <div className={styles.dialogBody}>
              {!rawOpen && doc.files.length > 0 && (
                <aside className={styles.dialogSidebar} aria-label={t("变更文件列表")}>
                  <div className={styles.filterBox}>
                    <Search size={13} className={styles.filterIcon} />
                    <input
                      type="search"
                      className={styles.filterInput}
                      value={filter}
                      onChange={(event) => setFilter(event.target.value)}
                      placeholder={t("过滤文件…")}
                      aria-label={t("过滤文件")}
                    />
                  </div>
                  <div className={styles.sidebarList}>
                    {filteredFiles.map((file) => {
                      const meta = statusMeta(file.status, t);
                      const selected = activeFile?.id === file.id;
                      return (
                        <button
                          type="button"
                          key={file.id}
                          className={`${styles.fileRow} ${selected ? styles.fileRowActive : ""}`}
                          onClick={() => setSelectedFileId(file.id)}
                          aria-current={selected ? "true" : undefined}
                        >
                          <span className={`${styles.statusBadge} ${meta.className}`}>
                            {meta.code}
                          </span>
                          <span className={styles.filePath} title={file.displayPath}>
                            {file.displayPath}
                          </span>
                          <span className={styles.fileCounts}>
                            {file.additions > 0 && (
                              <span className={styles.statAdd}>+{file.additions}</span>
                            )}
                            {file.deletions > 0 && (
                              <span className={styles.statDel}>-{file.deletions}</span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                    {filteredFiles.length === 0 && (
                      <div className={styles.emptyFilter}>
                        {t("没有匹配该路径过滤条件的文件。")}
                      </div>
                    )}
                  </div>
                </aside>
              )}

              <div className={styles.dialogMain}>
                {isNarrow && !rawOpen && (
                  <div className={styles.narrowNote}>{t("窄屏下已自动使用统一视图。")}</div>
                )}
                {rawOpen ? (
                  <pre className={styles.rawFullView}>{doc.rawText}</pre>
                ) : activeFile ? (
                  <DiffFileBody
                    doc={doc}
                    file={activeFile}
                    mode={mode}
                    isNarrow={isNarrow}
                    expandLongLines={expandLongLines}
                    onToggleExpandLongLines={() => setExpandLongLines((value) => !value)}
                    hunkRefs={hunkRefs}
                  />
                ) : (
                  <div className={styles.stateBox}>{t("请选择要审阅的文件。")}</div>
                )}
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
