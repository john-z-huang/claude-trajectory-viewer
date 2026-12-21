import type { ChangeEvent } from "react";
import type {
  Artifact, SessionDetail, SessionRecord, SessionSummary, SourceId, SourceState as Source,
} from "../shared/viewer.ts";
import { viewerApi } from "./api/client.ts";
import { fields } from "./lib/values.ts";
import {
  firstVisibleScalar, getReadableRecordParts, messageTools, recordRoleLabel, visibleScalar, type ToolNames,
} from "./lib/messages.ts";
import type { ContentBlockData, WorkflowData } from "./lib/claudeCode/parser.ts";
import { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  parseClaudeCodeWorkflowJson,
} from "./lib/claudeCode/index.ts";

type MetadataItem = { key: string; value: string };
type Tab = { value: string; label: string };
type WorkflowRecord = WorkflowData["progress"][number];
interface WorkflowProgressProps {
  workflowData: WorkflowData;
  selectedType: string;
  onSelectType: (type: string) => void;
}

interface WorkflowViewProps extends Omit<WorkflowProgressProps, "workflowData"> {
  workflowData: WorkflowData | null;
  loading: boolean;
  error: string;
  onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
}

interface CardProps {
  record: unknown;
  rawJson?: unknown;
  label?: string;
  context?: string;
  knownTools?: ToolNames;
  blocks?: ContentBlockData[];
}

const WORKFLOW_PROGRESS_TABS = [
  { value: "all", label: "全部" },
  { value: "workflow_phase", label: "phase" },
  { value: "workflow_agent", label: "agent" },
];

const VIEW_TABS = [
  { value: "sessions", label: "本机会话" },
  { value: "workflow", label: "单 Workflow" },
];

function buildTypeTabs(typeCounts: { type: string }[], baseTabs: Tab[]) {
  const knownTypes = new Set(baseTabs.map((tab) => tab.value));
  const extraTabs = typeCounts
    .filter((item) => !knownTypes.has(item.type))
    .map((item) => ({ value: item.type, label: item.type }));

  return baseTabs.concat(extraTabs);
}

function formatDateTime(value: unknown) {
  if (!value || (typeof value !== "string" && typeof value !== "number")) {
    return "N/A";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "N/A";
  }

  return new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(date);
}

function formatCompactDateTime(value: unknown) {
  if (!value || (typeof value !== "string" && typeof value !== "number")) {
    return "未找到时间";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "未找到时间";
  }

  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatCount(value: number | null | undefined) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "N/A";
  }

  return new Intl.NumberFormat("zh-CN").format(value);
}

function formatDuration(value: number | null) {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return "N/A";
  }

  if (value < 1000) {
    return `${value} ms`;
  }

  if (value < 60_000) {
    return `${(value / 1000).toFixed(1)} s`;
  }

  const minutes = Math.floor(value / 60_000);
  const seconds = Math.round((value % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

function MetadataList({ items }: { items: MetadataItem[] }) {
  return (
    <div className="key-value-list">
      {items.map((item) => (
        <div className="key-value-row" key={item.key}>
          <span>{item.key}</span>
          <strong>{item.value}</strong>
        </div>
      ))}
    </div>
  );
}

function ContentBlock({ block }: { block: ContentBlockData }) {
  if (!block?.text) {
    return null;
  }

  if (block.renderMode === "markdown") {
    return (
      <section className="block">
        <div className="block-label">{block.label}</div>
        <div className="markdown-body">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ img: ({ alt }) => <span>[图片 · {alt || "已省略"}]</span> }}>
            {block.text}
          </ReactMarkdown>
        </div>
      </section>
    );
  }

  if (block.renderMode === "code") {
    return (
      <section className="block">
        <div className="block-label">{block.label}</div>
        <pre className="code-block">{block.text}</pre>
      </section>
    );
  }

  return (
    <section className="block">
      <div className="block-label">{block.label}</div>
      <pre className="plain-block">{block.text}</pre>
    </section>
  );
}

