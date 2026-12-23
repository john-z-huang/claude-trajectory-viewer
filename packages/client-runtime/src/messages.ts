import {
  array,
  escapeMarkdownLabel,
  fields,
  isObject,
  isStructuralContentKey,
  type Fields,
} from "./values.ts";

type TextPart = { kind: "markdown" | "summary"; label: string; text: string };
type Part = TextPart | { kind: "tool"; name: string };

function visibleScalar(value: unknown) {
  return ["string", "number", "boolean"].includes(typeof value) && String(value).trim() ? String(value) : "";
}

export function firstVisibleScalar(...values: unknown[]) {
  return values.map(visibleScalar).find(Boolean) || "";
}

function extractReadableText(value: unknown): string {
  if (["string", "number", "boolean"].includes(typeof value)) return String(value);
  if (Array.isArray(value)) return value.map(extractReadableText).filter(Boolean).join("\n");
  if (!value || typeof value !== "object") return "";
  return Object.entries(value)
    .flatMap(([key, nested]) => {
      if (isStructuralContentKey(key) || nested === null || nested === undefined) return [];
      const text = extractReadableText(nested);
      return text.trim() ? [`**${escapeMarkdownLabel(key)}:** ${text}`] : [];
    })
    .join("\n\n");
}

function extractThoughtParts(value: unknown): TextPart[] {
  if (typeof value === "string") {
    return value.trim() ? [{ kind: "markdown", label: "思考", text: value }] : [];
  }
  if (Array.isArray(value)) return value.flatMap(extractThoughtParts);
  if (!isObject(value)) return [];

  const keys =
    value.type === "thinking"
      ? ["thinking", "text", "content"]
      : [
          "thinking",
          "reasoning",
          "reasoning_content",
          "reasoningContent",
          "analysis",
          "thoughts",
          "summary",
          "text",
          "content",
          "parts",
        ];
  return keys.flatMap((key) =>
    value[key] === undefined || value[key] === null ? [] : extractThoughtParts(value[key]),
  );
}

function collectThoughtParts(value: unknown): TextPart[] {
  if (Array.isArray(value)) return value.flatMap(collectThoughtParts);
  if (!isObject(value)) return [];
  if (value.type === "thinking") return extractThoughtParts(value);

  const parts = [
    "thinking",
    "reasoning",
    "reasoning_content",
    "reasoningContent",
    "analysis",
    "thoughts",
  ].flatMap((key) =>
    value[key] === undefined || value[key] === null ? [] : extractThoughtParts(value[key]),
  );
  if (Array.isArray(value.content)) parts.push(...collectThoughtParts(value.content));
  else if (fields(value.content).type === "thinking") parts.push(...extractThoughtParts(value.content));
  return parts;
}

function extractContentParts(content: unknown): Part[] {
  if (Array.isArray(content)) return array(content).flatMap(extractContentParts);
  if (isObject(content)) {
    if (content.type === "tool_use" || content.type === "server_tool_use") {
      const name = firstVisibleScalar(content.name, content.tool_name) || "未知工具";
      const input = extractReadableText(content.input);
      const parts: Part[] = [{ kind: "tool", name }];
      if (input.trim()) parts.push({ kind: "markdown", label: `工具输入 · ${name}`, text: input });
      return parts;
    }
    if (content.type === "redacted_thinking") {
      return [{ kind: "markdown", label: "思考", text: "思考内容已隐藏。" }];
    }
    if (content.type === "tool_result") {
      return [
        {
          kind: "markdown",
          label: `工具结果${content.is_error ? "（失败）" : ""}`,
          text: extractReadableText(content.content ?? content.result) || "工具未返回可读取的文本结果。",
        },
      ];
    }
    if (content.type === "thinking") {
      const text =
        extractReadableText(content.thinking) ||
        extractReadableText(content.text) ||
        extractReadableText(content.content);
      return text.trim() ? [{ kind: "markdown", label: "思考", text }] : [];
    }
  }
  const text = extractReadableText(
    isObject(content) && content.type === "text" ? (content.text ?? content.content) : content,
  );
  return text.trim() ? [{ kind: "markdown", label: "正文", text }] : [];
}

