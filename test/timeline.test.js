import assert from "node:assert/strict";
import test from "node:test";
import { buildTimeline, rowText } from "@viewer/client-runtime/timeline";
import { agentTree, searchSessions, sessionsByProject } from "@viewer/client-runtime/sessions";

const catalog = { names: ["Agent"], aliases: { Task: "Agent" } };
function row(uuid, role, content, extra = {}) {
  return { category: "sdk-message", message: { uuid, type: role, message: { role, content, ...extra } } };
}

test("a later page pairs results with calls and counts each model response once", () => {
  const intro = row("one", "user", "hello");
  const model = { id: "response", model: "example", usage: { input_tokens: 2, output_tokens: 4 } };
  const call = row(
    "two",
    "assistant",
    [
      { type: "thinking", thinking: "checking" },
      { type: "tool_use", name: "Task", id: "a", input: { description: "verify" } },
    ],
    model,
  );
  const result = row("three", "user", [
    { type: "tool_result", tool_use_id: "a", is_error: true, content: [{ type: "text", text: "failed" }] },
  ]);
  const done = row("four", "assistant", "done", {
    ...model,
    usage: { input_tokens: 2, output_tokens: 7, cache_read_input_tokens: 12 },
  });
  const initial = buildTimeline([intro, call], catalog);
  const view = buildTimeline([intro, call, result, done], catalog);
  assert.deepEqual(
    view.rows.map((r) => r.kind),
    ["user", "work", "assistant"],
  );
  assert.equal(initial.rows[1].entries[1].result, undefined);
  const activity = view.rows[1].entries[1];
  assert.equal(activity.name, "Agent");
  assert.equal(activity.original, "Task");
  assert.equal(activity.result.failed, true);
  assert.equal(activity.result.raw, result);
  assert.match(rowText(view.rows[1]), /failed/);
  assert.deepEqual(view.usage, { input: 2, output: 7, cached: 12, created: 0 });
  assert.equal(view.calls, 1);
});

test("unpaired results, hidden thoughts and messages without content remain accessible", () => {
  const records = [
    row("a", "user", [{ type: "tool_result", content: "standalone" }]),
    row("b", "assistant", [{ type: "redacted_thinking", data: "secret" }]),
    { category: "sdk-message", message: { type: "system", uuid: "event" } },
    { category: "csp-message", message: { role: "user", content: "science" } },
  ];
  const timeline = buildTimeline(records, catalog);
  assert.match(rowText(timeline.rows[0]), /standalone/);
  assert.doesNotMatch(rowText(timeline.rows[0]), /secret/);
  assert.equal(timeline.rows[1].kind, "system");
  assert.equal(timeline.rows[2].text, "science");
  assert.equal(timeline.usage, null);
});

test("server tools pair with later errors without exposing hidden thinking", () => {
  const call = row("one", "assistant", [
    { type: "redacted_thinking", data: "private" },
    { type: "server_tool_use", id: "tool-1", name: "Read", input: { file_path: "example.txt" } },
  ]);
  const result = row("two", "user", [
    { type: "tool_result", tool_use_id: "tool-1", is_error: true, content: "unavailable" },
  ]);
  const { rows, calls } = buildTimeline([call, result], catalog);
  assert.equal(calls, 1);
  assert.equal(rows.length, 1);
  const [thought, tool] = rows[0].entries;
  assert.equal(thought.summary, "思考内容已隐藏");
  assert.doesNotMatch(rowText(rows[0]), /private/);
  assert.equal(tool.name, "Read");
  assert.equal(tool.result.failed, true);
  assert.equal(tool.result.output, "unavailable");
});

test("fallback text keeps nested fields and summaries without leaking structural metadata", () => {
  const { rows } = buildTimeline(
    [
      { category: "sdk-message", message: { type: "system", message: "text" } },
      row("one", "assistant", [{ type: "custom", note: { value: 0, session_id: "private" } }]),
      { category: "sdk-message", message: { type: "system", subtype: "init", durationMs: 0 } },
    ],
    catalog,
  );
  assert.equal(rows[0].text, "text");
  assert.equal(rows[1].text, "**note:** **value:** 0");
  assert.equal(rows[2].text, "子类型：init · 耗时：0");
});

test("sessions in identically named folders stay distinct and search combines path and branch", () => {
  const items = ["/work/demo", "/other/demo"].map((cwd) => ({
    metadata: { cwd, gitBranch: "feature" },
    title: "sample",
  }));
  assert.equal(sessionsByProject(items).length, 2);
  assert.deepEqual(searchSessions(items, "WORK feature"), [items[0]]);
});

test("agent hierarchy does not lose orphaned or cyclic entries", () => {
  const tree = agentTree([
    { id: "sub", parentId: "main" },
    { id: "main" },
    { id: "other", parentId: "missing" },
    { id: "cycle", parentId: "cycle" },
  ]);
  assert.deepEqual(
    tree.map((row) => [row.agent.id, row.depth]),
    [
      ["main", 0],
      ["sub", 1],
      ["other", 0],
      ["cycle", 0],
    ],
  );
});
