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
| `lint` / `lint:fix` | ESLint 检查应用、共享包、测试和夹具，后者写入可自动修复的改动 |
| `format:check` / `format` | Prettier 检查或统一排版工作区源码和配置，跳过构建产物和锁文件 |
| `check` | 按顺序检查格式、ESLint、TypeScript 和测试 |

端口可通过环境变量 `PORT` 指定，服务只绑定 IPv4 回环地址。用 Ctrl+C 停止。启动时建立会话索引，点击侧栏中的“刷新来源”重建索引。

## 查看轨迹

侧栏按完整工作目录分组。可折叠项目、拖动侧栏边缘调整宽度，或双击边缘恢复默认宽度。点击底部的“本地只读”查看各来源状态和筛选会话。外观按钮可切换浅色、深色和系统主题。

- **选择会话**　用 ⌘ K 或 Ctrl K 搜索标题、目录、分支、标签、ID、首条提示词和主会话的用户消息。空格分隔的词可以跨字段组合。输入 `ultracode` 可找启动提示，输入 `Dynamic Work` 或 `历史备份` 可找对应标记。方向键选择后按回车打开。刷新索引时会尝试保留当前会话和子代理。
- **阅读轨迹**　用户消息靠右，助手回复渲染 Markdown。点击活动行可展开工具参数、编辑前后片段、结果和原始 JSON。跨页结果在加载后按调用 ID 关联。⌘ F 或 Ctrl F 查找已加载的消息与活动，回车键和 Shift 加回车可切换匹配项。
- **查看详情**　右上角切换详情面板，底栏可切换主会话和子代理。详情显示可用的模型、元数据、子代理层级、涉及路径和已加载消息的 Token 用量。用量按 SDK 回复 ID 去重，缓存读写单独列出。时间、用量和正文以 SDK 实际返回为准。
- **查看 Dynamic Work**　选择会话后，轨迹顶部会展示关联的 JS 脚本目录、文件名和源码。可切换各次运行，复制目录或源码，展开查看完整内容。侧栏代码文件图标表示 SDK 主会话中有 `Workflow` 调用或会话目录中有生成脚本。仅提到关键词不会添加标记。
- **查看工作流子代理**　在主会话的“工作流子代理”中按任务进入独立会话。继承的“主会话请求”默认折叠，实际任务和执行过程按 SDK 顺序展示。成功确认的末尾 `StructuredOutput` 调用会显示为“子代理答复”，可查看原始调用和工具确认。失败或尚未配对的调用仍在工具活动中显示。即使任务相同，不同的代理 ID 仍保留独立轨迹。

会话顺序和分页以 SDK 返回的会话链为准。打开轨迹时，查看器从对应 JSONL 的父链补充已记录的全局与项目指令、Desktop Code Mode 注入内容、Skills 清单和 MCP Server 指令等。点击折叠标题可查看正文，轨迹内搜索可匹配标题和正文。没有记录的内容不会从当前配置补造。启动和刷新时仍只从 SDK 提取主会话的用户文本建立会话搜索索引，排除工具返回和助手消息。搜索接口仅返回匹配的会话 ID。

| 来源 | 读取范围 |
| --- | --- |
| Claude Code | 默认查询 `~/.claude/projects`。若进程显式指定另一个 `CLAUDE_CONFIG_DIR`，将其作为独立配置合并查询。排除 `~/.claude_qwen`，不扫描其他同级目录。通过 `listSessions()` 列出项目会话，再用 `getSessionInfo()` 确认未列出的候选 ID |
| Claude Code 历史备份 | 查看器项目根目录的 `<会话 UUID>.jsonl`，可配套 `<会话 UUID>/subagents/agent-*.jsonl`。同 ID 已在配置目录中发现时优先使用该会话 |
| Claude Desktop Code（第三方登录模式） | 读取 `~/Library/Application Support/Claude-3p/claude-code-sessions/` 的 JSON 元数据，按 `cliSessionId` 或 `sessionId` 关联 SDK 会话 |
| Claude Desktop Cowork | 在同一 Claude-3p 根目录下的 `local-agent-mode-sessions/` 查找嵌套的 `.claude` 目录。每个目录使用独立进程调用 SDK，避免配置互相影响 |
| Claude Science / CSP | 独立的只读 SQLite 来源。仅访问 `~/.csp/sandbox/home/.claude-science/orgs/*/operon-cli.db`，限定 `projects`、`frames`、`frame_messages`、`artifacts` 和 `artifact_versions` 五张表的允许列，不打开附件文件 |

