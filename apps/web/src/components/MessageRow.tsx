import { useState } from "react";
import {
  BookOpen,
  Bot,
  Braces,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FilePenLine,
  Search,
  Terminal,
  Wrench,
} from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AgentSummary, SessionRecord } from "@viewer/contracts";
import type { Activity, TimelineRow } from "@viewer/client-runtime/timeline";
import { JsonDialog } from "./Inspector.tsx";
import { CopyButton, IconButton, Mark } from "./ui.tsx";

export function Prose({ text }: { text: string }) {
  return (
    <div className="prose" dir="auto">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          img: ({ alt }) => <span>[图片 · {alt || "已省略"}]</span>,
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="table-wrap">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}

function clock(time: string) {
  if (!time) return "";
  const date = new Date(/^\d{13}$/.test(time) ? Number(time) : time);
  return Number.isFinite(date.getTime())
    ? date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
    : "";
}

function Code({ text, kind = "" }: { text: string; kind?: string }) {
  const [full, show] = useState(false);
  return (
    <div className={"snippet " + kind}>
      <CopyButton text={text} />
      <pre>{full ? text : text.slice(0, 4000)}</pre>
      {!full && text.length > 4000 && (
        <button onClick={() => show(true)}>展开剩余 {text.length - 4000} 个字符</button>
      )}
    </div>
  );
}
function ToolIcon({ name }: { name: string }) {
  switch (name) {
    case "Read":
      return <BookOpen />;
    case "Edit":
    case "Write":
      return <FilePenLine />;
    case "Bash":
      return <Terminal />;
    case "Glob":
    case "Grep":
      return <Search />;
    case "Agent":
      return <Bot />;
    default:
      return <Wrench />;
  }
}
type Actions = { agents?: AgentSummary[]; choose: (id: string) => void };
function Entry({
  entry,
  inspect,
  matched,
  agents,
  choose,
}: Actions & { entry: Activity; inspect: (r: SessionRecord) => void; matched: boolean }) {
  const [open, setOpen] = useState(false);
  const { type, name, original, input, summary, result, callId } = entry;
  const thinking = type === "thinking";

  const agent = callId && agents?.find((a) => a.toolUseId === callId);
  const active = open || matched;
  const diff = typeof input.old_string === "string" && typeof input.new_string === "string";
  return (
    <div className={"activity" + (result?.failed ? " failed" : "")}>
      <button className="activity-head" aria-expanded={active} onClick={() => setOpen(!open)}>
        {thinking ? <Brain /> : <ToolIcon name={name} />}
        <strong>{name}</strong>
        <span title={summary.slice(0, 400)}>{thinking && active ? "" : summary}</span>
        {result?.failed ? (
          <CircleAlert aria-label="失败" className="bad" />
        ) : (
          result && <Check className="ok" aria-label="已有结果" />
        )}
        {active ? <ChevronDown /> : <ChevronRight />}
      </button>
      {active && (
        <div className="activity-body">
          {thinking ? (
            <Prose text={summary} />
          ) : (
            <>
              {original && (
                <div className="hint">
                  {entry.builtin ? "内置工具" : "工具"} · {original}
                  {original !== name && " → " + name}
                </div>
              )}
              {diff && (
                <>
                  <Code kind="removed" text={String(input.old_string)} />
                  <Code kind="added" text={String(input.new_string)} />
                </>
              )}
              {Object.keys(input).length > 0 && !diff && (
                <Code
                  text={
                    name === "Bash" && typeof input.command === "string"
                      ? input.command
                      : JSON.stringify(input, null, 2)
                  }
                />
              )}
              {result ? (
                <>
                  <div className="hint">{result.failed ? "执行失败" : "工具结果"}</div>
                  <Code text={result.output || "无文本输出"} />
                </>
              ) : (
                <p className="hint">已加载的消息中暂无对应结果</p>
              )}
              {agent && (
                <button className="soft" onClick={() => choose(agent.id)}>
                  <Bot />
                  打开子代理 · {agent.id}
                </button>
              )}
            </>
          )}
          <div className="raw-actions">
            <button onClick={() => inspect(entry.raw)}>
              <Braces />
              {thinking || !original ? "原始消息" : "调用 JSON"}
            </button>
            {result && result.raw !== entry.raw && (
              <button onClick={() => inspect(result.raw)}>
                <Braces />
                结果 JSON
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function MessageRow({
  row,
  previous,
  matched,
  ...actions
}: Actions & {
  row: TimelineRow;
  previous?: TimelineRow["kind"];
  matched: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [raw, setRaw] = useState<SessionRecord>();
  const user = row.kind === "user";
  const long = user && (row.text.length > 720 || row.text.split("\n").length > 12);
  const showAuthor = row.kind === "assistant" && previous !== "assistant";
  const grouped = row.kind === "work" && row.entries.length > 3;
  const time = clock(row.time);
  return (
    <article id={"item-" + row.id} className={"row " + row.kind + (matched ? " hit" : "")}>
      {row.kind === "work" ? (
        <>
          {grouped && (
            <button
              className="group-toggle"
              aria-expanded={expanded || matched}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded || matched ? <ChevronDown /> : <ChevronRight />}
              {row.entries.length} 项活动
              <span>
                {Array.from(new Set(row.entries.map((e) => e.name)))
                  .slice(0, 4)
                  .join(" · ")}
              </span>
              {row.entries.some((e) => e.result?.failed) && <CircleAlert className="bad" />}
            </button>
          )}
          {(!grouped || expanded || matched) &&
            row.entries.map((entry, i) => (
              <Entry key={i} entry={entry} matched={matched} inspect={setRaw} {...actions} />
            ))}
        </>
      ) : row.kind === "system" ? (
        <button className="system-divider" onClick={() => setRaw(row.raw)}>
          <span>{row.text}</span>
          <Braces />
        </button>
      ) : (
        <>
          {showAuthor && (
            <div className="author">
              <Mark />
              <strong>Claude</strong>
              {time && <time title={row.time}>{time}</time>}
            </div>
          )}
          <div className={"bubble" + (long && !expanded && !matched ? " folded" : "")}>
            <Prose text={row.text} />
          </div>
          {long && !matched && (
            <button className="fold" onClick={() => setExpanded(!expanded)}>
              {expanded ? "收起消息" : "展开完整消息"}
            </button>
          )}
          <div className="row-actions">
            {user && time && <time title={row.time}>{time}</time>}
            <CopyButton text={row.text} />
            <IconButton label="查看消息 JSON" onClick={() => setRaw(row.raw)}>
              <Braces />
            </IconButton>
          </div>
        </>
      )}
      {raw && (
        <JsonDialog
          value={raw.category === "sdk-message" ? raw.message : raw}
          close={() => setRaw(undefined)}
        />
      )}
    </article>
  );
}