function RecordBody({ record: input, knownTools, blocks = [] }: CardProps) {
  const record = fields(input);
  if (knownTools && record.type === "system" && record.message == null) {
    return <div className="timeline-empty">SDK 未提供此系统事件的正文。</div>;
  }
  const parts = getReadableRecordParts(record, knownTools);
  const hasExtractedContent = parts.some((part) => part.kind === "markdown" || part.kind === "tool");
  const fallbackBlocks = hasExtractedContent ? [] : blocks.filter((block) => block.text);
  if (parts.length === 0 && fallbackBlocks.length === 0) {
    return <div className="timeline-empty">暂无可提取的正文或摘要，可展开原始 JSON 查看。</div>;
  }
  return (
    <div className="timeline-body">
      {fallbackBlocks.length ? fallbackBlocks.map((block, index) => (
        <ContentBlock block={block} key={`${block.label || "record-block"}-${index}`} />
      )) : parts.map((part, index) => {
        if (part.kind === "tool") {
          return (
            <section className="block record-tool-call" key={`tool-${index}`}>
              <div className="block-label">工具调用</div>
              <code className="record-tool-name">{part.name}</code>
            </section>
          );
        }
        if (part.kind === "summary") {
          return <section className="block" key={`summary-${index}`}><div className="block-label">{part.label}</div><p className="record-summary">{part.text}</p></section>;
        }
        return <ContentBlock block={{ ...part, renderMode: "markdown" }} key={`${part.label}-${index}`} />;
      })}
    </div>
  );
}

function RawJsonDetails({ value, label }: { value: unknown; label?: string }) {
  const [expanded, setExpanded] = useState(false);
  if (value == null) return null;
  return (
    <details className="raw-json" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>{label || "查看 JSON"}</summary>
      {expanded ? <pre className="plain-block">{JSON.stringify(value, null, 2)}</pre> : null}
    </details>
  );
}

function SessionRecordCard({ record: input, rawJson, label, context, knownTools, blocks }: CardProps) {
  const record = fields(input);
  const eventType = firstVisibleScalar(record?.type, record?.subtype, "记录");
  const timestamp = record?.timestamp ?? record?.created_at ?? record?.createdAt;
  return (
    <article className={`timeline-card discovered-record timeline-${eventType}`}>
      <div className="timeline-topline">
        <div>
          <div className="timeline-type">{label || recordRoleLabel(record)}</div>
          <div className="timeline-subline">
            {visibleScalar(timestamp) ? <span>{formatDateTime(timestamp)}</span> : null}
            {context ? <span>{context}</span> : null}
          </div>
        </div>
        <div className="timeline-badge">{eventType}</div>
      </div>
      <RecordBody record={record} knownTools={knownTools} blocks={blocks} />
      <RawJsonDetails value={rawJson} label={knownTools ? "查看 SDK 消息 JSON" : "查看 JSON"} />
    </article>
  );
}

function displayArtifactValue(artifact: Artifact, keys: string[], fallback = "未提供") {
  return firstVisibleScalar(...keys.map((key) => artifact?.[key])) || fallback;
}

function ArtifactSummaryItem({ artifact }: { artifact: Artifact }) {
  const paths = [
    ["附件路径", artifact?.path],
    ["文件路径", artifact?.file_path],
    ["相对路径", artifact?.relative_path],
    ...(Array.isArray(artifact?.versions) ? artifact.versions.flatMap((version, index) => [
      [`版本 ${index + 1} 路径`, version?.path],
      [`版本 ${index + 1} 文件路径`, version?.file_path],
      [`版本 ${index + 1} 相对路径`, version?.relative_path],
    ]) : []),
  ].filter(([, value]) => visibleScalar(value));
  const title = displayArtifactValue(artifact, ["title", "name", "artifact_id", "id"], "未命名附件");
  const mediaType = displayArtifactValue(artifact, ["mime_type", "media_type", "kind", "type"]);
  const updatedAt = displayArtifactValue(artifact, ["updated_at", "updatedAt", "created_at", "createdAt"], "");
  const versions = Array.isArray(artifact?.versions) ? artifact.versions.length : 0;
  return (
    <article className="artifact-summary-item">
      <h3>{title}</h3>
      <dl className="artifact-core-fields">
        <div><dt>类型 / 媒体类型</dt><dd>{mediaType}</dd></div>
        <div><dt>更新时间</dt><dd>{updatedAt ? formatDateTime(updatedAt) : "未提供"}</dd></div>
        <div><dt>版本数</dt><dd>{formatCount(versions)}</dd></div>
      </dl>
      <details className="artifact-paths">
        <summary>查看路径</summary>
        {paths.length ? (
          <ul>{paths.map(([label, value], index) => <li key={`${label}-${index}`}><span>{visibleScalar(label)}：</span><code>{visibleScalar(value)}</code></li>)}</ul>
        ) : <p>未提供路径。</p>}
      </details>
    </article>
  );
}

