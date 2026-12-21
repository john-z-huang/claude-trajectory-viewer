import { useState, type ChangeEvent } from "react";
import { parseClaudeCodeWorkflowJson, type WorkflowData } from "@viewer/client-runtime/workflow";
import { SessionDiscoveryView } from "./components/SessionDiscoveryView.tsx";
import { WorkflowView } from "./components/WorkflowView.tsx";

const VIEW_TABS = [
  { value: "sessions", label: "本机会话" },
  { value: "workflow", label: "单 Workflow" },
];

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
