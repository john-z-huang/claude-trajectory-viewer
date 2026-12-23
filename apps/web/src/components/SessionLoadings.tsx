import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { SessionDetail, SessionRecord } from "@viewer/contracts";
import {
  groupLoadings,
  loadingPlaceholder,
  pendingReason,
  sessionFields,
  type Progress,
} from "@viewer/client-runtime/loadings";

const fieldNames: Record<string, string> = {
  uuid: "消息 ID",
  session_id: "会话 ID",
  parent_agent_id: "父代理 ID",
  parent_tool_use_id: "父工具调用 ID",
  message: "消息内容",
  type: "类型",
  role: "角色",
  content: "内容",
  text: "正文",
  input: "输入",
  model: "模型",
  usage: "用量",
  name: "名称",
  thinking: "思考",
};

function Value({ value }: { value: unknown }) {
  if (value == null) return <span>未提供</span>;
  if (typeof value !== "object") return <span>{String(value)}</span>;
  const placeholder = loadingPlaceholder(value);
  if (placeholder) return <span>{placeholder}</span>;
  if (!Object.keys(value).length) return <span>无内容</span>;
  if (Array.isArray(value))
    return (
      <ol>
        {value.map((v, i) => (
          <li key={i}>
            <Value value={v} />
          </li>
        ))}
      </ol>
    );
  return (
    <dl>
      {Object.entries(value).map(([key, v]) => (
        <div key={key}>
          <dt>{Object.hasOwn(fieldNames, key) ? fieldNames[key] : key}</dt>
          <dd>
            <Value value={v} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Group({ label, values, pending }: { label: string; values: unknown[]; pending: string }) {
  const [open, setOpen] = useState(false);
  if (!values.length)
    return (
      <div className="load-line">
        <span>{label}</span>
        <span>{pending || "当前会话没有 " + label}</span>
      </div>
    );
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {label}
        <small>已加载 {values.length} 项</small>
      </summary>
      {open &&
        values.map((v, i) => (
          <div className="load-value" key={i}>
            <Value value={v} />
          </div>
        ))}
    </details>
  );
}

export function SessionLoadings({
  detail,
  items,
  page,
}: {
  detail: SessionDetail;
  items: SessionRecord[];
  page: Progress;
}) {
  const { context, messages, activity } = useMemo(() => groupLoadings(items), [items]);
  const pending = detail.sdkInfo ? pendingReason(page) : "SDK 信息不足，无法确认";
  const contextPending = pendingReason(page, true);
  const count = [...context.values()].filter((v) => v.length).length;
  return (
    <details className="session-loadings">
      <summary>
        <ChevronDown />
        <strong>会话加载项</strong>
        <span>{contextPending || "有记录的上下文 " + count + " / " + context.size}</span>
      </summary>
      <h4>当前轨迹上下文</h4>
      {[...context].map(([label, values]) => (
        <Group key={label} label={label} values={values} pending={contextPending} />
      ))}
      <h4>会话信息</h4>
      {sessionFields(detail).map(({ label, value }) =>
        value.length > 100 || value.includes("\n") ? (
          <Group key={label} label={label} values={[value]} pending="" />
        ) : (
          <div className="load-line" key={label}>
            <span>{label}</span>
            <span>{value}</span>
          </div>
        ),
      )}
      <Group
        label="子代理"
        values={detail.subagents}
        pending={detail.warning || (!detail.sdkInfo ? "SDK 信息不足，无法确认" : "")}
      />
      <h4>当前轨迹消息与活动</h4>
      {[...messages, ...activity].map(([label, values]) => (
        <Group
          key={label}
          label={label}
          values={values}
          pending={pending || (label === "父代理 ID" ? "SDK 未提供父代理 ID" : "")}
        />
      ))}
    </details>
  );
}
