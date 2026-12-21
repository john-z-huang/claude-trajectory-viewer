import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileJson,
  FileCode2,
  FolderClosed,
  FolderOpen,
  ListFilter,
  Monitor,
  Moon,
  PanelLeft,
  RefreshCw,
  Search,
  Sun,
  X,
} from "lucide-react";
import type { SessionSummary, SourceState, SourceId } from "@viewer/contracts";
import {
  sessionsByProject,
  projectName,
  searchSessions,
  searchTerms,
  workspace,
} from "@viewer/client-runtime/sessions";
import { viewerApi } from "@viewer/client-runtime/api";
import { formatDateTime } from "./format.ts";
import { IconButton, Mark, Modal, shortTime } from "./ui.tsx";

type Filter = SourceId | "all";
type Props = {
  sessions: SessionSummary[];
  sources: SourceState[];
  scannedAt?: string | null;
  busy: boolean;
  source: Filter;
  selected: string;
  width?: number;
  theme: string;
  chooseSource: (id: Filter) => void;
  navigate: (id: string) => void;
  refresh: () => void;
  search: () => void;
  resize: (width: number) => void;
  toggle: () => void;
  setTheme: (theme: string) => void;
};
const themes = [
  { key: "light", label: "浅色", icon: Sun },
  { key: "dark", label: "深色", icon: Moon },
  { key: "system", label: "跟随系统", icon: Monitor },
];

export function Sidebar(p: Props) {
  const [folded, setFolded] = useState(new Map<string, string>());
  const [expanded, setExpanded] = useState(new Set<string>());
  const [filtering, setFiltering] = useState(false);
  const activeSource = p.sources.find((s) => s.id === p.source);
  const groups = useMemo(() => sessionsByProject(p.sessions), [p.sessions]);
  const activePath = groups.find((g) => g.sessions.some((s) => s.id === p.selected))?.path;
  useEffect(() => {
    document.querySelector(".thread-link.active")?.scrollIntoView({ block: "nearest" });
  }, [p.selected, folded]);
  const theme = themes.find((t) => t.key === p.theme) ?? themes[2];
  const ready = p.sources.filter((s) => s.status === "available" || s.status === "warning").length;
  function filter(id: Filter) {
    p.chooseSource(id);
    setFiltering(false);
  }
  return (
    <aside className="sidebar" style={{ width: p.width }} aria-label="会话侧栏">
      <div className="brand">
        <Mark />
        <strong>Claude 轨迹</strong>
        <IconButton label="收起侧栏" onClick={p.toggle}>
          <PanelLeft />
        </IconButton>
      </div>
      <div className="side-actions">
        <button className="search-action" onClick={p.search}>
          <Search />
          搜索会话 <kbd>⌘ K</kbd>
        </button>
      </div>
      <div className="group-label">
        <span>{activeSource?.label || "项目"}</span>
        <IconButton label="筛选会话来源" aria-pressed={p.source !== "all"} onClick={() => setFiltering(true)}>
          <ListFilter />
        </IconButton>
        <IconButton label="刷新来源" disabled={p.busy} onClick={p.refresh}>
          <RefreshCw className={p.busy ? "spin" : ""} />
        </IconButton>
      </div>
      <nav className="session-list" aria-label="按项目分组的会话">
        {groups.map(({ path, name, sessions }) => {
          const foldedGroup = folded.has(path) && (activePath !== path || folded.get(path) === p.selected);
          const showAll = expanded.has(path) || sessions.slice(6).some((s) => s.id === p.selected);
          return (
            <div key={path} className="project">
              <button
                title={path || name}
                className="folder"
                aria-expanded={!foldedGroup}
                onClick={() =>
                  setFolded((old) => {
                    const next = new Map(old);
                    if (foldedGroup) next.delete(path);
                    else next.set(path, p.selected);
                    return next;
                  })
                }
              >
                {foldedGroup ? <FolderClosed /> : <FolderOpen />}
                <span>{name}</span>
                <small>{sessions.length}</small>
                {foldedGroup ? <ChevronRight /> : <ChevronDown />}
              </button>
              {!foldedGroup && (
                <>
                  {sessions.slice(0, showAll ? undefined : 6).map((row) => (
                    <button
                      key={row.id}
                      aria-current={p.selected === row.id}
                      className={"thread-link" + (p.selected === row.id ? " active" : "")}
                      title={row.metadata.hasDynamicWork ? "Dynamic Work · " + row.title : row.title}
                      onClick={() => p.navigate(row.id)}
                    >
                      {row.streamCount === 0 && <FileJson aria-label="仅元数据" />}
                      {row.metadata.hasDynamicWork && <FileCode2 aria-label="Dynamic Work" />}
                      <span>{row.title}</span>
                      {row.metadata.backup && <small>备份</small>}
                      <time>{row.streamCount ? shortTime(row.updatedAt) : "仅元数据"}</time>
                    </button>
                  ))}
                  {sessions.length > 6 && !sessions.slice(6).some((s) => s.id === p.selected) && (
                    <button
                      className="more"
                      onClick={() =>
                        setExpanded((old) => {
                          const next = new Set(old);
                          if (showAll) next.delete(path);
                          else next.add(path);
                          return next;
                        })
                      }
                    >
                      {showAll ? "收起" : "显示其余 " + (sessions.length - 6) + " 个会话"}
                    </button>
                  )}
                </>
              )}
            </div>
          );
        })}
        {!groups.length && <p className="side-empty">{p.busy ? "读取中…" : "此来源暂无会话"}</p>}
      </nav>
      <footer className="side-footer">
        <button onClick={() => setFiltering(true)} title="查看来源状态">
          <i className={ready ? "live" : "idle"} />
          本地只读 <span>· {p.sessions.length} 个会话</span>
        </button>
        <IconButton
          label={"外观：" + theme.label + "，点击切换"}
          onClick={() => p.setTheme(themes[(themes.indexOf(theme) + 1) % 3].key)}
        >
          <theme.icon />
        </IconButton>
      </footer>
      {p.width && (
        <div
          className="resize"
          role="separator"
          tabIndex={0}
          aria-label="调整侧栏宽度"
          aria-orientation="vertical"
          aria-valuenow={p.width}
          aria-valuemin={210}
          aria-valuemax={420}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) p.resize(e.clientX);
          }}
          onDoubleClick={() => p.resize(272)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight")
              p.resize((p.width ?? 272) + (e.key === "ArrowRight" ? 12 : -12));
          }}
        />
      )}
      {filtering && (
        <Modal title="会话来源" close={() => setFiltering(false)}>
          <header className="modal-head">
            会话来源
            <IconButton label="关闭" onClick={() => setFiltering(false)}>
              <X />
            </IconButton>
          </header>
          <div className="source-menu">
            <button onClick={() => filter("all")}>全部来源{p.source === "all" && <Check />}</button>
            {p.sources.map((s) => (
              <button key={s.id} onClick={() => filter(s.id)}>
                <i className={s.status === "available" ? "live" : s.status === "warning" ? "warn" : "idle"} />
                <span>
                  {s.label}
                  <small>
                    {s.warnings.join(" · ") || s.message || (s.status === "available" ? "可用" : "不可用")}
                  </small>
                </span>
                <small>{s.sessionCount}</small>
                {s.id === p.source && <Check />}
              </button>
            ))}
          </div>
          <footer className="dialog-foot">上次刷新 {formatDateTime(p.scannedAt)}</footer>
        </Modal>
      )}
    </aside>
  );
}