export function getReadableRecordParts(record: unknown): Part[] {
  const rootRecord = fields(record);
  const nestedMessage = rootRecord.message;
  const message: Fields = isObject(nestedMessage)
    ? nestedMessage
    : nestedMessage !== undefined && nestedMessage !== null
      ? { ...rootRecord, content: nestedMessage }
      : rootRecord;
  const contentValues = [message.content, message.text].filter(
    (value) => value !== undefined && value !== null,
  );
  let parts: Part[] = contentValues.flatMap(extractContentParts);
  if (!parts.length && message !== rootRecord) {
    parts = [rootRecord.content, rootRecord.text]
      .filter((value) => value !== undefined && value !== null)
      .flatMap(extractContentParts);
  }
  if (
    ["tool_use", "server_tool_use", "tool_result"].includes(visibleScalar(message.type)) &&
    !parts.some(
      (part) =>
        part.kind === "tool" || (message.type === "tool_result" && part.label?.startsWith("工具结果")),
    )
  ) {
    parts.push(...extractContentParts([message]));
  }

  const thoughtSources = message === rootRecord ? [message] : [message, rootRecord];
  const thoughtParts = thoughtSources.flatMap(collectThoughtParts);
  const existingThoughts = new Set(
    parts.flatMap((part) => (part.kind === "markdown" && part.label === "思考" ? [part.text] : [])),
  );
  for (const part of thoughtParts) {
    if (existingThoughts.has(part.text)) continue;
    existingThoughts.add(part.text);
    parts.push(part);
  }

  const toolResult = rootRecord.toolUseResult ?? rootRecord.tool_use_result;
  if (toolResult !== undefined && toolResult !== null) {
    if (isObject(toolResult)) {
      const name = firstVisibleScalar(toolResult.name, toolResult.tool_name, toolResult.toolName);
      for (const key of ["stdout", "stderr", "output", "content", "result"]) {
        const text = extractReadableText(toolResult[key]);
        if (text.trim())
          parts.push({ kind: "markdown", label: `工具结果${name ? ` · ${name}` : ` · ${key}`}`, text });
      }
    } else {
      const text = extractReadableText(toolResult);
      if (text.trim()) parts.push({ kind: "markdown", label: "工具结果", text });
    }
  }

  if (!parts.some((part) => part.kind !== "tool" && part.label.startsWith("工具结果"))) {
    const toolName = firstVisibleScalar(
      message.name,
      message.tool_name,
      message.toolName,
      rootRecord.toolName,
      rootRecord.tool_name,
    );
    for (const key of ["result", "output", "stdout", "stderr"]) {
      const value = message[key] ?? rootRecord[key];
      const text = extractReadableText(value);
      if (text.trim())
        parts.push({ kind: "markdown", label: `工具结果${toolName ? ` · ${toolName}` : ` · ${key}`}`, text });
    }
  }

  if (!parts.length) {
    const summaryFields = [
      ["子类型", message.subtype ?? rootRecord.subtype],
      ["操作", rootRecord.operation],
      ["工具", rootRecord.toolName ?? rootRecord.tool_name],
      ["状态", rootRecord.status],
      ["结束原因", rootRecord.stopReason ?? rootRecord.stop_reason],
      ["耗时", rootRecord.durationMs ?? rootRecord.duration_ms],
      ["消息数", rootRecord.messageCount ?? rootRecord.message_count],
      ["级别", rootRecord.level],
    ].filter(([, value]) => visibleScalar(value));
    if (summaryFields.length) {
      parts = [
        {
          kind: "summary",
          label: "摘要",
          text: summaryFields.map(([label, value]) => `${label}：${visibleScalar(value)}`).join(" · "),
        },
      ];
    }
  }
  return parts;
}
