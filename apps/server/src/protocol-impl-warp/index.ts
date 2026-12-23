import type { SDKSessionInfo, SessionMessage } from "@viewer/contracts/protocol";
import type { ClaudeHistory, HistorySummary } from "./types.ts";
import * as localProtocol from "../protocol-impl/index.ts";
import { describeAgents, workflowPrompt } from "./agents.ts";
import { projectFiles } from "./workflow-files.ts";
import { attachContext } from "./session-context.ts";
import type { SdkRecord } from "@viewer/contracts";
import { dynamicWork, indexMessages } from "./workflows.ts";

export const toolCatalog = {
  names: localProtocol.BUILTIN_TOOL_NAMES,
  aliases: localProtocol.LEGACY_TOOL_NAME_ALIASES,
};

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
      firstPrompt: info.firstPrompt,
    },
  };
}

export function createClaudeHistory(protocol: typeof localProtocol = localProtocol): ClaudeHistory {
  async function indexSession(item: HistorySummary, hasFiles = false) {
    // 逐会话提取搜索文本和工具标记，不把完整消息、工具参数或结果保留在索引中。
    if (hasFiles) item.metadata.hasDynamicWork = true;
    try {
      const messages = await protocol.getSessionMessages(item.sessionId);
      const { userText, hasDynamicWork } = indexMessages(messages);
      item.userText = userText;
      if (hasDynamicWork) item.metadata.hasDynamicWork = true;
    } catch {
      // 单条正文不可用时保留摘要，打开会话时仍可重新向 SDK 查询。
      item.indexIncomplete = true;
    }
    return item;
  }

  return {
    async list() {
      const sessions = (await protocol.listSessions()).map(summary);
      const files = protocol === localProtocol ? await projectFiles().catch(() => undefined) : undefined;
      const listed = new Set(sessions.map((item) => item.sessionId));
      for (const id of files?.candidates ?? []) {
        if (listed.has(id)) continue;
        // 旧会话可能未列出，只有 SDK 确认身份后才纳入索引。
        const info = await protocol.getSessionInfo(id).catch(() => undefined);
        if (info?.sessionId === id) sessions.push(summary(info));
      }
      for (const item of sessions) await indexSession(item, files?.scripts.has(item.sessionId));
      return sessions;
    },

    async findByCliSessionId(cliSessionId) {
      // SDK 列表可能省略已有接续会话的旧 ID。直查命中后也建立搜索索引。
      const info = await protocol.getSessionInfo(cliSessionId);
      if (!info || info.sessionId.toLowerCase() !== cliSessionId.toLowerCase()) return null;
      return indexSession(summary(info));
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

    agents: (sessionId) => describeAgents(protocol, sessionId),

    async workflows(sessionId, agentId) {
      if (agentId && !(await protocol.listSubagents(sessionId)).includes(agentId)) return null;
      // 无法枚举生成目录时，仍通过 SDK 提取运行时源码。
      const files = await projectFiles(sessionId).catch(() => undefined);
      const messages = agentId
        ? await protocol.getSubagentMessages(sessionId, agentId)
        : await protocol.getSessionMessages(sessionId, { includeSystemMessages: true });
      return dynamicWork(messages, files?.scripts.get(sessionId) ?? [], !agentId);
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
      const items: SdkRecord[] = messages.slice(0, limit).map((message) => {
        const prompt = agentId ? workflowPrompt(message) : undefined;
        return { category: "sdk-message", message, ...(prompt && { workflowPrompt: prompt }) };
      });
      if (protocol === localProtocol) {
        // 附加日志不可用时保留原始 SDK 页面。
        const contextStatus = await attachContext(items, sessionId, agentId).then(
          (complete) => (complete ? ("complete" as const) : ("unknown" as const)),
          () => "failed" as const,
        );
        return { items, hasMore: messages.length > limit, contextStatus };
      }
      return { items, hasMore: messages.length > limit };
    },
  };
}
