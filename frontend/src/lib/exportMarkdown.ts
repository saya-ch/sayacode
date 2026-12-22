import type { AgentMessage } from "../api/types";
import type { Translate } from "../i18n";

export interface ExportMarkdownOptions {
  title: string;
  threadId: string;
  messages: AgentMessage[];
  status?: string | null;
  includeReasoning?: boolean;
  includeTools?: boolean;
  includeContextSummary?: boolean;
  exportedAt?: Date | string;
  t?: Translate;
}

export interface ExportMarkdownResult {
  filename: string;
  markdown: string;
  warnings: string[];
  messageCount: number;
  hasCompactedHistory: boolean;
  isRunning: boolean;
}

const ILLEGAL_FILENAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;
const URL_TOKEN_PATTERN =
  /([#?&](?:token|access[_-]?token|auth[_-]?token|api[_-]?key|apikey|csrf[_-]?token|client[_-]?secret|secret|password)=)([^&\s#"')>]+)/gi;
const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi;
const SK_PATTERN = /\bsk-[A-Za-z0-9_-]{12,}\b/g;
const KV_SECRET_PATTERN =
  /((?:["'])(?:api[_-]?key|access[_-]?token|csrf[_-]?token|auth[_-]?token|client[_-]?secret|secret|password|token)(?:["'])\s*[:=]\s*|\b(?:api[_-]?key|access[_-]?token|csrf[_-]?token|auth[_-]?token|client[_-]?secret|secret|password)\s*[:=]\s*)("[^"]+"|'[^']+'|[^\s"',;)}]+)/gi;
const UNQUOTED_TOKEN_KV_PATTERN =
  /(\btoken\s*[:=]\s*)(["'][A-Za-z0-9._~+/=-]{12,}["']|(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{12,})/gi;

const TS_TYPE_KEYWORDS = new Set([
  "string",
  "number",
  "boolean",
  "unknown",
  "any",
  "never",
  "null",
  "undefined",
  "void",
  "object",
  "record",
  "symbol",
  "bigint",
]);

function isAlreadyRedactedValue(value: string): boolean {
  return value === "[REDACTED]" || value === '"[REDACTED]"' || value === "'[REDACTED]'";
}

export function redactSecrets(text: string): { text: string; redacted: boolean } {
  let result = text;
  let redacted = false;

  const replaceWith = (pattern: RegExp, replacer: (...args: string[]) => string) => {
    pattern.lastIndex = 0;
    result = result.replace(pattern, (...args) => {
      const original = args[0] as string;
      const replacement = replacer(...(args as string[]));
      if (replacement !== original) {
        redacted = true;
      }
      return replacement;
    });
  };

  replaceWith(URL_TOKEN_PATTERN, (match, prefix, value) =>
    isAlreadyRedactedValue(value) ? match : `${prefix}[REDACTED]`,
  );
  replaceWith(BEARER_PATTERN, () => "Bearer [REDACTED]");
  replaceWith(SK_PATTERN, () => "sk-[REDACTED]");
  replaceWith(KV_SECRET_PATTERN, (match, prefix, value) => {
    if (isAlreadyRedactedValue(value)) return match;
    if (
      prefix.includes(":") &&
      !value.startsWith('"') &&
      !value.startsWith("'") &&
      TS_TYPE_KEYWORDS.has(value.toLowerCase())
    ) {
      return match;
    }
    if (value.startsWith('"') && value.endsWith('"')) return `${prefix}"[REDACTED]"`;
    if (value.startsWith("'") && value.endsWith("'")) return `${prefix}'[REDACTED]'`;
    return `${prefix}[REDACTED]`;
  });
  replaceWith(UNQUOTED_TOKEN_KV_PATTERN, (match, prefix, value) => {
    if (isAlreadyRedactedValue(value)) return match;
    if (value.startsWith('"') && value.endsWith('"')) return `${prefix}"[REDACTED]"`;
    if (value.startsWith("'") && value.endsWith("'")) return `${prefix}'[REDACTED]'`;
    return `${prefix}[REDACTED]`;
  });

  return { text: result, redacted };
}

export function sanitizeExportFilename(title: string, fallback = "sayacode-thread"): string {
  const redacted = redactSecrets(title).text;
  const cleaned = redacted
    .replace(ILLEGAL_FILENAME_CHARS, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 80)
    .trim();
  const base = cleaned || fallback;
  return base.toLowerCase().endsWith(".md") ? base : `${base}.md`;
}

function safeFence(content: string): string {
  const matches = content.match(/`+/g);
  const max = matches ? Math.max(...matches.map((item) => item.length)) : 0;
  return "`".repeat(Math.max(3, max + 1));
}

function formatTimestamp(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function buildThreadMarkdownExport({
  title,
  threadId,
  messages,
  status,
  includeReasoning = false,
  includeTools = false,
  includeContextSummary = false,
  exportedAt = new Date(),
  t = (key) => key,
}: ExportMarkdownOptions): ExportMarkdownResult {
  const hasCompactedHistory = messages.some((msg) => msg.role === "context_summary");
  const isRunning = status === "running" || status === "stopping";
  const warnings: string[] = [];

  if (hasCompactedHistory) {
    warnings.push(t("该会话已压缩历史，仅导出当前可见记录。"));
  }
  if (isRunning) {
    warnings.push(t("当前线程仍在运行，未完成的流式片段未包含在导出中。"));
  }
  warnings.push(t("导出前请检查正文中是否包含您自行输入的敏感信息。"));

  const exportedAtText =
    exportedAt instanceof Date
      ? exportedAt.toISOString()
      : (formatTimestamp(exportedAt) ?? new Date().toISOString());

  const redactedTitle = redactSecrets(title.trim()).text || t("未命名会话");
  const sections: string[] = [];
  let messageCount = 0;

  sections.push(`# ${redactedTitle}`);
  sections.push(`- ${t("线程 ID")}: \`${redactSecrets(threadId).text}\``);
  sections.push(`- ${t("导出时间")}: ${exportedAtText}`);
  if (hasCompactedHistory) {
    sections.push(`- ${t("说明")}: ${t("该会话已压缩历史，仅导出当前可见记录。")}`);
  }
  if (isRunning) {
    sections.push(`- ${t("说明")}: ${t("当前线程仍在运行，未完成的流式片段未包含在导出中。")}`);
  }

  for (const message of messages) {
    if (message.role === "system") continue;
    // Skip unconfirmed optimistic pending projections created before server acknowledgement.
    if (message.id?.startsWith("pending-")) continue;
    if (message.role === "tool" && !includeTools) continue;
    if (message.role === "context_summary" && !includeContextSummary) continue;

    const time = formatTimestamp(message.created_at);
    const timeSuffix = time ? ` (${time})` : "";

    if (message.role === "context_summary") {
      const cleaned = redactSecrets(message.text).text;
      sections.push(`\n## ${t("上下文摘要")}${timeSuffix}\n\n${cleaned.trim()}`);
      messageCount += 1;
      continue;
    }

    if (message.role === "human" || message.role === "user") {
      const cleaned = redactSecrets(message.text).text;
      sections.push(`\n## ${t("用户")}${timeSuffix}\n\n${cleaned}`);
      messageCount += 1;
      continue;
    }

    if (message.role === "agent_inbox") {
      const cleaned = redactSecrets(message.text).text;
      sections.push(`\n## ${t("子 Agent 通知")}${timeSuffix}\n\n${cleaned}`);
      messageCount += 1;
      continue;
    }

    if (message.role === "tool") {
      const toolLabel = redactSecrets(message.tool_name || "tool").text;
      const bodyParts: string[] = [`\n### ${t("工具记录")}: \`${toolLabel}\`${timeSuffix}`];
      if (message.tool_input && Object.keys(message.tool_input).length > 0) {
        const inputJson = redactSecrets(JSON.stringify(message.tool_input, null, 2)).text;
        const fence = safeFence(inputJson);
        bodyParts.push(`\n${fence}json\n${inputJson}\n${fence}`);
      }
      if (message.text.trim()) {
        const toolText = redactSecrets(message.text).text;
        const fence = safeFence(toolText);
        bodyParts.push(`\n${fence}text\n${toolText}\n${fence}`);
      }
      sections.push(bodyParts.join("\n"));
      messageCount += 1;
      continue;
    }

    if (message.role === "ai" || message.role === "assistant") {
      const parts: string[] = [];
      const hasText = Boolean(message.text.trim());
      const hasSummary = Boolean(includeReasoning && message.reasoning_summary?.trim());
      if (!hasText && !hasSummary) continue;

      const label = redactSecrets(message.agent_name?.trim() || "").text || t("助手");
      parts.push(`\n## ${label}${timeSuffix}`);

      if (hasSummary && message.reasoning_summary) {
        const summary = redactSecrets(message.reasoning_summary).text;
        const quoted = summary
          .split("\n")
          .map((line) => (line ? `> ${line}` : ">"))
          .join("\n");
        parts.push(`\n**${t("思考摘要")}**\n\n${quoted}`);
      }
      if (hasText) {
        parts.push(`\n${redactSecrets(message.text).text}`);
      }
      sections.push(parts.join("\n"));
      messageCount += 1;
    }
  }

  return {
    filename: sanitizeExportFilename(redactedTitle),
    markdown: `${sections.join("\n").trim()}\n`,
    warnings,
    messageCount,
    hasCompactedHistory,
    isRunning,
  };
}

export function downloadMarkdownFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
