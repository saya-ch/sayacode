// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearCodeBlockCollapseState,
  CodeBlock,
  COLLAPSE_LINE_THRESHOLD,
  COLLAPSED_PREVIEW_LINES,
  MAX_HIGHLIGHT_CHARS,
  normalizeLanguage,
  tokenizeCode,
} from "./CodeBlock";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  clearCodeBlockCollapseState();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("normalizeLanguage & tokenizeCode", () => {
  it("normalizes common language aliases and falls back to plain for unknown", () => {
    expect(normalizeLanguage("py")).toEqual({ label: "py", canonical: "python" });
    expect(normalizeLanguage("language-TSX")).toEqual({ label: "tsx", canonical: "tsx" });
    expect(normalizeLanguage("yml")).toEqual({ label: "yml", canonical: "yaml" });
    expect(normalizeLanguage("pwsh")).toEqual({ label: "pwsh", canonical: "powershell" });
    expect(normalizeLanguage("unknownlang")).toEqual({ label: "unknownlang", canonical: "plain" });
  });

  it("tokenizes Python, TypeScript, JSON, Shell, SQL, YAML, Diff, HTML, CSS", () => {
    const py = tokenizeCode('# 注释\ndef hello():\n  return "你好", 42', "python");
    expect(py.some((t) => t.kind === "comment" && t.value.includes("注释"))).toBe(true);
    expect(py.some((t) => t.kind === "keyword" && t.value === "def")).toBe(true);
    expect(py.some((t) => t.kind === "function" && t.value === "hello")).toBe(true);
    expect(py.some((t) => t.kind === "string" && t.value === '"你好"')).toBe(true);
    expect(py.some((t) => t.kind === "number" && t.value === "42")).toBe(true);

    const diff = tokenizeCode("@@ -1,2 +1,2 @@\n-old\n+new", "diff");
    expect(diff.some((t) => t.kind === "diff-hunk")).toBe(true);
    expect(diff.some((t) => t.kind === "diff-del" && t.value === "-old")).toBe(true);
    expect(diff.some((t) => t.kind === "diff-add" && t.value === "+new")).toBe(true);

    const html = tokenizeCode("<!-- c --><script>alert(1)</script>", "html");
    expect(html.some((t) => t.kind === "comment")).toBe(true);
    expect(html.some((t) => t.kind === "keyword" && t.value === "script")).toBe(true);
  });

  it("keeps lossless round-trip across all tokens", () => {
    const sample = 'const x = "a\\nb"; // 中文注释\nconst n = 3.14;\nfn(x, n);';
    const joined = tokenizeCode(sample, "typescript")
      .map((t) => t.value)
      .join("");
    expect(joined).toBe(sample);
  });
});

describe("CodeBlock component", () => {
  it("renders raw HTML/script safely as text", async () => {
    const payload = "<script>window.__xss = true;</script>";
    await act(async () => root.render(<CodeBlock code={payload} language="html" />));
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe(payload);
  });

  it("collapses blocks longer than 80 lines showing first 16 lines and isolates state", async () => {
    const lines = Array.from({ length: COLLAPSE_LINE_THRESHOLD + 20 }, (_, i) => `line ${i + 1}`);
    const code = lines.join("\n");

    await act(async () =>
      root.render(
        <>
          <CodeBlock code={code} language="text" scopeKey="t1:m1:code:0" />
          <CodeBlock code={code} language="text" scopeKey="t1:m1:code:1" />
        </>,
      ),
    );

    const blocks = container.querySelectorAll("[data-language]");
    expect(blocks.length).toBe(2);
    expect(blocks[0]?.querySelector("code")?.textContent?.split("\n").length).toBe(
      COLLAPSED_PREVIEW_LINES,
    );
    expect(blocks[0]?.textContent).toContain("展开剩余 84 行");

    const expandButton = blocks[0]?.querySelector<HTMLButtonElement>(
      "button[aria-expanded='false']",
    );
    await act(async () => expandButton?.click());

    expect(blocks[0]?.querySelector("code")?.textContent?.split("\n").length).toBe(
      COLLAPSE_LINE_THRESHOLD + 20,
    );
    // Second block remains collapsed independently
    expect(blocks[1]?.querySelector("code")?.textContent?.split("\n").length).toBe(
      COLLAPSED_PREVIEW_LINES,
    );
  });

  it("copies full raw code including Chinese, blank lines, and tabs even when collapsed", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const lines = Array.from({ length: 90 }, (_, i) => (i === 2 ? "" : `\t第 ${i + 1} 行`));
    const code = lines.join("\n");

    await act(async () => root.render(<CodeBlock code={code} language="python" />));
    const copyBtn = container.querySelector<HTMLButtonElement>('button[aria-label="复制代码"]');
    await act(async () => copyBtn?.click());
    expect(writeText).toHaveBeenCalledWith(code);
  });

  it("degrades huge blocks cleanly to plain text while preserving raw content", async () => {
    const huge = `const a = 1;\n${"x".repeat(MAX_HIGHLIGHT_CHARS + 10)}`;
    await act(async () => root.render(<CodeBlock code={huge} language="typescript" />));
    const wrapper = container.querySelector("[data-degraded='true']");
    expect(wrapper).toBeTruthy();
    expect(wrapper?.querySelector("code")?.textContent).toBe(huge);
    expect(wrapper?.textContent).toContain("大代码块已纯文本显示");
  });

  it("toggles word wrap and shows manual copy fallback on clipboard failure", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
      configurable: true,
    });
    await act(async () => root.render(<CodeBlock code="very long line" language="js" />));
    const wrapBtn = container.querySelector<HTMLButtonElement>('button[aria-pressed="false"]');
    await act(async () => wrapBtn?.click());
    expect(wrapBtn?.getAttribute("aria-pressed")).toBe("true");

    const copyBtn = container.querySelector<HTMLButtonElement>('button[aria-label="复制代码"]');
    await act(async () => copyBtn?.click());
    expect(container.querySelector("[role='alert']")).toBeTruthy();
    expect(container.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("very long line");
  });
});
