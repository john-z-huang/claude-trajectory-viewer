import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDiscoveryService } from "../apps/server/src/discovery.ts";
import { startServer } from "../apps/server/src/index.ts";

test("runs Vite middleware and local discovery API on one loopback Node server", async (context) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "claude-viewer-server-fixture-"));
  context.after(() => rm(homeDir, { recursive: true, force: true }));
  const discoveryService = createDiscoveryService({ homeDir });
  const running = await startServer({
    development: true,
    port: 0,
    discoveryService,
    skipDependencyOptimization: true,
  });
  context.after(() => running.close());

  const address = running.server.address();
  assert.equal(address.address, "127.0.0.1");
  const origin = `http://127.0.0.1:${address.port}`;
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Claude 本地轨迹查看器/);
  const sources = await fetch(`${origin}/api/sources`).then((response) => response.json());
  assert.equal(sources.sources.length, 4);
  assert.equal(sources.sources[0].sessionCount, 0);
});
