import assert from "node:assert/strict";
import test from "node:test";
import { getReadableRecordParts, messageTools, recordRoleLabel } from "@viewer/client-runtime/messages";

test("SDK tool results keep the original call name across pages", () => {
  const call = {
    type: "assistant",
    message: {
      content: [{ type: "tool_use", id: "tool-1", name: "Read", input: { file_path: "example.txt" } }],
    },
  };
  const result = {
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: "tool-1", is_error: true, content: "unavailable" }],
    },
  };
  const names = messageTools([call, result]);
  assert.deepEqual(getReadableRecordParts(call, names)[0], { kind: "tool", name: "Read" });
  assert.deepEqual(getReadableRecordParts(result, names), [
    { kind: "markdown", label: "工具结果（失败） · Read", text: "unavailable" },
  ]);
});

test("missing SDK payloads and mixed content are safe to display", () => {
  const system = { type: "system", session_id: "fixture" };
  assert.equal(recordRoleLabel(system), "系统");
  assert.deepEqual(getReadableRecordParts(system), []);
  assert.deepEqual(getReadableRecordParts({ message: "text" }), [
    { kind: "markdown", label: "正文", text: "text" },
  ]);
  const message = {
    content: [null, { type: "thinking", thinking: "note" }, { type: "redacted_thinking", data: "hidden" }],
  };
  assert.deepEqual(
    getReadableRecordParts({ message }).map((part) => part.text),
    ["note", "思考内容已隐藏。"],
  );
});
