import { constants, promises as fs } from "node:fs";
import type { SdkRecord, SessionContext } from "@viewer/contracts";
import { projectFiles } from "./workflow-files.ts";

const labels = new Map(
  Object.entries({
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

function text(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join("\n\n");
  if (!value || typeof value !== "object") return "";
  const block = value as Record<string, unknown>;
  return text(block.text ?? block.content ?? block.instructions);
}

function context(row: Record<string, unknown>): SessionContext | undefined {
  if (row.type === "user" && row.isMeta === true) {
    const body = text(row.message);
    if (body) return { label: "注入指令", text: body };
  }
  if (row.type !== "attachment" || !row.attachment) return;
  const a = row.attachment as Record<string, unknown>;
  const label = typeof a.type === "string" && labels.get(a.type);
  if (!label) return;
  const body =
    text(row.rendered) ||
    text(
      a.systemPrompt ??
        a.files ??
        a.context ??
        a.content ??
        a.skills ??
        a.allowedTools ??
        a.addedLines ??
        a.text,
    ) ||
    [text(a.addedBlocks) || text(a.addedNames), text(a.removedNames) && "移除：" + text(a.removedNames)]
      .filter(Boolean)
      .join("\n");
  if (body) return { label, text: body };
}

// 只补充 SDK 已选中消息的前置上下文，不按物理行序混入其他分支。
export async function attachContext(items: SdkRecord[], sessionId: string, agentId?: string) {
  if (!items.length || (agentId !== undefined && !/^[\w-]+$/.test(agentId))) return;
  const { transcripts } = await projectFiles(sessionId, agentId);
  if (transcripts.length !== 1) return;
  const file = transcripts[0];
  if ((await fs.realpath(file)) !== file) return;
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const parents = new Map<string, string>();
  const targets = new Set(items.map((item) => item.message.uuid));
  const contexts = new Map<string, SessionContext>();
  const intermediate = new Set<string>();
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1) return;
    for await (const line of handle.readLines()) {
      // 跳过不带父链标识的请求数据和索引记录。
      if (!line.includes('"uuid"')) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (row?.sessionId !== sessionId || typeof row.uuid !== "string") continue;
      if (!targets.has(row.uuid) && row.type !== "attachment" && row.isMeta !== true) continue;
      if (typeof row.parentUuid === "string") parents.set(row.uuid, row.parentUuid);
      // 子代理 SDK 会将元消息作为独立用户消息分页返回。
      if (row.type === "attachment" || (!agentId && row.type === "user" && row.isMeta === true))
        intermediate.add(row.uuid);
      const entry = context(row);
      if (entry) contexts.set(row.uuid, entry);
    }
  } finally {
    await handle.close();
  }
  const seen = targets;
  for (const item of items) {
    const own = contexts.get(item.message.uuid);
    if (own && item.message.type === "user") item.injected = own;
    const entries: SessionContext[] = [];
    let id = parents.get(item.message.uuid);
    while (id && intermediate.has(id) && !seen.has(id)) {
      const entry = contexts.get(id);
      seen.add(id);
      if (entry) entries.push(entry);
      id = parents.get(id);
    }
    if (entries.length) item.context = entries.reverse();
  }
}