历史备份无需导入个人 Claude 目录。添加或移除备份后点击“刷新来源”。只接受普通文件，忽略符号链接和硬链接。每次查询时将所需备份临时复制到私有 SDK 配置目录，保留修改时间，查询结束后清理。原始 JS 已丢失时，仍可从 SDK 工具调用和结果中还原当时记录的源码及路径。

Desktop 元数据仅提取会话标识、标题、工作目录与时间。Desktop Code 在 SDK 列表中找不到匹配项时，会用 `cliSessionId` 调用 `getSessionInfo()`。命中后，可在“全部”或 Desktop Code 中选择旧会话，按原 ID 查看消息和子代理。接续会话与旧会话独立展示。未命中、匹配有歧义或直查失败时仅展示元数据。查看器不读取 Claude-3p 的 `configLibrary` 或 Cowork 的 `.audit-key`。来源不可用时，其他来源仍可查看。

Dynamic Work 通过 SDK 历史中的 `Workflow` 调用 ID 关联启动结果。查询覆盖当前轨迹的全部消息，不受已加载页数影响。脚本文件仅取自当前 Claude 配置下 `projects/<项目>/<会话 ID>/workflows/scripts/`，仅接收普通的 `.js` 文件，跳过链接及超过 2 MiB 的文件。应用只展示源码，不执行脚本。列表中缺失的会话必须经 SDK 按 ID 确认才会加入索引。

内联脚本按运行时原文展示。若会话目录里的文件已修改，可以切换查看当前版本。外部脚本路径仅用于显示，缺少路径或源码时会明确提示。打开子代理后只显示与该代理的调用关联的脚本。

## 会话加载项

展开轨迹顶部的「会话加载项」可逐项查看历史记录。加载更多记录后，清单随轨迹更新。切换子代理时，轨迹内容随之切换，会话信息仍属于主会话。

| SDK 历史查询或补充来源 | 加载内容 | 展示位置 |
| --- | --- | --- |
| `listSessions`、`getSessionInfo` | `sessionId`、`summary`、`customTitle`、`firstPrompt` | 会话信息中的会话 ID、摘要、自定义标题、首条提示词 |
| 同上 | `cwd`、`gitBranch`、`tag`、`archived` | 工作目录、Git 分支、标签、归档状态 |
| 同上 | `createdAt`、`lastModified`、`fileSize` | 创建时间、更新时间、文件大小 |
| `listSubagents` | 子代理 ID 列表 | 会话信息、底栏轨迹选择器和详情面板 |
| `getSessionMessages`、`getSubagentMessages` | `type`、`uuid`、`session_id`、`message`、`parent_agent_id`、`parent_tool_use_id` | 当前轨迹消息与活动，按用户、助手、系统分组。展开可查看各字段，原轨迹保留 SDK 顺序 |
| 消息正文 | 模型、Token 用量、工具调用、服务端工具调用、工具结果、思考、已隐藏的思考、图片和文档 | 当前轨迹消息与活动。SDK 将正文声明为 `unknown`，其他内容块按实际类型列出，嵌套字段随消息展开 |
| 本地日志补充 | 注入指令、全局与项目指令、会话注入指令、系统提示词、沙箱指令、加载的指令、Hook 附加上下文 | 当前轨迹上下文及对应消息前的折叠项 |
| 本地日志补充 | Skills 清单、已调用的 Skills、MCP Server 指令、可用工具变更、可用代理变更、运行环境、模型信息、命令权限 | 当前轨迹上下文及对应消息前的折叠项 |
| 工作流调用和已保存脚本 | 运行信息、脚本路径和源码 | 轨迹顶部的 Dynamic Work 区域 |

