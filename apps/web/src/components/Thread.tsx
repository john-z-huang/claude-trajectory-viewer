import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  GitBranch,
  GitFork,
  MessagesSquare,
  PanelRight,
  Search,
  X,
} from "lucide-react";
import type { AgentSummary, SessionDetail, SessionSummary, SourceSnapshot } from "@viewer/contracts";
import { projectName, workspace } from "@viewer/client-runtime/sessions";
import { buildTimeline, rowText } from "@viewer/client-runtime/timeline";
import { Inspector } from "./Inspector.tsx";
import { MessageRow } from "./MessageRow.tsx";
import { DynamicWorkPanel } from "./DynamicWorkPanel.tsx";
import { SessionLoadings } from "./SessionLoadings.tsx";
import { usePages, useSession } from "./useHistory.ts";
import { IconButton, Notice, useMedia } from "./ui.tsx";
import { formatCount } from "./format.ts";

type Props = {
  session: SessionSummary;
  snapshot: SourceSnapshot;
  agent: string;
  switchAgent: (id: string, replace?: boolean) => void;
  menu: ReactNode;
};

export function Thread(props: Props) {
  const { session, snapshot, agent, switchAgent, menu } = props;
  const wide = useMedia("(min-width: 1220px)");
  const [desktopPanel, setDesktopPanel] = useState(() => localStorage.getItem("inspector") !== "closed");
  const [drawer, setDrawer] = useState(false);
  const inspecting = wide ? desktopPanel : drawer;
  const [finding, setFinding] = useState(false);
  const { detail, agents, agentError, error, retry } = useSession(
    session.id,
    inspecting || !!session.metadata.hasDynamicWork,
  );
  const actual = detail?.subagents.includes(agent) ? agent : "";
  const title = detail?.title || session.title;
  const dir = workspace(session);
  function inspect(value: boolean) {
    if (wide) {
      setDesktopPanel(value);
      localStorage.setItem("inspector", value ? "open" : "closed");
    } else setDrawer(value);
  }
  useEffect(() => {
    if (detail && actual !== agent) switchAgent("", true);
  }, [detail, actual, agent, switchAgent]);
  useEffect(() => {
    const keyDown = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && detail?.streamCount) {
        e.preventDefault();
        setFinding(true);
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".find input")?.select());
      }
      if (e.key === "Escape") {
        if (finding) setFinding(false);
        else if (!wide) setDrawer(false);
      }
    };
    window.addEventListener("keydown", keyDown);
    return () => window.removeEventListener("keydown", keyDown);
  }, [detail, wide, finding]);
  const shared = {
    snapshot,
    agent: actual,
    agents,
    agentError,
    choose: (id: string) => {
      switchAgent(id);
      if (!wide) setDrawer(false);
    },
    close: () => inspect(false),
  };
  const header = (
    <header className="toolbar thread-head">
      {menu}
      {dir && (
        <>
          <span className="project-path" title={dir}>
            {projectName(dir)}
          </span>
          <span className="slash">/</span>
        </>
      )}
      <strong title={title}>{title}</strong>
      <span className="grow" />
      {session.metadata.gitBranch && (
        <span className="git" title={session.metadata.gitBranch}>
          <GitBranch />
          {session.metadata.gitBranch}
        </span>
      )}
      {detail?.streamCount ? (
        <IconButton label="查找轨迹 ⌘F" aria-pressed={finding} onClick={() => setFinding((v) => !v)}>
          <Search />
        </IconButton>
      ) : null}
      <IconButton label="会话详情" aria-pressed={inspecting} onClick={() => inspect(!inspecting)}>
        <PanelRight />
      </IconButton>
    </header>
  );
  const show = inspecting && !!detail;
  return (
    <div className="thread">
      {show && !wide && <button className="veil" aria-label="关闭详情面板" onClick={() => inspect(false)} />}
      {detail?.streamCount ? (
        <Reader
          key={actual}
          {...shared}
          detail={detail}
          header={header}
          inspect={show}
          finding={finding}
          closeFind={() => setFinding(false)}
        />
      ) : (
        <>
          <div className="reading">
            {header}
            {error ? (
              <Notice title={error}>
                <button className="soft" onClick={retry}>
                  重试
                </button>
              </Notice>
            ) : !detail ? (
              <Notice title="正在读取会话…" />
            ) : (
              <Notice title="仅元数据">
                {detail.source !== "claude-science" && (
                  <SessionLoadings
                    detail={detail}
                    items={[]}
                    page={{ loaded: true, loading: false, error: "", next: null, contextStatus: "unknown" }}
                  />
                )}
                <p>
                  {detail.associationStatus === "ambiguous"
                    ? "匹配到多个同名会话，未自动关联。"
                    : "Claude Agent SDK 未找到对应轨迹。"}
                </p>
                <button className="soft" onClick={() => inspect(true)}>
                  查看会话元数据
                </button>
              </Notice>
            )}
          </div>
          {show && <Inspector {...shared} detail={detail} count={0} />}
        </>
      )}
    </div>
  );
}

type ReaderProps = {
  header: ReactNode;
  inspect: boolean;
  finding: boolean;
  closeFind: () => void;
  snapshot: SourceSnapshot;
  agent: string;
  agents?: AgentSummary[];
  agentError: string;
  choose: (id: string) => void;
  close: () => void;
  detail: SessionDetail;
};

