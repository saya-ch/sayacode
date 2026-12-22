import type { Translate } from "../i18n";

export type CommandId =
  | "new"
  | "plan"
  | "review"
  | "test"
  | "chat"
  | "trace"
  | "agents"
  | "approvals"
  | "diff"
  | "model"
  | "skills"
  | "memory"
  | "settings"
  | "compact"
  | "theme"
  | "export"
  | "help";

export type CommandCategory = "session" | "prompt" | "view" | "settings" | "action";

export interface CommandContext {
  hasWorkspace?: boolean;
  hasThread?: boolean;
  hasMessages?: boolean;
  hasPendingApproval?: boolean;
  canCompact?: boolean;
  isBusy?: boolean;
  hasChanges?: boolean;
  customDisabled?: Partial<Record<CommandId, string>>;
}

export interface CommandDefinition {
  id: CommandId;
  slash: string;
  category: CommandCategory;
  labelKey: string;
  descriptionKey: string;
  aliases: string[];
  shortcut?: string;
  promptTemplateKey?: string;
  requiresConfirm?: boolean;
  getDisabledReason?: (context: CommandContext) => string | null;
}

export interface ResolvedCommand extends CommandDefinition {
  disabled: boolean;
  disabledReason: string | null;
}

export interface ParsedSlashInput {
  raw: string;
  query: string;
  trailingArgs: string;
}

export interface ShortcutDefinition {
  id: string;
  spec: string;
  labelKey: string;
}

export const COMMAND_CATEGORY_LABELS: Record<CommandCategory, string> = {
  session: "会话",
  prompt: "任务提示",
  view: "视图与面板",
  settings: "设置",
  action: "操作",
};

export const SHORTCUTS: ShortcutDefinition[] = [
  { id: "search", spec: "Mod+K", labelKey: "聚焦工作区与会话搜索" },
  { id: "palette", spec: "Mod+Shift+P", labelKey: "打开命令面板" },
  { id: "sidebar", spec: "Mod+B", labelKey: "展开或收起工作区侧栏" },
  { id: "settings", spec: "Mod+,", labelKey: "打开设置" },
  { id: "help", spec: "Mod+/", labelKey: "打开快捷键帮助" },
  { id: "escape", spec: "Escape", labelKey: "关闭最上层菜单或弹窗" },
  { id: "send", spec: "Enter", labelKey: "发送消息或执行选中命令" },
  { id: "newline", spec: "Shift+Enter", labelKey: "在输入框中换行" },
];