function getSessionMetadataItems(detail: SessionDetail, sourceLabels: ReadonlyMap<SourceId, string>) {
  const metadata = detail.metadata;
  const claude3p = metadata.claude3p ?? {};
  const items: MetadataItem[] = [];
  const add = (key: string, label: string, value: unknown) => {
    if (/(key|token|secret|password|credential|authorization)/i.test(key)) return;
    const text = visibleScalar(value);
    if (text) items.push({ key: label, value: text });
  };

  add("session.title", "会话标题", detail?.title);
  add("session.updatedAt", "更新时间", detail?.updatedAt ? formatDateTime(detail.updatedAt) : "");
  add("session.sources", "来源", Array.isArray(detail?.sources)
    ? detail.sources.map((source) => sourceLabels.get(source) || source).join("、")
    : "");
  add("session.id", "会话 ID", detail.sessionId);
  add("metadata.gitBranch", "Git 分支", metadata.gitBranch);
  add("metadata.tag", "标签", metadata.tag);
  if (metadata.archived) add("metadata.archived", "归档状态", "已归档");
  if (detail.subagents?.length) add("session.subagents", "子代理数量", formatCount(detail.subagents.length));
  if (typeof metadata.fileSize === "number" && metadata.fileSize >= 0) {
    const size = metadata.fileSize < 1024
      ? `${formatCount(metadata.fileSize)} B`
      : `${(metadata.fileSize / 1024).toFixed(1)} KB`;
    add("metadata.fileSize", "文件大小", size);
  }
  const createdAt = metadata.createdAt ?? claude3p.createdAt;
  add("metadata.createdAt", "创建时间", createdAt ? formatDateTime(createdAt) : "");
  add("metadata.cwd", "工作目录", metadata.cwd ?? claude3p.cwd);
  add("metadata.claude3p.title", "Claude Desktop Code 标题", claude3p.title);
  add("metadata.project.name", "项目名称", metadata.project?.name);
  add("metadata.rootFrameId", "Root Frame ID", metadata.rootFrameId);
  const frameCount = metadata.frameCount;
  if (Number.isFinite(frameCount)) add("metadata.frameCount", "Frame 数量", formatCount(frameCount));
  const artifactCount = metadata.artifactCount;
  if (Number.isFinite(artifactCount)) add("metadata.artifactCount", "Artifact 数量", formatCount(artifactCount));
  return items;
}

function GuidePanel({ title, items }: { title: string; items: { field: string; purpose: string }[] }) {
  return (
    <section className="panel">
      <h2>{title}</h2>
      {items.map((item) => (
        <div className="field-item" key={item.field}>
          <code>{item.field}</code>
          <p>{item.purpose}</p>
        </div>
      ))}
    </section>
  );
}

function BlockPanel({ title, blocks, emptyText }: { title: string; blocks: ContentBlockData[]; emptyText: string }) {
  const visibleBlocks = blocks.filter((block) => block?.text);

  return (
    <section className="panel">
      <h2>{title}</h2>
      {visibleBlocks.length > 0 ? (
        <div className="timeline-body">
          {visibleBlocks.map((block, index) => (
            <ContentBlock block={block} key={`${title}-${index}`} />
          ))}
        </div>
      ) : (
        <div className="timeline-empty">{emptyText}</div>
      )}
    </section>
  );
}

