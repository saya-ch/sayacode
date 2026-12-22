export type DiffFileStatus =
  "added" | "deleted" | "modified" | "renamed" | "copied" | "mode" | "binary" | "unknown";

export interface DiffHunkIndex {
  id: string;
  header: string;
  sectionHeading: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  startOffset: number;
  endOffset: number;
  additions: number;
  deletions: number;
}

export interface DiffFileIndex {
  id: string;
  index: number;
  oldPath: string | null;
  newPath: string | null;
  displayPath: string;
  status: DiffFileStatus;
  oldMode?: string;
  newMode?: string;
  similarity?: string;
  isBinary: boolean;
  binarySummary?: string;
  additions: number;
  deletions: number;
  hunkCount: number;
  startOffset: number;
  endOffset: number;
  rawSize: number;
  hasLongLine: boolean;
  malformed: boolean;
  hunks: DiffHunkIndex[];
}

export interface DiffMetadata {
  branch?: string;
  status?: string;
  stat?: string;
  patchSha256?: string;
  ignoredPaths: string[];
  isObjectPayload: boolean;
}

export interface DiffDocument {
  rawText: string;
  files: DiffFileIndex[];
  totalAdditions: number;
  totalDeletions: number;
  binaryCount: number;
  isEmpty: boolean;
  malformed: boolean;
  malformedReason?: string;
  metadata: DiffMetadata;
}

export type DiffLineType = "context" | "add" | "del" | "meta";

export interface DiffLine {
  type: DiffLineType;
  prefix: " " | "+" | "-" | "\\";
  content: string;
  oldLine: number | null;
  newLine: number | null;
  noNewline: boolean;
  isLong: boolean;
  originalLength: number;
  truncated: boolean;
}

export interface ParsedDiffHunk {
  id: string;
  header: string;
  sectionHeading: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
  truncatedLines: number;
}

export interface ParsedDiffFile {
  file: DiffFileIndex;
  headerLines: string[];
  hunks: ParsedDiffHunk[];
  hasTruncatedLines: boolean;
}

export interface SideBySideRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

export interface ParseDiffOptions {
  maxLineLength?: number;
  maxLinesPerHunk?: number;
  expandLongLines?: boolean;
}

export const DEFAULT_MAX_LINE_LENGTH = 2000;
export const DEFAULT_MAX_LINES_PER_HUNK = 5000;

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;
const OCTAL_ESCAPE_RE = /\\([0-7]{3})|\\([abfnrtv\\"])/g;

function decodeGitQuotedBytes(raw: string): string {
  const bytes: number[] = [];
  let lastIndex = 0;
  OCTAL_ESCAPE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = OCTAL_ESCAPE_RE.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      const plain = raw.slice(lastIndex, match.index);
      const encoded = new TextEncoder().encode(plain);
      for (const byte of encoded) bytes.push(byte);
    }
    if (match[1] !== undefined) {
      bytes.push(Number.parseInt(match[1], 8));
    } else if (match[2] !== undefined) {
      switch (match[2]) {
        case "a":
          bytes.push(0x07);
          break;
        case "b":
          bytes.push(0x08);
          break;
        case "f":
          bytes.push(0x0c);
          break;
        case "n":
          bytes.push(0x0a);
          break;
        case "r":
          bytes.push(0x0d);
          break;
        case "t":
          bytes.push(0x09);
          break;
        case "v":
          bytes.push(0x0b);
          break;
        case "\\":
          bytes.push(0x5c);
          break;
        case '"':
          bytes.push(0x22);
          break;
      }
    }
    lastIndex = OCTAL_ESCAPE_RE.lastIndex;
  }
  if (lastIndex < raw.length) {
    const encoded = new TextEncoder().encode(raw.slice(lastIndex));
    for (const byte of encoded) bytes.push(byte);
  }
  try {
    return new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes));
  } catch {
    return raw;
  }
}

export function unquoteGitPath(input: string): string {
  const trimmed = input.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return decodeGitQuotedBytes(trimmed.slice(1, -1));
  }
  return trimmed;
}

function stripDiffPrefix(path: string, prefix: "a/" | "b/"): string {
  if (path === "/dev/null") return path;
  if (path.startsWith(prefix)) return path.slice(prefix.length);
  return path;
}

function readQuotedToken(text: string, start: number): { value: string; next: number } | null {
  if (text[start] !== '"') return null;
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === '"') {
      return { value: text.slice(start, i + 1), next: i + 1 };
    }
    i += 1;
  }
  return null;
}

