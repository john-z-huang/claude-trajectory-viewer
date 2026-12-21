import assert from "node:assert/strict";
import test from "node:test";
import { createClaudeHistory, toolCatalog } from "../apps/server/src/protocol-impl-warp/index.ts";
import { buildTimeline, rowText } from "@viewer/client-runtime/timeline";

function message(uuid, type, content) {
  return { uuid, type, message: { role: type, content }, parent_agent_id: null, parent_tool_use_id: null };
}

function workflowChild(task, answer) {
  return [
    message("context", "user", "[Workflow harness — user request] Original request:\n  同一份主会话请求"),
    message("task", "user", "[Workflow harness — computed task] Task follows:\n  " + task),
    message("thought", "assistant", [{ type: "thinking", thinking: "过程" }]),
    message("output", "assistant", [
      { type: "tool_use", name: "StructuredOutput", id: "finish", input: answer },
    ]),
    message("ok", "user", [
      { type: "tool_result", tool_use_id: "finish", content: "Structured output provided successfully" },
    ]),
  ];
}

function historyFor(agents) {
  return createClaudeHistory({
    async listSubagents() {
      return Object.keys(agents);
    },
    async getSubagentMessages(_session, agent, { offset, limit }) {
      return agents[agent].slice(offset, offset + limit);
    },
  });
}

test("workflow agents keep separate conversations, distinct tasks, and a confirmed final answer across pages", async () => {
  const prefix = "重复的工作流指令".repeat(40);
  const answer = { valid: false, total: 0, nested: { list: ["a", null] } };
  const agents = {
    second: workflowChild(prefix + "第二项", answer),
    first: workflowChild(prefix + "第一项", { valid: true }),
    retry: workflowChild(prefix + "第一项", { valid: false }),
  };
  const history = historyFor(agents);
  const previews = await history.agents("session");
  assert.deepEqual(
    previews.map((a) => a.id),
    ["second", "first", "retry"],
  );
  assert.ok(previews.every((a) => a.workflow && a.prompt.length <= 160 && !a.prompt.includes("harness")));
  assert.match(previews[0].prompt, /第二项/);
  assert.match(previews[1].prompt, /第一项/);
  assert.equal(previews[1].prompt, previews[2].prompt);
  const page = (offset) => history.page("session", { agentId: "second", offset, limit: 2 });
  const records = [...(await page(0)).items, ...(await page(2)).items];
  const initial = buildTimeline(records, toolCatalog);
  assert.equal(initial.rows.at(-1).kind, "work");
  assert.equal(initial.rows.at(-1).entries.at(-1).name, "StructuredOutput");
  records.push(...(await page(4)).items);
  assert.deepEqual(
    records.map((r) => r.message),
    agents.second,
  );
  const timeline = buildTimeline(records, toolCatalog);
  const [context, task, work, reply] = timeline.rows;
  assert.deepEqual(
    timeline.rows.map((r) => r.kind),
    ["context", "user", "work", "assistant"],
  );
  assert.equal(context.text, "同一份主会话请求");
  assert.equal(task.text, prefix + "第二项");
  assert.ok(task.task);
  assert.equal(work.entries.length, 1);
  assert.equal(work.entries[0].type, "thinking");
  assert.equal(timeline.calls, 1);
  assert.deepEqual(JSON.parse(reply.text), answer);
  assert.equal(reply.raw.message, agents.second[3]);
  assert.equal(reply.structured.result.raw.message, agents.second[4]);
  assert.match(rowText(reply), /StructuredOutput/);
  assert.match(rowText(reply), /nested/);
});

test("a direct workflow task needs no shared context and failed or unrelated calls stay tools", async () => {
  const direct = workflowChild("一行\n    缩进的第二行", { answer: 1 }).slice(1);
  direct[0].message.content = [{ type: "text", text: direct[0].message.content }];
  const failed = structuredClone(direct);
  failed.at(-1).message.content[0].is_error = true;
  const ordinary = workflowChild("other", { answer: 2 }).slice(1);
  ordinary[0].message.content = "普通用户讨论 [Workflow harness — computed task]\n原文";
  const mixed = structuredClone(direct);
  mixed[0].message.content.push({ type: "text", text: "附件说明" });
  const history = historyFor({ direct, failed, ordinary, mixed });
  const view = async (agentId) =>
    buildTimeline((await history.page("session", { agentId, offset: 0, limit: 20 })).items, toolCatalog);
  const ok = await view("direct");
  assert.equal(ok.rows[0].text, "一行\n  缩进的第二行");
  assert.equal(ok.rows.at(-1).kind, "assistant");
  assert.equal((await view("failed")).rows.at(-1).entries.at(-1).result.failed, true);
  const normal = await view("ordinary");
  assert.equal(normal.rows[0].text, ordinary[0].message.content);
  assert.equal(normal.rows.at(-1).kind, "work");
  assert.equal((await view("mixed")).rows[1].text, "附件说明");
});

test("only a task notification paired with a Workflow call is folded in the main timeline", () => {
  const call = message("launch", "assistant", [{ type: "tool_use", id: "w", name: "Workflow", input: {} }]);
  const body =
    "<task-notification>\n<tool-use-id>w</tool-use-id>\n<status>completed</status>\n<result>汇总</result>\n</task-notification>";
  const notification = message("result", "user", body);
  const unrelated = message("other", "user", body.replace(">w<", ">x<"));
  const records = [call, notification, unrelated].map((message) => ({ category: "sdk-message", message }));
  const { rows } = buildTimeline(records, toolCatalog);
  assert.equal(rows[1].kind, "notification");
  assert.equal(rows[1].status, "completed");
  assert.equal(rows[1].text, "汇总");
  assert.equal(rows[1].raw.message, notification);
  assert.equal(rows[2].kind, "user");
  assert.equal(rows[2].text, unrelated.message.content);
});