function TimelineCard({ record }: { record: WorkflowRecord }) {
  return (
    <SessionRecordCard
      record={record}
      blocks={record.blocks}
      label={recordRoleLabel(record)}
      context={`#${record.lineNumber} · ${record.contextLabel}`}
    />
  );
}

function WorkflowPanels({ workflowData }: { workflowData: WorkflowData }) {
  const summaryItems = [
    { key: "Workflow", value: workflowData.summary.title },
    { key: "runId", value: workflowData.summary.runId || "N/A" },
    { key: "taskId", value: workflowData.summary.taskId || "N/A" },
    { key: "状态", value: workflowData.summary.status || "N/A" },
    { key: "阶段数", value: formatCount(workflowData.summary.phaseCount) },
    { key: "Agent 数", value: formatCount(workflowData.summary.agentCount) },
    { key: "开始时间", value: formatDateTime(workflowData.summary.startedAt) },
    { key: "结束时间", value: formatDateTime(workflowData.summary.endedAt) },
    { key: "耗时", value: formatDuration(workflowData.summary.durationMs) },
    { key: "总 Tokens", value: formatCount(workflowData.summary.totalTokens) },
    { key: "总 Tool Calls", value: formatCount(workflowData.summary.totalToolCalls) },
  ];

  return (
    <>
      <section className="panel">
        <h2>样本结论</h2>
        <MetadataList items={summaryItems} />
      </section>

      <GuidePanel title="必要字段" items={workflowData.fieldGuide.essential} />
      <GuidePanel
        title="顺序与上下文"
        items={workflowData.fieldGuide.ordering.concat(workflowData.fieldGuide.linkage)}
      />
      <GuidePanel title="Markdown 字段" items={workflowData.fieldGuide.markdown} />
      <GuidePanel title="可忽略字段" items={workflowData.fieldGuide.ignored} />

      <section className="panel">
        <h2>阶段定义</h2>
        {workflowData.phases.map((phase, index) => (
          <div className="field-item" key={`${phase.title}-${index}`}>
            <code>
              phase {index + 1} · {phase.title}
            </code>
            <p>{phase.detail || "未提供阶段说明"}</p>
          </div>
        ))}
      </section>

      <section className="panel">
        <h2>进度类型分布</h2>
        <div className="pill-list">
          {workflowData.summary.progressTypeCounts.map((item) => (
            <span className="pill" key={item.type}>
              {item.type}: {item.count}
            </span>
          ))}
        </div>
      </section>

      {workflowData.errors.length > 0 ? (
        <section className="panel">
          <h2>解析错误</h2>
          {workflowData.errors.map((item, index) => (
            <div className="field-item" key={`${item.file}-${index}`}>
              <code>{item.file}</code>
              <p>{item.error}</p>
            </div>
          ))}
        </section>
      ) : null}
    </>
  );
}