function parseDiffGitHeader(headerLine: string): {
  oldPath: string | null;
  newPath: string | null;
} {
  const rest = headerLine.slice("diff --git ".length).trim();
  if (!rest) return { oldPath: null, newPath: null };

  // Case 1: first token is quoted
  if (rest.startsWith('"')) {
    const first = readQuotedToken(rest, 0);
    if (first) {
      const afterFirst = rest.slice(first.next).trimStart();
      if (afterFirst.startsWith('"')) {
        const second = readQuotedToken(afterFirst, 0);
        if (second) {
          return {
            oldPath: stripDiffPrefix(unquoteGitPath(first.value), "a/"),
            newPath: stripDiffPrefix(unquoteGitPath(second.value), "b/"),
          };
        }
      }
      return {
        oldPath: stripDiffPrefix(unquoteGitPath(first.value), "a/"),
        newPath: stripDiffPrefix(unquoteGitPath(afterFirst), "b/"),
      };
    }
  }

  // Case 2: unquoted first token, possibly quoted second token (e.g. a/x "b/y z")
  const quotedSecondIdx = rest.indexOf(' "b/');
  if (quotedSecondIdx !== -1) {
    const first = rest.slice(0, quotedSecondIdx).trim();
    const second = rest.slice(quotedSecondIdx + 1).trim();
    return {
      oldPath: stripDiffPrefix(unquoteGitPath(first), "a/"),
      newPath: stripDiffPrefix(unquoteGitPath(second), "b/"),
    };
  }

  // Case 3: both unquoted, handle spaces by matching identical "a/<p> b/<p>" split
  const marker = " b/";
  let idx = rest.indexOf(marker);
  while (idx !== -1) {
    const candidateA = rest.slice(0, idx);
    const candidateB = rest.slice(idx + 1);
    if (
      candidateA.startsWith("a/") &&
      candidateB.startsWith("b/") &&
      candidateA.slice(2) === candidateB.slice(2)
    ) {
      return { oldPath: candidateA.slice(2), newPath: candidateB.slice(2) };
    }
    idx = rest.indexOf(marker, idx + 1);
  }

  // Fallback: last occurrence of " b/"
  const lastIdx = rest.lastIndexOf(marker);
  if (lastIdx !== -1) {
    return {
      oldPath: stripDiffPrefix(unquoteGitPath(rest.slice(0, lastIdx)), "a/"),
      newPath: stripDiffPrefix(unquoteGitPath(rest.slice(lastIdx + 1)), "b/"),
    };
  }

  // Last resort: split on first whitespace
  const spaceIdx = rest.indexOf(" ");
  if (spaceIdx !== -1) {
    return {
      oldPath: stripDiffPrefix(unquoteGitPath(rest.slice(0, spaceIdx)), "a/"),
      newPath: stripDiffPrefix(unquoteGitPath(rest.slice(spaceIdx + 1)), "b/"),
    };
  }
  return { oldPath: stripDiffPrefix(unquoteGitPath(rest), "a/"), newPath: null };
}

function parseHeaderPath(line: string, prefix: "--- " | "+++ "): string | null {
  let raw = line.slice(prefix.length);
  // Strip optional tab-separated timestamp on non-git unified diffs
  const tabIdx = raw.indexOf("\t");
  if (tabIdx !== -1) raw = raw.slice(0, tabIdx);
  const unquoted = unquoteGitPath(raw);
  if (unquoted === "/dev/null") return null;
  return stripDiffPrefix(unquoted, prefix === "--- " ? "a/" : "b/");
}