「当前会话没有」表示在已读完的对应历史记录中未发现该项。分页尚未读完、读取失败或信息不足时会分别提示。SDK 没有固定的附件类型清单，查看器按[支持的上下文类别](packages/contracts/src/context.ts)检查，不使用当前机器的配置补写历史。

## 工作区与本地 API

根目录的 npm workspaces 负责安装依赖和调度构建。服务位于 `apps/server`，各来源适配器在 `src/sources` 中独立查询并交给索引合并。`packages/contracts` 只导出类型，供各端共享。

React 页面在 `apps/web`，通过 `@viewer/client-runtime` 的 `api`、`sessions` 和 `timeline` 子路径使用 HTTP 客户端、项目分组和消息转换。浏览器不加载 SDK 运行时代码。有关来源合并、索引和排查步骤，见[会话发现说明](docs/claude-local-session-discovery.md)。

- [protocol](packages/contracts/src/protocol/index.ts) 通过 `export type` 统一导出官方 SDK 的会话、消息和工具类型。两端用 `import type` 引用，类型随依赖版本更新。SDK 的 `SessionMessage.message` 保持 `unknown`，由[消息展示函数](packages/client-runtime/src/messages.ts)检查具体字段。
- [protocol-impl](apps/server/src/protocol-impl/index.ts) 直接导出 SDK 的 `listSessions`、`getSessionInfo`、`getSessionMessages`、`listSubagents` 和 `getSubagentMessages`，保留原始参数、返回值与错误。另导出 `BUILTIN_TOOL_NAMES` 和 `LEGACY_TOOL_NAME_ALIASES`，供界面识别旧工具名。
- [protocol-impl-warp](apps/server/src/protocol-impl-warp/index.ts) 按[组合查询接口](apps/server/src/protocol-impl-warp/types.ts)实现会话摘要、按 ID 直查、详情和分页查询。主会话包含系统消息，子代理 ID 必须属于当前会话。每次多取一条判断是否有下一页。
- [discovery.ts](apps/server/src/discovery.ts) 合并各来源，生成当前索引内有效的不透明 ID 和分页游标。[本地 API](apps/server/src/api.ts) 和 [Web 客户端](packages/client-runtime/src/api.ts) 共用[查看器类型](packages/contracts/src/viewer.ts)。浏览器不能指定文件路径、项目目录或 SDK 配置。

| 请求 | 结果 |
| --- | --- |
| `GET /api/sources` | 来源状态、数量、上次刷新时间及 SDK 工具名和别名 |
| `GET /api/search?term=ultracode` | 按 `term` 顺序返回每个词命中的用户正文会话 ID 数组，可传 1 至 32 个非空词，每词最长 512 个字符 |
| `GET /api/sessions?source=claude-code&offset=0&limit=100` | 来源可选，返回分页会话摘要，单页上限 200 |
| `GET /api/sessions/:id` | 详情，SDK 来源包含 `sdkInfo` 和 `subagents`，Science 包含 frames 和附件元数据 |
| `GET /api/sessions/:id/agents` | 在详情面板按需查询子代理摘要。每个代理最多取开头四条消息，返回可用的父代理、调用 ID、提示预览和模型。单条失败时保留代理 ID |
| `GET /api/sessions/:id/workflows` | 查询该会话的 Dynamic Work 运行与脚本，可用 `agentId` 限定子代理。仅使用当前索引的不透明 ID，不接受客户端指定文件路径 |
| `GET /api/sessions/:id/records` | 默认主会话，可选 `agentId` 与 `cursor`。返回 `items`、`nextCursor`、`done` 和 `pageSize`。每个 `sdk-message` 的 `message` 是完整的 SDK `SessionMessage` |
| `POST /api/refresh` | 重新发现会话，旧 ID 和游标随之失效 |

使用列表返回的 `id` 访问详情和记录。游标只适用于原会话和原子代理。参数无效返回 400，跨站请求返回 403，未知会话或子代理返回 404。服务不开放跨域访问。
