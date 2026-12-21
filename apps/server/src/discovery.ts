import os from "node:os";
import path from "node:path";
import type { RecordPage, SessionDetail, SessionList, SourceId, SourceSnapshot, SourceState } from "@viewer/contracts";
import type { ClaudeHistory } from "./protocol-impl-warp/types.ts";
import { createClaudeHistory } from "./protocol-impl-warp/index.ts";
import { createConfigHistory } from "./protocol-impl-warp/config-history.ts";
import { publicSession, type IndexedSession } from "./sources/session.ts";
import { scanClaudeCode, scanDesktop } from "./sources/claude.ts";
import { scanCsp, readCspMessagePage } from "./sources/science.ts";

const PAGE_SIZE = 60;

const SOURCE_INFO: { id: SourceId; label: string }[] = [
  { id: "claude-code", label: "Claude Code" },
  { id: "claude-3p", label: "Claude Desktop Code（第三方登录模式）" },
  { id: "claude-local-agent-mode", label: "Claude Desktop Cowork" },
  { id: "claude-science", label: "Claude Science / CSP" },
];

interface DiscoveryOptions {
  homeDir?: string;
  roots?: Partial<ReturnType<typeof sourcePaths>>;
  history?: ClaudeHistory;
  pageSize?: number;
}
export type DiscoveryService = ReturnType<typeof createDiscoveryService>;

function sourcePaths(homeDir: string) {
  const claude3p = path.join(homeDir, "Library", "Application Support", "Claude-3p");
  return {
    claude3pSessions: path.join(claude3p, "claude-code-sessions"),
    localAgentMode: path.join(claude3p, "local-agent-mode-sessions"),
    cspOrgs: path.join(homeDir, ".csp", "sandbox", "home", ".claude-science", "orgs"),
  };
}

export class InvalidCursor extends Error {}

function cursorOffset(cursor: string | null | undefined, id: string, agentId?: string) {
  if (!cursor) return 0;
  if (cursor.length > 1024 || !/^[\w-]+$/.test(cursor)) throw new InvalidCursor();
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new InvalidCursor();
  }
  if (!value || typeof value !== "object" || !("id" in value) || value.id !== id
    || ("agentId" in value ? value.agentId : undefined) !== agentId
    || !("offset" in value) || typeof value.offset !== "number"
    || !Number.isSafeInteger(value.offset) || value.offset < 0 || value.offset > 100_000_000) {
    throw new InvalidCursor();
  }
  return value.offset;
}

export function createDiscoveryService({ homeDir, roots = {}, history, pageSize = PAGE_SIZE }: DiscoveryOptions = {}) {
  const paths = { ...sourcePaths(homeDir ?? os.homedir()), ...roots };
  const claude = history ?? (homeDir ? createConfigHistory(path.join(homeDir, ".claude")) : createClaudeHistory());
  let sessionsById = new Map<string, IndexedSession>();
  let sourceStatuses: SourceState[] = SOURCE_INFO.map(({ id, label }) => ({ id, label, status: "scanning", message: null, sessionCount: 0, warnings: [] }));
  let lastScannedAt: string | null = null;
  let refreshing: Promise<SourceSnapshot> | null = null;

  async function refresh(): Promise<SourceSnapshot> {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const [claudeResult, cspResult] = await Promise.all([
        scanClaudeCode(claude),
        scanCsp(paths.cspOrgs),
      ]);
      const [claude3pResult, localResult] = await Promise.all([
        scanDesktop(paths.claude3pSessions, "claude-3p", { sessions: claudeResult.sessions, history: claude }),
        scanDesktop(paths.localAgentMode, "claude-local-agent-mode"),
      ]);

      const discovered = [...claudeResult.sessions, ...claude3pResult.sessions, ...localResult.sessions, ...cspResult.sessions];
      sessionsById = new Map(discovered.map((session) => [session.id, session]));
      const statusMap = new Map([claudeResult.status, claude3pResult.status, localResult.status, cspResult.status].map((item) => [item.id, item]));
      sourceStatuses = SOURCE_INFO.map(({ id, label }) => ({ label, ...statusMap.get(id)! }));
      lastScannedAt = new Date().toISOString();
      return getSnapshot();
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  function getSnapshot(): SourceSnapshot {
    return {
      sources: sourceStatuses.map((source) => ({ ...source, warnings: [...(source.warnings || [])] })),
      scannedAt: lastScannedAt,
    };
  }

  function listSessions({ source, offset = 0, limit = 100 }: { source?: string; offset?: number; limit?: number } = {}): SessionList {
    const items = [...sessionsById.values()]
      .filter((session) => !source || session.source === source || session.sources.some((id) => id === source))
      .sort((left, right) => String(right.updatedAt || "").localeCompare(String(left.updatedAt || "")));
    const page = items.slice(offset, offset + limit);
    return { items: page.map(publicSession), total: items.length, offset, limit };
  }

  async function getSession(id: string): Promise<SessionDetail | null> {
    const session = sessionsById.get(id);
    if (!session) return null;
    const info = await session.history?.detail(session.sessionId);
    if (session.history && !info) return null;
    return {
      ...publicSession(session),
      title: session.metadata.claude3p?.title || info?.title || session.title,
      metadata: { ...session.metadata, ...info?.metadata },
      updatedAt: info?.updatedAt ?? session.updatedAt,
      sdkInfo: info?.sdkInfo,
      subagents: info?.subagents ?? [],
      warning: info?.warning,
      associationStatus: session.associationStatus || null,
      frames: session.frames || [],
      artifacts: session.artifacts || [],
      streams: session.streams,
    };
  }

  async function getRecordsPage(id: string, cursor?: string | null, agentId?: string): Promise<RecordPage | null> {
    const session = sessionsById.get(id);
    if (!session || (agentId !== undefined && !session.history)) return null;
    const offset = cursorOffset(cursor, id, agentId);
    let page;
    if (session.history) {
      page = await session.history.page(session.sessionId, { agentId, offset, limit: pageSize });
      if (!page) return null;
    } else if (session.frameIds) {
      page = readCspMessagePage(session, offset, pageSize);
    } else {
      page = { items: [], hasMore: false };
    }
    const nextCursor = page.hasMore
      ? Buffer.from(JSON.stringify({ id, agentId, offset: offset + page.items.length })).toString("base64url")
      : null;
    return { items: page.items, nextCursor, done: !page.hasMore, pageSize };
  }

  return { refresh, getSnapshot, listSessions, getSession, getRecordsPage };
}
