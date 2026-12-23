import path from "node:path";
import type { DynamicWork } from "@viewer/contracts";
import type { WorkflowInput, WorkflowOutput, SessionMessage } from "@viewer/contracts/protocol";
import { readGeneratedScript, type ScriptFile } from "./workflow-files.ts";

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

type Launch = Pick<WorkflowOutput, "scriptPath" | "runId" | "workflowName">;

function launchInfo(value: unknown): Launch {
  if (Array.isArray(value)) {
    const result: Launch = {};
    for (const part of value) {
      const info = launchInfo(part);
      result.runId ??= info.runId;
      result.workflowName ??= info.workflowName;
      result.scriptPath ??= info.scriptPath;
    }
    return result;
  }
  const data = object(value);
  const raw = text(value) ?? text(data.text);
  if (raw) {
    // SDK 的工具结果可能是序列化的单个对象，也可能是包含脚本路径的启动通知。
    if (raw.trimStart().startsWith("{")) {
      try {
        return launchInfo(JSON.parse(raw));
      } catch {
        /* 继续识别纯文本通知 */
      }
    }
    return {
      scriptPath: raw.match(
        /(?:^|[\s"'\x60(])((?:~?\/|[A-Za-z]:[\\/])[^\r\n"'\x60]*?\.js)(?=$|[\s"'\x60),.])/im,
      )?.[1],
      runId: raw.match(/\bwf_[\w-]+/)?.[0],
    };
  }
  return {
    scriptPath: text(data.scriptPath),
    runId: text(data.runId),
    workflowName: text(data.workflowName),
  };
}

function isWorkflow(block: Record<string, unknown>): block is Record<string, unknown> & { id: string } {
  return block.type === "tool_use" && block.name === "Workflow" && typeof block.id === "string";
}

// 只索引用户发出的文字。SDK 也把工具返回包装为 user 消息，不能把它们当作提示词。
export function indexMessages(messages: SessionMessage[]) {
  const prompts: string[] = [];
  let hasDynamicWork = false;
  for (const message of messages) {
    const { content } = object(message.message);
    if (message.type === "user" && typeof content === "string") prompts.push(content);
    if (!Array.isArray(content)) continue;
    for (const value of content) {
      const block = object(value);
      if (isWorkflow(block)) hasDynamicWork = true;
      if (message.type === "user" && block.type === "text" && typeof block.text === "string") {
        prompts.push(block.text);
      }
    }
  }
  return { userText: prompts.join("\n").toLowerCase(), hasDynamicWork };
}

function callsFromHistory(messages: SessionMessage[]) {
  const calls: { id: string; input: WorkflowInput }[] = [];
  const results = new Map<string, unknown[]>();
  for (const message of messages) {
    const { content } = object(message.message);
    if (!Array.isArray(content)) continue;
    for (const value of content) {
      const block = object(value);
      if (isWorkflow(block)) {
        const input = object(block.input);
        calls.push({
          id: block.id,
          input: {
            name: text(input.name),
            script: text(input.script),
            scriptPath: text(input.scriptPath),
          },
        });
      } else if (block.type === "tool_result" && typeof block.tool_use_id === "string" && !block.is_error) {
        const output = object(message).toolUseResult;
        results.set(block.tool_use_id, [output, block.content]);
      }
    }
  }
  return calls.map((call) => ({ ...call, output: launchInfo(results.get(call.id)) }));
}

function directory(scriptPath?: string) {
  if (!scriptPath) return;
  const dir = (scriptPath.includes("\\") ? path.win32 : path.posix).dirname(scriptPath);
  return dir === "." ? undefined : dir;
}

export async function dynamicWork(
  messages: SessionMessage[],
  files: ScriptFile[],
  includeUnmatched: boolean,
): Promise<DynamicWork[]> {
  const runs: DynamicWork[] = [];
  const saved = new Map<ScriptFile, string | undefined>();
  for (const file of files) saved.set(file, await readGeneratedScript(file));
  const used = new Set<ScriptFile>();
  for (const { id, input, output } of callsFromHistory(messages)) {
    const reported = output?.scriptPath || input.scriptPath;
    const inline = input.scriptPath ? undefined : input.script;
    const runId = output?.runId ?? reported?.match(/(?:^|-)(wf_[\w-]+)\.js$/)?.[1];
    const match =
      files.find((f) => f.path === reported) ??
      (runId ? files.find((f) => f.runId === runId) : undefined) ??
      (!reported && !runId && inline
        ? files.find((f) => !used.has(f) && saved.get(f) === inline)
        : undefined);
    if (match) used.add(match);
    const scriptPath = match?.path ?? reported;
    const stored = match && saved.get(match);
    const script = inline ?? stored;
    runs.push({
      name:
        output?.workflowName ||
        input.name ||
        match?.name ||
        (scriptPath && path.basename(scriptPath)) ||
        "Dynamic Work",
      runId: runId || match?.runId,
      toolUseId: id,
      scriptPath,
      directory: directory(scriptPath),
      script,
      source: inline ? "sdk" : stored !== undefined ? "file" : undefined,
      savedScript: inline && stored !== undefined && inline !== stored ? stored : undefined,
      warning: script === undefined ? "未找到可安全读取的会话脚本，SDK 也未提供内联源码。" : undefined,
    });
  }
  // 某些历史版本只保留了会话生成目录，或者 SDK 已压缩掉原始工具调用。
  if (includeUnmatched)
    for (const [file, script] of saved) {
      if (used.has(file)) continue;
      runs.push({
        name: file.name,
        runId: file.runId,
        scriptPath: file.path,
        directory: file.directory,
        script,
        source: "file",
        warning: script === undefined ? "脚本无法读取或超过 2 MiB。" : undefined,
      });
    }
  return runs;
}
