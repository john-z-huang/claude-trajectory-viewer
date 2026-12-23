import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, get as httpGet } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApiHandler } from "../apps/server/src/api.ts";
import { createDiscoveryService } from "../apps/server/src/discovery.ts";
import { writeHistory } from "../fixtures/sdk-history.js";

test("serves discovery API only for loopback hosts and accepts only current opaque session IDs", async (context) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "claude-viewer-api-fixture-"));
  context.after(() => rm(homeDir, { recursive: true, force: true }));
  const { sessionId, agentId, child } = await writeHistory(homeDir);
  const discovery = createDiscoveryService({ homeDir, pageSize: 1 });
  await discovery.refresh();
  const apiHandler = createApiHandler(discovery);
  const server = createServer((request, response) => {
    void apiHandler(request, response).then((handled) => {
      if (!handled && !response.writableEnded) response.writeHead(404).end();
    });
  });
  context.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;

  const sources = await fetch(`${origin}/api/sources`).then((response) => response.json());
  assert.equal(sources.sources.length, 4);
  assert.ok(sources.tools.names.includes("Read"));
  const list = await fetch(`${origin}/api/sessions`).then((response) => response.json());
  assert.equal(list.total, 1);
  const id = list.items[0].id;
  assert.match(id, /^[0-9a-f-]{36}$/i);

  const detailResponse = await fetch(`${origin}/api/sessions/${id}`);
  assert.equal(detailResponse.status, 200);
  const detail = await detailResponse.json();
  assert.equal(detail.id, id);
  assert.equal(detail.sessionId, sessionId);
  assert.equal(detail.sdkInfo.sessionId, sessionId);
  assert.deepEqual(detail.subagents, [agentId]);
  const agentsUrl = origin + "/api/sessions/" + id + "/agents";
  const agents = await fetch(agentsUrl).then((r) => r.json());
  assert.equal(agents[0].id, agentId);
  assert.equal(agents[0].prompt, "独立子任务");
  assert.equal((await fetch(agentsUrl, { method: "POST" })).status, 405);
  assert.equal((await fetch(origin + "/api/sessions/" + sessionId + "/agents")).status, 404);
  const firstPage = await fetch(`${origin}/api/sessions/${id}/records`).then((response) => response.json());
  assert.equal(firstPage.items.length, 1);
  assert.equal(firstPage.done, false);
  assert.equal(firstPage.items[0].message.type, "user");
  const url = `${origin}/api/sessions/${id}/records`;
  const agentPage = await fetch(`${url}?agentId=${agentId}`).then((response) => response.json());
  assert.equal(agentPage.items[0].message.uuid, child.uuid);
  assert.equal(agentPage.done, true);
  assert.equal((await fetch(`${url}?agentId=unknown`)).status, 404);
  assert.equal((await fetch(`${url}?agentId=..%2Fother`)).status, 400);
  assert.equal((await fetch(`${url}?cursor=broken`)).status, 400);
  assert.equal((await fetch(`${url}?cursor=${firstPage.nextCursor}&agentId=${agentId}`)).status, 400);
  assert.equal((await fetch(`${origin}/api/sessions/${sessionId}`)).status, 404);

  const arbitraryPathResponse = await fetch(`${origin}/api/sessions/%2Fetc%2Fpasswd`);
  assert.equal(arbitraryPathResponse.status, 404);
  assert.deepEqual(await arbitraryPathResponse.json(), { error: "未找到当前发现的会话。" });

  const hostileHostStatus = await new Promise((resolve, reject) => {
    const request = httpGet(
      `${origin}/api/sessions`,
      { headers: { host: "external.example" } },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    );
    request.on("error", reject);
  });
  assert.equal(hostileHostStatus, 403);
  const crossOriginResponse = await fetch(`${origin}/api/sessions`, {
    headers: { origin: "http://external.example" },
  });
  assert.equal(crossOriginResponse.status, 403);

  const refreshResponse = await fetch(`${origin}/api/refresh`, { method: "POST" });
  assert.equal(refreshResponse.status, 200);
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await fetch(agentsUrl)).status, 404);
});

test("a failed SDK read returns a safe HTTP error and can be retried", async (context) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "claude-viewer-read-error-"));
  context.after(() => rm(homeDir, { recursive: true, force: true }));
  let calls = 0;
  const history = {
    async list() {
      return [{ sessionId: "session", title: "fixture" }];
    },
    async page() {
      if (++calls === 1) throw new Error("private path");
      return { items: [], hasMore: false };
    },
  };
  const discovery = createDiscoveryService({ homeDir, history });
  await discovery.refresh();
  const server = createServer(createApiHandler(discovery));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const id = discovery.listSessions().items[0].id;
  const url = `http://127.0.0.1:${server.address().port}/api/sessions/${id}/records`;
  const failed = await fetch(url);
  assert.equal(failed.status, 500);
  assert.doesNotMatch(await failed.text(), /private path/);
  const retry = await fetch(url);
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).done, true);
});