export const COMMAND_REGISTRY: CommandDefinition[] = [
  {
    id: "new",
    slash: "/new",
    category: "session",
    labelKey: "新建会话",
    descriptionKey: "在当前工作区创建新会话（保留原草稿）",
    aliases: ["new", "new session", "新建", "新会话"],
    getDisabledReason: (ctx) => (ctx.hasWorkspace === false ? "请先添加或选择工作区" : null),
  },
  {
    id: "plan",
    slash: "/plan",
    category: "prompt",
    labelKey: "制定计划",
    descriptionKey: "在输入框插入可编辑的规划任务提示",
    aliases: ["plan", "planning", "计划", "规划"],
    promptTemplateKey:
      "请先分析需求并给出分步实施计划，列出涉及的文件、风险和验证方式，暂不直接修改代码：",
  },
  {
    id: "review",
    slash: "/review",
    category: "prompt",
    labelKey: "审查改动",
    descriptionKey: "在输入框插入可编辑的代码审查提示",
    aliases: ["review", "code review", "审查", "代码审查"],
    promptTemplateKey: "请审查当前工作区的代码改动，重点指出潜在缺陷、边界问题和缺失的测试：",
  },
  {
    id: "test",
    slash: "/test",
    category: "prompt",
    labelKey: "编写与运行测试",
    descriptionKey: "在输入框插入可编辑的测试任务提示",
    aliases: ["test", "testing", "测试", "单元测试"],
    promptTemplateKey: "请为相关改动补充必要的测试用例，并运行测试报告结果：",
  },
  {
    id: "chat",
    slash: "/chat",
    category: "view",
    labelKey: "切换到对话",
    descriptionKey: "返回主对话视图并保留当前线程与草稿",
    aliases: ["chat", "conversation", "对话", "聊天"],
    getDisabledReason: (ctx) => (ctx.hasThread === false ? "请先选择会话" : null),
  },
  {
    id: "trace",
    slash: "/trace",
    category: "view",
    labelKey: "打开运行轨迹",
    descriptionKey: "查看当前线程的模型调用、工具记录与耗时",
    aliases: ["trace", "trajectory", "轨迹", "运行轨迹"],
    getDisabledReason: (ctx) => (ctx.hasThread === false ? "请先选择会话" : null),
  },
  {
    id: "agents",
    slash: "/agents",
    category: "view",
    labelKey: "打开协作关系",
    descriptionKey: "在右侧检查器查看子 Agent 协作与关系图",
    aliases: ["agents", "agent", "graph", "协作", "关系图", "子 agent"],
    getDisabledReason: (ctx) => (ctx.hasThread === false ? "请先选择会话" : null),
  },
  {
    id: "approvals",
    slash: "/approvals",
    category: "view",
    labelKey: "查看待审批",
    descriptionKey: "打开审批视图（仅查看，不自动批准）",
    aliases: ["approvals", "approval", "审批", "待批准"],
    getDisabledReason: (ctx) => (ctx.hasThread === false ? "请先选择会话" : null),
  },
  {
    id: "diff",
    slash: "/diff",
    category: "view",
    labelKey: "审阅工作树变更",
    descriptionKey: "打开独立工作树差异审阅（仅查看，不自动应用）",
    aliases: ["diff", "changes", "变更", "差异", "补丁"],
    getDisabledReason: (ctx) => (ctx.hasThread === false ? "请先选择会话" : null),
  },
  {
    id: "model",
    slash: "/model",
    category: "settings",
    labelKey: "模型设置",
    descriptionKey: "打开模型连接与配置页面（不自动切换模型）",
    aliases: ["model", "models", "llm", "模型", "模型配置"],
  },
  {
    id: "skills",
    slash: "/skills",
    category: "settings",
    labelKey: "Skills 设置",
    descriptionKey: "打开 Skills 管理页面（不自动激活技能）",
    aliases: ["skills", "skill", "技能"],
  },
  {
    id: "memory",
    slash: "/memory",
    category: "settings",
    labelKey: "记忆设置",
    descriptionKey: "打开记忆管理页面（不自动写入记忆）",
    aliases: ["memory", "memories", "记忆"],
  },
  {
    id: "settings",
    slash: "/settings",
    category: "settings",
    labelKey: "打开设置",
    descriptionKey: "打开工作台设置弹窗",
    aliases: ["settings", "preferences", "config", "设置", "偏好"],
    shortcut: "Mod+,",
  },
  {
    id: "compact",
    slash: "/compact",
    category: "action",
    labelKey: "压缩上下文",
    descriptionKey: "对当前线程上下文执行压缩（需确认）",
    aliases: ["compact", "summarize", "压缩", "压缩上下文"],
    requiresConfirm: true,
    getDisabledReason: (ctx) => {
      if (ctx.hasThread === false) return "请先选择会话";
      if (ctx.isBusy) return "线程运行中，暂时不能压缩";
      if (ctx.canCompact === false) return "当前上下文无需压缩";
      return null;
    },
  },
  {
    id: "theme",
    slash: "/theme",
    category: "settings",
    labelKey: "外观与主题",
    descriptionKey: "打开外观与布局设置（浅色 / 深色 / 跟随系统）",
    aliases: ["theme", "appearance", "dark", "light", "主题", "外观", "深色", "浅色"],
  },
  {
    id: "export",
    slash: "/export",
    category: "action",
    labelKey: "导出当前线程",
    descriptionKey: "将当前线程已确认的消息导出为 Markdown",
    aliases: ["export", "markdown", "导出", "导出对话"],
    getDisabledReason: (ctx) => {
      if (ctx.hasThread === false) return "请先选择会话";
      if (ctx.hasMessages === false) return "当前线程暂无可导出消息";
      return null;
    },
  },
  {
    id: "help",
    slash: "/help",
    category: "settings",
    labelKey: "快捷键帮助",
    descriptionKey: "查看当前支持的快捷键列表",
    aliases: ["help", "shortcuts", "keys", "帮助", "快捷键"],
    shortcut: "Mod+/",
  },
];

