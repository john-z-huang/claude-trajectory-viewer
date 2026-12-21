import type { SDKSessionInfo } from "@viewer/contracts/protocol";
import type { SdkRecord } from "@viewer/contracts";

export interface HistorySummary {
  sessionId: SDKSessionInfo["sessionId"];
  title: string;
  updatedAt: string;
  metadata: Pick<SDKSessionInfo, "cwd" | "gitBranch" | "tag" | "createdAt" | "archived" | "fileSize">;
}

interface HistoryDetail extends HistorySummary {
  sdkInfo: SDKSessionInfo;
  subagents: string[];
  warning?: string;
}

interface PageOptions {
  agentId?: string;
  offset: number;
  limit: number;
}

export interface ClaudeHistory {
  list(): Promise<HistorySummary[]>;
  findByCliSessionId(cliSessionId: string): Promise<HistorySummary | null>;
  detail(sessionId: string): Promise<HistoryDetail | null>;
  page(sessionId: string, options: PageOptions): Promise<{ items: SdkRecord[]; hasMore: boolean } | null>;
}

export type HistoryRequest = {
  [K in keyof ClaudeHistory]: { method: K; args: Parameters<ClaudeHistory[K]> };
}[keyof ClaudeHistory];
