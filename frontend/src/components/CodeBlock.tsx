import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, WrapText } from "lucide-react";
import { useI18n } from "../i18n";
import styles from "./CodeBlock.module.css";

export const COLLAPSE_LINE_THRESHOLD = 80;
export const COLLAPSED_PREVIEW_LINES = 16;
export const MAX_HIGHLIGHT_CHARS = 50_000;
export const MAX_HIGHLIGHT_LINES = 800;

export type TokenKind =
  | "plain"
  | "comment"
  | "keyword"
  | "string"
  | "number"
  | "function"
  | "diff-add"
  | "diff-del"
  | "diff-hunk";

export interface Token {
  kind: TokenKind;
  value: string;
}

export type SupportedLanguage =
  | "python"
  | "javascript"
  | "typescript"
  | "jsx"
  | "tsx"
  | "json"
  | "shell"
  | "powershell"
  | "sql"
  | "html"
  | "css"
  | "yaml"
  | "diff"
  | "plain";

const LANGUAGE_ALIASES: Record<string, SupportedLanguage> = {
  py: "python",
  python: "python",
  python3: "python",
  py3: "python",
  js: "javascript",
  javascript: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  typescript: "typescript",
  mts: "typescript",
  cts: "typescript",
  jsx: "jsx",
  tsx: "tsx",
  json: "json",
  jsonc: "json",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  shell: "shell",
  console: "shell",
  ps1: "powershell",
  pwsh: "powershell",
  powershell: "powershell",
  sql: "sql",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  css: "css",
  scss: "css",
  less: "css",
  yaml: "yaml",
  yml: "yaml",
  diff: "diff",
  patch: "diff",
};

export function normalizeLanguage(raw?: string | null): {
  label: string;
  canonical: SupportedLanguage;
} {
  const cleaned = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^language-/, "");
  if (!cleaned) return { label: "text", canonical: "plain" };
  return {
    label: cleaned,
    canonical: LANGUAGE_ALIASES[cleaned] ?? "plain",
  };
}

const KEYWORD_SETS: Partial<Record<SupportedLanguage, Set<string>>> = {
  python: new Set([
    "and",
    "as",
    "assert",
    "async",
    "await",
    "break",
    "class",
    "continue",
    "def",
    "del",
    "elif",
    "else",
    "except",
    "False",
    "finally",
    "for",
    "from",
    "global",
    "if",
    "import",
    "in",
    "is",
    "lambda",
    "None",
    "nonlocal",
    "not",
    "or",
    "pass",
    "raise",
    "return",
    "True",
    "try",
    "while",
    "with",
    "yield",
    "match",
    "case",
  ]),
  javascript: new Set([
    "async",
    "await",
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "debugger",
    "default",
    "delete",
    "do",
    "else",
    "export",
    "extends",
    "false",
    "finally",
    "for",
    "from",
    "function",
    "if",
    "import",
    "in",
    "instanceof",
    "let",
    "new",
    "null",
    "of",
    "return",
    "static",
    "super",
    "switch",
    "this",
    "throw",
    "true",
    "try",
    "typeof",
    "undefined",
    "var",
    "void",
    "while",
    "yield",
  ]),
  typescript: new Set([
    "abstract",
    "as",
    "async",
    "await",
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "declare",
    "default",
    "delete",
    "do",
    "else",
    "enum",
    "export",
    "extends",
    "false",
    "finally",
    "for",
    "from",
    "function",
    "if",
    "implements",
    "import",
    "in",
    "infer",
    "instanceof",
    "interface",
    "is",
    "keyof",
    "let",
    "namespace",
    "new",
    "null",
    "of",
    "private",
    "protected",
    "public",
    "readonly",
    "return",
    "satisfies",
    "static",
    "super",
    "switch",
    "this",
    "throw",
    "true",
    "try",
    "type",
    "typeof",
    "undefined",
    "var",
    "void",
    "while",
    "yield",
  ]),
  shell: new Set([
    "case",
    "do",
    "done",
    "elif",
    "else",
    "esac",
    "export",
    "fi",
    "for",
    "function",
    "if",
    "in",
    "local",
    "readonly",
    "return",
    "set",
    "then",
    "unset",
    "until",
    "while",
  ]),
  powershell: new Set([
    "begin",
    "break",
    "catch",
    "class",
    "continue",
    "do",
    "else",
    "elseif",
    "end",
    "enum",
    "exit",
    "filter",
    "finally",
    "for",
    "foreach",
    "function",
    "if",
    "in",
    "param",
    "process",
    "return",
    "switch",
    "throw",
    "trap",
    "try",
    "until",
    "while",
    "true",
    "false",
    "null",
  ]),
  sql: new Set([
    "select",
    "from",
    "where",
    "insert",
    "into",
    "values",
    "update",
    "set",
    "delete",
    "create",
    "table",
    "alter",
    "drop",
    "join",
    "left",
    "right",
    "inner",
    "outer",
    "on",
    "and",
    "or",
    "not",
    "null",
    "is",
    "as",
    "by",
    "group",
    "order",
    "having",
    "limit",
    "offset",
    "distinct",
    "union",
    "all",
    "exists",
    "case",
    "when",
    "then",
    "else",
    "end",
    "asc",
    "desc",
    "true",
    "false",
  ]),
  json: new Set(["true", "false", "null"]),
  yaml: new Set(["true", "false", "null", "yes", "no", "on", "off"]),
};
KEYWORD_SETS.jsx = KEYWORD_SETS.javascript;
KEYWORD_SETS.tsx = KEYWORD_SETS.typescript;

