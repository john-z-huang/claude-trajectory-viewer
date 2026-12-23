# 本机会话发现与排查

启动和手动刷新都由 [发现服务](../apps/server/src/discovery.ts) 建立索引。服务为每条会话分配本轮有效的 ID。浏览器按 ID 请求详情、轨迹、子代理和脚本。刷新后请从新列表选择会话，旧 ID 和分页游标会失效。各来源目录和 HTTP 参数见 [README](../README.md)。

## 会话如何进入列表

1. [协议实现](../apps/server/src/protocol-impl/index.ts) 直接导出 Claude Agent SDK 的只读历史接口。[组合查询层](../apps/server/src/protocol-impl-warp/index.ts) 先调用 `listSessions()`，再用 `getSessionInfo()` 确认列表遗漏的候选 ID。分页时，[上下文提取器](../apps/server/src/protocol-impl-warp/session-context.ts) 从唯一匹配的普通 JSONL 文件沿 SDK 消息的父链提取附件和注入文本，分别通过 `context` 和 `injected` 补充展示。文件缺失、有歧义或为链接时保留 SDK 结果。
2. 默认配置为 `~/.claude`。显式配置的其他目录通过[隔离进程](../apps/server/src/protocol-impl-warp/config-history.ts)查询。排除 `~/.claude_qwen`。各配置的同 ID 会话分别保留，配置目录已有的会话优先于同 ID 的根目录备份。
3. [备份适配器](../apps/server/src/protocol-impl-warp/backup-history.ts) 将根目录 UUID 命名的备份及配套子代理文件临时复制到独立的 SDK 项目目录。查询结束后清理临时目录。个人备份应保留在本机，提交前检查 Git 跟踪状态。
4. [Desktop 适配器](../apps/server/src/sources/claude.ts) 优先用 `cliSessionId` 匹配，其次用 `sessionId`。列表没有匹配时，Desktop Code 会按 `cliSessionId` 在主配置中直查。若存在多个匹配、查询失败或 SDK 查不到轨迹，保留元数据并标出关联状态。Cowork 使用各自嵌套的配置查询。
5. [Claude Science](../apps/server/src/sources/science.ts) 独立读取本地只读 SQLite 数据库。展示附件元数据，不打开附件文件。

## 定位缺失的内容

| 现象 | 检查方法 |
| --- | --- |
| 列表里找不到旧会话 | 点击“刷新来源”，在“本地只读”检查来源状态。尝试按 ID、工作目录或首条提示词搜索。正文索引失败时仍可检索摘要。 |
| 搜到 `ultracode`，却没有 Dynamic Work 标记 | 关键词来自用户文本。标记依赖 SDK 中的 `Workflow` 调用或会话目录下生成的脚本。 |
| 能看到运行，找不到 JS 文件 | 对照[脚本发现规则](../apps/server/src/protocol-impl-warp/workflow-files.ts)和[运行关联逻辑](../apps/server/src/protocol-impl-warp/workflows.ts)。脚本目录有歧义时跳过磁盘关联。仅展示 SDK 记录的源码或符合读取限制的本地脚本，不执行 JS。 |
| 子代理轨迹不完整 | 先在主会话选择对应的代理 ID。服务按代理分页查询，页面按工具调用 ID 关联已加载的结果。相同任务的不同代理各自保留独立轨迹。 |
| Desktop 只显示元数据 | 检查来源警告和详情中的关联状态。关联歧义时不会自动选取其他配置的同 ID 会话。 |

## 回归验证

在仓库根目录运行 README 中的 `check` 和 `build` 脚本。测试使用合成会话及临时数据库。重点用例包括[备份与多配置](../test/backupHistory.test.js)、[来源合并](../test/discovery.test.js)、[脚本读取](../test/dynamicWork.test.js)、[子代理轨迹](../test/workflowAgents.test.js)和[消息时间线](../test/timeline.test.js)。
