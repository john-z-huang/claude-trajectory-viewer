import type { AgentSummary, SessionSummary } from "@viewer/contracts";
import { viewerApi } from "./api.ts";

export async function sessionIndex(signal: AbortSignal) {
  const items: SessionSummary[] = [];
  // 搜索和项目分组需要整个目录，只抓取分页摘要，正文由选中的会话按需加载。
  while (true) {
    const page = await viewerApi.sessions("all", items.length, signal);
    items.push(...page.items);
    if (!page.items.length || items.length >= page.total) return items;
  }
}

export function workspace(row: SessionSummary) {
  const meta = row.metadata;
  return String(meta.cwd || meta.claude3p?.cwd || meta.project?.cwd || meta.project?.name || "");
}

export function projectName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path || "未分组";
}

export function sessionsByProject(items: SessionSummary[]) {
  const groups = new Map<string, SessionSummary[]>();
  for (const item of items) {
    const key = workspace(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups].map(([path, sessions]) => ({ path, name: projectName(path), sessions }));
}

export function searchTerms(query: string) {
  return [...new Set(query.toLowerCase().trim().split(/\s+/).filter(Boolean))];
}

export function searchSessions(items: SessionSummary[], query: string, userHits: string[][] = []) {
  const terms = searchTerms(query);
  if (!terms.length) return items;
  const hits = userHits.map((ids) => new Set(ids));
  return items.filter((row) => {
    const text = [
      row.title,
      workspace(row),
      row.sessionId,
      row.metadata.gitBranch,
      row.metadata.tag,
      row.metadata.cliSessionId,
      row.metadata.firstPrompt,
      row.metadata.hasDynamicWork ? "Dynamic Work Workflow" : "",
      row.metadata.backup ? "历史备份" : "",
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term, i) => text.includes(term) || hits[i]?.has(row.id));
  });
}

export function agentTree(agents: AgentSummary[]) {
  const children = new Map<string | undefined, AgentSummary[]>();
  for (const item of agents) {
    const list = children.get(item.parentId) ?? [];
    list.push(item);
    children.set(item.parentId, list);
  }
  const rows: { agent: AgentSummary; depth: number }[] = [];
  const seen = new Set<string>();
  function visit(agent: AgentSummary, depth: number) {
    if (seen.has(agent.id)) return;
    seen.add(agent.id);
    rows.push({ agent, depth });
    for (const child of children.get(agent.id) ?? []) visit(child, depth + 1);
  }
  for (const root of children.get(undefined) ?? []) visit(root, 0);
  // 缺少父节点或出现循环时，已知子代理仍可独立查看。
  for (const agent of agents) visit(agent, 0);
  return rows;
}
