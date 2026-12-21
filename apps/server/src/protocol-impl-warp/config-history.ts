import type { ClaudeHistory } from "./types.ts";
import { fork } from "node:child_process";

// SDK 按进程读取 CLAUDE_CONFIG_DIR。附加配置、备份与 Cowork 均通过独立进程查询。
export function createConfigHistory(configDir: string): ClaudeHistory {
  function run<K extends keyof ClaudeHistory>(method: K, ...args: Parameters<ClaudeHistory[K]>) {
    return new Promise<Awaited<ReturnType<ClaudeHistory[K]>>>((resolve, reject) => {
      const child = fork(new URL("./history-worker.ts", import.meta.url), [], {
        env: { ...process.env, CLAUDE_CONFIG_DIR: configDir },
        execArgv: ["--experimental-strip-types"],
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        timeout: 30000,
      });
      const failed = () => reject(new Error("无法通过 Claude Agent SDK 查询本地历史。"));
      child.once("error", failed);
      child.once("exit", failed);
      child.once("message", resolve);
      child.send({ method, args });
    });
  }

  return {
    list: () => run("list"),
    findByCliSessionId: (cliSessionId) => run("findByCliSessionId", cliSessionId),
    detail: (sessionId) => run("detail", sessionId),
    agents: (sessionId) => run("agents", sessionId),
    workflows: (sessionId, agentId) => run("workflows", sessionId, agentId),
    page: (sessionId, options) => run("page", sessionId, options),
  };
}
