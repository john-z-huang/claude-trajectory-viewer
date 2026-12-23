import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import * as protocol from "../apps/server/src/protocol-impl/index.ts";
import { createClaudeHistory } from "../apps/server/src/protocol-impl-warp/index.ts";

// 与协议实现从同一工作区解析，根包可能使用另一版 SDK。
const serverRequire = createRequire(new URL("../apps/server/package.json", import.meta.url));
const sdk = await import(pathToFileURL(serverRequire.resolve("@anthropic-ai/claude-agent-sdk")).href);

test("only original read-only SDK methods and static tool descriptors cross the protocol boundary", () => {
  const methods = [
    "BUILTIN_TOOL_NAMES",
    "LEGACY_TOOL_NAME_ALIASES",
    "getSessionInfo",
    "getSessionMessages",
    "getSubagentMessages",
    "listSessions",
    "listSubagents",
  ];
  assert.deepEqual(Object.keys(protocol), methods);
  for (const name of methods) assert.equal(protocol[name], sdk[name]);
});

test("agent previews preserve SDK order, linkage and a failed sibling without a full transcript read", async () => {
  const history = createClaudeHistory({
    async listSubagents() {
      return ["parent", "missing", "child"];
    },
    async getSubagentMessages(id, agent, options) {
      assert.equal(id, "demo");
      assert.deepEqual(options, { offset: 0, limit: 4 });
      if (agent === "missing") throw new Error("private");
      return [
        {
          type: "user",
          message: { content: [{ type: "text", text: "x".repeat(200) }] },
          parent_agent_id: agent === "child" ? "parent" : null,
          parent_tool_use_id: "call",
        },
        { type: "assistant", message: { model: "test" } },
      ];
    },
  });
  const agents = await history.agents("demo");
  assert.deepEqual(
    agents.map((a) => a.id),
    ["parent", "missing", "child"],
  );
  assert.deepEqual(agents[1], { id: "missing", unavailable: true });
  assert.deepEqual(agents[2], {
    id: "child",
    parentId: "parent",
    toolUseId: "call",
    model: "test",
    prompt: "x".repeat(160),
  });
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
    async getSessionInfo(id) {
      return id === info.sessionId ? info : undefined;
    },
    async listSubagents() {
      throw new Error("private failure");
    },
    async getSessionMessages() {
      return [];
    },
  });
  assert.equal(await history.detail("missing"), null);
  const detail = await history.detail("session");
  assert.deepEqual(detail.sdkInfo, info);
  assert.deepEqual(detail.subagents, []);
  assert.match(detail.warning, /子代理/);
  assert.doesNotMatch(detail.warning, /private failure/);
  assert.deepEqual(await history.page("session", { offset: 0, limit: 1 }), { items: [], hasMore: false });
});
