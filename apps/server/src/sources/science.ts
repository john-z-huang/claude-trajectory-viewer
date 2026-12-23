import { promises as fs } from "node:fs";
import path from "node:path";
import { errorCode, isWithinRoot, shortError } from "./files.ts";
import { makeSession, type IndexedSession, type SourceResult } from "./session.ts";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import type { Artifact, ScienceRecord, ScienceRow } from "@viewer/contracts";

const SQLITE_COLUMNS = {
  projects: ["id", "project_id", "name", "title", "cwd", "path", "created_at", "updated_at"],
  frames: [
    "id",
    "frame_id",
    "project_id",
    "parent_frame_id",
    "root_frame_id",
    "is_hidden",
    "name",
    "title",
    "kind",
    "type",
    "status",
    "created_at",
    "updated_at",
  ],
  frame_messages: ["frame_id", "idx", "msg_json", "msg_uuid"],
  artifacts: [
    "id",
    "artifact_id",
    "project_id",
    "frame_id",
    "name",
    "title",
    "path",
    "file_path",
    "relative_path",
    "mime_type",
    "media_type",
    "kind",
    "type",
    "created_at",
    "updated_at",
    "current_version_id",
  ],
  artifact_versions: [
    "id",
    "artifact_id",
    "version_id",
    "version",
    "name",
    "title",
    "path",
    "file_path",
    "relative_path",
    "mime_type",
    "media_type",
    "created_at",
    "updated_at",
  ],
};

type Table = keyof typeof SQLITE_COLUMNS;

function quoteIdentifier(value: string) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function tableColumns(db: DatabaseSync, table: Table) {
  if (!Object.hasOwn(SQLITE_COLUMNS, table)) {
    throw new Error("SQLite 查询表不在允许列表中。");
  }
  return db
    .prepare(`PRAGMA table_info(${quoteIdentifier(table)})`)
    .all()
    .map((row) => String(row.name));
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
  const rows = db
    .prepare(`SELECT ${selected.map(quoteIdentifier).join(", ")} FROM ${quoteIdentifier(table)}`)
    .all();
  return rows.map((row) =>
    Object.fromEntries(Object.entries(row).map(([key, value]) => [key, scalar(value)])),
  );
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
    const attachmentField = /^(attachment|attachments|artifact|artifacts|fileArtifact|file_artifact)$/i.test(
      key,
    );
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
  const versionRows = versions.filter(
    (version) => String(firstValue(version, ["artifact_id"])) === String(id),
  );
  return { ...row, versions: versionRows };
}

function cspSessionGroups(
  dbPath: string,
  projects: ScienceRow[],
  frames: ScienceRow[],
  artifacts: ScienceRow[],
  versions: ScienceRow[],
) {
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
      groups.set(groupKey, {
        projectId: projectId === null ? null : String(projectId),
        rootFrameId: String(rootFrameId),
        frames: [],
      });
    }
    groups.get(groupKey)!.frames.push(frame);
  }

  const sessions: IndexedSession[] = [];
  for (const group of groups.values()) {
    const project = group.projectId ? projectById.get(group.projectId) || null : null;
    const frameIds = group.frames.map((frame) => String(firstValue(frame, ["frame_id", "id"])));
    const root =
      group.frames.find((frame) => String(firstValue(frame, ["frame_id", "id"])) === group.rootFrameId) ||
      group.frames.find((frame) => !firstValue(frame, ["parent_frame_id"])) ||
      group.frames[0];
    const relatedArtifacts = artifacts
      .filter((artifact) => {
        const frameId = firstValue(artifact, ["frame_id"]);
        const projectId = firstValue(artifact, ["project_id"]);
        return (
          (frameId !== null && frameIds.includes(String(frameId))) ||
          (projectId !== null && group.projectId && String(projectId) === group.projectId)
        );
      })
      .map((artifact) => artifactMetadata(artifact, versions));
    const title =
      firstValue(root, ["title", "name"]) ||
      firstValue(project, ["title", "name"]) ||
      `Claude Science frame ${group.rootFrameId}`;
    const metadata = {
      project: project
        ? {
            id: firstValue(project, ["project_id", "id"]),
            name: firstValue(project, ["title", "name"]),
            cwd: firstValue(project, ["cwd", "path"]),
          }
        : null,
      rootFrameId: group.rootFrameId,
      frameCount: group.frames.length,
      artifactCount: relatedArtifacts.length,
    };
    const safeFrames = group.frames.map((frame) => ({ ...frame }));
    sessions.push(
      makeSession({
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
      }),
    );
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

export async function scanCsp(orgsRoot: string): Promise<SourceResult> {
  let orgEntries;
  try {
    orgEntries = await fs.readdir(orgsRoot, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return {
        sessions: [],
        status: {
          id: "claude-science",
          status: "unavailable",
          message: "未找到 Claude Science CSP 数据目录。",
          sessionCount: 0,
          warnings: [],
        },
      };
    }
    return {
      sessions: [],
      status: {
        id: "claude-science",
        status: "error",
        message: shortError(error),
        sessionCount: 0,
        warnings: [],
      },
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
      status: warnings.length
        ? sessions.length
          ? "warning"
          : "error"
        : databaseCount
          ? "available"
          : "unavailable",
      message: warnings[0] || (databaseCount ? null : "未找到 operon-cli.db。"),
      sessionCount: sessions.length,
      warnings,
    },
  };
}

export function readCspMessagePage(session: IndexedSession, offset: number, limit: number) {
  if (!session.dbPath || !session.frameIds?.length) return { items: [], hasMore: false };
  const db = new DatabaseSync(session.dbPath, { readOnly: true });
  try {
    const available = tableColumns(db, "frame_messages");
    const required = ["frame_id", "idx", "msg_json"];
    if (required.some((column) => !available.includes(column)))
      throw new Error("CSP frame_messages schema 已变化。");
    const columns = required.concat(available.includes("msg_uuid") ? ["msg_uuid"] : []);
    const placeholders = session.frameIds.map(() => "?").join(", ");
    const statement = db.prepare(
      `SELECT ${columns.map(quoteIdentifier).join(", ")} FROM "frame_messages" WHERE "frame_id" IN (${placeholders}) ORDER BY "frame_id", "idx" LIMIT ? OFFSET ?`,
    );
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
