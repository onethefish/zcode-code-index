# zcode-code-index

ZCode 项目代码与文档索引插件。用声明、引用、调用关系和源码片段回答“入口在哪”“谁调用它”“业务流程如何执行”。也能在配置、SQL 和前端文件中查找业务词。插件自带 MCP 工具、skill、hooks 和可选的只读探索角色，安装后无需修改全局提示词或个人协作设置。不依赖 IDEA。

## 0.7.1

- `read_symbol` 读不全大型类型时返回成员大纲，定位失败时给出可重试的候选。核实关键方法可加 `includeCalls: true`，一起查看直接下游及调用点。
- `search_text` 自动限制整数上下文和过大的查询预算。例如传入 `context: 6` 仍会搜索，并报告 `adjusted.context: 5`。
- 可选角色 `code-index-explorer` 默认简短报告主链和证据。插件自带的技能与 hooks 引导按缺口查询、复用结果，保留用户选择的角色。
- 沿用 0.7.0 的索引格式 3，升级无需为本次修改重建索引。

### 0.7.0

- 新增 `read_symbol` 与 `search_text`，分别用于核对一个声明和查找项目文本。
- 调用树严格计算节点数，每个调用点附置信度。Java 优先沿字段声明类型和可定位的继承关系查找方法。
- 业务流程问题优先浅查主链。大纲可以仅返回指定类型及必要的父级。
- 索引格式升级到 3。已启用的项目首次打开旧索引时会自动重建，期间结果可能不完整。项目开关保留。

## 覆盖范围

- 一个 ZCode 项目可以有**多个源文件夹**（见 ZCode「编辑项目」）；索引覆盖项目的全部源文件夹，开关、更新、删除均以项目为单位。
- 解析：tree-sitter（Java、Kotlin、TypeScript / TSX / JavaScript、Python、Go）；文档直接按文本解析（Markdown `.md` / `.markdown` / `.mdx` 按 ATX 标题切分章节，纯文本 `.txt` 整文件作一节）。
- 存储：Node 内置 `node:sqlite`，按项目落盘在 `~/.zcode/cli/plugins/data/zcode-code-index/`，跨会话复用、增量更新。
- 架构参照 IntelliJ 文件索引的思路：可索引文件集 → 每文件 stamp（size/mtime/hash）→ 只处理脏文件 → 查询前先补齐（catch-up）。

## 安装与使用

需要 Node.js 24 或更高版本。仓库自带已打包目录 `plugins/zcode-code-index/`。在 ZCode 插件市场添加包含 `marketplace.json` 的仓库根目录，在 Personal 下安装 `zcode-code-index` 并新开会话。从源码构建时先运行 `npm ci` 和 `npm run verify`。

- MCP server `code-index` 配置了 `alwaysLoad`。左侧主导航、右侧边栏启动器或命令 `open-index-manager` 可打开「索引管理」。
- `SessionStart` 提示索引状态。`UserPromptSubmit` 识别定义、引用、调用链、文档和业务流程问题，例如“请帮我看看直播审核是如何执行的”。单独要求“执行 npm test”不会触发流程提示。
- 连续两次大范围 Grep、Glob 或 Explore 未使用索引，或搜索结果涉及至少 10 个文件、发生截断时，hooks 最多提醒一次。调用任一索引工具会重置提醒。已使用索引后的 Explore 派发不计入连续次数。

## 索引管理（按项目开关，支持多源文件夹）

「索引管理」面板列出 ZCode 的项目（名称、全部源文件夹、主源文件夹标记、目录缺失提示），以及不属于任何 ZCode 项目的独立文件夹/遗留索引目录，并显示每个项目的索引状态（已索引文件数、待处理、失败、符号数、引用数、文档章节数、占用空间、最近更新时间；更新中显示进度）：

面板只读取索引目录内的轻量统计缓存 `summary.json`（由索引写入方维护），扩展宿主主线程不会打开索引数据库；缓存缺失的大型索引由后台 worker（`summary-worker.mjs`）统计并回写，期间项目卡片显示“正在后台统计索引数据…”。

