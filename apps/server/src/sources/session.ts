import { randomUUID } from "node:crypto";
import type {
  Artifact,
  ScienceRow,
  SessionDetail,
  SessionMetadata,
  SessionSummary,
  SourceId,
  SourceState,
} from "@viewer/contracts";
import type { ClaudeHistory } from "../protocol-impl-warp/types.ts";

export type SourceResult = { sessions: IndexedSession[]; status: Omit<SourceState, "label"> };
interface InternalDetails {
  history?: ClaudeHistory;
  userText?: string;
  indexIncomplete?: boolean;
  associationStatus?: SessionDetail["associationStatus"];
  dbPath?: string;
  projectId?: string | null;
  frameIds?: string[];
  frames?: ScienceRow[];
  artifacts?: Artifact[];
}
export interface IndexedSession extends Omit<SessionSummary, "streamCount">, InternalDetails {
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

export function makeSession({
  source,
  sources = [source],
  title,
  sessionId,
  metadata = {},
  streams = [],
  updatedAt = null,
  details = {},
}: SessionInput): IndexedSession {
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

export function publicSession(session: IndexedSession): SessionSummary {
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
