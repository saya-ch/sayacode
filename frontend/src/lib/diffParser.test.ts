import { describe, expect, it } from "vitest";
import {
  buildSideBySideRows,
  DEFAULT_MAX_LINE_LENGTH,
  indexGitDiff,
  parseDiffFile,
  unquoteGitPath,
} from "./diffParser";

describe("unquoteGitPath", () => {
  it("decodes octal UTF-8 CJK paths and escapes", () => {
    expect(unquoteGitPath('"docs/\\344\\270\\255\\346\\226\\207 \\"test\\".md"')).toBe(
      'docs/中文 "test".md',
    );
    expect(unquoteGitPath("plain/path with spaces.ts")).toBe("plain/path with spaces.ts");
  });
});

describe("indexGitDiff & parseDiffFile", () => {
  it("handles empty and whitespace-only diffs", () => {
    const empty = indexGitDiff("");
    expect(empty.isEmpty).toBe(true);
    expect(empty.malformed).toBe(false);
    expect(empty.files).toEqual([]);

    const ws = indexGitDiff("   \r\n\t  ");
    expect(ws.isEmpty).toBe(true);
    expect(ws.files).toEqual([]);
  });

  it("extracts metadata and patch from WorktreeManager inspect object", () => {
    const doc = indexGitDiff({
      branch: "sayacode/task-123",
      status: "## sayacode/task-123",
      patch_sha256: "abc123",
      ignored_paths: ["dist/"],
      patch: [
        "diff --git a/src/a.ts b/src/a.ts",
        "index 1111111..2222222 100644",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -1,2 +1,2 @@",
        " const x = 1;",
        "-const y = 2;",
        "+const y = 3;",
        "",
      ].join("\n"),
    });
    expect(doc.metadata.isObjectPayload).toBe(true);
    expect(doc.metadata.branch).toBe("sayacode/task-123");
    expect(doc.metadata.ignoredPaths).toEqual(["dist/"]);
    expect(doc.files).toHaveLength(1);
    expect(doc.totalAdditions).toBe(1);
    expect(doc.totalDeletions).toBe(1);
  });

  it("handles spaces, quotes, and CJK paths", () => {
    const patch = [
      "diff --git a/my dir/hello world.ts b/my dir/hello world.ts",
      "index 111..222 100644",
      "--- a/my dir/hello world.ts",
      "+++ b/my dir/hello world.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      'diff --git "a/docs/\\344\\270\\255\\346\\226\\207\\350\\257\\264\\346\\230\\216.md" "b/docs/\\344\\270\\255\\346\\226\\207\\350\\257\\264\\346\\230\\216.md"',
      "new file mode 100644",
      "index 000..333",
      "--- /dev/null",
      '+++ "b/docs/\\344\\270\\255\\346\\226\\207\\350\\257\\264\\346\\230\\216.md"',
      "@@ -0,0 +1 @@",
      "+你好世界",
      "",
    ].join("\n");

    const doc = indexGitDiff(patch);
    expect(doc.malformed).toBe(false);
    expect(doc.files).toHaveLength(2);
    expect(doc.files[0]?.displayPath).toBe("my dir/hello world.ts");
    expect(doc.files[1]?.displayPath).toBe("docs/中文说明.md");
    expect(doc.files[1]?.status).toBe("added");
    expect(doc.files[1]?.additions).toBe(1);
  });

  it("handles renames, add, delete, and mode-only changes", () => {
    const patch = [
      "diff --git a/old.ts b/new.ts",
      "similarity index 100%",
      "rename from old.ts",
      "rename to new.ts",
      "diff --git a/script.sh b/script.sh",
      "old mode 100644",
      "new mode 100755",
      "diff --git a/removed.txt b/removed.txt",
      "deleted file mode 100644",
      "index 123..000",
      "--- a/removed.txt",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-line 1",
      "-line 2",
      "diff --git a/added.txt b/added.txt",
      "new file mode 100644",
      "index 000..456",
      "--- /dev/null",
      "+++ b/added.txt",
      "@@ -0,0 +1 @@",
      "+hello",
      "",
    ].join("\n");

    const doc = indexGitDiff(patch);
    expect(doc.files.map((f) => f.status)).toEqual(["renamed", "mode", "deleted", "added"]);
    expect(doc.files[0]?.displayPath).toBe("old.ts → new.ts");
    expect(doc.files[1]?.oldMode).toBe("100644");
    expect(doc.files[1]?.newMode).toBe("100755");
    expect(doc.files[2]?.deletions).toBe(2);
    expect(doc.files[3]?.additions).toBe(1);
  });

  it("handles CRLF and no-newline markers cleanly", () => {
    const patch = [
      "diff --git a/a.txt b/a.txt",
      "index 111..222 100644",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1 +1 @@",
      "-foo",
      "\\ No newline at end of file",
      "+bar",
      "\\ No newline at end of file",
      "",
    ].join("\r\n");

    const doc = indexGitDiff(patch);
    const parsed = parseDiffFile(doc, doc.files[0]!);
    expect(parsed.hunks).toHaveLength(1);
    expect(parsed.hunks[0]?.lines).toHaveLength(2);
    expect(parsed.hunks[0]?.lines[0]?.content).toBe("foo");
    expect(parsed.hunks[0]?.lines[0]?.noNewline).toBe(true);
    expect(parsed.hunks[0]?.lines[1]?.content).toBe("bar");
    expect(parsed.hunks[0]?.lines[1]?.noNewline).toBe(true);
  });

  it("does not expand binary patch bodies and does not obscure subsequent files", () => {
    const patch = [
      "diff --git a/demo.gif b/demo.gif",
      "new file mode 100644",
      "index 0000000..1111111",
      "GIT binary patch",
      "literal 1234",
      "zcmV+c1+ENCODED_BINARY_BODY_SHOULD_NOT_EXPAND",
      "+fake-addition-inside-binary",
      "-fake-deletion-inside-binary",
      "",
      "diff --git a/src/last.ts b/src/last.ts",
      "index 222..333 100644",
      "--- a/src/last.ts",
      "+++ b/src/last.ts",
      "@@ -1 +1 @@",
      "-before",
      "+after",
      "",
    ].join("\n");

    const doc = indexGitDiff(patch);
    expect(doc.files).toHaveLength(2);
    expect(doc.files[0]?.isBinary).toBe(true);
    expect(doc.files[0]?.additions).toBe(0);
    expect(doc.files[0]?.deletions).toBe(0);
    expect(doc.binaryCount).toBe(1);

    const binaryParsed = parseDiffFile(doc, doc.files[0]!);
    expect(binaryParsed.hunks).toHaveLength(0);
    expect(binaryParsed.headerLines.join("\n")).not.toContain("ENCODED_BINARY_BODY");

    expect(doc.files[1]?.displayPath).toBe("src/last.ts");
    const lastParsed = parseDiffFile(doc, doc.files[1]!);
    expect(lastParsed.hunks[0]?.lines[1]?.content).toBe("after");
  });

  it("degrades large single lines cleanly and allows on-demand expansion", () => {
    const longLine = "x".repeat(DEFAULT_MAX_LINE_LENGTH + 500);
    const patch = [
      "diff --git a/bundle.js b/bundle.js",
      "index 111..222 100644",
      "--- a/bundle.js",
      "+++ b/bundle.js",
      "@@ -1 +1 @@",
      "-short",
      `+${longLine}`,
      "",
    ].join("\n");

    const doc = indexGitDiff(patch);
    expect(doc.files[0]?.hasLongLine).toBe(true);

    const degraded = parseDiffFile(doc, doc.files[0]!);
    expect(degraded.hasTruncatedLines).toBe(true);
    expect(degraded.hunks[0]?.lines[1]?.truncated).toBe(true);
    expect(degraded.hunks[0]?.lines[1]?.originalLength).toBe(longLine.length);
    expect(degraded.hunks[0]?.lines[1]?.content.length).toBeLessThan(longLine.length);

    const expanded = parseDiffFile(doc, doc.files[0]!, { expandLongLines: true });
    expect(expanded.hasTruncatedLines).toBe(false);
    expect(expanded.hunks[0]?.lines[1]?.content).toBe(longLine);
  });

  it("flags malformed diffs without losing rawText", () => {
    const garbage = "this is not a git diff at all\njust some text";
    const doc = indexGitDiff(garbage);
    expect(doc.malformed).toBe(true);
    expect(doc.isEmpty).toBe(false);
    expect(doc.rawText).toBe(garbage);
    expect(doc.files).toEqual([]);
  });

  it("handles 34-file-style diffs including a binary file in the middle", () => {
    const parts: string[] = [];
    for (let i = 0; i < 34; i += 1) {
      if (i === 10) {
        parts.push(
          "diff --git a/assets/demo.gif b/assets/demo.gif",
          "index 111..222 100644",
          "Binary files a/assets/demo.gif and b/assets/demo.gif differ",
        );
      } else {
        parts.push(
          `diff --git a/frontend/src/file-${i}.ts b/frontend/src/file-${i}.ts`,
          "index 111..222 100644",
          `--- a/frontend/src/file-${i}.ts`,
          `+++ b/frontend/src/file-${i}.ts`,
          "@@ -1 +1,2 @@",
          " line 1",
          `+added in file ${i}`,
        );
      }
    }
    const doc = indexGitDiff(parts.join("\n"));
    expect(doc.files).toHaveLength(34);
    expect(doc.files[10]?.isBinary).toBe(true);
    expect(doc.files[33]?.displayPath).toBe("frontend/src/file-33.ts");
    const last = parseDiffFile(doc, doc.files[33]!);
    expect(last.hunks[0]?.lines[1]?.content).toBe("added in file 33");
  });

  it("pairs deleted and added runs cleanly in buildSideBySideRows", () => {
    const patch = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1,3 +1,4 @@",
      " keep",
      "-old1",
      "-old2",
      "+new1",
      "+new2",
      "+new3",
      "",
    ].join("\n");
    const doc = indexGitDiff(patch);
    const parsed = parseDiffFile(doc, doc.files[0]!);
    const rows = buildSideBySideRows(parsed.hunks[0]!.lines);
    expect(rows).toHaveLength(4);
    expect(rows[0]?.left?.content).toBe("keep");
    expect(rows[0]?.right?.content).toBe("keep");
    expect(rows[1]?.left?.content).toBe("old1");
    expect(rows[1]?.right?.content).toBe("new1");
    expect(rows[3]?.left).toBeNull();
    expect(rows[3]?.right?.content).toBe("new3");
  });
});