- 项目与源文件夹信息来自 ZCode 的本地项目库 `~/.zcode/v2/tasks-index.sqlite`（只读 `projects` / `project_roots` 表）。一个源文件夹还可能同时属于不同项目，因此索引目录与项目开关分开记录；单源文件夹项目继续使用原来的主源文件夹哈希目录。
- **开关**：按项目启用 / 关闭代码索引，默认开启，作用于该项目的**全部源文件夹**。切换立即写入 `<dataDir>/settings.json`（项目级 `zcodeProjects.<projectId>.enabled`，并在各源文件夹的 `projects.<rootKey>.enabled` 写镜像以兼容旧版与共享文件夹），无需重启 ZCode 或重开会话：
  - 关闭后，属于该项目的 MCP 进程在约 2 秒内关闭数据库、停止后台索引并释放写锁；所有索引工具返回 `disabled: true` / `state: "disabled"`，hooks 不再提示模型查索引（SessionStart 会说明该项目已关闭）。
  - 重新开启后，下次工具调用会惰性打开索引并按需增量补齐；已有索引数据保留复用。
  - 兼容 0.2.x 的按文件夹开关：没有项目级记录时，任一源文件夹被显式关闭即视为项目关闭。
- **更新索引**：立即扫描项目的全部源文件夹并增量补齐变化文件（索引不存在时创建；目录不存在的源文件夹跳过）；后台任务运行，面板显示扫描 / 索引 / 等待其他会话写入的进度。多会话同时写同一项目时沿用文件锁，只有一个进程实际写库。
- **删除索引**：关闭该项目的开关并删除该项目索引目录（`projects/<主源文件夹哈希>/index.sqlite*` 与 `index.lock`）。若某个会话仍持有数据库句柄（Windows 上无法直接删除），则写入同目录 `control.json`，对应 MCP 进程关闭自身句柄后完成删除；会话内下次调用时保持关闭状态，不会立刻重建。删除后保留项目项，重新打开开关并点「更新索引」即可重建。
- **多源文件夹索引与路径**：项目只有一个源文件夹时，工具返回的路径仍相对主源文件夹（与旧版一致）；项目有多个源文件夹时，所有文件路径以绝对路径形式存储与返回，结果里的 `index.roots` / `index_status.roots` 列出全部源文件夹。`file` 参数支持绝对路径，或 `<源文件夹名>/<相对路径>`；`paths` 过滤支持相对路径（应用到每个源文件夹）、`<源文件夹名>/...` 或绝对路径。
- **数据文件**：索引落在 `<dataDir>/projects/<key>/`（key = 主源文件夹路径哈希，含 `index.sqlite*` 与统计缓存 `summary.json`）；`<dataDir>/projects.jsonl` 记录最近打开过的文件夹；`<dataDir>/settings.json` 保存项目/文件夹开关；`<dataDir>/logs/index.log` 记录 MCP 与扩展面板的日志。`<dataDir>` 是 ZCode 提供给插件的 `ZCODE_PLUGIN_DATA`，与扩展入口的 `ctx.extension.dataPath` 相同。

## 工具

