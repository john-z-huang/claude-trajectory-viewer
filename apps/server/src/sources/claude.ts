import { promises as fs } from "node:fs";
import path from "node:path";
import { errorCode, isWithinRoot, shortError } from "./files.ts";
import { makeSession, type IndexedSession, type SourceResult } from "./session.ts";
import type { DesktopMetadata, SourceId } from "@viewer/contracts";
import type { ClaudeHistory, HistorySummary } from "../protocol-impl-warp/types.ts";
import { createConfigHistory } from "../protocol-impl-warp/config-history.ts";

async function listDesktopMetadata(root: string) {
  const files: string[] = [];
  const configDirs: string[] = [];
  const warnings: string[] = [];
  let rootExists = true;

  async function visit(directory: string, isRoot = false) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (isRoot && errorCode(error) === "ENOENT") {
        rootExists = false;
        return;
      }
      warnings.push(shortError(error));
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      if (!isWithinRoot(root, fullPath) || entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory() && entry.name === ".claude") {
        configDirs.push(fullPath);
      } else if (entry.isDirectory()) {
        await visit(fullPath);
      } else if (entry.isFile() && path.extname(entry.name).toLowerCase() === ".json") {
        files.push(fullPath);
      }
    }
  }

  await visit(root, true);
  return { files: files.sort(), configDirs, warnings, rootExists };
}

function metadataFields(value: unknown): DesktopMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const result: DesktopMetadata = {};
  const fields: [keyof DesktopMetadata, string[]][] = [
    ["sessionId", ["sessionId", "session_id"]],
    ["cliSessionId", ["cliSessionId", "cli_session_id"]],
    ["title", ["title", "name", "displayName"]],
    ["cwd", ["cwd", "workingDirectory"]],
    ["createdAt", ["createdAt", "created_at", "startedAt", "started_at"]],
    ["updatedAt", ["updatedAt", "updated_at", "endedAt", "ended_at"]],
  ];
  for (const [target, names] of fields) {
    for (const name of names) {
      const candidate: unknown = Reflect.get(value, name);
      if (
        (typeof candidate === "string" || typeof candidate === "number") &&
        String(candidate).length <= 2048
      ) {
        if (target === "createdAt" || target === "updatedAt") result[target] = candidate;
        else result[target] = String(candidate);
        break;
      }
    }
  }
  return result;
}

async function readJsonMetadata(filePath: string): Promise<{ value: DesktopMetadata; error: string | null }> {
  try {
    const text = await fs.readFile(filePath, "utf8");
    return { value: metadataFields(JSON.parse(text)), error: null };
  } catch (error) {
    return { value: {}, error: shortError(error) };
  }
}

function sdkSession(summary: HistorySummary, history: ClaudeHistory, source: SourceId) {
  return makeSession({
    ...summary,
    source,
    streams: [{ kind: "sdk", label: "Claude Agent SDK" }],
    details: { history, userText: summary.userText, indexIncomplete: summary.indexIncomplete },
  });
}

async function sdkSessions(history: ClaudeHistory, source: SourceId) {
  const summaries = await history.list();
  return summaries.map((summary) => sdkSession(summary, history, source));
}

export async function scanClaudeCode(
  histories: ClaudeHistory[],
  backups?: ClaudeHistory,
): Promise<SourceResult> {
  const id = "claude-code";
  const sessions: IndexedSession[] = [];
  const warnings: string[] = [];
  const liveIds = new Set<string>();
  let available = false;
  for (const history of backups ? [...histories, backups] : histories) {
    try {
      const group = await sdkSessions(history, id);
      for (const session of group) {
        const key = session.sessionId.toLowerCase();
        if (history === backups) {
          if (liveIds.has(key)) continue;
          session.metadata.backup = true;
        } else liveIds.add(key);
        sessions.push(session);
      }
      if (history !== backups || group.length) available = true;
    } catch {
      warnings.push(
        history === backups ? "无法通过 SDK 查询会话备份。" : "Claude Agent SDK 无法列出一个配置目录的会话。",
      );
    }
  }
  if (sessions.some((session) => session.indexIncomplete))
    warnings.push("部分会话正文索引失败，仍可搜索摘要。");
  return {
    sessions,
    status: {
      id,
      status: !available ? "error" : warnings.length ? "warning" : "available",
      message: warnings[0] || null,
      sessionCount: sessions.length,
      warnings,
    },
  };
}

export async function scanDesktop(
  root: string,
  id: "claude-3p" | "claude-local-agent-mode",
  code?: { sessions: IndexedSession[]; history: ClaudeHistory },
): Promise<SourceResult> {
  const { files, configDirs, warnings, rootExists } = await listDesktopMetadata(root);
  if (!rootExists) {
    return {
      sessions: [],
      status: { id, status: "unavailable", message: "未找到本机会话目录。", sessionCount: 0, warnings },
    };
  }

  const sessions: IndexedSession[] = [];
  if (!code) {
    // Cowork 的每个嵌套目录是独立的 SDK 配置，串行查询避免同时启动大量进程。
    for (const dir of configDirs) {
      try {
        sessions.push(...(await sdkSessions(createConfigHistory(dir), id)));
      } catch {
        warnings.push("无法通过 Claude Agent SDK 查询一个 Cowork 目录。");
      }
    }
  }

  const index = new Map<string, IndexedSession | null>();
  for (const session of code?.sessions ?? sessions) {
    const key = session.sessionId.toLowerCase();
    index.set(key, index.has(key) ? null : session);
  }
  for (const file of files) {
    const { value: metadata, error } = await readJsonMetadata(file);
    if (error) {
      warnings.push(error);
      continue;
    }
    const cliKey = String(metadata.cliSessionId || "").toLowerCase();
    const key = index.has(cliKey) ? cliKey : String(metadata.sessionId || cliKey).toLowerCase();
    if (!key) continue;
    let match = index.get(key);
    // null 表示列表中存在歧义，不能用单条查询替用户选择其中一条。
    if (match === undefined && cliKey && code) {
      try {
        const summary = await code.history.findByCliSessionId(cliKey);
        if (summary) {
          match = sdkSession(summary, code.history, id);
          sessions.push(match);
          index.set(cliKey, match);
        }
      } catch {
        warnings.push("无法通过 Claude Agent SDK 按 ID 查询桌面端会话，已保留元数据。");
      }
    }
    if (match) {
      if (!match.sources.includes(id)) match.sources.push(id);
      match.metadata.claude3p = metadata;
      if (metadata.title) match.title = String(metadata.title);
    } else {
      const ambiguous = match === null;
      if (ambiguous) warnings.push("多个 SDK 会话具有相同 ID，未关联桌面端元数据。");
      sessions.push(
        makeSession({
          source: id,
          title: metadata.title || metadata.sessionId || metadata.cliSessionId || key,
          sessionId: metadata.sessionId || metadata.cliSessionId || key,
          metadata,
          details: { associationStatus: ambiguous ? "ambiguous" : "transcript-not-found" },
        }),
      );
    }
  }

  const linked = code?.sessions.filter((session) => session.sources.includes(id)).length ?? 0;
  return {
    sessions,
    status: {
      id,
      status: warnings.length ? "warning" : "available",
      message: warnings[0] || null,
      sessionCount: linked + sessions.length,
      warnings,
    },
  };
}
