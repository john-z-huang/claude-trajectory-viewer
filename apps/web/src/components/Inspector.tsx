import { useState, type ReactNode } from "react";
import { Braces, ChevronDown, FileText, GitBranch, GitFork, MessageSquare, X } from "lucide-react";
import type { AgentSummary, SessionDetail, SourceSnapshot } from "@viewer/contracts";
import { agentTree, workspace } from "@viewer/client-runtime/sessions";
import type { Timeline } from "@viewer/client-runtime/timeline";
import { CopyButton, IconButton, Modal } from "./ui.tsx";
import { formatCount, formatDateTime } from "./format.ts";

export function JsonDialog({ value, close }: { value: unknown; close: () => void }) {
  const text = JSON.stringify(value, null, 2);
  return (
    <Modal title="原始 JSON" close={close}>
      <header className="modal-head">
        原始 JSON <span className="grow" />
        <CopyButton text={text} />
        <IconButton label="关闭" onClick={close}>
          <X />
        </IconButton>
      </header>
      <pre className="json-view">{text}</pre>
    </Modal>
  );
}

function Line({ label, value, copy }: { label: string; value?: ReactNode; copy?: boolean }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="meta-line">
      <span>{label}</span>
      <span title={String(value)}>{value}</span>
      {copy && <CopyButton label={"复制" + label} text={String(value)} />}
    </div>
  );
}
function Section({
  title,
  children,
  count,
  open = true,
}: {
  title: string;
  children: ReactNode;
  count?: number;
  open?: boolean;
}) {
  return (
    <details className="section" open={open}>
      <summary>
        <ChevronDown />
        {title}
        {count !== undefined && <small>{count}</small>}
      </summary>
      {children}
    </details>
  );
}

type Props = {
  detail: SessionDetail;
  snapshot: SourceSnapshot;
  timeline?: Timeline;
  count: number;
  agent: string;
  agents?: AgentSummary[];
  agentError: string;
  choose: (id: string) => void;
  close: () => void;
};

export function Inspector({
  detail: d,
  snapshot,
  timeline,
  count,
  agent,
  agents,
  agentError,
  choose,
  close,
}: Props) {
  const [raw, setRaw] = useState<unknown>();
  const m = d.metadata;
  const usage = timeline?.usage;
  const sources = snapshot.sources.filter((s) => d.sources.includes(s.id)).map((s) => s.label);
  const descriptions = new Map(agents?.map((a) => [a.id, a]));
  const tree = agentTree(d.subagents.map((id) => descriptions.get(id) ?? { id }));
  const start = m.createdAt || m.claude3p?.createdAt;
  return (
    <aside className="inspector" aria-label="会话详情">
      <header className="toolbar">
        <strong>会话详情</strong>
        <span className="grow" />
        <IconButton label="关闭详情" onClick={close}>
          <X />
        </IconButton>
      </header>
      <div className="inspect-scroll">
        <Section title="概览">
          <Line label="来源" value={sources.join("、")} />
          {m.backup && <Line label="存储位置" value="历史备份 · 查看器项目根目录" />}
          <Line label="工作目录" value={workspace(d)} copy />
          <Line
            label="分支"
            value={
              m.gitBranch ? (
                <>
                  <GitBranch /> {m.gitBranch}
                </>
              ) : null
            }
          />
          <Line label="会话 ID" value={d.sessionId} copy />
          <Line label="CLI ID" value={m.claude3p?.cliSessionId || m.cliSessionId} copy />
          <Line label="标签" value={m.tag} />
          <Line label="归档" value={m.archived === undefined ? null : m.archived ? "是" : "否"} />
          <Line label="开始" value={start && formatDateTime(start)} />
          <Line label="更新" value={d.updatedAt && formatDateTime(d.updatedAt)} />
          <Line
            label="文件大小"
            value={m.fileSize != null ? formatCount(Math.ceil(m.fileSize / 1024)) + " KB" : null}
          />
          <button className="metadata-json" onClick={() => setRaw(d)}>
            <Braces />
            会话元数据 JSON
          </button>
          {d.sdkInfo && (
            <button className="metadata-json" onClick={() => setRaw(d.sdkInfo)}>
              <Braces />
              SDK 会话 JSON
            </button>
          )}
        </Section>
        {tree.length > 0 && (
          <Section title="子代理" count={tree.length}>
            <button className={"agent-link" + (!agent ? " active" : "")} onClick={() => choose("")}>
              <MessageSquare />
              主会话
            </button>
            {tree.map(({ agent: a, depth }) => (
              <button
                key={a.id}
                className={"agent-link" + (agent === a.id ? " active" : "")}
                style={{ paddingLeft: 8 + Math.min(4, depth) * 13 }}
                onClick={() => choose(a.id)}
                title={a.prompt || a.id}
              >
                <GitFork />
                <span>
                  {a.workflow ? <span className="task-preview">{a.prompt}</span> : a.prompt || a.id}
                  <small>
                    {a.prompt && a.id + " · "}
                    {a.unavailable ? "摘要不可用" : a.model || "子代理"}
                  </small>
                </span>
              </button>
            ))}
            {agentError && <p className="hint">{agentError}</p>}
          </Section>
        )}
        {timeline && (
          <Section title="已加载轨迹">
            <Line label="模型" value={timeline.models.join("、")} />
            <Line label="消息" value={formatCount(count)} />
            <Line label="工具调用" value={formatCount(timeline.calls)} />
            {usage && (
              <>
                <Line label="输入 Token" value={formatCount(usage.input)} />
                <Line label="输出 Token" value={formatCount(usage.output)} />
                <Line label="缓存读取" value={formatCount(usage.cached)} />
                <Line label="缓存写入" value={formatCount(usage.created)} />
              </>
            )}
          </Section>
        )}
        {!!timeline?.files.length && (
          <Section title="涉及路径" count={timeline.files.length}>
            {timeline.files.map((path) => (
              <div key={path} className="file-line" title={path}>
                <FileText />
                <span dir="auto">{path}</span>
                <CopyButton text={path} label="复制路径" />
              </div>
            ))}
          </Section>
        )}
        {d.frames.length > 0 && (
          <Section title="Frames" count={d.frames.length}>
            {d.frames.map((frame, i) => (
              <button className="metadata-json" key={i} onClick={() => setRaw(frame)}>
                <Braces />
                {frame.title || frame.name || frame.frame_id || frame.id || i + 1}
              </button>
            ))}
          </Section>
        )}
        {d.artifacts.length > 0 && (
          <Section title="附件元数据与路径" count={d.artifacts.length}>
            {d.artifacts.map((a, i) => (
              <button key={i} className="metadata-json" onClick={() => setRaw(a)}>
                <FileText />
                {String(a.title || a.name || a.path || a.id || "附件")} · {a.versions.length} 个版本
              </button>
            ))}
          </Section>
        )}
      </div>
      {raw != null && <JsonDialog value={raw} close={() => setRaw(undefined)} />}
    </aside>
  );
}
