import { contextLabels } from "@viewer/contracts/context";
import type { ContextStatus, SessionRecord, SessionDetail } from "@viewer/contracts";
import type { SDKSessionInfo, SessionMessage } from "@viewer/contracts/protocol";
import { fields } from "./values.ts";

const metadata = {
  sessionId: "会话 ID",
  summary: "会话摘要",
  customTitle: "自定义标题",
  firstPrompt: "首条提示词",
  cwd: "工作目录",
  gitBranch: "Git 分支",
  tag: "标签",
  archived: "归档状态",
  createdAt: "创建时间",
  lastModified: "更新时间",
  fileSize: "文件大小",
} satisfies Record<keyof SDKSessionInfo, string>;

export function sessionFields(detail: SessionDetail) {
  const info = detail.sdkInfo;
  return (Object.keys(metadata) as (keyof SDKSessionInfo)[]).map((key) => {
    const value = info?.[key];
    const label = metadata[key];
    if (!info) return { label, value: "SDK 信息不足，无法确认" };
    if (value == null || (typeof value === "string" && !value.trim()))
      return { label, value: key === "archived" ? "SDK 未提供归档状态" : "当前会话没有" + label };
    if (key === "createdAt" || key === "lastModified")
      return { label, value: new Date(Number(value)).toLocaleString("zh-CN") };
    if (key === "fileSize") return { label, value: Number(value).toLocaleString("zh-CN") + " 字节" };
    return { label, value: typeof value === "boolean" ? (value ? "已归档" : "未归档") : String(value) };
  });
}

export function mergeStatus(
  previous: ContextStatus | undefined,
  current: ContextStatus = "unknown",
): ContextStatus {
  if (previous === "failed" || current === "failed") return "failed";
  return previous === "unknown" ? "unknown" : current;
}

export type Progress = {
  loaded: boolean;
  loading: boolean;
  next: string | null;
  error: string;
  contextStatus?: ContextStatus;
};
export function pendingReason(page: Progress, context = false) {
  if (page.error || (context && page.contextStatus === "failed")) return "读取失败，无法确认";
  if (!page.loaded || page.loading) return "正在加载…";
  if (page.next) return "还有记录未加载";
  if (context && page.contextStatus !== "complete") return "记录不足，无法确认";
  return "";
}

const roles = { user: "用户消息", assistant: "助手消息", system: "系统消息" } satisfies Record<
  SessionMessage["type"],
  string
>;
const blocks = new Map(
  Object.entries({
    tool_use: "工具调用",
    server_tool_use: "服务端工具调用",
    tool_result: "工具结果",
    thinking: "思考",
    redacted_thinking: "已隐藏的思考",
    image: "图片",
    document: "文档",
  }),
);

export function loadingPlaceholder(value: object) {
  const block = fields(value);
  if (block.type === "redacted_thinking") return "思考内容已隐藏";
  if (block.type === "base64" && typeof block.data === "string")
    return (typeof block.media_type === "string" ? block.media_type : "附件") + "（二进制正文已省略）";
}

export function groupLoadings(items: SessionRecord[]) {
  const context = new Map<string, string[]>(Array.from(contextLabels.values(), (label) => [label, []]));
  const messages = new Map<string, SessionMessage[]>(Object.values(roles).map((label) => [label, []]));
  const activity = new Map<string, unknown[]>([
    ...Array.from(blocks.values(), (label) => [label, []] as [string, unknown[]]),
    ["模型", []],
    ["Token 用量", []],
    ["父代理 ID", []],
    ["父工具调用 ID", []],
  ]);
  function add(label: string, value: unknown) {
    if (value == null || value === "") return;
    if (!activity.has(label)) activity.set(label, []);
    activity.get(label)!.push(value);
  }
  function collectBlocks(content: unknown) {
    for (const block of Array.isArray(content) ? content : [content]) {
      const { type, content: nested } = fields(block);
      if (typeof type === "string" && type !== "text") add(blocks.get(type) ?? type, block);
      if (Array.isArray(nested)) collectBlocks(nested);
    }
  }
  for (const item of items) {
    if (item.category !== "sdk-message") continue;
    const { message: m } = item;
    for (const entry of [...(item.context ?? []), ...(item.injected ? [item.injected] : [])]) {
      if (!context.has(entry.label)) context.set(entry.label, []);
      context.get(entry.label)!.push(entry.text);
    }
    messages.get(roles[m.type])?.push(m);
    add("父代理 ID", m.parent_agent_id);
    add("父工具调用 ID", m.parent_tool_use_id);
    const payload = fields(m.message);
    add("模型", payload.model);
    add("Token 用量", payload.usage);
    collectBlocks(payload.content);
  }
  return { context, messages, activity };
}
