export const contextLabels = new Map(
  Object.entries({
    injected: "注入指令",
    instructions: "全局与项目指令",
    session_context: "会话注入指令",
    prompt_snapshot: "系统提示词",
    skill_listing: "Skills 清单",
    invoked_skills: "已调用的 Skills",
    mcp_instructions_delta: "MCP Server 指令",
    deferred_tools_delta: "可用工具变更",
    agent_listing_delta: "可用代理变更",
    sandbox_instructions: "沙箱指令",
    hook_additional_context: "Hook 附加上下文",
    environment: "运行环境",
    model: "模型信息",
    command_permissions: "命令权限",
    nested_memory: "加载的指令",
  }),
);
