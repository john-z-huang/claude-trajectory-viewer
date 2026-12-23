import test from "node:test";
import assert from "node:assert/strict";
import { contextLabels } from "@viewer/contracts/context";
import {
  groupLoadings,
  loadingPlaceholder,
  mergeStatus,
  pendingReason,
  sessionFields,
} from "@viewer/client-runtime/loadings";

test("nested tool attachments are counted without displaying encoded payloads", () => {
  const source = { type: "base64", media_type: "image/png", data: "encoded" };
  const image = { type: "image", source };
  const message = { type: "user", message: { content: [{ type: "tool_result", content: [image] }] } };
  const { activity } = groupLoadings([{ category: "sdk-message", message }]);
  assert.deepEqual(activity.get("图片"), [image]);
  assert.equal(loadingPlaceholder(source), "image/png（二进制正文已省略）");
  assert.equal(loadingPlaceholder({ type: "redacted_thinking", data: "hidden" }), "思考内容已隐藏");
  assert.equal(loadingPlaceholder({ type: "text", text: "hello" }), undefined);
});

const complete = { loaded: true, loading: false, next: null, error: "", contextStatus: "complete" };
test("only completed reads can report missing items, with independent context status", () => {
  assert.equal(pendingReason(complete, true), "");
  assert.match(pendingReason({ ...complete, loaded: false }), /正在加载/);
  assert.match(pendingReason({ ...complete, next: "cursor" }, true), /未加载/);
  assert.match(pendingReason({ ...complete, loading: true, next: "cursor" }), /正在加载/);
  assert.match(pendingReason({ ...complete, error: "failed", next: "cursor" }, true), /失败/);
  for (const status of ["failed", "unknown"]) {
    const page = { ...complete, contextStatus: mergeStatus(status, "complete") };
    assert.match(pendingReason(page, true), /无法确认/);
    assert.equal(pendingReason(page), "");
  }
  assert.equal(mergeStatus("unknown", "failed"), "failed");
  assert.equal(mergeStatus("complete", undefined), "unknown");
});
test("session fields keep zero, false, long text and distinguish missing SDK information", () => {
  const sdkInfo = {
    sessionId: "id",
    summary: "summary",
    customTitle: "title",
    firstPrompt: "test".repeat(2000),
    gitBranch: "main",
    tag: "x",
    cwd: "/demo",
    fileSize: 0,
    archived: false,
    createdAt: 0,
    lastModified: 1,
  };
  const entries = sessionFields({ sdkInfo });
  assert.equal(entries.length, Object.keys(sdkInfo).length);
  assert.ok(entries.every((e) => e.value && !e.value.includes("没有")));
  assert.ok(entries.some((e) => e.value === "0 字节"));
  assert.ok(entries.some((e) => e.value === "未归档"));
  assert.ok(entries.some((e) => e.value === sdkInfo.firstPrompt));
  assert.ok(sessionFields({}).every((e) => e.value.includes("无法确认")));
  for (const { label, value } of sessionFields({ sdkInfo: {} }))
    assert.equal(value, label === "归档状态" ? "SDK 未提供归档状态" : "当前会话没有" + label);
});
test("all context entries remain visible in the catalogue across pages, without cross-session state", () => {
  const labels = [...contextLabels.values()];
  const empty = groupLoadings([]);
  assert.equal(labels.length, 15);
  assert.deepEqual([...empty.context.keys()], labels);
  const message = {
    type: "assistant",
    uuid: "id",
    parent_agent_id: "parent",
    parent_tool_use_id: "call",
    message: {
      model: "demo",
      usage: { input_tokens: 0 },
      content: [
        { type: "tool_use" },
        { type: "tool_result" },
        { type: "thinking" },
        { type: "custom_block", text: "future" },
      ],
    },
  };
  const item = {
    category: "sdk-message",
    message,
    context: labels.slice(1).map((label) => ({ label, text: label })),
    injected: { label: labels[0], text: "first" },
  };
  const groups = groupLoadings([
    item,
    { ...item, context: [], injected: undefined, message: { type: "system", message: "notice" } },
  ]);
  for (const label of labels) assert.equal(groups.context.get(label).length, 1);
  assert.equal(groups.messages.get("助手消息")[0], message);
  assert.equal(groups.messages.get("系统消息").length, 1);
  for (const label of [
    "父代理 ID",
    "父工具调用 ID",
    "工具调用",
    "工具结果",
    "思考",
    "模型",
    "Token 用量",
    "custom_block",
  ])
    assert.equal(groups.activity.get(label).length, 1);
  assert.ok([...groupLoadings([]).context.values()].every((v) => v.length === 0));
});
