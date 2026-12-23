import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  RecordPage,
  SessionDetail,
  SessionList,
  SourceId,
  SourceSnapshot,
  SourceState,
} from "@viewer/contracts";
import type { ClaudeHistory } from "./protocol-impl-warp/types.ts";
import { createClaudeHistory, toolCatalog } from "./protocol-impl-warp/index.ts";
import { createConfigHistory } from "./protocol-impl-warp/config-history.ts";
import { createBackupHistory } from "./protocol-impl-warp/backup-history.ts";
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
  configDirs?: string[];
  backupDir?: string;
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
  if (
    !value ||
    typeof value !== "object" ||
    !("id" in value) ||
    value.id !== id ||
    ("agentId" in value ? value.agentId : undefined) !== agentId ||
    !("offset" in value) ||
    typeof value.offset !== "number" ||
    !Number.isSafeInteger(value.offset) ||
    value.offset < 0 ||
    value.offset > 100_000_000
  ) {
    throw new InvalidCursor();
  }
  return value.offset;
}

export function createDiscoveryService({
  homeDir,
  configDirs,
  backupDir,
  roots = {},
  history,
  pageSize = PAGE_SIZE,
}: DiscoveryOptions = {}) {
  const home = homeDir ?? os.homedir();
  const paths = { ...sourcePaths(home), ...roots };
  const primary = path.join(home, ".claude");
  const configured = !homeDir && process.env.CLAUDE_CONFIG_DIR;
  // 补充默认配置，不通配扫描同级目录。各配置保留自己的 SDK 查询进程。
  const dirs = new Set(
    [primary, ...(configDirs ?? (configured ? [configured] : []))].map((d) => path.resolve(d)),
  );
  dirs.delete(path.resolve(home, ".claude_qwen"));
  const histories = history
    ? [history]
    : [...dirs].map((dir) =>
        !homeDir && !configured && dir === primary ? createClaudeHistory() : createConfigHistory(dir),
      );
  const backupRoot =
    backupDir ?? (!homeDir && !history ? fileURLToPath(new URL("../../../", import.meta.url)) : undefined);
  const backups = backupRoot ? createBackupHistory(backupRoot) : undefined;
  let sessionsById = new Map<string, IndexedSession>();
  let sourceStatuses: SourceState[] = SOURCE_INFO.map(({ id, label }) => ({
    id,
    label,
    status: "scanning",
    message: null,
    sessionCount: 0,
    warnings: [],
  }));
  let lastScannedAt: string | null = null;
  let refreshing: Promise<SourceSnapshot> | null = null;

  async function refresh(): Promise<SourceSnapshot> {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const [claudeResult, cspResult] = await Promise.all([
        scanClaudeCode(histories, backups),
        scanCsp(paths.cspOrgs),
      ]);
      const [claude3pResult, localResult] = await Promise.all([
        scanDesktop(paths.claude3pSessions, "claude-3p", {
          sessions: claudeResult.sessions,
          history: histories[0],
        }),
        scanDesktop(paths.localAgentMode, "claude-local-agent-mode"),
      ]);

      const discovered = [
        ...claudeResult.sessions,
        ...claude3pResult.sessions,
        ...localResult.sessions,
        ...cspResult.sessions,
      ];
      sessionsById = new Map(discovered.map((session) => [session.id, session]));
      const statusMap = new Map(
        [claudeResult.status, claude3pResult.status, localResult.status, cspResult.status].map((item) => [
          item.id,
          item,
        ]),
      );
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
      tools: toolCatalog,
    };
  }

  function listSessions({
    source,
    offset = 0,
    limit = 100,
  }: { source?: string; offset?: number; limit?: number } = {}): SessionList {
    const items = [...sessionsById.values()]
      .filter(
        (session) => !source || session.source === source || session.sources.some((id) => id === source),
      )
      .sort((left, right) => String(right.updatedAt || "").localeCompare(String(left.updatedAt || "")));
    const page = items.slice(offset, offset + limit);
    return { items: page.map(publicSession), total: items.length, offset, limit };
  }

  // 逐词返回命中的不透明 ID，浏览器可与本地标题、分支等字段组合匹配。
  function searchUserMessages(terms: string[]) {
    const sessions = [...sessionsById.values()];
    return terms.map((term) => {
      const needle = term.toLowerCase();
      return sessions.filter((session) => session.userText?.includes(needle)).map((session) => session.id);
    });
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

  async function getRecordsPage(
    id: string,
    cursor?: string | null,
    agentId?: string,
  ): Promise<RecordPage | null> {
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
    return {
      items: page.items,
      nextCursor,
      done: !page.hasMore,
      pageSize,
      ...("contextStatus" in page && { contextStatus: page.contextStatus }),
    };
  }

  async function getAgents(id: string) {
    const session = sessionsById.get(id);
    if (!session) return null;
    return session.history ? session.history.agents(session.sessionId) : [];
  }

  async function getWorkflows(id: string, agentId?: string) {
    const session = sessionsById.get(id);
    if (!session) return null;
    if (!session.history) return agentId ? null : [];
    return session.history.workflows(session.sessionId, agentId);
  }

  return {
    refresh,
    getSnapshot,
    listSessions,
    searchUserMessages,
    getSession,
    getAgents,
    getWorkflows,
    getRecordsPage,
  };
}
