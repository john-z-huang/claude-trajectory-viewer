import { useCallback, useEffect, useState } from "react";
import type { AgentSummary, SessionRecord, SessionDetail } from "@viewer/contracts";
import { viewerApi } from "@viewer/client-runtime/api";
import { mergeStatus, type Progress } from "@viewer/client-runtime/loadings";

export function useSession(id: string, inspectAgents: boolean) {
  const [detail, setDetail] = useState<SessionDetail>();
  const [agents, setAgents] = useState<AgentSummary[]>();
  const [error, setError] = useState("");
  const [agentError, setAgentError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    viewerApi
      .session(id, c.signal)
      .then((data) => {
        if (!c.signal.aborted) setDetail(data);
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      });
    return () => c.abort();
  }, [id, attempt]);
  useEffect(() => {
    if (!inspectAgents || !detail?.subagents.length || agents) return;
    const c = new AbortController();
    viewerApi
      .agents(id, c.signal)
      .then((data) => {
        if (!c.signal.aborted) {
          setAgents(data);
          setAgentError("");
        }
      })
      .catch(() => {
        if (!c.signal.aborted) setAgentError("子代理摘要不可用，可直接打开轨迹。");
      });
    return () => c.abort();
  }, [id, inspectAgents, detail, agents]);
  return {
    detail,
    agents,
    agentError,
    error,
    retry: () => {
      setError("");
      setAttempt((v) => v + 1);
    },
  };
}

type Page = Pick<Progress, "next" | "loaded" | "contextStatus"> & { items: SessionRecord[] };
const initial: Page = { items: [], next: null, loaded: false };

// 调用组件以会话 ID 和子代理 ID 为键。切换时中止旧请求，不混合两个轨迹的游标。
export function usePages(id: string, agent: string) {
  const [page, setPage] = useState<Page>(initial);
  const [error, setError] = useState("");
  const [request, setRequest] = useState<{ cursor: string | null } | null>({ cursor: null });
  useEffect(() => {
    if (!request) return;
    const c = new AbortController();
    viewerApi
      .records(id, agent, request.cursor, c.signal)
      .then((data) => {
        if (c.signal.aborted) return;
        setPage((old) => ({
          items: old.items.concat(data.items),
          next: data.nextCursor,
          loaded: true,
          contextStatus: mergeStatus(old.contextStatus, data.contextStatus),
        }));
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setRequest(null);
      });
    return () => c.abort();
  }, [id, agent, request]);
  const more = useCallback(() => {
    if (!request && (!page.loaded || page.next)) {
      setError("");
      setRequest({ cursor: page.next });
    }
  }, [page.next, page.loaded, request]);
  return { ...page, error, loading: request !== null, more };
}
