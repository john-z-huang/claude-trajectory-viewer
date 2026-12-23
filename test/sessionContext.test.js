import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeContextHistory } from "../fixtures/sdk-history.js";
import { createDiscoveryService } from "../apps/server/src/discovery.ts";
import { buildTimeline, rowText } from "@viewer/client-runtime/timeline";

test("SDK pages recover only linked context, including subagents, without changing message counts", async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "viewer-context-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const { agentId } = await writeContextHistory(homeDir);
  const service = createDiscoveryService({ homeDir, pageSize: 1 });
  await service.refresh();
  const { id } = service.listSessions().items[0];
  for (const agent of [undefined, agentId]) {
    const first = await service.getRecordsPage(id, null, agent);
    assert.equal(first.items.length, 1);
    assert.equal(first.contextStatus, "complete");
    assert.equal(first.items[0].context, undefined);
    const second = await service.getRecordsPage(id, first.nextCursor, agent);
    const items = [...second.items];
    if (agent) {
      assert.ok(second.nextCursor);
      const third = await service.getRecordsPage(id, second.nextCursor, agent);
      items.push(...third.items);
      assert.equal(third.done, true);
    }
    const { rows } = buildTimeline(items, { names: [], aliases: {} });
    assert.deepEqual(rows.filter((r) => r.kind === "context").map(rowText), [
      "注入指令\nDesktop Code Mode 指令",
      "全局与项目指令\n全局 CLAUDE.md",
      "Skills 清单\nSkill 示例",
      "MCP Server 指令\nMCP 示例",
      "系统提示词\n系统提示",
    ]);
    assert.notEqual(rows.at(-1).kind, "context");
  }
});
