# Claude 本地轨迹查看器

浏览本机 Claude Code、Claude Desktop Code 和 Cowork 会话。Node 服务通过 [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript) 的只读历史接口获取会话链，Web 端按 SDK 顺序显示主会话、子代理、系统消息、工具调用和结果。查看历史不会发起模型请求或修改会话。

## 本地运行

需要 Node.js **22.13.0 或更高版本**，Claude Science 使用内置的 `node:sqlite`。在项目根目录用 npm 安装锁文件中的依赖，然后按需运行下列 npm 脚本。服务端和隔离查询进程使用 Node 内置的 TypeScript 类型擦除功能，Web 端使用 Vite 编译 TSX。

| 脚本 | 用途 |
| --- | --- |
| `dev` | 在 [127.0.0.1:4399](http://127.0.0.1:4399) 启动 API 和 Vite 开发页面 |
| `typecheck` | 分别按 Node 和浏览器配置严格检查 TypeScript，包含共享类型 |
| `build` | 先执行类型检查，再将生产页面构建到 `apps/web/dist/` |
| `start` | 构建后在 [127.0.0.1:4400](http://127.0.0.1:4400) 提供页面和 API |
| `test` | 运行 Node 测试，使用隔离的合成 SDK 会话及 SQLite 数据库 |

端口可通过环境变量 `PORT` 指定，服务只绑定 IPv4 回环地址。用 Ctrl+C 停止。启动时建立会话索引，点击“手动刷新来源”重建索引。

## 查看轨迹

在“本机会话”按来源筛选，选中会话后可展开“会话元数据”查看工作目录、Git 分支、标签及 SDK 返回的会话信息。若 SDK 找到了子代理，“查看轨迹”下拉框可切换主会话和各条子代理轨迹，每次切换从第一页开始。消息卡片中的 JSON 是 SDK 返回的消息对象。系统事件有时只含标识和时间。

会话内容和顺序以 SDK 返回的会话链为准。查看器不遍历或逐行解析 JSONL，不补读孤立记录、损坏行、工作流日志或 Cowork 审计事件。SDK 缺少的字段会留空或显示提示。

| 来源 | 读取范围 |
| --- | --- |
| Claude Code | 默认使用 SDK 的本机配置，支持进程的 `CLAUDE_CONFIG_DIR`。通过 `listSessions()` 列出项目会话 |
| Claude Desktop Code（第三方登录模式） | 读取 `~/Library/Application Support/Claude-3p/claude-code-sessions/` 的 JSON 元数据，按 `cliSessionId` 或 `sessionId` 关联 SDK 会话 |
| Claude Desktop Cowork | 在同一 Claude-3p 根目录下的 `local-agent-mode-sessions/` 查找嵌套的 `.claude` 目录。每个目录使用独立进程调用 SDK，避免配置互相影响 |
| Claude Science / CSP | 独立的只读 SQLite 来源。仅访问 `~/.csp/sandbox/home/.claude-science/orgs/*/operon-cli.db`，限定 `projects`、`frames`、`frame_messages`、`artifacts` 和 `artifact_versions` 五张表的允许列，不打开附件文件 |

Desktop 元数据仅提取会话标识、标题、工作目录与时间。Desktop Code 在 SDK 列表中找不到匹配项时，会用 `cliSessionId` 调用 `getSessionInfo()`。命中后，可在“全部”或 Desktop Code 中选择旧会话，按原 ID 查看消息和子代理。接续会话与旧会话独立展示。未命中、匹配有歧义或直查失败时仅展示元数据。查看器不读取 Claude-3p 的 `configLibrary` 或 Cowork 的 `.audit-key`。来源不可用时，其他来源仍可查看。

“单 Workflow”保留独立入口，在浏览器中打开单个工作流 JSON，展示脚本、阶段、日志、结果和原始顺序的进度。文件无需上传。

## 工作区与本地 API

根目录的 npm workspaces 负责安装依赖和调度构建。服务位于 `apps/server`，各来源适配器在 `src/sources` 中独立查询并交给索引合并。`packages/contracts` 只导出类型，供各端共享。

React 页面在 `apps/web`，通过 `@viewer/client-runtime` 的 `api`、`messages` 和 `workflow` 子路径使用 HTTP 客户端、消息转换和本地工作流读取。浏览器不加载 SDK 运行时代码。

- [protocol](packages/contracts/src/protocol/index.ts) 通过 `export type` 统一导出官方 SDK 的会话、消息和工具类型。两端用 `import type` 引用，类型随依赖版本更新。SDK 的 `SessionMessage.message` 保持 `unknown`，由[消息展示函数](packages/client-runtime/src/messages.ts)检查具体字段。
- [protocol-impl](apps/server/src/protocol-impl/index.ts) 只导出 SDK 的 `listSessions`、`getSessionInfo`、`getSessionMessages`、`listSubagents` 和 `getSubagentMessages`，保留原始参数、返回值与错误。
- [protocol-impl-warp](apps/server/src/protocol-impl-warp/index.ts) 按[组合查询接口](apps/server/src/protocol-impl-warp/types.ts)实现会话摘要、按 ID 直查、详情和分页查询。主会话包含系统消息，子代理 ID 必须属于当前会话。每次多取一条判断是否有下一页。
- [discovery.ts](apps/server/src/discovery.ts) 合并各来源，生成当前索引内有效的不透明 ID 和分页游标。[本地 API](apps/server/src/api.ts) 和 [Web 客户端](packages/client-runtime/src/api.ts) 共用[查看器类型](packages/contracts/src/viewer.ts)。浏览器不能指定文件路径、项目目录或 SDK 配置。

| 请求 | 结果 |
| --- | --- |
| `GET /api/sources` | 来源状态、数量和上次刷新时间 |
| `GET /api/sessions?source=claude-code&offset=0&limit=100` | 来源可选，返回分页会话摘要，单页上限 200 |
| `GET /api/sessions/:id` | 详情，SDK 来源包含 `sdkInfo` 和 `subagents`，Science 包含 frames 和附件元数据 |
| `GET /api/sessions/:id/records` | 默认主会话，可选 `agentId` 与 `cursor`。返回 `items`、`nextCursor`、`done` 和 `pageSize`。每个 `sdk-message` 的 `message` 是完整的 SDK `SessionMessage` |
| `POST /api/refresh` | 重新发现会话，旧 ID 和游标随之失效 |

使用列表返回的 `id` 访问详情和记录。游标只适用于原会话和原子代理。参数无效返回 400，跨站请求返回 403，未知会话或子代理返回 404。服务不开放跨域访问。
