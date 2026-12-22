import { describe, expect, it } from "vitest";
import type { AgentMessage } from "../api/types";
import { buildThreadMarkdownExport, redactSecrets, sanitizeExportFilename } from "./exportMarkdown";

describe("sanitizeExportFilename", () => {
  it("preserves CJK characters and strips illegal filename characters", () => {
    expect(sanitizeExportFilename('修复: 前端/布局*问题? "测试"')).toBe(
      "修复 前端 布局 问题 测试.md",
    );
    expect(sanitizeExportFilename("   ...  ")).toBe("sayacode-thread.md");
    expect(sanitizeExportFilename("说明.md")).toBe("说明.md");
  });
});

describe("redactSecrets", () => {
  it("redacts bearer tokens, sk- keys, and key/token assignments", () => {
    const input =
      'Authorization: Bearer abcdef1234567890\napi_key="supersecret12345"\nsk-abcdefghijklmnopqrstuvwxyz';
    const result = redactSecrets(input);
    expect(result.redacted).toBe(true);
    expect(result.text).not.toContain("abcdef1234567890");
    expect(result.text).not.toContain("supersecret12345");
    expect(result.text).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
    expect(result.text).toContain("[REDACTED]");
  });
});

describe("buildThreadMarkdownExport", () => {
  const baseMessages: AgentMessage[] = [
    { id: "sys", role: "system", text: "INTERNAL SYSTEM PROMPT" },
    { id: "u1", role: "human", text: "帮我看一下代码", created_at: "2026-12-22T08:00:00Z" },
    {
      id: "t1",
      role: "tool",
      tool_name: "read_file",
      tool_input: { path: "src/app.ts" },
      text: "const a = ```nested```;\n",
      created_at: "2026-12-22T08:00:01Z",
    },
    {
      id: "a1",
      role: "ai",
      agent_name: "SAYA",
      reasoning_summary: "先检查入口文件",
      text: "已检查完毕。",
      created_at: "2026-12-22T08:00:02Z",
    },
  ];

  it("exports confirmed messages in order, excluding system, reasoning, and tools by default", () => {
    const exported = buildThreadMarkdownExport({
      title: "代码审查",
      threadId: "thread-1",
      messages: baseMessages,
      status: "completed",
      exportedAt: "2026-12-22T09:00:00Z",
    });
    expect(exported.filename).toBe("代码审查.md");
    expect(exported.messageCount).toBe(2);
    expect(exported.hasCompactedHistory).toBe(false);
    expect(exported.isRunning).toBe(false);
    expect(exported.markdown).toContain("帮我看一下代码");
    expect(exported.markdown).toContain("已检查完毕。");
    expect(exported.markdown).not.toContain("INTERNAL SYSTEM PROMPT");
    expect(exported.markdown).not.toContain("先检查入口文件");
    expect(exported.markdown).not.toContain("read_file");
    expect(exported.warnings.some((w) => w.includes("敏感信息"))).toBe(true);
  });

  it("includes public reasoning summary and tool records only when explicitly enabled, with safe fences", () => {
    const exported = buildThreadMarkdownExport({
      title: "详细导出",
      threadId: "thread-2",
      messages: baseMessages,
      includeReasoning: true,
      includeTools: true,
    });
    expect(exported.messageCount).toBe(3);
    expect(exported.markdown).toContain("思考摘要");
    expect(exported.markdown).toContain("> 先检查入口文件");
    expect(exported.markdown).toContain("read_file");
    // Tool output contains triple backticks so fence must be 4 backticks
    expect(exported.markdown).toContain("````text");
  });

  it("warns about compacted history and running status", () => {
    const exported = buildThreadMarkdownExport({
      title: "长会话",
      threadId: "thread-3",
      messages: [{ id: "c1", role: "context_summary", text: "之前已压缩的摘要" }, ...baseMessages],
      status: "running",
    });
    expect(exported.hasCompactedHistory).toBe(true);
    expect(exported.isRunning).toBe(true);
    expect(exported.warnings.some((w) => w.includes("压缩"))).toBe(true);
    expect(exported.warnings.some((w) => w.includes("运行"))).toBe(true);
  });
});
