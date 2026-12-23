import type { SessionRecord, ToolCatalog } from "@viewer/contracts";
import { getReadableRecordParts, firstVisibleScalar as scalar } from "./messages.ts";
import { array, fields, isObject, type Fields } from "./values.ts";

export type Activity = {
  type: "tool" | "thinking";
  name: string;
  original: string;
  builtin: boolean;
  input: Fields;
  summary: string;
  callId?: string;
  result?: { output: string; failed: boolean; raw: SessionRecord };
  raw: SessionRecord;
};

type Base = { id: string; time: string; model: string; raw: SessionRecord };
export type TimelineRow = Base &
  (
    | { kind: "work"; entries: Activity[] }
    | { kind: "user"; text: string; task?: boolean }
    | { kind: "assistant"; text: string; structured?: Activity }
    | { kind: "system"; text: string }
    | { kind: "context"; text: string; label?: string }
    | { kind: "notification"; text: string; status: string }
  );
type Usage = { input: number; output: number; created: number; cached: number };
export type Timeline = ReturnType<typeof buildTimeline>;

function outputText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(outputText).join("\n");
  const part = fields(value);
  if (part.type === "image" || part.type === "document") return "[附件正文已省略]";
  return scalar(part.text) || JSON.stringify(value, null, 2) || "";
}

