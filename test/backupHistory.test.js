import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, copyFile, cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDiscoveryService } from "../apps/server/src/discovery.ts";
import { startServer } from "../apps/server/src/index.ts";
import { scanClaudeCode } from "../apps/server/src/sources/claude.ts";
import { createClaudeHistory } from "../apps/server/src/protocol-impl-warp/index.ts";
import { searchSessions, searchTerms } from "@viewer/client-runtime/sessions";
import { writeHistory } from "../fixtures/sdk-history.js";

async function fixture(t) {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "viewer-multiple-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const backupDir = path.join(homeDir, "backups");
  await mkdir(backupDir);
  return { homeDir, backupDir };
}

const project = (home) => path.join(home, ".claude", "projects", "-demo");

test("one failed configuration does not drop live sessions or isolate valid backups", async () => {
  const live = { list: async () => [{ sessionId: "live", title: "Live", metadata: {} }] };
  const failed = {
    list: async () => {
      throw new Error("private configuration");
    },
  };
  const backup = { list: async () => [{ sessionId: "old", title: "Backup", metadata: {} }] };
  const { sessions, status } = await scanClaudeCode([live, failed], backup);
  assert.equal(status.status, "warning");
  assert.doesNotMatch(JSON.stringify(status), /private configuration/);
  assert.deepEqual(
    sessions.map((s) => s.sessionId),
    ["live", "old"],
  );
  assert.equal(sessions[0].history, live);
  assert.equal(sessions[1].history, backup);
  assert.equal(sessions[1].metadata.backup, true);
});

test("SDK configurations are isolated, the excluded profile is skipped and live sessions win over backups", async (t) => {
  const { homeDir, backupDir } = await fixture(t);
  const live = await writeHistory(homeDir, "ultracode 这个词是什么意思");
  const other = path.join(homeDir, "other");
  const secondary = await writeHistory(other, "other config");
  const excluded = path.join(homeDir, ".claude_qwen");
  await cp(path.join(other, ".claude"), excluded, { recursive: true });
  const file = live.sessionId + ".jsonl";
  await copyFile(path.join(project(homeDir), file), path.join(backupDir, file));
  await symlink(path.join(project(homeDir), file), path.join(backupDir, randomUUID() + ".jsonl"));
  const service = createDiscoveryService({
    homeDir,
    backupDir,
    configDirs: [path.join(homeDir, ".claude"), excluded, path.join(other, ".claude")],
  });
  await service.refresh();
  const { items } = service.listSessions();
  assert.equal(items.length, 2);
  assert.ok(items.every((s) => !s.metadata.backup && !s.metadata.hasDynamicWork));
  for (const expected of [live, secondary]) {
    const session = items.find((s) => s.sessionId === expected.sessionId);
    const child = await service.getRecordsPage(session.id, null, expected.agentId);
    assert.equal(child.items[0].message.uuid, expected.child.uuid);
  }
});