export function resolveCommands(context: CommandContext = {}): ResolvedCommand[] {
  return COMMAND_REGISTRY.map((command) => {
    const custom = context.customDisabled?.[command.id];
    const reason = custom ?? command.getDisabledReason?.(context) ?? null;
    return {
      ...command,
      disabled: Boolean(reason),
      disabledReason: reason,
    };
  });
}

export function searchCommands(
  commands: ResolvedCommand[],
  query: string,
  t: Translate = (key) => key,
): ResolvedCommand[] {
  const normalized = query.trim().toLowerCase().replace(/^\/+/, "");
  if (!normalized) return commands;

  return commands
    .map((command, index) => {
      const slashName = command.slash.slice(1).toLowerCase();
      const label = t(command.labelKey).toLowerCase();
      const rawLabel = command.labelKey.toLowerCase();
      const description = t(command.descriptionKey).toLowerCase();
      const aliases = command.aliases.map((item) => item.toLowerCase());

      let score = 0;
      if (slashName === normalized || command.id === normalized) score = 100;
      else if (slashName.startsWith(normalized)) score = 80;
      else if (aliases.some((alias) => alias === normalized)) score = 75;
      else if (aliases.some((alias) => alias.startsWith(normalized))) score = 60;
      else if (label.startsWith(normalized) || rawLabel.startsWith(normalized)) score = 55;
      else if (slashName.includes(normalized)) score = 45;
      else if (aliases.some((alias) => alias.includes(normalized))) score = 35;
      else if (label.includes(normalized) || rawLabel.includes(normalized)) score = 30;
      else if (description.includes(normalized)) score = 15;

      return { command, index, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.command);
}

/**
 * 解析输入框开头的斜杠命令。
 * 仅在输入从第 0 个字符以 `/` 开始、单行、且首段符合命令格式时激活；
 * 忽略 URL、`/usr/bin` 绝对路径、`//` 注释、多行粘贴代码及句中斜杠。
 */
export function parseSlashInput(text: string): ParsedSlashInput | null {
  if (!text.startsWith("/")) return null;
  if (text.includes("\n") || text.includes("\r")) return null;
  if (text.startsWith("//")) return null;

  // Bare "/" activates the menu with empty query
  if (text === "/") {
    return { raw: text, query: "", trailingArgs: "" };
  }

  // Must start with "/" followed by a valid command token (no path separators, dots, colons, etc.)
  const match = /^\/([a-zA-Z\u4e00-\u9fa5][a-zA-Z0-9\u4e00-\u9fa5-]*)(?:\s+(.*))?$/.exec(text);
  if (!match) return null;

  return {
    raw: text,
    query: match[1] ?? "",
    trailingArgs: match[2] ?? "",
  };
}

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || "");
}

export function formatShortcut(spec: string, isMac = isMacPlatform()): string {
  const parts = spec.split("+");
  const mapped = parts.map((part) => {
    if (part === "Mod") return isMac ? "⌘" : "Ctrl";
    if (part === "Shift") return isMac ? "⇧" : "Shift";
    if (part === "Alt") return isMac ? "⌥" : "Alt";
    if (part === "Escape") return "Esc";
    return part;
  });
  return isMac ? mapped.join("") : mapped.join("+");
}

export function isComposingKeyEvent(event: { isComposing?: boolean; keyCode?: number }): boolean {
  return Boolean(event.isComposing || event.keyCode === 229);
}

export function matchesShortcut(
  event: {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
  },
  spec: string,
): boolean {
  const parts = spec.split("+");
  const needMod = parts.includes("Mod");
  const needShift = parts.includes("Shift");
  const needAlt = parts.includes("Alt");
  const mainKey = parts[parts.length - 1] ?? "";
  const hasMod = Boolean(event.ctrlKey || event.metaKey);
  if (needMod !== hasMod) return false;
  if (needShift !== Boolean(event.shiftKey)) return false;
  if (needAlt !== Boolean(event.altKey)) return false;
  return event.key.toLowerCase() === mainKey.toLowerCase();
}
