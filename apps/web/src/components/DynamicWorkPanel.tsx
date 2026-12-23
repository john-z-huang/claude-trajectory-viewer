import { useEffect, useState } from "react";
import { ChevronDown, FileCode2, FolderOpen, Maximize2, X } from "lucide-react";
import type { DynamicWork } from "@viewer/contracts";
import { viewerApi } from "@viewer/client-runtime/api";
import { CopyButton, IconButton, Modal } from "./ui.tsx";
import "../styles/dynamic-work.css";

function fileName(run: DynamicWork) {
  return run.scriptPath?.split(/[\\/]/).at(-1) || run.name;
}

function Source({ run }: { run: DynamicWork }) {
  const [expanded, setExpanded] = useState(false);
  const [disk, setDisk] = useState(false);
  const code = disk ? run.savedScript : run.script;
  return (
    <>
      <div className="work-path">
        <FolderOpen />
        <span>脚本目录</span>
        <code>{run.directory || "未提供目录"}</code>
        {run.directory && <CopyButton label="复制脚本目录" text={run.directory} />}
      </div>
      <div className="work-file">
        <FileCode2 />
        <strong title={run.scriptPath}>{fileName(run)}</strong>
        {run.savedScript !== undefined ? (
          <select
            aria-label="脚本版本"
            value={disk ? "file" : "sdk"}
            onChange={(e) => setDisk(e.target.value === "file")}
          >
            <option value="sdk">运行时源码</option>
            <option value="file">当前文件</option>
          </select>
        ) : (
          <small>{run.source === "sdk" ? "SDK · 运行时源码" : run.source === "file" ? "会话文件" : ""}</small>
        )}
        {code && (
          <>
            <CopyButton label="复制 JS 源码" text={code} />
            <IconButton label="展开完整脚本" onClick={() => setExpanded(true)}>
              <Maximize2 />
            </IconButton>
          </>
        )}
      </div>
      {code === "" && <p className="hint">脚本文件为空。</p>}
      {code && (
        <pre className="work-code" tabIndex={0} aria-label="Dynamic Work JS 源码">
          <code>{code}</code>
        </pre>
      )}
      {run.warning && <p className="hint">{run.warning}</p>}
      {expanded && code !== undefined && (
        <Modal title="完整 JS 脚本" close={() => setExpanded(false)}>
          <header className="modal-head">
            <FileCode2 />
            <strong>{fileName(run)}</strong>
            <span className="grow" />
            <CopyButton label="复制完整 JS 源码" text={code} />
            <IconButton label="关闭脚本" onClick={() => setExpanded(false)}>
              <X />
            </IconButton>
          </header>
          <pre className="json-view">
            <code>{code}</code>
          </pre>
        </Modal>
      )}
    </>
  );
}

export function DynamicWorkPanel({ id, agent }: { id: string; agent: string }) {
  const [runs, setRuns] = useState<DynamicWork[]>();
  const [selected, setSelected] = useState(0);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    viewerApi
      .workflows(id, agent, c.signal)
      .then((data) => {
        if (!c.signal.aborted) setRuns(data);
      })
      .catch(() => {
        if (!c.signal.aborted) setFailed(true);
      });
    return () => c.abort();
  }, [id, agent, attempt]);
  if (failed)
    return (
      <p className="hint">
        无法读取 Dynamic Work 信息。{" "}
        <button
          onClick={() => {
            setFailed(false);
            setAttempt((v) => v + 1);
          }}
        >
          重试
        </button>
      </p>
    );
  if (!runs) return <p className="hint">正在读取 Dynamic Work…</p>;
  const run = runs[selected];
  if (!run) return <p className="hint">{agent ? "当前子代理" : "当前会话"}没有 Dynamic Work 记录</p>;
  return (
    <details open className="dynamic-work">
      <summary>
        <ChevronDown />
        <strong>Dynamic Work</strong>
        <span>{run.name}</span>
        <small>{run.runId}</small>
      </summary>
      {runs.length > 1 && (
        <label className="run-picker">
          运行记录
          <select
            aria-label="切换 Dynamic Work"
            value={selected}
            onChange={(e) => setSelected(Number(e.target.value))}
          >
            {runs.map((r, i) => (
              <option key={i} value={i}>
                {i + 1}. {r.name} {r.runId}
              </option>
            ))}
          </select>
        </label>
      )}
      <Source key={selected} run={run} />
    </details>
  );
}
