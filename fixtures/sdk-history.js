import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

// 在隔离的测试目录中写入合成记录，由真实 SDK 构建会话链。
export async function writeHistory(homeDir, prompt = "合成主会话", workflow) {
  const sessionId = randomUUID();
  const agentId = "abc123";
  const project = path.join(homeDir, ".claude", "projects", "-demo");
  const agents = path.join(project, sessionId, "subagents");
  await mkdir(agents, { recursive: true });
  let parentUuid = null;
  function entry(type, payload, second) {
    const uuid = randomUUID();
    const record = {
      type,
      uuid,
      sessionId,
      parentUuid,
      cwd: "/demo",
      gitBranch: "demo",
      isSidechain: false,
      timestamp: new Date(1700000000000 + second * 1000).toISOString(),
      ...payload,
    };
    parentUuid = uuid;
    return record;
  }
  const records = [
    entry("user", { message: { role: "user", content: prompt } }, 0),
    entry("system", { subtype: "informational", content: "系统通知" }, 1),
    entry(
      "assistant",
      {
        message: {
          role: "assistant",
          model: "demo",
          content: [
            { type: "text", text: "调用工具" },
            { type: "tool_use", name: "Read", id: "tool-1", input: { file_path: "example.txt" } },
          ],
        },
      },
      2,
    ),
    entry(
      "user",
      {
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tool-1", content: "合成工具结果" }],
        },
      },
      3,
    ),
    entry("assistant", { message: { role: "assistant", content: [{ type: "text", text: "任务完成" }] } }, 4),
  ];
  if (workflow) {
    const directory = path.join(project, sessionId, "workflows", "scripts");
    await mkdir(directory, { recursive: true });
    const scriptPath = path.join(directory, "review-wf_demo123.js");
    await writeFile(scriptPath, workflow.saved);
    records.push(
      entry(
        "assistant",
        {
          message: {
            role: "assistant",
            content: [
              { type: "tool_use", id: "start", name: "Workflow", input: { script: workflow.original } },
            ],
          },
        },
        5,
      ),
    );
    records.push(
      entry(
        "user",
        {
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "start",
                content: "Workflow launched.\nScript: " + scriptPath,
              },
            ],
          },
        },
        6,
      ),
    );
    records.push(
      entry(
        "assistant",
        { message: { role: "assistant", content: [{ type: "text", text: "已启动工作流" }] } },
        7,
      ),
    );
  }
  const child = {
    ...records[0],
    isSidechain: true,
    agentId,
    uuid: randomUUID(),
    message: { role: "user", content: "独立子任务" },
  };
  // 物理顺序与父子链不同，检验查看器直接遵循 SDK 的返回顺序。
  const lines = [records[0], records[2], records[1], ...records.slice(3)];
  await writeFile(
    path.join(project, sessionId + ".jsonl"),
    lines.map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  await writeFile(path.join(agents, "agent-" + agentId + ".jsonl"), JSON.stringify(child) + "\n");
  return { sessionId, agentId, records, child };
}

// 将上下文插入两条 SDK 消息之间，故意逆序落盘并保留无关分支。
export async function writeContextHistory(homeDir) {
  const history = await writeHistory(homeDir);
  const { sessionId, records, child, agentId } = history;
  const project = path.join(homeDir, ".claude", "projects", "-demo");
  function insert(first, next) {
    let parentUuid = first.uuid;
    function entry(data) {
      const uuid = randomUUID();
      const row = {
        sessionId,
        uuid,
        parentUuid,
        timestamp: first.timestamp,
        isSidechain: first.isSidechain,
        ...data,
      };
      parentUuid = uuid;
      return row;
    }
    const rows = [
      entry({
        type: "user",
        isMeta: true,
        message: { role: "user", content: [{ type: "text", text: "Desktop Code Mode 指令" }] },
      }),
      entry({
        type: "attachment",
        attachment: { type: "instructions", files: [{ content: "全局 CLAUDE.md" }] },
      }),
      entry({ type: "attachment", attachment: { type: "date" } }),
      entry({
        type: "attachment",
        attachment: { type: "skill_listing", content: "备用文本" },
        rendered: [{ content: [{ type: "text", text: "Skill 示例" }] }],
      }),
      entry({
        type: "attachment",
        attachment: { type: "mcp_instructions_delta", addedBlocks: ["MCP 示例"] },
      }),
      entry({ type: "attachment", attachment: { type: "prompt_snapshot", systemPrompt: ["系统提示"] } }),
    ];
    next.parentUuid = parentUuid;
    return rows.reverse();
  }
  const extra = insert(records[0], records[1]);
  const branch = { ...extra[0], uuid: randomUUID(), parentUuid: records[0].uuid, rendered: "无关分支" };
  const lines = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n{broken\n";
  await writeFile(
    path.join(project, sessionId + ".jsonl"),
    lines([records[0], branch, ...extra, ...records.slice(1)]),
  );
  const reply = {
    ...child,
    uuid: randomUUID(),
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text: "子任务完成" }] },
  };
  await writeFile(
    path.join(project, sessionId, "subagents", "agent-" + agentId + ".jsonl"),
    lines([child, ...insert(child, reply), reply]),
  );
  return history;
}