test("a flat ultracode backup uses SDK history for its badge, JS, directory, subagents and user-only search", async (t) => {
  const { homeDir, backupDir } = await fixture(t);
  const oldHome = path.join(homeDir, "original");
  const original = 'return await agent("review");\n';
  const { sessionId, records, agentId, child } = await writeHistory(oldHome, "ultracode review", {
    original,
    saved: "changed",
  });
  const file = sessionId + ".jsonl";
  const backup = path.join(backupDir, file);
  const originalDir = path.join(project(oldHome), sessionId);
  await copyFile(path.join(project(oldHome), file), backup);
  await cp(path.join(originalDir, "subagents"), path.join(backupDir, sessionId, "subagents"), {
    recursive: true,
  });
  // 追加合成的后续用户消息和独立标题，避免关键词通过标题碰巧命中。
  const later = {
    ...records[0],
    uuid: randomUUID(),
    parentUuid: records.at(-1).uuid,
    timestamp: new Date(1700000010000).toISOString(),
    message: { role: "user", content: [{ type: "text", text: "后续 FuzzyNeedle" }] },
  };
  const title = { type: "custom-title", sessionId, customTitle: "Historical review" };
  await appendFile(backup, JSON.stringify(later) + "\n" + JSON.stringify(title) + "\n");
  await rm(oldHome, { recursive: true });
  const discoveryService = createDiscoveryService({ homeDir, backupDir, pageSize: 2 });
  const app = await startServer({ port: 0, development: false, discoveryService });
  t.after(() => app.close());
  const api = "http://127.0.0.1:" + app.server.address().port + "/api";
  const { items } = await (await fetch(api + "/sessions")).json();
  assert.equal(items.length, 1);
  const [row] = items;
  assert.equal(row.sessionId, sessionId);
  assert.equal(row.title, "Historical review");
  assert.equal(row.metadata.backup, true);
  assert.equal(row.metadata.hasDynamicWork, true);
  assert.equal(row.metadata.firstPrompt, "ultracode review");
  assert.doesNotMatch(JSON.stringify(row), /FuzzyNeedle|userText|tool_result/);
  assert.deepEqual(searchSessions(items, "ULTRACODE 历史备份 Dynamic Work"), items);
  const query = "demo FUZZYNEEDLE";
  const params = new URLSearchParams();
  for (const word of searchTerms(query)) params.append("term", word);
  const hits = await (await fetch(api + "/search?" + params)).json();
  assert.deepEqual(hits, [[], [row.id]]);
  assert.deepEqual(searchSessions(items, query, hits), items);
  assert.deepEqual(discoveryService.searchUserMessages(["合成工具结果", "已启动工作流", "agent("]), [
    [],
    [],
    [],
  ]);
  assert.equal((await fetch(api + "/search?term=")).status, 400);
  assert.equal((await fetch(api + "/search?term=x", { method: "POST" })).status, 405);
  const detail = await discoveryService.getSession(row.id);
  assert.equal(detail.sdkInfo.sessionId, sessionId);
  assert.deepEqual(detail.subagents, [agentId]);
  assert.equal(
    (await discoveryService.getRecordsPage(row.id, null, agentId)).items[0].message.uuid,
    child.uuid,
  );
  const first = await discoveryService.getRecordsPage(row.id);
  assert.equal(first.items[0].message.uuid, records[0].uuid);
  assert.ok(first.nextCursor);
  const [run] = await discoveryService.getWorkflows(row.id);
  assert.equal(run.directory, path.join(originalDir, "workflows", "scripts"));
  assert.equal(run.source, "sdk");
  assert.equal(run.script, original);
  await rm(backup);
  await discoveryService.refresh();
  assert.equal(discoveryService.listSessions().total, 0);
  assert.deepEqual(discoveryService.searchUserMessages(["fuzzyneedle"]), [[]]);
  assert.equal(await discoveryService.getSession(row.id), null);
});

test("an SDK message failure keeps the summary searchable and does not hide other dynamic sessions", async (t) => {
  const { homeDir } = await fixture(t);
  const history = createClaudeHistory({
    async listSessions() {
      return ["failed", "working"].map((sessionId) => ({
        sessionId,
        firstPrompt: "独立提示",
        summary: "摘要",
        lastModified: 1,
      }));
    },
    async getSessionMessages(id) {
      if (id === "failed") throw new Error("sensitive");
      return [
        {
          type: "assistant",
          message: {
            content: [{ type: "tool_use", name: "Workflow", id: "invoke", input: { script: "return 1" } }],
          },
        },
      ];
    },
  });
  const service = createDiscoveryService({ homeDir, history });
  const snapshot = await service.refresh();
  assert.equal(snapshot.sources[0].status, "warning");
  assert.doesNotMatch(JSON.stringify(snapshot), /sensitive/);
  const items = service.listSessions().items;
  assert.equal(searchSessions(items, "独立提示").length, 2);
  assert.deepEqual(
    searchSessions(items, "Workflow").map((row) => row.sessionId),
    ["working"],
  );
});
