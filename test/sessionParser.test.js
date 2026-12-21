import assert from "node:assert/strict";
import test from "node:test";

import { parseClaudeCodeWorkflowJson, parseJsonText } from "@viewer/client-runtime/workflow";

test("工作流中的异常字段不会中断有效进度项展示", () => {
  const data = {
    startTime: 1e30,
    phases: [null, { title: "准备", index: 1 }],
    workflowProgress: [null, { type: "workflow_phase", index: 1 }, { type: "workflow_agent", label: "完成" }],
  };
  const parsed = parseClaudeCodeWorkflowJson(JSON.stringify(data));
  assert.equal(parsed.summary.startedAt, null);
  assert.equal(parsed.phases[0].title, "准备");
  assert.deepEqual(parsed.progress.map((row) => row.type), ["workflow_phase", "workflow_agent"]);
  assert.deepEqual(parsed.data, data);
});

test("解析 dynamic workflow 的阶段、Agent 进度和结果", () => {
  const workflow = parseClaudeCodeWorkflowJson(
    JSON.stringify({
      runId: "wf_123",
      taskId: "task-1",
      workflowName: "demo-workflow",
      status: "completed",
      startTime: 1787702400000,
      timestamp: "2026-08-26T00:01:00.000Z",
      durationMs: 60000,
      phases: [{ title: "执行", detail: "完成任务" }],
      workflowProgress: [
        { type: "workflow_phase", index: 1, title: "执行" },
        {
          type: "workflow_agent",
          index: 1,
          label: "agent:demo",
          phaseIndex: 1,
          agentId: "agent-1",
          state: "done",
          startedAt: 1787702401000,
          promptPreview: "请执行任务",
          resultPreview: "完成任务",
        },
      ],
      logs: ["workflow started"],
      result: [{ summary: "done" }],
    }),
    "wf_123.json",
  );

  assert.equal(workflow.errors.length, 0);
  assert.equal(workflow.summary.title, "demo-workflow");
  assert.equal(workflow.summary.phaseCount, 1);
  assert.equal(workflow.summary.agentCount, 1);
  assert.equal(workflow.progress.length, 2);
  assert.equal(workflow.progress[0].blocks[0].label, "phase.detail");
  assert.equal(workflow.progress[1].blocks[1].label, "agent.promptPreview");
  assert.equal(workflow.resultBlocks[0].label, "result[0]");
});

test("JSON 解码将无效文件转换为可处理的错误结果", () => {
  const valid = parseJsonText('{"runId":"wf_1"}', "wf_1.json");
  const invalid = parseJsonText("{", "broken.json");

  assert.equal(valid.error, null);
  assert.equal(valid.data.runId, "wf_1");
  assert.equal(invalid.data, null);
  assert.equal(invalid.sourceName, "broken.json");
  assert.ok(invalid.error);
});
