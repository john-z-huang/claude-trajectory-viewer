import { constants, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createConfigHistory } from "./config-history.ts";
import type { ClaudeHistory } from "./types.ts";

const backupName = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.jsonl$/i;

// SDK 的列表和摘要接口会跳过符号链接。只临时复制普通文件，保留备份时间，
// 文件内容、会话链和元数据的解析全部交给 SDK。
async function stageFile(from: string, to: string) {
  const stat = await fs.lstat(from);
  if (!stat.isFile() || stat.nlink !== 1) return;
  await fs.copyFile(from, to, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
  await fs.chmod(to, 0o600);
  await fs.utimes(to, stat.atime, stat.mtime);
}

export function createBackupHistory(root: string): ClaudeHistory {
  async function query<T>(id: string | undefined, read: (history: ClaudeHistory) => Promise<T>) {
    const files = (await fs.readdir(root, { withFileTypes: true })).filter(
      (file) => file.isFile() && backupName.test(file.name) && (!id || file.name === id + ".jsonl"),
    );
    if (id && !files.length) throw new Error("会话备份已移除，请刷新来源。");
    const config = await fs.mkdtemp(path.join(os.tmpdir(), "viewer-claude-backup-"));
    try {
      const project = path.join(config, "projects", "-backup");
      await fs.mkdir(project, { recursive: true });
      for (const file of files) {
        await stageFile(path.join(root, file.name), path.join(project, file.name));
      }
      if (id) {
        const agents = path.join(root, id, "subagents");
        const real = await fs.realpath(agents).catch(() => null);
        if (real && real === path.join(await fs.realpath(root), id, "subagents")) {
          const destination = path.join(project, id, "subagents");
          await fs.mkdir(destination, { recursive: true });
          for (const entry of await fs.readdir(agents, { withFileTypes: true })) {
            if (entry.isFile() && /^agent-[\w-]+\.jsonl$/.test(entry.name)) {
              await stageFile(path.join(agents, entry.name), path.join(destination, entry.name));
            }
          }
        }
      }
      return await read(createConfigHistory(config));
    } finally {
      await fs.rm(config, { recursive: true, force: true });
    }
  }

  return {
    list: () => query(undefined, (history) => history.list()),
    findByCliSessionId: (id) => query(id, (history) => history.findByCliSessionId(id)),
    detail: (id) => query(id, (history) => history.detail(id)),
    agents: (id) => query(id, (history) => history.agents(id)),
    workflows: (id, agent) => query(id, (history) => history.workflows(id, agent)),
    page: (id, options) => query(id, (history) => history.page(id, options)),
  };
}
