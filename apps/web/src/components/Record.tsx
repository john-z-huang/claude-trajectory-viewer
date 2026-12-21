import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { fields } from "@viewer/client-runtime/values";
import { firstVisibleScalar, getReadableRecordParts, recordRoleLabel, visibleScalar, type ToolNames } from "@viewer/client-runtime/messages";
import type { ContentBlockData } from "@viewer/client-runtime/workflow";
import { formatDateTime } from "./format.ts";

export type MetadataItem = { key: string; value: string };

interface CardProps {
  record: unknown;
  rawJson?: unknown;
  label?: string;
  context?: string;
  knownTools?: ToolNames;
  blocks?: ContentBlockData[];
}

export function MetadataList({ items }: { items: MetadataItem[] }) {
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

export function ContentBlock({ block }: { block: ContentBlockData }) {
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

export function RawJsonDetails({ value, label }: { value: unknown; label?: string }) {
  const [expanded, setExpanded] = useState(false);
  if (value == null) return null;
  return (
    <details className="raw-json" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>{label || "查看 JSON"}</summary>
      {expanded ? <pre className="plain-block">{JSON.stringify(value, null, 2)}</pre> : null}
    </details>
  );
}

export function SessionRecordCard({ record: input, rawJson, label, context, knownTools, blocks }: CardProps) {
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
