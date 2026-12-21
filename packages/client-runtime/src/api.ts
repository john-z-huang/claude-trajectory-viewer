import type {
  AgentSummary,
  DynamicWork,
  RecordPage,
  SessionDetail,
  SessionList,
  SourceId,
  SourceSnapshot,
} from "@viewer/contracts";
import { isObject } from "./values.ts";

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      isObject(body) && typeof body.error === "string" ? body.error : `请求失败 (${response.status})`,
    );
  }
  if (!isObject(body) && !Array.isArray(body)) throw new Error("本地服务未返回有效的数据。");
  return body as T;
}

export const viewerApi = {
  sources: () => request<SourceSnapshot>("/api/sources"),
  refresh: () => request<SourceSnapshot>("/api/refresh", { method: "POST" }),
  searchUserMessages(terms: string[], signal: AbortSignal) {
    const query = new URLSearchParams();
    for (const term of terms) query.append("term", term);
    return request<string[][]>(`/api/search?${query}`, { signal });
  },
  sessions(source: SourceId | "all", offset = 0, signal?: AbortSignal) {
    const query = new URLSearchParams({ offset: String(offset), limit: "100" });
    if (source !== "all") query.set("source", source);
    return request<SessionList>(`/api/sessions?${query}`, { signal });
  },
  session: (id: string, signal?: AbortSignal) =>
    request<SessionDetail>(`/api/sessions/${encodeURIComponent(id)}`, { signal }),
  agents: (id: string, signal: AbortSignal) =>
    request<AgentSummary[]>(`/api/sessions/${encodeURIComponent(id)}/agents`, { signal }),
  workflows(id: string, agent: string, signal: AbortSignal) {
    const suffix = agent ? "?agentId=" + encodeURIComponent(agent) : "";
    return request<DynamicWork[]>(`/api/sessions/${encodeURIComponent(id)}/workflows` + suffix, { signal });
  },
  records(id: string, agentId: string, cursor: string | null, signal: AbortSignal) {
    const query = new URLSearchParams();
    if (agentId) query.set("agentId", agentId);
    if (cursor) query.set("cursor", cursor);
    const url = `/api/sessions/${encodeURIComponent(id)}/records`;
    return request<RecordPage>(query.size ? `${url}?${query}` : url, { signal });
  },
};
