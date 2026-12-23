import { useCallback, useEffect, useState } from "react";
import { PanelLeft, RefreshCw } from "lucide-react";
import type { SessionSummary, SourceId, SourceSnapshot } from "@viewer/contracts";
import { viewerApi } from "@viewer/client-runtime/api";
import { sessionIndex, workspace } from "@viewer/client-runtime/sessions";
import { Sidebar, Switcher } from "./components/Sidebar.tsx";
import { Thread } from "./components/Thread.tsx";
import { IconButton, Notice, useMedia } from "./components/ui.tsx";

type Route = { id: string; agent: string };
function readRoute(): Route {
  const [id = "", agent = ""] = location.hash.slice(1).split("/");
  try {
    return { id, agent: decodeURIComponent(agent) };
  } catch {
    return { id, agent: "" };
  }
}

export default function App() {
  const mobile = useMedia("(max-width: 800px)");
  const [compact, setCompact] = useState(() => localStorage.getItem("compact") === "yes");
  const [drawer, setDrawer] = useState(false);
  const [width, setWidth] = useState(() => Number(localStorage.getItem("width")) || 272);
  const [theme, setTheme] = useState(() => localStorage.getItem("theme") || "system");
  const [route, setRoute] = useState(readRoute);
  const [source, setSource] = useState<SourceId | "all">("all");
  const [snapshot, setSnapshot] = useState<SourceSnapshot>();
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [picker, setPicker] = useState(false);
  const [request, setRequest] = useState<{ previous?: SessionSummary; source: SourceId | "all" }>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const dark = useMedia("(prefers-color-scheme: dark)");
  const isDark = theme === "dark" || (theme === "system" && dark);
  const open = mobile ? drawer : !compact;
  const filtered = sessions.filter((s) => source === "all" || s.sources.includes(source));
  const selected = sessions.find((s) => s.id === route.id);

  const navigate = useCallback((id: string, agent = "", replace = false) => {
    const hash = "#" + id + (agent ? "/" + encodeURIComponent(agent) : "");
    if (replace) history.replaceState(null, "", hash);
    else if (hash !== location.hash) history.pushState(null, "", hash);
    setRoute({ id, agent });
    setDrawer(false);
    setPicker(false);
  }, []);

  useEffect(() => {
    const changed = () => {
      const current = readRoute();
      if (sessions.length && !sessions.some((row) => row.id === current.id)) {
        navigate(sessions[0].id, "", true);
      } else setRoute(current);
      setSource("all");
      setDrawer(false);
    };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, [navigate, sessions]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const info = await (request ? viewerApi.refresh() : viewerApi.sources());
      if (signal.aborted) return;
      const rows = await sessionIndex(signal);
      if (signal.aborted) return;
      setSnapshot(info);
      setSessions(rows);
      // 刷新会更换不透明 ID，按原来源、工作目录和会话标识恢复选择。
      const current = readRoute();
      if (rows.some((row) => row.id === current.id)) return;
      const source = request?.source;
      const candidates = rows.filter((row) => !source || source === "all" || row.sources.includes(source));
      const previous = request?.previous;
      const retained =
        previous &&
        candidates.find(
          (row) =>
            row.sessionId === previous.sessionId &&
            row.source === previous.source &&
            workspace(row) === workspace(previous),
        );
      navigate(retained?.id ?? candidates[0]?.id ?? "", retained ? current.agent : "", true);
    })()
      .catch((err) => {
        if (!signal.aborted) setError(err instanceof Error ? err.message : "读取索引失败");
      })
      .finally(() => {
        if (!signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [request, navigate]);

  function refresh() {
    setBusy(true);
    setError("");
    setRequest({ previous: selected, source });
  }
  function toggleSidebar() {
    if (mobile) setDrawer((v) => !v);
    else {
      localStorage.setItem("compact", compact ? "no" : "yes");
      setCompact(!compact);
    }
  }
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPicker((v) => !v);
      }
      if (e.key === "Escape") setDrawer(false);
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, []);

  const menu = (
    <IconButton label="切换会话侧栏" onClick={toggleSidebar}>
      <PanelLeft />
    </IconButton>
  );
  return (
    <main className="app" data-theme={isDark ? "dark" : "light"}>
      {open && mobile && (
        <button aria-label="关闭会话侧栏" className="veil" onClick={() => setDrawer(false)} />
      )}
      {open && (
        <Sidebar
          width={mobile ? undefined : width}
          resize={(value) => {
            const size = Math.min(420, Math.max(210, value));
            setWidth(size);
            localStorage.setItem("width", String(size));
          }}
          theme={theme}
          setTheme={(value) => {
            setTheme(value);
            localStorage.setItem("theme", value);
          }}
          sources={snapshot?.sources ?? []}
          scannedAt={snapshot?.scannedAt}
          sessions={filtered}
          selected={route.id}
          busy={busy}
          refresh={refresh}
          source={source}
          chooseSource={(value) => {
            setSource(value);
            const match = sessions.find((s) => value === "all" || s.sources.includes(value));
            if (!selected || (value !== "all" && !selected.sources.includes(value)))
              navigate(match?.id ?? "");
          }}
          navigate={navigate}
          search={() => setPicker(true)}
          toggle={toggleSidebar}
        />
      )}
      <section className="stage">
        {error && (
          <div className="error-strip">
            {error} <button onClick={refresh}>重新读取</button>
          </div>
        )}
        {selected && snapshot ? (
          <Thread
            key={selected.id}
            session={selected}
            snapshot={snapshot}
            agent={route.agent}
            switchAgent={(value, replace) => navigate(selected.id, value, replace)}
            menu={!open || mobile ? menu : null}
          />
        ) : (
          <>
            <header className="toolbar">{!open || mobile ? menu : null}本机会话</header>
            <Notice title={busy ? "正在读取本机会话…" : "没有找到会话"}>
              {!busy && (
                <button className="soft" onClick={refresh}>
                  <RefreshCw /> 刷新来源
                </button>
              )}
            </Notice>
          </>
        )}
      </section>
      {picker && (
        <Switcher
          sessions={sessions}
          close={() => setPicker(false)}
          choose={(id) => {
            setSource("all");
            navigate(id);
          }}
        />
      )}
    </main>
  );
}