| 工具 | 回答的问题 | 关键参数 |
| --- | --- | --- |
| `search_symbol` | X 在哪定义、有哪些同名声明 | `query`（精确 → 前缀 → 包含）、`mode`、`kind`、`paths`、`limit`（默认 30）；命中精简为 `name`、去包名的 `container`、`file:line`、`signature` |
| `read_symbol` | 核实声明源码，可附直接下游 | `name` + 可选 `container`、`kind`、`file`，或 `file` + `line`，可加 `column`。支持 `includeCalls`、`maxLines`、`maxChars` |
| `search_text` | 查找字符串、配置键、SQL、前端文案等 | `query`、`paths`、`extensions`、`caseSensitive`、`limit`、`context`、`maxChars` |
| `get_file_structure` | 嵌套声明或文档标题大纲 | `file`。源码默认 `detail: "full"` 包含签名和文档首行，`"minimal"` 只保留名称、种类、起止行及层级。`kinds: ["method"]` 保留方法及祖先。`declarations` 是全文件声明总数 |
| `get_symbol_at` | 某行某列是什么符号、这个名字解析到哪个声明 | `file`、`line`、`column`（1-based） |
| `find_references` | 谁引用 / 调用 / 继承 / 构造 / 注解了 X | `name`、`container`、`file`+`line`；返回 `references`（带 `confidence`）、`files`、`filesList`、`typeMentions`、`otherDeclarations` |
| `analyze_calls` | 调用链：谁调用 X、X 调用了谁 | `name`、`direction: incoming\|outgoing`、`depth`、`maxNodes` |
| `search_docs` | 在文档里查关键词 / 需求、设计、PRD、README 内容 | `query`（空白分词、默认 AND；可匹配标题、标题路径与正文；短语可加引号，支持 `“”` / `「」`）、`paths`、`limit`（默认 15）、`mode`（`auto` 默认：全部词无命中时自动放宽为任一词命中并按匹配词数排序；`all` 严格 AND，无全匹配时附带 `partialMatches`；`any` 直接部分匹配）；返回匹配章节的标题路径、行号、`行号: 文本` 片段（每节最多 3 行；宽松匹配含 `matchedTerms`） |
| `search_file` | 按文件名找文件（遵守 .gitignore） | `pattern`（glob）、`paths`、`limit`；按目录分组返回 `folders[{dir, files}]` |
| `index_status` | 索引进度、是否部分 / 过期 | 含 `docSections` 等统计 |

## 示例与返回边界

以“直播审核执行流程”为例，先复用已有入口。未知入口时可以搜索文案或路由，按命中文件定位处理方法。以下名称仅用于演示。

```json
{"query":"直播审核","paths":["src"],"extensions":["vue","ts","java"],"context":1,"limit":5}
```

找到入口后，如果要核实关键判断和直接下游，可一次调用 `read_symbol`。

```json
{"name":"execute","container":"AuditService","includeCalls":true}
```

如果返回候选，先核对签名，再用候选的声明位置重试。大类大纲中的成员共用 `symbol.file`。

```json
{"file":"src/AuditService.java","line":42,"column":5,"name":"execute","kind":"method","includeCalls":true}
```

只看调用关系或还缺上游时，按需用 `analyze_calls`，从 `depth: 1`、`maxNodes: 12` 开始。不要重查已拿到的直接下游。

### 如何判断结果是否完整

- **声明源码**　`read_symbol` 的 `symbol` 表示完整声明位置，`startLine` / `endLine` 表示实际返回的 `source` 范围。行列从 1 开始，列按 UTF-16 计，结束列不包含在内。去除文件 BOM，CRLF 转 LF。默认最多 120 行，上限 400 行。源码不全时 `truncated: true`。文件内容与索引哈希不一致时拒绝返回源码并安排刷新。
- **大型类型**　类、接口、枚举等超出常规 120 行或 8000 字符预算，且本次无法读全时，返回 `mode: "outline"`、`truncated: true` 和 `reason`（`maxLines` 或 `maxChars`），省略源码。按声明顺序给至多 24 个直接可调用成员，没有时列其他直接成员。`outlineTruncated` 单独说明大纲是否省略成员。按行列选取具体方法即可。小类仍可预览，显式预算能容纳的类型仍可完整读取。
- **定位失败**　文件头、方法之间的空行、名称与位置矛盾或重名时，先看 `error`、`hint` 和至多 8 个 `candidates`。优先同名和附近的声明，指定文件后只在该文件建议。不会自动改读候选。`total` 仅统计原条件的匹配数，零匹配时仍可能有建议。多源项目遇到重名路径请使用返回的绝对路径。
- **直接调用**　`includeCalls` 默认关闭，只对函数、方法和构造器生效。`calls.targets` 给出完整声明静态推断的直接下游，最多 8 个，每个目标至多 3 个 `via` 调用点。调用点的行列属于当前 `symbol.file`，各有 `confidence`。即使源码被截断，调用点也可能在片段外。`calls.truncated` 和 `calls.reasons` 独立报告图上限（`graphLimit`，含最多解析 64 个调用点）和输出预算（`maxChars`）。空列表不能排除未解析的调用。
- **文本搜索**　`search_text` 按文件清单顺序扫描 UTF-8 文本，不建全文库。单行字面量最长 256 个字符，默认忽略大小写，每行仅返回首次命中的行列和片段。可用 `paths` 限目录或文件，`extensions` 如 `["sql","yml"]`。默认 30 行命中，上限 200 行。前后文 `context` 各 0–5 行。每次最多检查 5000 个文件或读取 64 MiB，`scanned` 为检查数，`skipped` 记录跳过原因，`reasons` 标注 `limit`、`maxChars`、`scanBudget` 或 `lineClipped`。结果不承诺全库命中总数。
- **搜索限幅**　`search_text` 将整数 `context` 限定为 0–5，将过大的 `limit` 和 `maxChars` 分别限制到 200、24000。`adjusted` 只记录调整过的参数及生效值。上下文还受文件边界与字符预算约束。非整数、非正 `limit` 或小于 512 的字符预算仍会被拒绝。
- **输出体积**　`read_symbol` 和 `search_text` 每次默认限制为 8000 个字符，`maxChars` 可选 512–24000，按紧凑 JSON 的 UTF-16 长度计算，包含元数据、转义和附带的调用关系。结果被截断时优先缩小范围。`search_symbol` / `search_docs` 保留约 12k 字符的列表预算。
- **调用与证据**　`maxNodes` 含根、递归叶和文件级节点，默认 200，上限 1000。每个 `via` 调用点有 `confidence`。静态推断无法确认运行时分派。外部基类缺失可能导致链路不完整，特别是 medium / low 的关系要核实。留意 `index.partial`（仍在索引）和 `index.stale`（清单较久未刷新）。

