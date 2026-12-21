import assert from "node:assert/strict";
import test from "node:test";
import * as sdk from "@anthropic-ai/claude-agent-sdk";
import * as protocol from "../apps/server/src/protocol-impl/index.ts";
import { createClaudeHistory } from "../apps/server/src/protocol-impl-warp/index.ts";

test("the protocol surface consists only of the original read-only SDK methods", () => {
  const methods = ["getSessionInfo", "getSessionMessages", "getSubagentMessages", "listSessions", "listSubagents"];
  assert.deepEqual(Object.keys(protocol), methods);
  for (const name of methods) assert.equal(protocol[name], sdk[name]);
});

test("history pages preserve SDK envelopes and use the correct options for each method", async () => {
  const message = { type: "system", uuid: "event", session_id: "session", parent_tool_use_id: null };
  const history = createClaudeHistory({
    async getSessionMessages(id, options) {
      assert.equal(id, "session");
      assert.deepEqual(options, { offset: 4, limit: 2, includeSystemMessages: true });
      return [message, { uuid: "next" }];
    },
    async listSubagents(id) {
      assert.equal(id, "session");
      return ["worker"];
    },
    async getSubagentMessages(id, agentId, options) {
      assert.equal(id, "session");
      assert.equal(agentId, "worker");
      assert.deepEqual(options, { offset: 0, limit: 2 });
      return [{ ...message, type: "assistant", parent_tool_use_id: "tool" }];
    },
  });
  const main = await history.page("session", { offset: 4, limit: 1 });
  assert.deepEqual(main, { items: [{ category: "sdk-message", message }], hasMore: true });
  const child = await history.page("session", { agentId: "worker", offset: 0, limit: 1 });
  assert.equal(child.hasMore, false);
  assert.equal(child.items[0].message.parent_tool_use_id, "tool");
  assert.equal(await history.page("session", { agentId: "other", offset: 0, limit: 1 }), null);
});

test("missing sessions and failed subagent discovery remain distinct", async () => {
  const info = { sessionId: "session", summary: "title", lastModified: 1, firstPrompt: "fixture" };
  const history = createClaudeHistory({
    async getSessionInfo(id) { return id === info.sessionId ? info : undefined; },
    async listSubagents() { throw new Error("private failure"); },
    async getSessionMessages() { return []; },
  });
  assert.equal(await history.detail("missing"), null);
  const detail = await history.detail("session");
  assert.deepEqual(detail.sdkInfo, info);
  assert.deepEqual(detail.subagents, []);
  assert.match(detail.warning, /子代理/);
  assert.doesNotMatch(detail.warning, /private failure/);
  assert.deepEqual(await history.page("session", { offset: 0, limit: 1 }), { items: [], hasMore: false });
});
