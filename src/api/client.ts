import type { RecordPage, SessionDetail, SessionList, SourceId, SourceSnapshot } from "../../shared/viewer.ts";
import { isObject } from "../lib/values.ts";

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(isObject(body) && typeof body.error === "string"
      ? body.error
      : `请求失败 (${response.status})`);
  }
  if (!isObject(body)) throw new Error("本地服务未返回有效的 JSON 对象。");
  return body as T;
}

export const viewerApi = {
  sources: () => request<SourceSnapshot>("/api/sources"),
  refresh: () => request<SourceSnapshot>("/api/refresh", { method: "POST" }),
  sessions(source: SourceId | "all", offset = 0) {
    const query = new URLSearchParams({ offset: String(offset), limit: "100" });
    if (source !== "all") query.set("source", source);
    return request<SessionList>(`/api/sessions?${query}`);
  },
  session: (id: string) => request<SessionDetail>(`/api/sessions/${encodeURIComponent(id)}`),
  records(id: string, agentId: string, cursor: string | null, signal: AbortSignal) {
    const query = new URLSearchParams();
    if (agentId) query.set("agentId", agentId);
    if (cursor) query.set("cursor", cursor);
    const url = `/api/sessions/${encodeURIComponent(id)}/records`;
    return request<RecordPage>(query.size ? `${url}?${query}` : url, { signal });
  },
};