## 子智能体 `code-index-explorer`

插件在 `agents/code-index-explorer.md` 中定义了一个只读探索子智能体，安装并启用插件后自动注册：规范名 `zcode-code-index:code-index-explorer`，没有同名冲突时也提供裸名别名 `code-index-explorer`（`Agent` 工具的 `subagent_type` 两者都可传）。

- 定义中列出全部 10 个索引工具，沿用父会话模型，保留 `injectAgentsMd: false` 和 `maxTurns: 16`。按 [ZCode 子智能体说明](https://zcode.z.ai/cn/docs/subagents) 和 [CLI 设计文档](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/design/v2/tool/07-subagent.md)，该字段针对单次调用的内部查询循环。宿主 `turnId`、模型请求次数和工具调用次数不能直接互换。插件只提供配置和停止指引，无法据此保证最多 16 次请求或工具调用。
- 简单问题直接回答。委派时带上已知证据、文件范围和一个待核实问题。主链足以回答时停止，避免重复搜索和连续切片通读。必要时才用限范围的只读 Bash。
- 默认报告以一句结论开头，流程通常列 3–5 条关键事实及精确的 `file:line`，只补充影响判断的未确认项。600 字是建议篇幅，明确要求详细调查时按需展开。只读与篇幅均由角色指引约束。
- 派发 `code-index-explorer` 计为索引使用，hooks 保持提示原样。内置 Explore 无索引工具，仅收到读取范围提示。其他角色得到简短的工具建议，同一标记不重复追加。插件不自动派发任务或更换角色。
- **索引被关闭时**：工具返回 `disabled: true` / `state: "disabled"`，它会在报告中说明并回退到常规只读搜索（此时也可改用 Explore）。

## 工作方式

```
ZCode 会话启动
  └─ MCP server（stdio）
       ├─ 由工作目录反查 ZCode 项目库（projects/project_roots）→ 项目的全部源文件夹
       ├─ 读取 settings.json 中该项目的开关；关闭时不开库、不扫描，工具返回 disabled
       ├─ 打开项目索引 projects/<key>/index.sqlite（key = 主源文件夹路径哈希）
       ├─ scan：每个源文件夹 git ls-files（含 untracked，遵守 .gitignore）→ stat → 与 stamp 比较 → 脏文件入队
       │   └─ 非工作区 / 非 git：目录遍历兜底（忽略 node_modules、.git、dist …）
       ├─ index：worker 线程池（≤ 8）解析 + 提取 → 主线程批量写 SQLite
       │   └─ 每个进程持有文件锁轮转写库；其它进程只读（WAL）
       └─ query：先 ensureFresh（扫描到期则扫、小批量脏文件先补齐）再回答
           └─ 查询直接触碰的文件立即 stat 校验并优先重建，不等全局扫描
```

- **增量**：只重新解析 size/mtime 变化的文件；删除的文件级联清理。解析失败的文件保持失败直到文件变化（每个进程重试一次）。
- **并发**：worker 线程做解析/提取，主线程只做写库与查询；tree-sitter abort 时该 worker 退出并由池重启。
- **多源文件夹**：单源文件夹项目沿用相对路径；多源文件夹项目把各源文件夹文件以绝对路径（posix 形式）存进同一索引库，跨源文件夹的符号/引用/文件搜索合并返回；直接触碰的文件按绝对路径 stat 校验与重建。源文件夹在 ZCode 中被增删或主源文件夹变化后，运行中的 MCP 进程会在下一次维护轮询（约 2 秒）检测到并重建索引布局。
- **日志**：`<dataDir>/logs/index.log`（JSON lines）。设置 `ZCODE_CODE_INDEX_DEBUG=1` 同时输出到 stderr 并记录 debug 级。

## 限制

- tree-sitter 不做类型检查：同名符号靠 `container` / 文件 / 行号消歧；跨语言（例如 Kotlin 调 Java）的解析只在同一语言家族规则内推断。
- 代码只索引声明级元素：参数、函数内局部变量、字符串字面量不在索引内，这类问题可用 `search_text` 限定范围查找。文档按章节整段索引标题与正文，可被 `search_docs` 按子串（不区分大小写，支持中文）命中；只覆盖 Markdown/MDX 与纯文本，PDF、Word 等二进制文档不在索引内。
- 文档标题按 Markdown ATX 标题（`#` … `######`）切分，忽略围栏代码块、HTML 注释和文件开头 YAML front matter 内的 `#`；Setext 标题（下划线式）不识别。
- `read_symbol` 和 `search_text` 共用最近扫描的文件清单和单文件 2,500,000 字节上限。Git 通过 `ls-files` 列出已跟踪及未被忽略的未跟踪文件，非 Git 或 Git 不可用时按内置忽略目录遍历。新建文件或忽略规则变化可能要等下一轮扫描。拒绝越界路径，跳过链接重定向、非普通文件、二进制及无效 UTF-8。
- 首次打开大仓库需要几十秒到几分钟（ZCode 仓库 9.5k 文件约 15 s），期间查询返回部分结果。
- TypeScript 编译器精确解析（Phase 2）尚未实现。

## 开发

| 命令 | 作用 |
| --- | --- |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | vitest（提取器、流水线、worker 池、工具层） |
| `npm run build` | esbuild 打包 MCP server、worker 与扩展入口，复制语法 WASM 与面板页面，组装 `plugins/zcode-code-index/` |
| `npm run smoke` | 对构建产物做端到端冒烟（stdio JSON-RPC、真实 worker、重启复用、按项目禁用开关、Session/UserPrompt/PreToolUse/PostToolUse 四类 hook） |
| `npm run bench -- <projectDir> [--keep]` | 对真实仓库计时冷启动与查询；`BENCH_QUERIES` 可传 JSON 查询列表 |
| `npm run verify` | typecheck + test + build + smoke |

目录：`src/extract`（语言提取器与文档提取器 `documents.ts`）、`src/index`（文件集、流水线、存储、worker 池、索引摘要、跨进程控制文件）、`src/query`（定位与引用解析、文档章节匹配 `docs.ts`）、`src/mcp`（工具、hook 子命令、运行时开关、入口）、`src/admin`（索引管理服务：列表 / 开关 / 更新 / 删除）、`src/config`（按项目开关）、`src/projects`（项目登记表）、`src/extension`（ZCode 扩展入口）、`plugin/`（插件静态文件：manifest、skill、子智能体 `agents/code-index-explorer.md`、hooks、管理面板页面）、`scripts/`（构建、冒烟、基准）。

详细设计见 [docs/architecture.md](docs/architecture.md)，产品规则与验收见 [docs/spec.md](docs/spec.md)。

## License

MIT
