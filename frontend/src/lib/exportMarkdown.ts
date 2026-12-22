import type { AgentMessage } from "../api/types";

export interface ExportMarkdownOptions {
  title: string;
  threadId: string;
  messages: AgentMessage[];
  status?: string | null;
  includeReasoning?: boolean;
  includeTools?: boolean;
  exportedAt?: Date | string;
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
const SECRET_PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:api[_-]?key|access[_-]?token|csrf[_-]?token|auth[_-]?token|secret)\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{8,}["']?/gi,
];

export function redactSecrets(text: string): { text: string; redacted: boolean } {
  let result = text;
  let redacted = false;
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(result)) {
      redacted = true;
      pattern.lastIndex = 0;
      result = result.replace(pattern, (match) => {
        if (/^Bearer\s+/i.test(match)) return "Bearer [REDACTED]";
        if (/^sk-/i.test(match)) return "sk-[REDACTED]";
        const sep = match.indexOf("=") >= 0 ? "=" : ":";
        return `${match.slice(0, match.indexOf(sep) + 1)} [REDACTED]`;
      });
    }
  }
  return { text: result, redacted };
}

export function sanitizeExportFilename(title: string, fallback = "sayacode-thread"): string {
  const cleaned = title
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
  exportedAt = new Date(),
}: ExportMarkdownOptions): ExportMarkdownResult {
  const hasCompactedHistory = messages.some((msg) => msg.role === "context_summary");
  const isRunning = status === "running" || status === "stopping";
  const warnings: string[] = [];

  if (hasCompactedHistory) {
    warnings.push("该会话已压缩历史，仅导出当前可见记录。");
  }
  if (isRunning) {
    warnings.push("当前线程仍在运行，未完成的流式片段未包含在导出中。");
  }
  warnings.push("导出前请检查正文中是否包含您自行输入的敏感信息。");

  const exportedAtText =
    exportedAt instanceof Date
      ? exportedAt.toISOString()
      : (formatTimestamp(exportedAt) ?? new Date().toISOString());

  const sections: string[] = [];
  let messageCount = 0;

  sections.push(`# ${title.trim() || "未命名会话"}`);
  sections.push(`- 线程 ID: \`${threadId}\``);
  sections.push(`- 导出时间: ${exportedAtText}`);
  if (hasCompactedHistory) {
    sections.push(`- 说明: 该会话已压缩历史，仅导出当前可见记录。`);
  }
  if (isRunning) {
    sections.push(`- 说明: 当前线程仍在运行，未完成的流式片段未包含。`);
  }

  for (const message of messages) {
    if (message.role === "system") continue;
    if (message.role === "tool" && !includeTools) continue;

    const time = formatTimestamp(message.created_at);
    const timeSuffix = time ? ` (${time})` : "";

    if (message.role === "context_summary") {
      const cleaned = redactSecrets(message.text).text;
      sections.push(`\n## 上下文摘要${timeSuffix}\n\n${cleaned.trim()}`);
      messageCount += 1;
      continue;
    }

    if (message.role === "human" || message.role === "user") {
      const cleaned = redactSecrets(message.text).text;
      sections.push(`\n## 用户${timeSuffix}\n\n${cleaned}`);
      messageCount += 1;
      continue;
    }

    if (message.role === "agent_inbox") {
      const cleaned = redactSecrets(message.text).text;
      sections.push(`\n## 子 Agent 通知${timeSuffix}\n\n${cleaned}`);
      messageCount += 1;
      continue;
    }

    if (message.role === "tool") {
      const toolLabel = message.tool_name || "tool";
      const bodyParts: string[] = [`\n### 工具记录: \`${toolLabel}\`${timeSuffix}`];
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

      const label = message.agent_name?.trim() || "助手";
      parts.push(`\n## ${label}${timeSuffix}`);

      if (hasSummary && message.reasoning_summary) {
        const summary = redactSecrets(message.reasoning_summary).text;
        const quoted = summary
          .split("\n")
          .map((line) => (line ? `> ${line}` : ">"))
          .join("\n");
        parts.push(`\n**思考摘要**\n\n${quoted}`);
      }
      if (hasText) {
        parts.push(`\n${redactSecrets(message.text).text}`);
      }
      sections.push(parts.join("\n"));
      messageCount += 1;
    }
  }

  return {
    filename: sanitizeExportFilename(title),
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
