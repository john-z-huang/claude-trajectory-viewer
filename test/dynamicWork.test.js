import assert from "node:assert/strict";
import { link, mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDiscoveryService } from "../apps/server/src/discovery.ts";
import { startServer } from "../apps/server/src/index.ts";
import { createClaudeHistory } from "../apps/server/src/protocol-impl-warp/index.ts";
import { dynamicWork } from "../apps/server/src/protocol-impl-warp/workflows.ts";
import { writeHistory } from "../fixtures/sdk-history.js";

const call = (id, input) => ({ type: "tool_use", name: "Workflow", id, input });
const result = (id, content) => ({ type: "tool_result", tool_use_id: id, content });
const row = (...content) => ({ message: { content } });

test("Workflow SDK results match by call ID, keep the exact JS text and separate subsequent runs", async () => {
  const script = 'export const meta = {name:"demo"};\n// <script>literal</script>\n';
  const first = { workflowName: "demo", scriptPath: "/path with spaces/demo-wf_1.js", runId: "wf_1" };
  const runs = await dynamicWork(
    [
      row(call("a", { script }), call("b", { scriptPath: "/untrusted/other.js", script: "ignored" })),
      row(result("b", "ok"), result("a", [{ type: "text", text: JSON.stringify(first) }])),
      row(
        { type: "text", text: "Workflow scriptPath: /not/real.js" },
        { type: "tool_use", name: "Read", id: "other", input: { script } },
      ),
      row(call("c", { script })),
    ],
    [],
    true,
  );
  assert.equal(runs.length, 3);
  assert.equal(runs[0].directory, "/path with spaces");
  assert.equal(runs[0].name, "demo");
  assert.equal(runs[0].runId, "wf_1");
  assert.equal(runs[0].script, script);
  assert.equal(runs[1].directory, "/untrusted");
  assert.equal(runs[1].script, undefined);
  assert.ok(runs[1].warning);
  assert.equal(runs[2].script, script);
  assert.equal(runs[2].directory, undefined);
});

test("only listed subagents can provide nested SDK Workflow calls", async () => {
  let calls = 0;
  const history = createClaudeHistory({
    async listSubagents() {
      return ["worker"];
    },
    async getSubagentMessages(id, agent) {
      assert.equal(agent, "worker");
      calls++;
      return [row(call("a", { script: "return 42" }))];
    },
  });
  assert.equal(await history.workflows("sample", "other"), null);
  assert.equal(calls, 0);
  assert.equal((await history.workflows("sample", "worker"))[0].script, "return 42");
});

test("the real SDK worker resolves scripts beyond the first page and excludes links, other sessions and arbitrary paths", async (context) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), "viewer-dynamic-"));
  context.after(() => rm(homeDir, { recursive: true, force: true }));
  const original = 'export const meta = { name: "review" };\nreturn await agent("review");\n';
  const saved = original + "// updated\n";
  const { sessionId, agentId } = await writeHistory(homeDir, "Dynamic Work fixture", { original, saved });
  const other = await writeHistory(homeDir, "Other session");
  const parent = path.join(homeDir, ".claude", "projects", "-demo");
  const scripts = path.join(parent, sessionId, "workflows", "scripts");
  const external = path.join(homeDir, "outside.js");
  await writeFile(external, "do-not-leak");
  await symlink(external, path.join(scripts, "unsafe.js"));
  await writeFile(path.join(scripts, "second-wf_extra.js"), "return 123");
  const isolated = path.join(parent, other.sessionId, "workflows");
  await mkdir(isolated);
  await symlink(scripts, path.join(isolated, "scripts"), "dir");
  const detached = path.join(parent, randomUUID(), "workflows", "scripts");
  await mkdir(detached, { recursive: true });
  await writeFile(path.join(detached, "orphan.js"), "do-not-leak");
  const discoveryService = createDiscoveryService({ homeDir, pageSize: 1 });
  const app = await startServer({ port: 0, development: false, discoveryService });
  context.after(() => app.close());
  const base = "http://127.0.0.1:" + app.server.address().port + "/api/sessions";
  const list = await (await fetch(base)).json();
  assert.equal(list.total, 2);
  const selected = list.items.find((s) => s.sessionId === sessionId);
  assert.equal(selected.metadata.hasDynamicWork, true);
  const url = base + "/" + selected.id + "/workflows";
  const runs = await (await fetch(url + "?path=" + encodeURIComponent(external))).json();
  assert.equal(runs.length, 2);
  assert.equal(runs[0].toolUseId, "start");
  assert.equal(runs[0].runId, "wf_demo123");
  assert.equal(runs[0].directory, await realpath(scripts));
  assert.equal(runs[0].script, original);
  assert.equal(runs[0].savedScript, saved);
  assert.equal(runs[1].script, "return 123");
  assert.equal(runs[1].source, "file");
  assert.doesNotMatch(JSON.stringify(runs), /do-not-leak/);
  await link(external, path.join(scripts, "hardlink.js"));
  await writeFile(path.join(scripts, "oversize.js"), Buffer.alloc(2 * 1024 * 1024 + 1, "x"));
  const restricted = (await (await fetch(url)).json()).filter((run) =>
    ["hardlink", "oversize"].includes(run.name),
  );
  assert.equal(restricted.length, 2);
  for (const run of restricted) {
    assert.equal(run.script, undefined);
    assert.ok(run.warning);
  }
  assert.deepEqual(await (await fetch(url + "?agentId=" + agentId)).json(), []);
  assert.deepEqual(
    await discoveryService.getWorkflows(list.items.find((s) => s.sessionId === other.sessionId).id),
    [],
  );
  assert.equal((await fetch(url + "?agentId=unknown")).status, 404);
  assert.equal((await fetch(url + "?agentId=..%2Fbad")).status, 400);
  assert.equal((await fetch(base + "/" + sessionId + "/workflows")).status, 404);
  assert.equal((await fetch(url, { method: "POST" })).status, 405);
  await discoveryService.refresh();
  assert.equal((await fetch(url)).status, 404);
});
