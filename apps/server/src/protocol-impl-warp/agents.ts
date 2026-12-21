import type { AgentSummary } from "@viewer/contracts";
import type { SessionMessage } from "@viewer/contracts/protocol";
import type * as sdk from "../protocol-impl/index.ts";

function preview(message: unknown): string | undefined {
  if (!message || typeof message !== "object" || !("content" in message)) return;
  const content = message.content;
  if (typeof content === "string") return content.trim().slice(0, 160);
  if (Array.isArray(content)) {
    const block = content.find((part) => part?.type === "text" && typeof part.text === "string");
    return block?.text.trim().slice(0, 160);
  }
}

function describe(id: string, messages: SessionMessage[]): AgentSummary {
  const agent: AgentSummary = { id };
  for (const row of messages) {
    if (row.parent_agent_id) agent.parentId ??= row.parent_agent_id;
    if (row.parent_tool_use_id) agent.toolUseId ??= row.parent_tool_use_id;
    if (row.type === "user") agent.prompt ??= preview(row.message);
    const body = row.message;
    if (body && typeof body === "object" && "model" in body && typeof body.model === "string") {
      agent.model ??= body.model;
    }
  }
  return agent;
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
  return results;
}