function pushToken(tokens: Token[], kind: TokenKind, value: string) {
  if (!value) return;
  const last = tokens[tokens.length - 1];
  if (last && last.kind === kind) last.value += value;
  else tokens.push({ kind, value });
}

function tokenizeDiff(code: string): Token[] {
  const lines = code.split("\n");
  const tokens: Token[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const suffix = i < lines.length - 1 ? "\n" : "";
    if (line.startsWith("@@") || line.startsWith("diff --git") || line.startsWith("index ")) {
      tokens.push({ kind: "diff-hunk", value: line });
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      tokens.push({ kind: "diff-add", value: line });
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      tokens.push({ kind: "diff-del", value: line });
    } else if (line.startsWith("+++") || line.startsWith("---")) {
      tokens.push({ kind: "comment", value: line });
    } else {
      tokens.push({ kind: "plain", value: line });
    }
    if (suffix) tokens.push({ kind: "plain", value: suffix });
  }
  return tokens;
}

function readQuoted(code: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < code.length) {
    const ch = code[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return code.length;
}

function readLineComment(code: string, start: number): number {
  const nl = code.indexOf("\n", start);
  return nl === -1 ? code.length : nl;
}

function readBlockComment(code: string, start: number, endMarker: string): number {
  const idx = code.indexOf(endMarker, start + 2);
  return idx === -1 ? code.length : idx + endMarker.length;
}

export function tokenizeCode(code: string, language: SupportedLanguage): Token[] {
  if (!code || language === "plain") return code ? [{ kind: "plain", value: code }] : [];
  if (language === "diff") return tokenizeDiff(code);

  const keywords = KEYWORD_SETS[language];
  const tokens: Token[] = [];
  const isHashComment =
    language === "python" ||
    language === "shell" ||
    language === "powershell" ||
    language === "yaml";
  const isSlashComment =
    language === "javascript" ||
    language === "typescript" ||
    language === "jsx" ||
    language === "tsx" ||
    language === "json" ||
    language === "css";
  const isSqlComment = language === "sql";
  const isHtml = language === "html";
  const isCss = language === "css";
  const isYaml = language === "yaml";
  const caseInsensitive = language === "sql" || language === "powershell" || language === "yaml";

  let i = 0;
  const len = code.length;

  while (i < len) {
    const ch = code[i]!;
    const next = code[i + 1];

    // Comments
    if (isHtml && code.startsWith("<!--", i)) {
      const end = readBlockComment(code, i, "-->");
      pushToken(tokens, "comment", code.slice(i, end));
      i = end;
      continue;
    }
    if (isHashComment && ch === "#") {
      const end = readLineComment(code, i);
      pushToken(tokens, "comment", code.slice(i, end));
      i = end;
      continue;
    }
    if (isSlashComment && ch === "/" && next === "/") {
      const end = readLineComment(code, i);
      pushToken(tokens, "comment", code.slice(i, end));
      i = end;
      continue;
    }
    if ((isSlashComment || isSqlComment) && ch === "/" && next === "*") {
      const end = readBlockComment(code, i, "*/");
      pushToken(tokens, "comment", code.slice(i, end));
      i = end;
      continue;
    }
    if (isSqlComment && ch === "-" && next === "-") {
      const end = readLineComment(code, i);
      pushToken(tokens, "comment", code.slice(i, end));
      i = end;
      continue;
    }
    if (language === "powershell" && ch === "<" && next === "#") {
      const end = readBlockComment(code, i, "#>");
      pushToken(tokens, "comment", code.slice(i, end));
      i = end;
      continue;
    }

    // Python triple-quoted strings
    if (language === "python" && (code.startsWith('"""', i) || code.startsWith("'''", i))) {
      const marker = code.slice(i, i + 3);
      const close = code.indexOf(marker, i + 3);
      const end = close === -1 ? len : close + 3;
      pushToken(tokens, "string", code.slice(i, end));
      i = end;
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'" || (ch === "`" && !isHtml && !isCss && !isSqlComment)) {
      const end = readQuoted(code, i, ch);
      pushToken(tokens, "string", code.slice(i, end));
      i = end;
      continue;
    }

    // HTML tag names
    if (isHtml && ch === "<") {
      const match = /^<\/?([A-Za-z][A-Za-z0-9:_-]*)/.exec(code.slice(i));
      if (match) {
        const prefixLen = code[i + 1] === "/" ? 2 : 1;
        pushToken(tokens, "plain", code.slice(i, i + prefixLen));
        pushToken(tokens, "keyword", match[1]!);
        i += prefixLen + match[1]!.length;
        continue;
      }
    }

    // CSS property / selector basics
    if (isCss && ch === "@" && /[a-zA-Z-]/.test(next ?? "")) {
      const match = /^@[a-zA-Z-]+/.exec(code.slice(i));
      if (match) {
        pushToken(tokens, "keyword", match[0]);
        i += match[0].length;
        continue;
      }
    }

    // PowerShell / Shell variables
    if ((language === "powershell" || language === "shell") && ch === "$") {
      const match = /^\$[A-Za-z_][A-Za-z0-9_:]*/.exec(code.slice(i));
      if (match) {
        pushToken(tokens, "function", match[0]);
        i += match[0].length;
        continue;
      }
    }

    // Numbers
    if (/\d/.test(ch)) {
      const match =
        /^(?:0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/.exec(
          code.slice(i),
        );
      if (match) {
        pushToken(tokens, "number", match[0]);
        i += match[0].length;
        continue;
      }
    }

    // Identifiers / keywords / function calls / yaml keys
    if (/[A-Za-z_$]/.test(ch)) {
      const match = /^[A-Za-z_$][A-Za-z0-9_$-]*/.exec(code.slice(i));
      if (match) {
        const word = match[0];
        const after = i + word.length;
        if (isYaml && code[after] === ":") {
          pushToken(tokens, "keyword", word);
          i = after;
          continue;
        }
        const lookup = caseInsensitive ? word.toLowerCase() : word;
        if (keywords?.has(lookup)) {
          pushToken(tokens, "keyword", word);
        } else if (!isYaml && !isHtml && code[after] === "(" && language !== "json") {
          pushToken(tokens, "function", word);
        } else if (isCss && code[after] === ":") {
          pushToken(tokens, "function", word);
        } else {
          pushToken(tokens, "plain", word);
        }
        i = after;
        continue;
      }
    }

    pushToken(tokens, "plain", ch);
    i += 1;
  }

  return tokens;
}

const collapseStateStore = new Map<string, boolean>();
const MAX_COLLAPSE_CACHE_ENTRIES = 500;

function rememberCollapseState(key: string, expanded: boolean) {
  if (collapseStateStore.has(key)) {
    collapseStateStore.delete(key);
  } else if (collapseStateStore.size >= MAX_COLLAPSE_CACHE_ENTRIES) {
    const oldest = collapseStateStore.keys().next().value;
    if (oldest !== undefined) collapseStateStore.delete(oldest);
  }
  collapseStateStore.set(key, expanded);
}

export function clearCodeBlockCollapseState() {
  collapseStateStore.clear();
}

export interface CodeBlockProps {
  code: string;
  language?: string | null;
  scopeKey?: string;
}

function tokenClassName(kind: TokenKind): string | undefined {
  switch (kind) {
    case "comment":
      return styles.tokComment;
    case "keyword":
      return styles.tokKeyword;
    case "string":
      return styles.tokString;
    case "number":
      return styles.tokNumber;
    case "function":
      return styles.tokFunction;
    case "diff-add":
      return styles.diffAdd;
    case "diff-del":
      return styles.diffDel;
    case "diff-hunk":
      return styles.diffHunk;
    default:
      return undefined;
  }
}

export function CodeBlock({ code, language, scopeKey }: CodeBlockProps) {
  const { t } = useI18n();
  const { label, canonical } = useMemo(() => normalizeLanguage(language), [language]);
  const lines = useMemo(() => code.split("\n"), [code]);
  const lineCount = lines.length;
  const collapsible = lineCount > COLLAPSE_LINE_THRESHOLD;

  const [expanded, setExpandedState] = useState<boolean>(() => {
    if (!collapsible) return true;
    if (scopeKey && collapseStateStore.has(scopeKey)) return collapseStateStore.get(scopeKey)!;
    return false;
  });
  const [wrapped, setWrapped] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
  const resetTimer = useRef<number | null>(null);

  const setExpanded = (next: boolean) => {
    setExpandedState(next);
    if (scopeKey) rememberCollapseState(scopeKey, next);
  };

  useEffect(() => {
    if (!collapsible) {
      setExpandedState(true);
    } else if (scopeKey && collapseStateStore.has(scopeKey)) {
      setExpandedState(collapseStateStore.get(scopeKey)!);
    } else {
      setExpandedState(false);
    }
  }, [scopeKey, collapsible]);

  useEffect(() => {
    return () => {
      if (resetTimer.current !== null) {
        window.clearTimeout(resetTimer.current);
        resetTimer.current = null;
      }
    };
  }, []);

  const visibleCode = useMemo(() => {
    if (!collapsible || expanded) return code;
    return lines.slice(0, COLLAPSED_PREVIEW_LINES).join("\n");
  }, [code, collapsible, expanded, lines]);

  const degraded =
    canonical !== "plain" && (code.length > MAX_HIGHLIGHT_CHARS || lineCount > MAX_HIGHLIGHT_LINES);

  const tokens = useMemo(() => {
    if (degraded || canonical === "plain") return null;
    return tokenizeCode(visibleCode, canonical);
  }, [visibleCode, canonical, degraded]);

  const copyCode = async () => {
    if (resetTimer.current !== null) {
      window.clearTimeout(resetTimer.current);
      resetTimer.current = null;
    }
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(code);
      setCopyState("copied");
      resetTimer.current = window.setTimeout(() => {
        setCopyState("idle");
        resetTimer.current = null;
      }, 1800);
    } catch {
      setCopyState("failed");
      window.requestAnimationFrame(() => fallbackRef.current?.select());
    }
  };

  const remainingLines = Math.max(0, lineCount - COLLAPSED_PREVIEW_LINES);

  return (
    <div
      className={styles.codeBlock}
      data-language={canonical}
      data-degraded={degraded || undefined}
    >
      <div className={styles.header}>
        <span className={styles.meta}>
          <span className={styles.language}>{label}</span>
          <span className={styles.lineCount}>{t("{count} 行", { count: lineCount })}</span>
          {degraded && <span className={styles.degradedBadge}>{t("大代码块已纯文本显示")}</span>}
        </span>
        <span className={styles.actions}>
          <button
            type="button"
            className={styles.actionButton}
            aria-pressed={wrapped}
            aria-label={t(wrapped ? "关闭自动换行" : "开启自动换行")}
            title={t(wrapped ? "关闭自动换行" : "开启自动换行")}
            onClick={() => setWrapped((value) => !value)}
          >
            <WrapText size={13} aria-hidden="true" />
            <span>{t("换行")}</span>
          </button>
          {collapsible && (
            <button
              type="button"
              className={styles.actionButton}
              aria-expanded={expanded}
              aria-label={t(expanded ? "折叠代码块" : "展开全部代码")}
              title={t(expanded ? "折叠代码块" : "展开全部代码")}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? (
                <ChevronDown size={13} aria-hidden="true" />
              ) : (
                <ChevronRight size={13} aria-hidden="true" />
              )}
              <span>{t(expanded ? "折叠" : "展开")}</span>
            </button>
          )}
          <button
            type="button"
            className={`${styles.actionButton} ${copyState === "failed" ? styles.actionError : ""}`}
            aria-label={t(
              copyState === "copied"
                ? "已复制代码"
                : copyState === "failed"
                  ? "复制失败"
                  : "复制代码",
            )}
            title={t(
              copyState === "copied"
                ? "已复制代码"
                : copyState === "failed"
                  ? "复制失败"
                  : "复制代码",
            )}
            onClick={() => void copyCode()}
          >
            {copyState === "copied" ? (
              <Check size={13} aria-hidden="true" />
            ) : (
              <Copy size={13} aria-hidden="true" />
            )}
            <span>
              {t(copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制")}
            </span>
          </button>
        </span>
      </div>
      <div className={styles.scrollArea}>
        <pre className={`${styles.pre} ${wrapped ? styles.preWrapped : ""}`}>
          <code className={styles.code}>
            {tokens
              ? tokens.map((token, index) => {
                  const cls = tokenClassName(token.kind);
                  return cls ? (
                    <span key={index} className={cls}>
                      {token.value}
                    </span>
                  ) : (
                    token.value
                  );
                })
              : visibleCode}
          </code>
        </pre>
      </div>
      {collapsible && !expanded && (
        <button type="button" className={styles.expandFooter} onClick={() => setExpanded(true)}>
          <ChevronDown size={13} aria-hidden="true" />
          <span>{t("展开剩余 {count} 行", { count: remainingLines })}</span>
        </button>
      )}
      {copyState === "failed" && (
        <div className={styles.copyFallback} role="alert">
          <div>{t("无法访问剪贴板，请手动全选复制以下代码。")}</div>
          <textarea
            ref={fallbackRef}
            readOnly
            value={code}
            rows={Math.min(6, Math.max(2, lineCount))}
            aria-label={t("手动复制代码")}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      )}
    </div>
  );
}
