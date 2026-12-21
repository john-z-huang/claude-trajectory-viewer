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
