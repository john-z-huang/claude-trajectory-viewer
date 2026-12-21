import type { SQLOutputValue } from "node:sqlite";
import type {
  Artifact, DesktopMetadata, RecordPage, ScienceRecord, ScienceRow,
  SessionDetail, SessionList, SessionMetadata, SessionSummary, SourceId, SourceSnapshot, SourceState,
} from "../shared/viewer.ts";
import type { ClaudeHistory, HistorySummary } from "./protocol-impl-warp/types.ts";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createClaudeHistory } from "./protocol-impl-warp/index.ts";
import { createConfigHistory } from "./protocol-impl-warp/config-history.ts";

const PAGE_SIZE = 60;

const SOURCE_INFO: { id: SourceId; label: string }[] = [
  { id: "claude-code", label: "Claude Code" },
  { id: "claude-3p", label: "Claude Desktop Code（第三方登录模式）" },
  { id: "claude-local-agent-mode", label: "Claude Desktop Cowork" },
  { id: "claude-science", label: "Claude Science / CSP" },
];

const SQLITE_COLUMNS = {
  projects: ["id", "project_id", "name", "title", "cwd", "path", "created_at", "updated_at"],
  frames: [
    "id", "frame_id", "project_id", "parent_frame_id", "root_frame_id", "is_hidden",
    "name", "title", "kind", "type", "status", "created_at", "updated_at",
  ],
  frame_messages: ["frame_id", "idx", "msg_json", "msg_uuid"],
  artifacts: [
    "id", "artifact_id", "project_id", "frame_id", "name", "title", "path", "file_path",
    "relative_path", "mime_type", "media_type", "kind", "type", "created_at", "updated_at",
    "current_version_id",
  ],
  artifact_versions: [
    "id", "artifact_id", "version_id", "version", "name", "title", "path", "file_path",
    "relative_path", "mime_type", "media_type", "created_at", "updated_at",
  ],
};

type Table = keyof typeof SQLITE_COLUMNS;
type SourceResult = { sessions: IndexedSession[]; status: Omit<SourceState, "label"> };
interface InternalDetails {
  history?: ClaudeHistory;
  associationStatus?: SessionDetail["associationStatus"];
  dbPath?: string;
  projectId?: string | null;
  frameIds?: string[];
  frames?: ScienceRow[];
  artifacts?: Artifact[];
}
interface IndexedSession extends Omit<SessionSummary, "streamCount">, InternalDetails {
  streams: SessionDetail["streams"];
}
interface SessionInput {
  source: SourceId;
  sources?: SourceId[];
  title: string;
  sessionId: string;
  metadata?: SessionMetadata;
  streams?: SessionDetail["streams"];
  updatedAt?: string | number | null;
  details?: InternalDetails;
}
interface DiscoveryOptions {
  homeDir?: string;
  roots?: Partial<ReturnType<typeof sourcePaths>>;
  history?: ClaudeHistory;
  pageSize?: number;
}
export type DiscoveryService = ReturnType<typeof createDiscoveryService>;

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

function sourcePaths(homeDir: string) {
  const claude3p = path.join(homeDir, "Library", "Application Support", "Claude-3p");
  return {
    claude3pSessions: path.join(claude3p, "claude-code-sessions"),
    localAgentMode: path.join(claude3p, "local-agent-mode-sessions"),
    cspOrgs: path.join(homeDir, ".csp", "sandbox", "home", ".claude-science", "orgs"),
  };
}

function shortError(error: unknown) {
  if (errorCode(error) === "EACCES" || errorCode(error) === "EPERM") {
    return "没有权限读取该来源目录或文件。";
  }
  if (errorCode(error) === "ENOENT") {
    return "来源目录或文件不存在。";
  }
  if (errorCode(error) === "ERR_SQLITE_ERROR" || errorCode(error) === "SQLITE_ERROR") {
    return "CSP 数据库无法读取，或数据库结构与已知版本不兼容。";
  }
  if (error instanceof Error && /^(CSP |SQLite 查询表)/.test(error.message)) return error.message;
  return "读取来源时发生未预期错误。";
}

