import type { AgentSummary, SdkRecord } from "@viewer/contracts";
import type { SessionMessage } from "@viewer/contracts/protocol";
import type * as sdk from "../protocol-impl/index.ts";

function promptText(message: unknown): string | undefined {
  if (!message || typeof message !== "object" || !("content" in message)) return;
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const block = content.find((part) => part?.type === "text" && typeof part.text === "string");
    return block?.text;
  }
}

// 工作流可能先注入主会话请求，也可能直接给出计算后的任务。只识别明确的控制行，
// 保留原始 SDK 消息，避免把普通对话或混合内容块当作工作流提示。
export function workflowPrompt(row: SessionMessage): SdkRecord["workflowPrompt"] {
  if (row.type !== "user") return;
  const message = row.message;
  if (!message || typeof message !== "object" || !("content" in message)) return;
  if (Array.isArray(message.content) && message.content.length !== 1) return;
  const content = promptText(message);
  const match = content?.match(/^\[Workflow harness (?:—|-) (user request|computed task)\][^\n]*\n([\s\S]+)/);
  if (!match) return;
  const text = match[2].replace(/^ {2}/gm, "").trim();
  if (!text) return;
  return { kind: match[1] === "computed task" ? "task" : "request", text };
}

function describe(id: string, messages: SessionMessage[]): AgentSummary {
  const agent: AgentSummary = { id };
  let context: string | undefined;
  for (const row of messages) {
    if (row.parent_agent_id) agent.parentId ??= row.parent_agent_id;
    if (row.parent_tool_use_id) agent.toolUseId ??= row.parent_tool_use_id;
    if (row.type === "user") {
      const prompt = workflowPrompt(row);
      if (prompt?.kind === "task" && !agent.workflow) {
        agent.workflow = true;
        agent.prompt = prompt.text;
      } else if (prompt?.kind === "request") context ??= prompt.text.slice(0, 160);
      else agent.prompt ??= promptText(row.message)?.trim().slice(0, 160);
    }
    const body = row.message;
    if (body && typeof body === "object" && "model" in body && typeof body.model === "string") {
      agent.model ??= body.model;
    }
  }
  if (!agent.prompt && context) agent.prompt = context;
  return agent;
}

function commonPrefix(text: string, other = "") {
  let length = 0;
  while (length < text.length && text[length] === other[length]) length++;
  return length;
}

// 批量任务经常共用很长的指令模板。排序后只需比较相邻文本，即可找到
// 区分该任务所需的前缀长度。只缩短列表摘要，不改变 SDK 中的完整任务或代理顺序。
function summarizeTasks(agents: AgentSummary[]) {
  const prompts = [...new Set(agents.flatMap((a) => (a.workflow && a.prompt ? [a.prompt] : [])))].sort();
  const previews = new Map<string, string>();
  prompts.forEach((text, index) => {
    const common = Math.max(commonPrefix(text, prompts[index - 1]), commonPrefix(text, prompts[index + 1]));
    const start = Math.max(common - 8, text.lastIndexOf("\n", common - 1) + 1);
    const preview =
      common > 24 && common < text.length
        ? text.slice(0, 8).trimEnd() + " … " + text.slice(start).trimStart()
        : text;
    previews.set(text, preview.slice(0, 160));
  });
  for (const agent of agents) {
    if (agent.workflow && agent.prompt) agent.prompt = previews.get(agent.prompt);
  }
}

export async function describeAgents(protocol: typeof sdk, sessionId: string): Promise<AgentSummary[]> {
  const ids = await protocol.listSubagents(sessionId);
  const results: AgentSummary[] = [];
  // 只在请求代理列表时读取开头几条消息，并限制同时进行的 SDK 调用。
  for (let i = 0; i < ids.length; i += 4) {
    const group = await Promise.all(
      ids.slice(i, i + 4).map(async (id) => {
        try {
          return describe(id, await protocol.getSubagentMessages(sessionId, id, { offset: 0, limit: 4 }));
        } catch {
          return { id, unavailable: true };
        }
      }),
    );
    results.push(...group);
  }
  summarizeTasks(results);
  return results;
}
