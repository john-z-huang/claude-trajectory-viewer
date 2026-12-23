import { constants, promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";

const sessionPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const maxScriptBytes = 2 * 1024 * 1024;

export type ScriptFile = { path: string; directory: string; name: string; runId?: string };

async function entries(directory: string) {
  return fs.readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "EACCES") return [];
    throw error;
  });
}

// 仅从普通文件名取得待 SDK 确认的 UUID，不打开轨迹。脚本只枚举固定的会话目录。
export async function projectFiles(sessionId?: string, agentId?: string) {
  const scripts = new Map<string, ScriptFile[]>();
  const candidates = new Set<string>();
  const transcripts: string[] = [];
  const result = { candidates, scripts, transcripts };
  if (sessionId !== undefined && !sessionPattern.test(sessionId)) return result;
  const config = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  const root = await fs.realpath(config).catch(() => null);
  if (!root) return result;
  const projects = path.join(root, "projects");
  if ((await fs.realpath(projects).catch(() => null)) !== projects) return result;
  const ambiguous = new Set<string>();
  for (const project of await entries(projects)) {
    if (!project.isDirectory()) continue;
    const parent = path.join(projects, project.name);
    const ids: string[] = [];
    if (sessionId) {
      ids.push(sessionId);
      const file = agentId
        ? path.join(parent, sessionId, "subagents", "agent-" + agentId + ".jsonl")
        : path.join(parent, sessionId + ".jsonl");
      if ((await fs.realpath(file).catch(() => null)) === file) transcripts.push(file);
    } else {
      for (const entry of await entries(parent)) {
        if (entry.isDirectory() && sessionPattern.test(entry.name)) ids.push(entry.name);
        if (entry.isFile() && entry.name.endsWith(".jsonl")) {
          const id = entry.name.slice(0, -6);
          if (sessionPattern.test(id)) candidates.add(id);
        }
      }
    }
    for (const id of ids) {
      const directory = path.join(parent, id, "workflows", "scripts");
      if ((await fs.realpath(directory).catch(() => null)) !== directory) continue;
      const files = (await entries(directory))
        .filter((e) => e.isFile() && e.name.endsWith(".js"))
        .map((e) => {
          const stem = e.name.slice(0, -3);
          const runId = stem.match(/(?:^|-)(wf_[\w-]+)$/)?.[1];
          const name = runId ? stem.slice(0, -runId.length).replace(/-$/, "") : stem;
          return { path: path.join(directory, e.name), directory, name: name || stem, runId };
        })
        .sort((a, b) => a.path.localeCompare(b.path));
      if (files.length) {
        if (scripts.has(id)) ambiguous.add(id);
        scripts.set(id, files);
        candidates.add(id);
      }
    }
  }
  // 重复 ID 下无法确定工作目录时仍可展示 SDK 提供的脚本。
  for (const id of ambiguous) scripts.delete(id);
  return result;
}

export async function readGeneratedScript(file: ScriptFile) {
  try {
    if ((await fs.realpath(file.path)) !== file.path) return;
    const handle = await fs.open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxScriptBytes) return;
      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    // 文件可能在建立索引后已被移走，不中断会话查询。
    return;
  }
}