function isWithinRoot(root: string, candidate: string) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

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
      if ((typeof candidate === "string" || typeof candidate === "number") && String(candidate).length <= 2048) {
        if (target === "createdAt" || target === "updatedAt") result[target] = candidate;
        else result[target] = String(candidate);
        break;
      }
    }
  }
  return result;
}

function makeSession({ source, sources = [source], title, sessionId, metadata = {}, streams = [], updatedAt = null, details = {} }: SessionInput): IndexedSession {
  return {
    id: randomUUID(),
    source,
    sources: [...new Set(sources)],
    title: title || "未命名会话",
    sessionId,
    updatedAt: updatedAt || metadata.updatedAt || metadata.createdAt || null,
    metadata,
    streams,
    ...details,
  };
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
    details: { history },
  });
}

async function sdkSessions(history: ClaudeHistory, source: SourceId) {
  const summaries = await history.list();
  return summaries.map((summary) => sdkSession(summary, history, source));
}

async function scanClaudeCode(history: ClaudeHistory): Promise<SourceResult> {
  const id = "claude-code";
  try {
    const sessions = await sdkSessions(history, id);
    return {
      sessions,
      status: { id, status: "available", sessionCount: sessions.length, warnings: [] },
    };
  } catch {
    return {
      sessions: [],
      status: { id, status: "error", message: "Claude Agent SDK 无法列出会话。", sessionCount: 0, warnings: [] },
    };
  }
}

async function scanDesktop(root: string, id: "claude-3p" | "claude-local-agent-mode", code?: { sessions: IndexedSession[]; history: ClaudeHistory }): Promise<SourceResult> {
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
        sessions.push(...await sdkSessions(createConfigHistory(dir), id));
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
      sessions.push(makeSession({
        source: id,
        title: metadata.title || metadata.sessionId || metadata.cliSessionId || key,
        sessionId: metadata.sessionId || metadata.cliSessionId || key,
        metadata,
        details: { associationStatus: ambiguous ? "ambiguous" : "transcript-not-found" },
      }));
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

function quoteIdentifier(value: string) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function tableColumns(db: DatabaseSync, table: Table) {
  if (!Object.hasOwn(SQLITE_COLUMNS, table)) {
    throw new Error("SQLite 查询表不在允许列表中。");
  }
  return db.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all().map((row) => String(row.name));
}

function allowedColumns(db: DatabaseSync, table: Table, requiredColumns: string[] = []) {
  const available = tableColumns(db, table);
  if (!available.length) throw new Error(`CSP 数据库缺少 ${table} 表。`);
  const selected = SQLITE_COLUMNS[table].filter((column) => available.includes(column));
  const missing = requiredColumns.filter((column) => !selected.includes(column));
  if (missing.length) throw new Error(`CSP ${table} 表缺少必需字段：${missing.join(", ")}。`);
  return selected;
}

function readAllowedRows(db: DatabaseSync, table: Table, requiredColumns: string[] = []): ScienceRow[] {
  const selected = allowedColumns(db, table, requiredColumns);
  const rows = db.prepare(`SELECT ${selected.map(quoteIdentifier).join(", ")} FROM ${quoteIdentifier(table)}`).all();
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, scalar(value)])));
}

function firstValue(row: ScienceRow | null, keys: string[]) {
  for (const key of keys) {
    if (row?.[key] !== null && row?.[key] !== undefined && row?.[key] !== "") return row[key];
  }
  return null;
}

function scalar(value: SQLOutputValue) {
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Uint8Array) return "[二进制值已省略]";
  return value;
}