function Reader(props: ReaderProps) {
  const { header, detail, agent, choose, inspect, finding, closeFind, snapshot, agents } = props;
  const page = usePages(detail.id, agent);
  const { items, next, loading, error, more, loaded } = page;
  const timeline = useMemo(() => buildTimeline(items, snapshot.tools), [items, snapshot.tools]);
  const tasks = agents?.filter((a) => a.workflow) ?? [];
  const taskNames = new Map(tasks.map((a) => [a.id, a.prompt]));
  const scroller = useRef<HTMLDivElement>(null);
  const [far, setFar] = useState(false);
  const [query, setQuery] = useState("");
  const [pos, setPos] = useState(0);
  const term = finding ? query.trim().toLowerCase() : "";
  const hits = useMemo(
    () => (term ? timeline.rows.filter((r) => rowText(r).toLowerCase().includes(term)) : []),
    [timeline, term],
  );
  const hit = hits[pos % hits.length]?.id;
  function step(delta: number) {
    if (hits.length) setPos((p) => (p + hits.length + delta) % hits.length);
  }
  useEffect(() => {
    if (hit) document.getElementById("item-" + hit)?.scrollIntoView({ block: "center" });
  }, [hit]);
  const usage = timeline.usage;
  return (
    <>
      <div className="reading">
        {header}
        {finding && (
          <div className="find">
            <Search />
            <input
              autoFocus
              value={query}
              placeholder="查找已加载的消息和工具"
              aria-label="查找轨迹内容"
              onChange={(e) => {
                setQuery(e.target.value);
                setPos(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
              }}
            />
            <small>
              {hits.length ? (pos % hits.length) + 1 + " / " + hits.length : term ? "无匹配" : ""}
            </small>
            <IconButton label="上一个" disabled={!hit} onClick={() => step(-1)}>
              <ChevronUp />
            </IconButton>
            <IconButton label="下一个" disabled={!hit} onClick={() => step(1)}>
              <ChevronDown />
            </IconButton>
            <IconButton label="关闭查找" onClick={closeFind}>
              <X />
            </IconButton>
          </div>
        )}
        <div className="timeline" ref={scroller} onScroll={(e) => setFar(e.currentTarget.scrollTop > 420)}>
          <div className="lane">
            {detail.sdkInfo && <SessionLoadings detail={detail} items={items} page={page} />}
            {detail.sdkInfo && <DynamicWorkPanel id={detail.id} agent={agent} />}
            {!agent && tasks.length > 0 && (
              <details className="workflow-agents" open>
                <summary>
                  <GitFork />
                  工作流子代理 <small>{tasks.length}</small>
                </summary>
                {tasks.map((task) => (
                  <button key={task.id} title={task.prompt} onClick={() => choose(task.id)}>
                    <span>{task.prompt}</span>
                    <small>{task.id}</small>
                  </button>
                ))}
              </details>
            )}
            {detail.warning && <p className="hint">{detail.warning}</p>}
            {agent && (
              <button className="back" onClick={() => choose("")}>
                <GitFork /> 子代理 · {agent} · 返回主会话
              </button>
            )}
            {timeline.rows.map((row, i) => (
              <MessageRow
                key={row.id}
                row={row}
                previous={timeline.rows[i - 1]?.kind}
                matched={row.id === hit}
                agents={agents}
                choose={choose}
              />
            ))}
            {loaded && !items.length && <Notice title="此轨迹没有可显示的消息" />}
            {error && (
              <p className="error-strip" role="alert">
                {error}
              </p>
            )}
            <div className="pager">
              {loading ? (
                "正在载入消息…"
              ) : error || next ? (
                <button className="soft" onClick={more}>
                  {error ? "重试" : "加载更多记录"}
                  <ChevronDown />
                </button>
              ) : (
                items.length > 0 && <span>已到轨迹末尾</span>
              )}
            </div>
          </div>
        </div>
        <div className="jump">
          {far && (
            <IconButton
              label="返回顶部"
              onClick={() => scroller.current?.scrollTo({ top: 0, behavior: "smooth" })}
            >
              <ArrowUp />
            </IconButton>
          )}
          {items.length > 10 && (
            <IconButton
              label="跳至已加载末尾"
              onClick={() =>
                scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" })
              }
            >
              <ArrowDown />
            </IconButton>
          )}
        </div>
        <footer className="reader-foot">
          <label className="agent-select">
            {agent ? <GitFork /> : <MessagesSquare />}
            <select
              aria-label="查看轨迹"
              value={agent}
              onChange={(e) => choose(e.target.value)}
              disabled={!detail.subagents.length}
            >
              <option value="">主会话</option>
              {detail.subagents.map((id) => (
                <option key={id} value={id}>
                  {taskNames.get(id) || "子代理"} · {id}
                </option>
              ))}
            </select>
            {!!detail.subagents.length && <ChevronDown />}
          </label>
          <span className="foot-count">
            {items.length}
            {next ? "+" : ""} 条消息
          </span>
          <span className="grow" />
          {timeline.models.length > 0 && <span className="model-label">{timeline.models.at(-1)}</span>}
          {usage && (
            <span className="usage" title="已加载消息的输入与输出 Token，缓存另计">
              <ArrowUp />
              {formatCount(usage.input)} <ArrowDown />
              {formatCount(usage.output)}
            </span>
          )}
        </footer>
      </div>
      {inspect && <Inspector {...props} count={items.length} timeline={timeline} />}
    </>
  );
}
