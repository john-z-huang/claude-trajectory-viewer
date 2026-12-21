import type { SDKSessionInfo, SessionMessage } from "./protocol/index.ts";

export type SourceId = "claude-code" | "claude-3p" | "claude-local-agent-mode" | "claude-science";

export interface SourceState {
  id: SourceId;
  label: string;
  status: "scanning" | "available" | "warning" | "unavailable" | "error";
  message?: string | null;
  sessionCount: number;
  warnings: string[];
}

export interface SourceSnapshot {
  sources: SourceState[];
  scannedAt: string | null;
}

export interface DesktopMetadata {
  sessionId?: string;
  cliSessionId?: string;
  title?: string;
  cwd?: string;
  createdAt?: string | number;
  updatedAt?: string | number;
}

export type ScienceRow = Record<string, string | number | null>;
export type Artifact = { versions: ScienceRow[]; [key: string]: ScienceRow[string] | ScienceRow[] };

export interface SessionMetadata extends DesktopMetadata, Pick<SDKSessionInfo, "fileSize" | "gitBranch" | "tag" | "archived"> {
  claude3p?: DesktopMetadata;
  project?: { id: ScienceRow[string]; name: ScienceRow[string]; cwd: ScienceRow[string] } | null;
  rootFrameId?: string;
  frameCount?: number;
  artifactCount?: number;
}

export interface SessionSummary {
  id: string;
  source: SourceId;
  sources: SourceId[];
  title: string;
  sessionId: string;
  updatedAt: string | number | null;
  metadata: SessionMetadata;
  streamCount: number;
}

export interface SessionList {
  items: SessionSummary[];
  total: number;
  offset: number;
  limit: number;
}

export interface SessionDetail extends SessionSummary {
  sdkInfo?: SDKSessionInfo;
  subagents: string[];
  warning?: string;
  associationStatus: "ambiguous" | "transcript-not-found" | null;
  frames: ScienceRow[];
  artifacts: Artifact[];
  streams: { kind: "sdk" | "sqlite-messages"; label: string }[];
}

export interface SdkRecord {
  category: "sdk-message";
  message: SessionMessage;
}

export interface ScienceRecord {
  category: "csp-message";
  streamKind: "sqlite-messages";
  frameId: string;
  lineNumber: number;
  uuid: string | null;
  message: unknown;
}

export type SessionRecord = SdkRecord | ScienceRecord;

export interface RecordPage {
  items: SessionRecord[];
  nextCursor: string | null;
  done: boolean;
  pageSize: number;
}