function tokens(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function rowText(row: TimelineRow) {
  if (row.kind === "context" && row.label) return row.label + "\n" + row.text;
  if (row.kind === "assistant" && row.structured)
    return [row.structured.name, row.text, row.structured.result?.output].join("\n");
  return row.kind === "work"
    ? row.entries
        .map((entry) =>
          [entry.name, entry.original, entry.summary, JSON.stringify(entry.input), entry.result?.output].join(
            " ",
          ),
        )
        .join("\n")
    : row.text;
}

// 只处理当前轨迹中能按调用 ID 配对的 Workflow 通知。其它用户文本按原样展示。
function workflowNotification(text: string, workflowIds: Set<string>) {
  if (!text.startsWith("<task-notification>") || !text.trimEnd().endsWith("</task-notification>")) return;
  const id = text.match(/<tool-use-id>([^<]+)<\/tool-use-id>/)?.[1].trim();
  if (!id || !workflowIds.has(id)) return;
  const status = text.match(/<status>([^<]+)<\/status>/)?.[1].trim();
  const result = text.match(/<result>([\s\S]*?)<\/result>/)?.[1].trim();
  return { status: status || "", text: result || text };
}

// 工作流的最终答复有时通过 StructuredOutput 的输入返回，工具结果只是确认。
// 仅在最后一次调用已确认成功时提升为答复，分页未完成和失败的调用仍可按工具查看。
function showStructuredReply(rows: TimelineRow[]) {
  const last = rows.at(-1);
  if (last?.kind !== "work") return;
  const output = last.entries.at(-1);
  if (output?.original !== "StructuredOutput" || !output.result || output.result.failed) return;
  const message = fields(output.raw.message);
  const payload = fields(message.message);
  if (
    message.type !== "assistant" ||
    !array(payload.content).some((block) => {
      const value = fields(block);
      return value.id === output.callId && isObject(value.input);
    })
  )
    return;
  last.entries.pop();
  if (!last.entries.length) rows.pop();
  rows.push({
    kind: "assistant",
    id: last.id + ":answer",
    time: scalar(message.timestamp, payload.timestamp),
    model: scalar(payload.model),
    text: JSON.stringify(output.input, null, 2),
    structured: output,
    raw: output.raw,
  });
}

export function buildTimeline(
  records: SessionRecord[],
  tools: ToolCatalog,
): {
  rows: TimelineRow[];
  usage: Usage | null;
  models: string[];
  calls: number;
  files: string[];
} {
  const rows: TimelineRow[] = [];
  const pending = new Map<string, Activity>();
  const workflowIds = new Set<string>();
  let workflowTask = false;
  const models = new Set<string>();
  const files = new Set<string>();
  const byResponse = new Map<string, Usage>();
  let calls = 0;
  for (const [index, raw] of records.entries()) {
    const envelope = fields(raw.message);
    const payload = fields(envelope.message ?? raw.message);
    const content = payload.content ?? payload.text ?? envelope.message;
    const id = scalar(envelope.uuid) || "row-" + index;
    const model = scalar(payload.model);
    const time = scalar(envelope.timestamp, payload.timestamp, envelope.created_at, envelope.createdAt);
    const role = scalar(payload.role, envelope.role, envelope.type, envelope.speaker);
    const base = { raw, time, model };
    if (raw.category === "sdk-message") {
      raw.context?.forEach((entry, i) => {
        rows.push({ ...base, id: id + ":context:" + i, kind: "context", ...entry });
      });
      if (raw.injected) {
        rows.push({ ...base, id, kind: "context", ...raw.injected });
        continue;
      }
    }
    if (raw.category === "sdk-message" && raw.workflowPrompt) {
      const { kind, text } = raw.workflowPrompt;
      if (kind === "task") {
        workflowTask = true;
        rows.push({ ...base, id, kind: "user", task: true, text });
      } else rows.push({ ...base, id, kind: "context", text });
      continue;
    }
    if (model) models.add(model);
    if (role === "assistant" && payload.usage) {
      const usage = fields(payload.usage);
      // 同一次回复可能拆为多个消息块，使用最后上报的用量。
      byResponse.set(scalar(payload.id) || id, {
        input: tokens(usage.input_tokens),
        output: tokens(usage.output_tokens),
        cached: tokens(usage.cache_read_input_tokens),
        created: tokens(usage.cache_creation_input_tokens),
      });
    }
    function work(entry: Activity, key: string) {
      const previous = rows.at(-1);
      if (previous?.kind === "work") previous.entries.push(entry);
      else rows.push({ ...base, id: key, kind: "work", entries: [entry] });
    }
    const blocks = Array.isArray(content) ? array(content) : [content];
    if (!blocks.length) blocks.push(undefined);
    for (const [i, block] of blocks.entries()) {
      const b = fields(block);
      const key = id + ":" + i;
      if (b.type === "tool_use" || b.type === "server_tool_use") {
        const original = scalar(b.name, b.tool_name) || "Tool";
        const name = Object.hasOwn(tools.aliases, original) ? tools.aliases[original] : original;
        const input = fields(b.input);
        const path = scalar(input.file_path, input.path, input.notebook_path);
        if (path) files.add(path);
        const activity: Activity = {
          type: "tool",
          original,
          name,
          builtin: tools.names.includes(name),
          input,
          raw,
          callId: scalar(b.id),
          summary: scalar(
            input.command,
            input.description,
            path,
            input.pattern,
            input.query,
            input.url,
            input.prompt,
          ),
        };
        calls++;
        if (name === "Workflow" && activity.callId) workflowIds.add(activity.callId);
        if (activity.callId) pending.set(activity.callId, activity);
        work(activity, key);
      } else if (b.type === "tool_result" || role === "tool") {
        const call = scalar(b.tool_use_id, payload.tool_use_id, payload.tool_call_id);
        const result = {
          raw,
          output: outputText(b.content ?? b.result ?? block),
          failed: Boolean(b.is_error),
        };
        const match = pending.get(call);
        if (match) {
          match.result = result;
          pending.delete(call);
        } else
          work(
            {
              type: "tool",
              name: "工具结果",
              original: "",
              builtin: false,
              input: {},
              summary: call,
              result,
              raw,
            },
            key,
          );
      } else if (b.type === "thinking" || b.type === "redacted_thinking") {
        const summary =
          b.type === "redacted_thinking" ? "思考内容已隐藏" : scalar(b.thinking, b.text, b.content);
        work({ type: "thinking", name: "思考", original: "", builtin: false, input: {}, summary, raw }, key);
      } else {
        const kind = role === "user" || role === "assistant" ? role : "system";
        let text = scalar(block, b.text);
        if (!text && (b.type === "image" || b.type === "document")) text = "[附件正文已省略]";
        if (!text) {
          const fallback = block && typeof block === "object" ? { content: block } : raw.message;
          text = getReadableRecordParts(fallback)
            .map((p) => (p.kind === "tool" ? p.name : p.text))
            .join("\n");
        }
        const notice =
          kind === "user" && raw.category === "sdk-message"
            ? workflowNotification(text, workflowIds)
            : undefined;
        if (notice) {
          rows.push({ ...base, id: key, kind: "notification", ...notice });
          continue;
        }
        rows.push({
          ...base,
          id: key,
          kind,
          text: text || scalar(envelope.subtype) || (kind === "system" ? "系统事件" : "未提供正文"),
        });
      }
    }
  }
  if (workflowTask) showStructuredReply(rows);
  const sum: Usage = { input: 0, output: 0, created: 0, cached: 0 };
  for (const usage of byResponse.values()) {
    sum.input += usage.input;
    sum.output += usage.output;
    sum.created += usage.created;
    sum.cached += usage.cached;
  }
  return { rows, models: [...models], files: [...files], usage: byResponse.size ? sum : null, calls };
}