function stripTrailingCR(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function forEachLineSlice(
  text: string,
  start: number,
  end: number,
  visitor: (line: string, lineStart: number, lineEnd: number) => boolean | void,
): void {
  let pos = start;
  while (pos < end) {
    let nl = text.indexOf("\n", pos);
    if (nl === -1 || nl >= end) {
      const rawLine = text.slice(pos, end);
      visitor(stripTrailingCR(rawLine), pos, end);
      return;
    }
    const rawLine = text.slice(pos, nl);
    const shouldStop = visitor(stripTrailingCR(rawLine), pos, nl + 1);
    if (shouldStop === false) return;
    pos = nl + 1;
  }
}

export function extractDiffPayload(input: unknown): {
  rawText: string;
  metadata: DiffMetadata;
  invalidPayload: boolean;
} {
  if (typeof input === "string") {
    return {
      rawText: input,
      metadata: { ignoredPaths: [], isObjectPayload: false },
      invalidPayload: false,
    };
  }
  if (input && typeof input === "object") {
    const record = input as Record<string, unknown>;
    const ignoredPaths = Array.isArray(record.ignored_paths)
      ? record.ignored_paths.filter((item): item is string => typeof item === "string")
      : [];
    const metadata: DiffMetadata = {
      branch: typeof record.branch === "string" ? record.branch : undefined,
      status: typeof record.status === "string" ? record.status : undefined,
      stat: typeof record.stat === "string" ? record.stat : undefined,
      patchSha256: typeof record.patch_sha256 === "string" ? record.patch_sha256 : undefined,
      ignoredPaths,
      isObjectPayload: true,
    };
    if (typeof record.patch === "string") {
      return { rawText: record.patch, metadata, invalidPayload: false };
    }
    if (typeof record.diff === "string") {
      return { rawText: record.diff, metadata, invalidPayload: false };
    }
    let fallback = "";
    try {
      fallback = JSON.stringify(input, null, 2);
    } catch {
      fallback = String(input);
    }
    return { rawText: fallback, metadata, invalidPayload: true };
  }
  if (input == null) {
    return {
      rawText: "",
      metadata: { ignoredPaths: [], isObjectPayload: false },
      invalidPayload: false,
    };
  }
  return {
    rawText: String(input),
    metadata: { ignoredPaths: [], isObjectPayload: false },
    invalidPayload: true,
  };
}

function buildFileIndex(
  rawText: string,
  index: number,
  startOffset: number,
  endOffset: number,
  maxLineLength: number,
): DiffFileIndex {
  let oldPath: string | null = null;
  let newPath: string | null = null;
  let renameFrom: string | null = null;
  let renameTo: string | null = null;
  let copyFrom: string | null = null;
  let copyTo: string | null = null;
  let oldMode: string | undefined;
  let newMode: string | undefined;
  let similarity: string | undefined;
  let isNewFile = false;
  let isDeletedFile = false;
  let isBinary = false;
  let binarySummary: string | undefined;
  let inBinaryBody = false;
  let hasLongLine = false;
  let additions = 0;
  let deletions = 0;
  let malformed = false;
  const hunks: DiffHunkIndex[] = [];
  let currentHunk: DiffHunkIndex | null = null;

  const finalizeHunk = (offset: number) => {
    if (currentHunk) {
      currentHunk.endOffset = offset;
      hunks.push(currentHunk);
      currentHunk = null;
    }
  };

  forEachLineSlice(rawText, startOffset, endOffset, (line, lineStart) => {
    if (line.length > maxLineLength && !inBinaryBody) {
      hasLongLine = true;
    }

    if (line.startsWith("diff --git ")) {
      const parsed = parseDiffGitHeader(line);
      oldPath = parsed.oldPath;
      newPath = parsed.newPath;
      return;
    }

    if (line.startsWith("@@ ")) {
      inBinaryBody = false;
      const match = HUNK_HEADER_RE.exec(line);
      if (match && match[1] !== undefined && match[3] !== undefined) {
        finalizeHunk(lineStart);
        currentHunk = {
          id: `file-${index}-hunk-${hunks.length}`,
          header: line,
          sectionHeading: (match[5] ?? "").trim(),
          oldStart: Number.parseInt(match[1], 10),
          oldLines: match[2] !== undefined ? Number.parseInt(match[2], 10) : 1,
          newStart: Number.parseInt(match[3], 10),
          newLines: match[4] !== undefined ? Number.parseInt(match[4], 10) : 1,
          startOffset: lineStart,
          endOffset,
          additions: 0,
          deletions: 0,
        };
        return;
      }
      malformed = true;
      return;
    }

    if (currentHunk) {
      if (line.startsWith("+")) {
        additions += 1;
        currentHunk.additions += 1;
      } else if (line.startsWith("-")) {
        deletions += 1;
        currentHunk.deletions += 1;
      }
      return;
    }

    if (inBinaryBody) {
      return;
    }

    if (line === "GIT binary patch") {
      isBinary = true;
      inBinaryBody = true;
      binarySummary = binarySummary ?? "GIT binary patch";
      return;
    }
    if (line.startsWith("Binary files ") && line.endsWith(" differ")) {
      isBinary = true;
      binarySummary = line;
      return;
    }
    if (line.startsWith("new file mode ")) {
      isNewFile = true;
      newMode = line.slice("new file mode ".length).trim();
      return;
    }
    if (line.startsWith("deleted file mode ")) {
      isDeletedFile = true;
      oldMode = line.slice("deleted file mode ".length).trim();
      return;
    }
    if (line.startsWith("old mode ")) {
      oldMode = line.slice("old mode ".length).trim();
      return;
    }
    if (line.startsWith("new mode ")) {
      newMode = line.slice("new mode ".length).trim();
      return;
    }
    if (line.startsWith("similarity index ")) {
      similarity = line.slice("similarity index ".length).trim();
      return;
    }
    if (line.startsWith("rename from ")) {
      renameFrom = unquoteGitPath(line.slice("rename from ".length));
      return;
    }
    if (line.startsWith("rename to ")) {
      renameTo = unquoteGitPath(line.slice("rename to ".length));
      return;
    }
    if (line.startsWith("copy from ")) {
      copyFrom = unquoteGitPath(line.slice("copy from ".length));
      return;
    }
    if (line.startsWith("copy to ")) {
      copyTo = unquoteGitPath(line.slice("copy to ".length));
      return;
    }
    if (line.startsWith("--- ")) {
      const parsed = parseHeaderPath(line, "--- ");
      if (parsed === null) {
        isNewFile = true;
      } else if (!oldPath) {
        oldPath = parsed;
      }
      return;
    }
    if (line.startsWith("+++ ")) {
      const parsed = parseHeaderPath(line, "+++ ");
      if (parsed === null) {
        isDeletedFile = true;
      } else if (!newPath) {
        newPath = parsed;
      }
      return;
    }
  });

  finalizeHunk(endOffset);

  const effectiveOld = renameFrom ?? copyFrom ?? oldPath;
  const effectiveNew = renameTo ?? copyTo ?? newPath;

  let status: DiffFileStatus = "modified";
  if (isNewFile) {
    status = "added";
  } else if (isDeletedFile) {
    status = "deleted";
  } else if (renameFrom !== null || renameTo !== null) {
    status = "renamed";
  } else if (copyFrom !== null || copyTo !== null) {
    status = "copied";
  } else if (isBinary && hunks.length === 0) {
    status = "binary";
  } else if (oldMode && newMode && hunks.length === 0) {
    status = "mode";
  } else if (!effectiveOld && !effectiveNew) {
    status = "unknown";
  }

  let displayPath = "(unknown)";
  if (status === "renamed" || status === "copied") {
    displayPath =
      effectiveOld && effectiveNew && effectiveOld !== effectiveNew
        ? `${effectiveOld} → ${effectiveNew}`
        : (effectiveNew ?? effectiveOld ?? "(unknown)");
  } else if (status === "deleted") {
    displayPath = effectiveOld ?? effectiveNew ?? "(unknown)";
  } else {
    displayPath = effectiveNew ?? effectiveOld ?? "(unknown)";
  }

  return {
    id: `file-${index}`,
    index,
    oldPath: effectiveOld,
    newPath: effectiveNew,
    displayPath,
    status,
    oldMode,
    newMode,
    similarity,
    isBinary,
    binarySummary,
    additions,
    deletions,
    hunkCount: hunks.length,
    startOffset,
    endOffset,
    rawSize: endOffset - startOffset,
    hasLongLine,
    malformed,
    hunks,
  };
}

/**
 * 第一阶段：只构建文件与 hunk 的字符偏移索引，不展开所有行对象。
 * 适合 34 文件 / 2 MB 级别补丁的快速定位。
 */
export function indexGitDiff(
  input: unknown,
  options: { maxLineLength?: number } = {},
): DiffDocument {
  const maxLineLength = options.maxLineLength ?? DEFAULT_MAX_LINE_LENGTH;
  const { rawText, metadata, invalidPayload } = extractDiffPayload(input);
  if (invalidPayload) {
    return {
      rawText,
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      binaryCount: 0,
      isEmpty: rawText.trim().length === 0,
      malformed: true,
      malformedReason: "unsupported-payload",
      metadata,
    };
  }
  if (!rawText.trim()) {
    return {
      rawText,
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      binaryCount: 0,
      isEmpty: true,
      malformed: false,
      metadata,
    };
  }

  const fileStarts: number[] = [];
  let inHunk = false;
  let pos = 0;
  const len = rawText.length;

  // Prefer splitting by "diff --git " markers outside hunk content? Wait: git diff
  // guarantees lines inside hunks start with ' ', '+', '-', or '\', never 'd'.
  while (pos < len) {
    const nl = rawText.indexOf("\n", pos);
    const lineEnd = nl === -1 ? len : nl;
    const rawLine = rawText.slice(pos, lineEnd);
    const line = stripTrailingCR(rawLine);

    if (line.startsWith("diff --git ")) {
      fileStarts.push(pos);
      inHunk = false;
    } else if (line.startsWith("@@ ")) {
      inHunk = true;
    } else if (!inHunk && fileStarts.length === 0 && line.startsWith("--- ")) {
      fileStarts.push(pos);
    }

    if (nl === -1) break;
    pos = nl + 1;
  }

  if (fileStarts.length === 0) {
    return {
      rawText,
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      binaryCount: 0,
      isEmpty: false,
      malformed: true,
      malformedReason: "no-diff-headers",
      metadata,
    };
  }

  // Fallback for plain multi-file unified diffs without "diff --git"
  const hasGitHeaders = fileStarts.some((offset) => rawText.startsWith("diff --git ", offset));
  let ranges: { start: number; end: number }[] = [];
  if (hasGitHeaders) {
    ranges = fileStarts.map((start, idx) => ({
      start,
      end: idx + 1 < fileStarts.length ? (fileStarts[idx + 1] ?? len) : len,
    }));
  } else {
    // Re-scan for "--- " boundaries outside hunks
    const plainStarts: number[] = [];
    let p = 0;
    let remainingOld = 0;
    let remainingNew = 0;
    while (p < len) {
      const nl = rawText.indexOf("\n", p);
      const lineEnd = nl === -1 ? len : nl;
      const line = stripTrailingCR(rawText.slice(p, lineEnd));
      const inActiveHunk = remainingOld > 0 || remainingNew > 0;
      if (!inActiveHunk && line.startsWith("--- ")) {
        plainStarts.push(p);
      } else if (line.startsWith("@@ ")) {
        const m = HUNK_HEADER_RE.exec(line);
        if (m) {
          remainingOld = m[2] !== undefined ? Number.parseInt(m[2], 10) : 1;
          remainingNew = m[4] !== undefined ? Number.parseInt(m[4], 10) : 1;
        }
      } else if (inActiveHunk) {
        if (line.startsWith(" ") || line === "") {
          remainingOld = Math.max(0, remainingOld - 1);
          remainingNew = Math.max(0, remainingNew - 1);
        } else if (line.startsWith("-")) {
          remainingOld = Math.max(0, remainingOld - 1);
        } else if (line.startsWith("+")) {
          remainingNew = Math.max(0, remainingNew - 1);
        }
      }
      if (nl === -1) break;
      p = nl + 1;
    }
    const starts = plainStarts.length > 0 ? plainStarts : fileStarts;
    ranges = starts.map((start, idx) => ({
      start,
      end: idx + 1 < starts.length ? (starts[idx + 1] ?? len) : len,
    }));
  }

  const files = ranges.map((range, idx) =>
    buildFileIndex(rawText, idx, range.start, range.end, maxLineLength),
  );

  let totalAdditions = 0;
  let totalDeletions = 0;
  let binaryCount = 0;
  let anyMalformed = false;
  for (const file of files) {
    totalAdditions += file.additions;
    totalDeletions += file.deletions;
    if (file.isBinary) binaryCount += 1;
    if (file.malformed) anyMalformed = true;
  }

  return {
    rawText,
    files,
    totalAdditions,
    totalDeletions,
    binaryCount,
    isEmpty: false,
    malformed: anyMalformed,
    malformedReason: anyMalformed ? "malformed-hunk" : undefined,
    metadata,
  };
}

/**
 * 第二阶段：按需解析单个文件的完整差异行。
 */
export function parseDiffFile(
  doc: DiffDocument,
  file: DiffFileIndex,
  options: ParseDiffOptions = {},
): ParsedDiffFile {
  const maxLineLength = options.maxLineLength ?? DEFAULT_MAX_LINE_LENGTH;
  const maxLinesPerHunk = options.maxLinesPerHunk ?? DEFAULT_MAX_LINES_PER_HUNK;
  const expandLongLines = options.expandLongLines ?? false;

  const firstHunk = file.hunks[0];
  const headerEnd = firstHunk ? firstHunk.startOffset : file.endOffset;
  const headerLines: string[] = [];
  if (!file.isBinary) {
    forEachLineSlice(doc.rawText, file.startOffset, headerEnd, (line) => {
      headerLines.push(line);
    });
  } else {
    // Never expand encoded binary patch body
    forEachLineSlice(doc.rawText, file.startOffset, headerEnd, (line) => {
      headerLines.push(line);
      if (
        line === "GIT binary patch" ||
        (line.startsWith("Binary files ") && line.endsWith(" differ"))
      ) {
        return false;
      }
      return undefined;
    });
  }

  let hasTruncatedLines = false;
  const hunks: ParsedDiffHunk[] = file.hunks.map((hunkIndex) => {
    const lines: DiffLine[] = [];
    let truncatedLines = 0;
    let oldLine = hunkIndex.oldStart;
    let newLine = hunkIndex.newStart;
    let isFirst = true;

    forEachLineSlice(doc.rawText, hunkIndex.startOffset, hunkIndex.endOffset, (line) => {
      if (isFirst) {
        isFirst = false;
        return;
      }
      if (line.startsWith("\\ ")) {
        const prev = lines[lines.length - 1];
        if (prev) {
          prev.noNewline = true;
        }
        return;
      }
      if (lines.length >= maxLinesPerHunk) {
        truncatedLines += 1;
        return;
      }

      const firstChar = line[0];
      const rawContent =
        firstChar === "+" || firstChar === "-" || firstChar === " " ? line.slice(1) : line;
      const originalLength = rawContent.length;
      const isLong = originalLength > maxLineLength;
      const shouldTruncate = isLong && !expandLongLines;
      if (shouldTruncate) hasTruncatedLines = true;
      const content = shouldTruncate ? `${rawContent.slice(0, maxLineLength)}…` : rawContent;

      if (firstChar === "+") {
        lines.push({
          type: "add",
          prefix: "+",
          content,
          oldLine: null,
          newLine,
          noNewline: false,
          isLong,
          originalLength,
          truncated: shouldTruncate,
        });
        newLine += 1;
      } else if (firstChar === "-") {
        lines.push({
          type: "del",
          prefix: "-",
          content,
          oldLine,
          newLine: null,
          noNewline: false,
          isLong,
          originalLength,
          truncated: shouldTruncate,
        });
        oldLine += 1;
      } else if (firstChar === " ") {
        lines.push({
          type: "context",
          prefix: " ",
          content,
          oldLine,
          newLine,
          noNewline: false,
          isLong,
          originalLength,
          truncated: shouldTruncate,
        });
        oldLine += 1;
        newLine += 1;
      } else {
        lines.push({
          type: "meta",
          prefix: " ",
          content,
          oldLine: null,
          newLine: null,
          noNewline: false,
          isLong,
          originalLength,
          truncated: shouldTruncate,
        });
      }
    });

    return {
      id: hunkIndex.id,
      header: hunkIndex.header,
      sectionHeading: hunkIndex.sectionHeading,
      oldStart: hunkIndex.oldStart,
      oldLines: hunkIndex.oldLines,
      newStart: hunkIndex.newStart,
      newLines: hunkIndex.newLines,
      lines,
      truncatedLines,
    };
  });

  return {
    file,
    headerLines,
    hunks,
    hasTruncatedLines,
  };
}

/**
 * 将 hunk 内的统一差异行配对为左右对照行。
 */
export function buildSideBySideRows(lines: DiffLine[]): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line) {
      i += 1;
      continue;
    }
    if (line.type === "context" || line.type === "meta") {
      rows.push({ left: line, right: line });
      i += 1;
      continue;
    }
    if (line.type === "del") {
      const dels: DiffLine[] = [];
      while (i < lines.length) {
        const cur = lines[i];
        if (!cur || cur.type !== "del") break;
        dels.push(cur);
        i += 1;
      }
      const adds: DiffLine[] = [];
      while (i < lines.length) {
        const cur = lines[i];
        if (!cur || cur.type !== "add") break;
        adds.push(cur);
        i += 1;
      }
      const maxLen = Math.max(dels.length, adds.length);
      for (let k = 0; k < maxLen; k += 1) {
        rows.push({
          left: dels[k] ?? null,
          right: adds[k] ?? null,
        });
      }
      continue;
    }
    // Standalone addition
    rows.push({ left: null, right: line });
    i += 1;
  }
  return rows;
}