export function Switcher({
  sessions,
  choose,
  close,
}: {
  sessions: SessionSummary[];
  choose: (id: string) => void;
  close: () => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [result, setResult] = useState<{ query: string; hits?: string[][] }>();
  const terms = useMemo(() => searchTerms(query), [query]);
  const active = result?.query === query ? result : undefined;
  useEffect(() => {
    if (!terms.length) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      viewerApi
        .searchUserMessages(terms, controller.signal)
        .then((hits) => {
          if (!controller.signal.aborted) setResult({ query, hits });
        })
        .catch(() => {
          if (!controller.signal.aborted) setResult({ query });
        });
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, terms, sessions]);
  const items = useMemo(() => searchSessions(sessions, query, active?.hits), [sessions, query, active]);
  const searching = terms.length > 0 && !active;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index]);
  return (
    <Modal title="搜索会话" close={close}>
      <div className="search-input">
        <Search />
        <input
          autoFocus
          placeholder="搜索标题、用户消息、目录、分支或会话 ID"
          aria-label="搜索全部会话"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (!items.length) return;
            if (e.key === "Enter" && items[index]) choose(items[index].id);
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setIndex((index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
            }
          }}
        />
        <kbd>Esc</kbd>
      </div>
      <div className="results" ref={list}>
        {items.map((s, i) => (
          <button key={s.id} className={i === index ? "current" : ""} onClick={() => choose(s.id)}>
            <span>
              {s.title}
              <small>
                {projectName(workspace(s))} {s.metadata.gitBranch && " · " + s.metadata.gitBranch}
                {s.metadata.hasDynamicWork && " · Dynamic Work"}
                {s.metadata.backup && " · 历史备份"}
              </small>
            </span>
            <time>{shortTime(s.updatedAt)}</time>
          </button>
        ))}
        {!items.length && <p>{searching ? "正在搜索用户消息…" : "没有匹配的会话"}</p>}
      </div>
      <footer className="dialog-foot">
        ↑ ↓ 选择 ↵ 打开{" "}
        <span role="status">
          {searching
            ? "搜索中…"
            : active && !active.hits
              ? "正文搜索失败，仅显示摘要匹配"
              : items.length + " 个会话"}
        </span>
      </footer>
    </Modal>
  );
}
