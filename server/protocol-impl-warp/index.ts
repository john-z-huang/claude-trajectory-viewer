import type { SDKSessionInfo, SessionMessage } from "../../shared/protocol/index.ts";
import type { ClaudeHistory, HistorySummary } from "./types.ts";
import * as localProtocol from "../protocol-impl/index.ts";

function summary(info: SDKSessionInfo): HistorySummary {
  return {
    sessionId: info.sessionId,
    title: info.customTitle || info.summary || info.firstPrompt || info.sessionId,
    updatedAt: new Date(info.lastModified).toISOString(),
    metadata: {
      cwd: info.cwd,
      gitBranch: info.gitBranch,
      tag: info.tag,
      createdAt: info.createdAt,
      archived: info.archived,
      fileSize: info.fileSize,
    },
  };
}

export function createClaudeHistory(protocol: typeof localProtocol = localProtocol): ClaudeHistory {
  return {
    async list() {
      return (await protocol.listSessions()).map(summary);
    },

    async findByCliSessionId(cliSessionId) {
      // SDK 列表可能省略已有接续会话的旧 ID。发现阶段只取摘要，消息与子代理按需查询。
      const info = await protocol.getSessionInfo(cliSessionId);
      if (!info || info.sessionId.toLowerCase() !== cliSessionId.toLowerCase()) return null;
      return summary(info);
    },

    async detail(sessionId) {
      const info = await protocol.getSessionInfo(sessionId);
      if (!info) return null;
      const detail = { ...summary(info), sdkInfo: info };
      // 子代理索引失败时仍允许查看主会话。
      try {
        const subagents = await protocol.listSubagents(sessionId);
        return { ...detail, subagents };
      } catch {
        return { ...detail, subagents: [], warning: "无法获取子代理列表。" };
      }
    },

    async page(sessionId, { agentId, offset, limit }) {
      // 多取一条判断是否还有下一页，不对 SDK 已建立的会话链重新排序。
      const options = { offset, limit: limit + 1 };
      let messages: SessionMessage[];
      if (agentId !== undefined) {
        const agents = await protocol.listSubagents(sessionId);
        if (!agents.includes(agentId)) return null;
        messages = await protocol.getSubagentMessages(sessionId, agentId, options);
      } else {
        messages = await protocol.getSessionMessages(sessionId, { ...options, includeSystemMessages: true });
      }
      return {
        items: messages.slice(0, limit).map((message) => ({ category: "sdk-message", message })),
        hasMore: messages.length > limit,
      };
    },
  };
}
