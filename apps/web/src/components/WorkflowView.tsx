import { useMemo, type ChangeEvent } from "react";
import type { ContentBlockData, WorkflowData } from "@viewer/client-runtime/workflow";
import { recordRoleLabel } from "@viewer/client-runtime/messages";
import { ContentBlock, MetadataList, SessionRecordCard } from "./Record.tsx";
import { formatCount, formatDateTime, formatDuration } from "./format.ts";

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

const WORKFLOW_PROGRESS_TABS = [
  { value: "all", label: "全部" },
  { value: "workflow_phase", label: "phase" },
  { value: "workflow_agent", label: "agent" },
];

function buildTypeTabs(typeCounts: { type: string }[], baseTabs: Tab[]) {
  const knownTypes = new Set(baseTabs.map((tab) => tab.value));
  const extraTabs = typeCounts
    .filter((item) => !knownTypes.has(item.type))
    .map((item) => ({ value: item.type, label: item.type }));

  return baseTabs.concat(extraTabs);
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

export function WorkflowView({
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
