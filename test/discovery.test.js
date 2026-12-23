import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { writeHistory } from "../fixtures/sdk-history.js";
import { createDiscoveryService, InvalidCursor } from "../apps/server/src/discovery.ts";
import { createConfigHistory } from "../apps/server/src/protocol-impl-warp/config-history.ts";
import { createClaudeHistory } from "../apps/server/src/protocol-impl-warp/index.ts";

const tempRoots = [];

async function makeFixture(pageSize = 2) {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "claude-viewer-fixture-"));
  tempRoots.push(homeDir);
  const roots = {
    claude3pSessions: path.join(homeDir, "claude3p", "claude-code-sessions"),
    localAgentMode: path.join(homeDir, "claude3p", "local-agent-mode-sessions"),
    cspOrgs: path.join(homeDir, "csp", "orgs"),
  };
  await Promise.all(Object.values(roots).map((directory) => mkdir(directory, { recursive: true })));
  return { homeDir, roots, service: createDiscoveryService({ homeDir, roots, pageSize }) };
}

async function sha256(filePath) {
  const { readFile } = await import("node:fs/promises");
  return createHash("sha256")
    .update(await readFile(filePath))
    .digest("hex");
}

function addCspFixture(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE projects (project_id TEXT, name TEXT, cwd TEXT);
      CREATE TABLE frames (frame_id TEXT, project_id TEXT, parent_frame_id TEXT, root_frame_id TEXT, is_hidden INTEGER, title TEXT);
      CREATE TABLE frame_messages (frame_id TEXT, idx INTEGER, msg_json TEXT, msg_uuid TEXT);
      CREATE TABLE artifacts (artifact_id TEXT, project_id TEXT, frame_id TEXT, name TEXT, path TEXT, mime_type TEXT);
      CREATE TABLE artifact_versions (artifact_id TEXT, version_id TEXT, version INTEGER, path TEXT);
      INSERT INTO projects VALUES ('p-1', 'Synthetic project', '/synthetic/project');
      INSERT INTO frames VALUES ('root-1', 'p-1', NULL, 'root-1', 0, 'Synthetic root');
      INSERT INTO frames VALUES ('child-1', 'p-1', 'root-1', 'root-1', 0, 'Synthetic child');
      INSERT INTO frame_messages VALUES ('root-1', 1, '{"role":"user","content":"fixture"}', 'msg-1');
      INSERT INTO frame_messages VALUES ('child-1', 2, '{"type":"tool_call","name":"fixture-tool","artifact":{"path":"/synthetic/artifact.txt","content":"inline attachment fixture body"}}', 'msg-2');
      INSERT INTO artifacts VALUES ('artifact-1', 'p-1', 'child-1', 'Synthetic artifact', '/synthetic/artifact.txt', 'text/plain');
      INSERT INTO artifact_versions VALUES ('artifact-1', 'version-1', 1, '/synthetic/artifact.txt');
    `);
  } finally {
    db.close();
  }
}

test.after(async () => {
  await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
});

test("Desktop metadata links to the SDK session without replacing its lookup ID", async () => {
  const { roots, homeDir, service } = await makeFixture();
  const { sessionId, agentId, records } = await writeHistory(homeDir);
  await writeFile(
    path.join(roots.claude3pSessions, "metadata.json"),
    JSON.stringify({
      sessionId: "desktop-1",
      cliSessionId: sessionId,
      title: "Desktop title",
      ignoredField: "not exposed",
    }),
  );
  const snapshot = await service.refresh();
  assert.equal(snapshot.sources.find((item) => item.id === "claude-code").status, "available");
  const list = service.listSessions({ source: "claude-3p" });
  assert.equal(list.total, 1);
  const [session] = list.items;
  assert.deepEqual(session.sources, ["claude-code", "claude-3p"]);
  assert.equal(session.title, "Desktop title");
  assert.equal(session.sessionId, sessionId);
  const detail = await service.getSession(session.id);
  assert.equal(detail.metadata.claude3p.sessionId, "desktop-1");
  assert.equal(detail.metadata.gitBranch, "demo");
  assert.deepEqual(detail.subagents, [agentId]);
  assert.equal(JSON.stringify(detail).includes("not exposed"), false);
  const pages = [];
  let cursor;
  do {
    const page = await service.getRecordsPage(session.id, cursor);
    pages.push(page.items);
    cursor = page.nextCursor;
  } while (cursor && pages.length < 5);
  assert.deepEqual(
    pages.map((page) => page.length),
    [2, 2, 1],
  );
  assert.deepEqual(
    pages.flat().map((item) => item.message.uuid),
    records.map((record) => record.uuid),
  );
  assert.equal(pages[0][1].message.type, "system");
  assert.equal(pages[1][0].message.message.content[1].name, "Read");
  assert.equal(
    pages.flat().every((item) => item.category === "sdk-message" && !("lineNumber" in item)),
    true,
  );
});

test("Desktop recovers an unlisted session and its subagents by CLI ID while preserving unmatched metadata", async () => {
  const { roots, homeDir } = await makeFixture();
  const old = await writeHistory(homeDir);
  const listed = await writeHistory(homeDir);
  const missing = randomUUID();
  const metadata = (name, cliSessionId) =>
    writeFile(
      path.join(roots.claude3pSessions, name + ".json"),
      JSON.stringify({
        sessionId: "local_" + cliSessionId,
        cliSessionId,
        title: "Desktop " + name,
      }),
    );
  await metadata("old", old.sessionId);
  await metadata("old-copy", old.sessionId);
  await metadata("listed", listed.sessionId);
  await metadata("missing", missing);

  // 仅模拟列表省略旧会话。直查、详情、消息与子代理都走隔离的真实 SDK。
  const sdk = createConfigHistory(path.join(homeDir, ".claude"));
  const lookups = [];
  const history = {
    ...sdk,
    async list() {
      return (await sdk.list()).filter((item) => item.sessionId !== old.sessionId);
    },
    findByCliSessionId(id) {
      lookups.push(id);
      return sdk.findByCliSessionId(id);
    },
  };
  const service = createDiscoveryService({ homeDir, roots, history, pageSize: 2 });
  const snapshot = await service.refresh();
  assert.deepEqual(lookups.sort(), [old.sessionId, missing].sort());
  const desktop = snapshot.sources.find((item) => item.id === "claude-3p");
  assert.equal(desktop.status, "available");
  assert.equal(desktop.sessionCount, 3);
  assert.equal(service.listSessions().total, 3);
  assert.deepEqual(
    service.listSessions({ source: "claude-code" }).items.map((item) => item.sessionId),
    [listed.sessionId],
  );
  const { items } = service.listSessions({ source: "claude-3p" });
  const recovered = items.find((item) => item.sessionId === old.sessionId);
  assert.equal(recovered.streamCount, 1);
  const detail = await service.getSession(recovered.id);
  assert.equal(detail.associationStatus, null);
  assert.equal(detail.sdkInfo.sessionId, old.sessionId);
  assert.equal(detail.metadata.claude3p.cliSessionId, old.sessionId);
  assert.deepEqual(detail.subagents, [old.agentId]);
  const page = await service.getRecordsPage(recovered.id);
  assert.equal(page.items[0].message.uuid, old.records[0].uuid);
  const next = await service.getRecordsPage(recovered.id, page.nextCursor);
  assert.equal(next.items[0].message.uuid, old.records[2].uuid);
  const child = await service.getRecordsPage(recovered.id, null, old.agentId);
  assert.equal(child.items[0].message.uuid, old.child.uuid);
  const unresolved = items.find((item) => item.metadata.cliSessionId === missing);
  assert.equal(unresolved.streamCount, 0);
  assert.equal((await service.getSession(unresolved.id)).associationStatus, "transcript-not-found");
  assert.deepEqual((await service.getRecordsPage(unresolved.id)).items, []);
});

test("Desktop avoids ambiguous lookups and isolates a failed direct SDK query", async () => {
  const { roots, homeDir } = await makeFixture();
  const duplicate = randomUUID();
  const failed = randomUUID();
  const lookups = [];
  const history = createClaudeHistory({
    async listSessions() {
      const entry = { sessionId: duplicate, summary: "fixture", lastModified: 1 };
      return [entry, entry];
    },
    async getSessionInfo(id) {
      lookups.push(id);
      throw new Error("private SDK error");
    },
  });
  const service = createDiscoveryService({ homeDir, roots, history });
  for (const cliSessionId of [duplicate, failed]) {
    await writeFile(
      path.join(roots.claude3pSessions, cliSessionId + ".json"),
      JSON.stringify({ cliSessionId }),
    );
  }
  const snapshot = await service.refresh();
  assert.deepEqual(lookups, [failed]);
  assert.equal(snapshot.sources.find((source) => source.id === "claude-3p").status, "warning");
  assert.doesNotMatch(JSON.stringify(snapshot), /private SDK error/);
  const { items } = service.listSessions({ source: "claude-3p" });
  assert.equal(items.length, 2);
  for (const item of items) {
    assert.equal(item.streamCount, 0);
    const detail = await service.getSession(item.id);
    assert.equal(
      detail.associationStatus,
      item.sessionId === duplicate ? "ambiguous" : "transcript-not-found",
    );
  }
});

test("Cowork uses only its nested SDK configuration and ignores standalone audit files", async () => {
  const { roots, homeDir, service } = await makeFixture();
  const coworkDir = path.join(roots.localAgentMode, "nested");
  const main = await writeHistory(homeDir);
  const cowork = await writeHistory(coworkDir, "Cowork prompt");
  await writeFile(path.join(coworkDir, "audit.jsonl"), '{"type":"system","content":"ignored"}');
  await writeFile(
    path.join(coworkDir, "metadata.json"),
    JSON.stringify({ cliSessionId: cowork.sessionId, title: "Cowork title" }),
  );
  await service.refresh();
  assert.equal(service.listSessions().total, 2);
  const [session] = service.listSessions({ source: "claude-local-agent-mode" }).items;
  assert.equal(session.title, "Cowork title");
  assert.equal(session.sessionId, cowork.sessionId);
  const [primary] = service.listSessions({ source: "claude-code" }).items;
  assert.equal(primary.sessionId, main.sessionId);
  const first = await service.getRecordsPage(session.id);
  assert.equal(first.items[0].message.message.content, "Cowork prompt");
  await assert.rejects(service.getRecordsPage(primary.id, first.nextCursor), InvalidCursor);
});

test("SDK list failure preserves desktop metadata without a transcript fallback", async () => {
  const { roots, homeDir } = await makeFixture();
  const history = createClaudeHistory({
    async listSessions() {
      throw new Error("private failure");
    },
    async getSessionInfo() {
      return undefined;
    },
  });
  const service = createDiscoveryService({ homeDir, roots, history });
  await writeFile(
    path.join(roots.claude3pSessions, "metadata.json"),
    JSON.stringify({ cliSessionId: "missing" }),
  );
  const snapshot = await service.refresh();
  assert.equal(snapshot.sources[0].status, "error");
  assert.equal(JSON.stringify(snapshot).includes("private failure"), false);
  const [session] = service.listSessions().items;
  assert.equal((await service.getSession(session.id)).associationStatus, "transcript-not-found");
  assert.deepEqual((await service.getRecordsPage(session.id)).items, []);
});

test("reads synthetic CSP allowlisted rows without modifying the database or opening artifact paths", async () => {
  const { roots, homeDir } = await makeFixture(1);
  const service = createDiscoveryService({ homeDir, roots, pageSize: 1 });
  const orgDir = path.join(roots.cspOrgs, "org-fixture");
  await mkdir(orgDir, { recursive: true });
  const dbPath = path.join(orgDir, "operon-cli.db");
  addCspFixture(dbPath);
  const artifactPath = path.join(orgDir, "artifact.txt");
  await writeFile(artifactPath, "synthetic attachment body");
  const databaseHashBefore = await sha256(dbPath);
  const artifactHashBefore = await sha256(artifactPath);

  await service.refresh();
  const session = service.listSessions({ source: "claude-science" }).items[0];
  assert.ok(session);
  const detail = await service.getSession(session.id);
  assert.equal(detail.frames.length, 2);
  assert.equal(detail.artifacts[0].versions.length, 1);
  assert.equal(JSON.stringify(detail).includes("synthetic attachment body"), false);
  const firstPage = await service.getRecordsPage(session.id);
  assert.equal(firstPage.items[0].category, "csp-message");
  assert.ok(firstPage.nextCursor);
  const secondPage = await service.getRecordsPage(session.id, firstPage.nextCursor);
  assert.equal(secondPage.items[0].category, "csp-message");
  const allMessages = JSON.stringify([...firstPage.items, ...secondPage.items]);
  assert.equal(allMessages.includes("inline attachment fixture body"), false);
  assert.equal(allMessages.includes("[附件正文已省略]"), true);
  assert.equal(secondPage.done, true);
  assert.equal(await sha256(dbPath), databaseHashBefore);
  assert.equal(await sha256(artifactPath), artifactHashBefore);
});

test("ignores CSP database symlinks that point outside their org directory", async () => {
  const { roots, homeDir, service } = await makeFixture();
  const orgDir = path.join(roots.cspOrgs, "org-fixture");
  await mkdir(orgDir, { recursive: true });
  const externalDbPath = path.join(homeDir, "external-operon-cli.db");
  addCspFixture(externalDbPath);
  await symlink(externalDbPath, path.join(orgDir, "operon-cli.db"));
  const externalDatabaseHash = await sha256(externalDbPath);

  const snapshot = await service.refresh();
  const cspSource = snapshot.sources.find((source) => source.id === "claude-science");
  assert.equal(cspSource.sessionCount, 0);
  assert.equal(cspSource.status, "unavailable");
  assert.equal(service.listSessions({ source: "claude-science" }).total, 0);
  assert.equal(await sha256(externalDbPath), externalDatabaseHash);
});

test("isolates CSP schema drift from other sources", async () => {
  const { roots, homeDir, service } = await makeFixture();
  await writeHistory(homeDir);
  const orgDir = path.join(roots.cspOrgs, "bad-schema");
  await mkdir(orgDir, { recursive: true });
  const db = new DatabaseSync(path.join(orgDir, "operon-cli.db"));
  db.exec("CREATE TABLE projects (project_id TEXT)");
  db.close();

  const snapshot = await service.refresh();
  assert.equal(service.listSessions().total, 1);
  assert.equal(snapshot.sources.find((source) => source.id === "claude-science").status, "error");
  assert.match(snapshot.sources.find((source) => source.id === "claude-science").message, /schema|缺少/);
});