function parseStoredJson(value: SQLOutputValue): unknown {
  const text = scalar(value);
  if (typeof text !== "string") return text ?? null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function omitAttachmentBodies(value: unknown, insideAttachment = false): unknown {
  if (Array.isArray(value)) return value.map((item) => omitAttachmentBodies(item, insideAttachment));
  if (!value || typeof value !== "object" || value instanceof Uint8Array) return value;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const attachmentField = /^(attachment|attachments|artifact|artifacts|fileArtifact|file_artifact)$/i.test(key);
    if ((insideAttachment || attachmentField) && /^(content|data|body|bytes|blob|base64)$/i.test(key)) {
      result[key] = "[附件正文已省略]";
    } else {
      result[key] = omitAttachmentBodies(child, insideAttachment || attachmentField);
    }
  }
  return result;
}

function artifactMetadata(row: ScienceRow, versions: ScienceRow[]): Artifact {
  const id = firstValue(row, ["artifact_id", "id"]);
  const versionRows = versions.filter((version) => String(firstValue(version, ["artifact_id"])) === String(id));
  return { ...row, versions: versionRows };
}

function cspSessionGroups(dbPath: string, projects: ScienceRow[], frames: ScienceRow[], artifacts: ScienceRow[], versions: ScienceRow[]) {
  const projectById = new Map<string, ScienceRow>();
  for (const project of projects) {
    const id = firstValue(project, ["project_id", "id"]);
    if (id !== null) projectById.set(String(id), project);
  }

  const groups = new Map<string, { projectId: string | null; rootFrameId: string; frames: ScienceRow[] }>();
  for (const frame of frames) {
    const frameId = firstValue(frame, ["frame_id", "id"]);
    if (frameId === null) continue;
    const rootFrameId = firstValue(frame, ["root_frame_id"]) ?? frameId;
    const projectId = firstValue(frame, ["project_id"]);
    const groupKey = `${projectId ?? "unknown"}\u0000${rootFrameId}`;
    if (!groups.has(groupKey)) {
      groups.set(groupKey, { projectId: projectId === null ? null : String(projectId), rootFrameId: String(rootFrameId), frames: [] });
    }
    groups.get(groupKey)!.frames.push(frame);
  }

  const sessions: IndexedSession[] = [];
  for (const group of groups.values()) {
    const project = group.projectId ? projectById.get(group.projectId) || null : null;
    const frameIds = group.frames.map((frame) => String(firstValue(frame, ["frame_id", "id"])));
    const root = group.frames.find((frame) => String(firstValue(frame, ["frame_id", "id"])) === group.rootFrameId)
      || group.frames.find((frame) => !firstValue(frame, ["parent_frame_id"]))
      || group.frames[0];
    const relatedArtifacts = artifacts.filter((artifact) => {
      const frameId = firstValue(artifact, ["frame_id"]);
      const projectId = firstValue(artifact, ["project_id"]);
      return (frameId !== null && frameIds.includes(String(frameId)))
        || (projectId !== null && group.projectId && String(projectId) === group.projectId);
    }).map((artifact) => artifactMetadata(artifact, versions));
    const title = firstValue(root, ["title", "name"])
      || firstValue(project, ["title", "name"])
      || `Claude Science frame ${group.rootFrameId}`;
    const metadata = {
      project: project ? {
        id: firstValue(project, ["project_id", "id"]),
        name: firstValue(project, ["title", "name"]),
        cwd: firstValue(project, ["cwd", "path"]),
      } : null,
      rootFrameId: group.rootFrameId,
      frameCount: group.frames.length,
      artifactCount: relatedArtifacts.length,
    };
    const safeFrames = group.frames.map((frame) => ({ ...frame }));
    sessions.push(makeSession({
      source: "claude-science",
      title: String(title),
      sessionId: `${group.projectId || "unknown"}:${group.rootFrameId}`,
      metadata,
      streams: [{ kind: "sqlite-messages", label: "Claude Science 消息/工具记录" }],
      details: {
        dbPath,
        projectId: group.projectId,
        frameIds,
        frames: safeFrames,
        artifacts: relatedArtifacts,
      },
    }));
  }
  return sessions;
}

