// 保留 SDK 的原始签名与语义。只公开历史查询与静态工具描述。
export {
  BUILTIN_TOOL_NAMES,
  LEGACY_TOOL_NAME_ALIASES,
  listSessions,
  getSessionInfo,
  getSessionMessages,
  listSubagents,
  getSubagentMessages,
} from "@anthropic-ai/claude-agent-sdk";