function WorkflowProgressSection({
  workflowData,
  selectedType,
  onSelectType,
}: WorkflowProgressProps) {
  const filteredProgress = useMemo(() => {
    if (selectedType === "all") {
      return workflowData.progress;
    }

    return workflowData.progress.filter((record) => record.type === selectedType);
  }, [selectedType, workflowData]);

  return (
    <>
      <div className="content-toolbar">
        <div>
          <h2>Workflow 进度</h2>
          <p>当前展示 {filteredProgress.length} / {workflowData.progress.length} 条 workflowProgress 记录</p>
        </div>
        <div className="tab-row">
          {buildTypeTabs(workflowData.summary.progressTypeCounts, WORKFLOW_PROGRESS_TABS).map((tab) => (
            <button
              className={tab.value === selectedType ? "tab active" : "tab"}
              key={tab.value}
              onClick={() => onSelectType(tab.value)}
              type="button"
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="timeline">
        {filteredProgress.map((record) => (
          <TimelineCard key={`${record.lineNumber}-${record.type}-${record.headline}`} record={record} />
        ))}
      </div>
    </>
  );
}

function WorkflowView({
  loading,
  error,
  workflowData,
  selectedType,
  onSelectType,
  onFileChange,
}: WorkflowViewProps) {
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">Workflow Viewer</p>
          <h1>按 JSON 结构还原单次 Workflow 的阶段、脚本与结果</h1>
          <p className="hero-text">
            可直接上传单个 <code>.json</code> 文件。展示时会把 <code>script</code> 按代码块渲染，把
            <code>promptPreview</code>、
            <code>resultPreview</code>、<code>result</code> 里的 Markdown 内容按正文方式展开。
          </p>
        </div>

        <label className="upload-panel">
          <span>载入新的 Workflow</span>
          <input accept=".json,.txt" type="file" onChange={onFileChange} />
        </label>
      </section>

      {loading ? <section className="panel status-panel">正在解析 Workflow JSON...</section> : null}
      {error ? <section className="panel error-panel">{error}</section> : null}

      {workflowData ? (
        <section className="layout">
          <aside className="sidebar">
            <WorkflowPanels workflowData={workflowData} />
          </aside>

          <section className="content">
            <section className="panel selected-session-hero">
              <div className="selected-session-header">
                <div>
                  <p className="eyebrow">Selected Workflow</p>
                  <h2>{workflowData.summary.title}</h2>
                  <p className="selected-session-text">
                    workflow 主顺序来自 <code>workflowProgress</code> 数组原始顺序，Agent 卡片上额外展示真实启动时间、
                    所属阶段和结果摘要。
                  </p>
                </div>
                <div className="pill-list">
                  <span className="pill">status: {workflowData.summary.status || "N/A"}</span>
                  <span className="pill">phases: {formatCount(workflowData.summary.phaseCount)}</span>
                  <span className="pill">agents: {formatCount(workflowData.summary.agentCount)}</span>
                </div>
              </div>
            </section>

            {workflowData.summaryBlock ? (
              <BlockPanel title="Workflow 摘要" blocks={[workflowData.summaryBlock]} emptyText="未提供摘要" />
            ) : null}

            <BlockPanel
              title="Workflow Script"
              blocks={workflowData.scriptBlock ? [workflowData.scriptBlock] : []}
              emptyText="未提供 script 字段"
            />

            <BlockPanel
              title="Workflow Logs"
              blocks={workflowData.logBlocks}
              emptyText="未提供 workflow 级日志"
            />

            <BlockPanel
              title="Workflow Result"
              blocks={workflowData.resultBlocks}
              emptyText="未提供最终结果"
            />

            <WorkflowProgressSection
              workflowData={workflowData}
              selectedType={selectedType}
              onSelectType={onSelectType}
            />

            <section className="panel metadata-panel">
              <h2>原始 Workflow JSON</h2>
              <details className="raw-json" open={false}>
                <summary>展开查看完整 JSON</summary>
                <pre className="code-block">{JSON.stringify(workflowData.data, null, 2)}</pre>
              </details>
            </section>
          </section>
        </section>
      ) : null}
    </>
  );
}

function SourceState({ source }: { source: Source }) {
  const labels = { available: "可用", warning: "部分可用", unavailable: "未找到", error: "读取失败", scanning: "扫描中" };
  return (
    <div className={`source-state source-${source.status}`}>
      <span className="source-state-dot" />
      <div>
        <strong>{source.label}</strong>
        <span>{labels[source.status] || source.status} · {source.sessionCount}</span>
      </div>
      {source.message ? <small>{source.message}</small> : null}
    </div>
  );
}

function SessionRecords({ detail }: { detail: SessionDetail }) {
  const [agentId, setAgentId] = useState("");
  if (detail.associationStatus) {
    return (
      <section className="panel timeline-empty">
        {detail.associationStatus === "ambiguous" ? "匹配到多个 SDK 会话。" : "SDK 中未找到关联会话。"}仅显示桌面端元数据。
      </section>
    );
  }
  return (
    <>
      {detail.warning ? <p role="status">{detail.warning}</p> : null}
      {detail.subagents.length ? (
        <label className="agent-picker">
          查看轨迹
          <select value={agentId} onChange={(event) => setAgentId(event.target.value)}>
            <option value="">主会话</option>
            {detail.subagents.map((id) => <option key={id} value={id}>子代理 · {id}</option>)}
          </select>
        </label>
      ) : null}
      <MessageTimeline key={agentId} id={detail.id} agentId={agentId} science={detail.source === "claude-science"} />
    </>
  );
}

function MessageTimeline({ id, agentId, science }: { id: string; agentId: string; science: boolean }) {
  const [records, setRecords] = useState<SessionRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [request, setRequest] = useState<{ cursor: string | null }>({ cursor: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    viewerApi.records(id, agentId, request.cursor, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        setRecords((items) => request.cursor ? [...items, ...page.items] : page.items);
        setNextCursor(page.nextCursor);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法读取会话记录");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id, agentId, request]);

  const knownTools = useMemo(() => messageTools(
    records.flatMap((item) => item.category === "sdk-message" ? [item.message] : []),
  ), [records]);
  const assistants = science ? records.filter((item) => recordRoleLabel(item.message) === "助手") : [];
  const thoughtCount = assistants.filter((item) => getReadableRecordParts(item.message).some((part) => part.kind === "markdown" && part.label === "思考")).length;

  return (
    <>
      <div className="content-toolbar discovered-record-toolbar">
        <div>
          <h2>{science ? "会话记录" : agentId ? "子代理轨迹" : "主会话轨迹"}</h2>
          <p className="record-summary">{science
            ? `已加载 ${assistants.length} 条助手消息，其中 ${thoughtCount} 条包含可展示的思考块。`
            : `已按 SDK 顺序加载 ${formatCount(records.length)} 条消息`}</p>
        </div>
      </div>
      <div className="timeline">
        {records.map((item, index) => {
          if (item.category === "csp-message") {
            const record = item.message;
            return <SessionRecordCard key={`${item.frameId}-${item.lineNumber}`} record={record} rawJson={record}
              label={`Claude Science · ${recordRoleLabel(record)}`} context={`frame ${item.frameId} · idx ${item.lineNumber}`} />;
          }
          const record = item.message;
          const context = [`#${index + 1}`, visibleScalar(fields(record.message).model),
            record.parent_agent_id && `父代理 ${record.parent_agent_id}`,
            record.parent_tool_use_id && `父工具 ${record.parent_tool_use_id}`].filter(Boolean).join(" · ");
          return <SessionRecordCard key={record.uuid} record={record} rawJson={record} context={context} knownTools={knownTools} />;
        })}
      </div>
      {error ? <section className="panel error-panel" role="alert">{error}</section> : null}
      {loading ? <p role="status">正在载入消息…</p> : null}
      {!loading && !error && !records.length ? <section className="panel timeline-empty">此会话暂无可展示记录。</section> : null}
      {!loading && (nextCursor || error) ? (
        <button className="secondary-action" onClick={() => setRequest({ cursor: nextCursor })} type="button">
          {error ? "重试" : "加载更多记录"}
        </button>
      ) : null}
    </>
  );
}

function SessionDiscoveryView() {
  const [sources, setSources] = useState<Source[]>([]);
  const [scannedAt, setScannedAt] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState(0);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [sourceFilter, setSourceFilter] = useState<SourceId | "all">("all");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [recordError, setRecordError] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    Promise.all([viewerApi.sources(), viewerApi.sessions(sourceFilter)])
      .then(([sourceData, sessionData]) => {
        if (!active) return;
        setSources(sourceData.sources || []);
        setScannedAt(sourceData.scannedAt || null);
        setSessions(sessionData.items || []);
        setTotal(sessionData.total || 0);
        setNextOffset((sessionData.offset || 0) + (sessionData.items || []).length);
        setSelectedId((previous) => (sessionData.items || []).some((item) => item.id === previous)
          ? previous
          : sessionData.items?.[0]?.id || "");
      })
      .catch((loadError) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "无法读取本机来源状态");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [sourceFilter, refreshVersion]);

  useEffect(() => {
    let active = true;
    setDetail(null);
    setRecordError("");
    if (!selectedId) return () => { active = false; };
    viewerApi.session(selectedId)
      .then((session) => {
        if (active) setDetail(session);
      })
      .catch((loadError) => {
        if (active) setRecordError(loadError instanceof Error ? loadError.message : "无法读取会话详情");
      });
    return () => { active = false; };
  }, [selectedId]);

  async function refreshSources() {
    setRefreshing(true);
    setError("");
    try {
      const snapshot = await viewerApi.refresh();
      setSources(snapshot.sources || []);
      setScannedAt(snapshot.scannedAt || null);
      setSelectedId("");
      setRefreshVersion((version) => version + 1);
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : "刷新失败");
    } finally {
      setRefreshing(false);
    }
  }

  async function loadMoreSessions() {
    setLoadingMore(true);
    try {
      const page = await viewerApi.sessions(sourceFilter, nextOffset);
      setSessions((items) => [...items, ...(page.items || [])]);
      setNextOffset((page.offset || 0) + (page.items || []).length);
      setTotal(page.total || 0);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "无法继续读取会话列表");
    } finally {
      setLoadingMore(false);
    }
  }

  const sourceLabels = new Map(sources.map((source) => [source.id, source.label]));
  const metadataItems = detail ? getSessionMetadataItems(detail, sourceLabels) : [];
  return (
    <>
      <section className="discovery-actions">
        <strong>Claude Agent SDK · 本地只读</strong>
        <span>上次刷新 {formatDateTime(scannedAt)}</span>
        <button className="primary-action" disabled={refreshing || loadingMore || loading} onClick={refreshSources} type="button">
          {refreshing ? "正在刷新…" : "手动刷新来源"}
        </button>
      </section>

      <section className="source-grid">
        {sources.map((source) => <SourceState key={source.id} source={source} />)}
      </section>

      {error ? <section className="panel error-panel">{error}</section> : null}
      {loading ? <section className="panel status-panel">正在载入本机会话索引…</section> : null}

      {!loading ? (
        <section className="layout discovery-layout">
          <aside className="sidebar">
            <section className="panel">
              <div className="session-list-heading">
                <h2>发现的会话</h2>
                <span>{formatCount(total)}</span>
              </div>
              <div className="tab-row source-filter-tabs">
                <button disabled={loadingMore || refreshing} className={sourceFilter === "all" ? "tab active" : "tab"} onClick={() => setSourceFilter("all")} type="button">全部</button>
                {sources.map((source) => (
                  <button disabled={loadingMore || refreshing} className={sourceFilter === source.id ? "tab active" : "tab"} key={source.id} onClick={() => setSourceFilter(source.id)} type="button">
                    {source.label}
                  </button>
                ))}
              </div>
              <div className="session-nav-list discovered-session-list">
                {sessions.map((session) => (
                  <button className={selectedId === session.id ? "session-nav-card active" : "session-nav-card"} key={session.id} onClick={() => setSelectedId(session.id)} type="button">
                    <div className="session-nav-topline">
                      <strong>{session.title}</strong>
                      {!session.streamCount ? <span>仅元数据</span> : null}
                    </div>
                    <div className="session-nav-meta">
                      <span>{session.sources.map((source) => sourceLabels.get(source) || source).join("、")}</span>
                      <span>{formatCompactDateTime(session.updatedAt)}</span>
                    </div>
                  </button>
                ))}
              </div>
              {sessions.length === 0 ? <p className="timeline-empty">当前来源没有发现会话。</p> : null}
              {sessions.length < total ? (
                <button className="secondary-action full-width-action" disabled={loadingMore || refreshing} onClick={loadMoreSessions} type="button">
                  {loadingMore ? "正在载入…" : "加载更多会话"}
                </button>
              ) : null}
            </section>
          </aside>

          <section className="content">
            {recordError ? <section className="panel error-panel">{recordError}</section> : null}
            {detail && detail.id === selectedId ? (
              <>
                <section className="panel selected-session-hero">
                  <div className="selected-session-header">
                    <div>
                      <p className="eyebrow">{detail.sources.map((source) => sourceLabels.get(source) || source).join(" · ")}</p>
                      <h2>{detail.title}</h2>
                      <p className="selected-session-text">本机更新时间：{formatDateTime(detail.updatedAt)}</p>
                    </div>
                  </div>
                  <details className="session-metadata">
                    <summary>会话元数据</summary>
                    <MetadataList items={metadataItems} />
                    <RawJsonDetails value={detail.sdkInfo} label="查看 SDK 会话 JSON" />
                  </details>
                </section>

                {detail.frames?.length ? (
                  <details className="panel csp-frames-panel">
                    <summary className="csp-frames-summary">
                      <span className="csp-frames-title">Claude Science Frames</span>
                      <span className="csp-frames-count">{formatCount(detail.frames.length)} 个 frames</span>
                    </summary>
                    <div className="csp-frames-content">
                      {detail.frames.map((frame, index) => <div className="field-item" key={frame.frame_id || frame.id || index}><code>{frame.title || frame.name || frame.frame_id || frame.id}</code><pre className="plain-block">{JSON.stringify(frame, null, 2)}</pre></div>)}
                    </div>
                  </details>
                ) : null}

                {detail.artifacts?.length ? (
                  <details className="panel artifact-panel">
                    <summary className="artifact-panel-summary">
                      <span className="artifact-panel-title">附件元数据与路径</span>
                      <span className="artifact-panel-count">{formatCount(detail.artifacts.length)} 个 artifacts</span>
                    </summary>
                    <div className="artifact-panel-content">
                      {detail.artifacts.map((artifact, index) => <ArtifactSummaryItem artifact={artifact} key={firstVisibleScalar(artifact.artifact_id, artifact.id) || index} />)}
                    </div>
                  </details>
                ) : null}

                <SessionRecords key={detail.id} detail={detail} />
              </>
            ) : !recordError && sessions.length === 0 ? (
              <section className="panel empty-panel">尚未发现可展示的会话。检查来源状态后可手动刷新。</section>
            ) : !recordError ? (
              <section className="panel status-panel">{selectedId ? "正在载入会话详情…" : "选择左侧会话查看详情。"}</section>
            ) : null}
          </section>
        </section>
      ) : null}
    </>
  );
}

function App() {
  const [viewMode, setViewMode] = useState("sessions");
  const [workflowData, setWorkflowData] = useState<WorkflowData | null>(null);
  const [selectedWorkflowType, setSelectedWorkflowType] = useState("all");
  const [workflowLoading, setWorkflowLoading] = useState(false);
  const [workflowError, setWorkflowError] = useState("");

  async function handleWorkflowFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setWorkflowLoading(true);
    setWorkflowError("");
    try {
      setWorkflowData(parseClaudeCodeWorkflowJson(await file.text(), file.name));
      setSelectedWorkflowType("all");
      setViewMode("workflow");
    } catch (fileError) {
      setWorkflowError(fileError instanceof Error ? fileError.message : "文件读取失败");
    } finally {
      setWorkflowLoading(false);
    }
  }

  return (
    <main className="shell">
      <section className="view-switcher">
        <h1>Claude 本地轨迹查看器</h1>
        <div className="tab-row">
          {VIEW_TABS.map((tab) => <button className={viewMode === tab.value ? "tab active" : "tab"} key={tab.value} onClick={() => setViewMode(tab.value)} type="button">{tab.label}</button>)}
        </div>
      </section>
      {viewMode === "sessions" ? <SessionDiscoveryView /> : null}
      {viewMode === "workflow" ? (
        <WorkflowView
          error={workflowError}
          loading={workflowLoading}
          onFileChange={handleWorkflowFileChange}
          onSelectType={setSelectedWorkflowType}
          selectedType={selectedWorkflowType}
          workflowData={workflowData}
        />
      ) : null}
    </main>
  );
}

export default App;