function loadCspDatabase(dbPath: string) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const projects = readAllowedRows(db, "projects", []);
    const frames = readAllowedRows(db, "frames", ["root_frame_id"]);
    const frameColumns = tableColumns(db, "frames");
    if (!frameColumns.includes("frame_id") && !frameColumns.includes("id")) {
      throw new Error("CSP frames 表缺少 frame_id/id 字段。");
    }
    allowedColumns(db, "frame_messages", ["frame_id", "idx", "msg_json"]);
    const artifacts = readAllowedRows(db, "artifacts", []);
    const versions = readAllowedRows(db, "artifact_versions", []);
    return cspSessionGroups(dbPath, projects, frames, artifacts, versions);
  } finally {
    db.close();
  }
}

async function scanCsp(orgsRoot: string): Promise<SourceResult> {
  let orgEntries;
  try {
    orgEntries = await fs.readdir(orgsRoot, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return {
        sessions: [],
        status: { id: "claude-science", status: "unavailable", message: "未找到 Claude Science CSP 数据目录。", sessionCount: 0, warnings: [] },
      };
    }
    return {
      sessions: [],
      status: { id: "claude-science", status: "error", message: shortError(error), sessionCount: 0, warnings: [] },
    };
  }

  const sessions: IndexedSession[] = [];
  const warnings: string[] = [];
  let databaseCount = 0;
  for (const entry of orgEntries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const dbPath = path.join(orgsRoot, entry.name, "operon-cli.db");
    if (!isWithinRoot(orgsRoot, dbPath)) continue;
    try {
      const stat = await fs.lstat(dbPath);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      databaseCount += 1;
      sessions.push(...loadCspDatabase(dbPath));
    } catch (error) {
      warnings.push(`${entry.name}: ${shortError(error)}`);
    }
  }
  return {
    sessions,
    status: {
      id: "claude-science",
      status: warnings.length ? (sessions.length ? "warning" : "error") : databaseCount ? "available" : "unavailable",
      message: warnings[0] || (databaseCount ? null : "未找到 operon-cli.db。"),
      sessionCount: sessions.length,
      warnings,
    },
  };
}

function publicSession(session: IndexedSession): SessionSummary {
  return {
    id: session.id,
    source: session.source,
    sources: session.sources,
    title: session.title,
    sessionId: session.sessionId,
    updatedAt: session.updatedAt,
    metadata: session.metadata,
    streamCount: session.streams.length,
  };
}

function readCspMessagePage(session: IndexedSession, offset: number, limit: number) {
  if (!session.dbPath || !session.frameIds?.length) return { items: [], hasMore: false };
  const db = new DatabaseSync(session.dbPath, { readOnly: true });
  try {
    const available = tableColumns(db, "frame_messages");
    const required = ["frame_id", "idx", "msg_json"];
    if (required.some((column) => !available.includes(column))) throw new Error("CSP frame_messages schema 已变化。");
    const columns = required.concat(available.includes("msg_uuid") ? ["msg_uuid"] : []);
    const placeholders = session.frameIds.map(() => "?").join(", ");
    const statement = db.prepare(`SELECT ${columns.map(quoteIdentifier).join(", ")} FROM "frame_messages" WHERE "frame_id" IN (${placeholders}) ORDER BY "frame_id", "idx" LIMIT ? OFFSET ?`);
    const rows = statement.all(...session.frameIds, limit + 1, offset);
    const hasMore = rows.length > limit;
    const items: ScienceRecord[] = rows.slice(0, limit).map((row) => ({
      category: "csp-message",
      streamKind: "sqlite-messages",
      frameId: String(row.frame_id),
      lineNumber: Number(row.idx),
      uuid: row.msg_uuid ? String(row.msg_uuid) : null,
      message: omitAttachmentBodies(parseStoredJson(row.msg_json)),
    }));
    return { items, hasMore };
  } finally {
    db.close();
  }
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
