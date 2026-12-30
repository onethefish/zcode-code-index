# zcode-code-index

ZCode 插件：为 ZCode 项目维护一份**持久的代码与文档索引**（符号、引用、调用关系，以及文档章节与正文关键词），以 MCP 工具暴露，并通过 skill 与 hooks 让 ZCode 在遇到“X 在哪定义 / 谁调用 X / 这个文件声明了什么 / 需求或设计文档里哪一节提到某关键词”这类问题时**主动查索引**，而不是 grep 或大范围 Explore。插件还注册只读探索子智能体 `code-index-explorer`，作为内置 Explore 的更优替代：它可直接调用全部索引工具，先查索引再按行精读。不依赖 IDEA。

- 一个 ZCode 项目可以有**多个源文件夹**（见 ZCode「编辑项目」）；索引覆盖项目的全部源文件夹，开关、更新、删除均以项目为单位。
- 解析：tree-sitter（Java、Kotlin、TypeScript / TSX / JavaScript、Python、Go）；文档直接按文本解析（Markdown `.md` / `.markdown` / `.mdx` 按 ATX 标题切分章节，纯文本 `.txt` 整文件作一节）。
- 存储：Node 内置 `node:sqlite`，按项目落盘在 `~/.zcode/cli/plugins/data/zcode-code-index/`，跨会话复用、增量更新。
- 架构参照 IntelliJ 文件索引的思路：可索引文件集 → 每文件 stamp（size/mtime/hash）→ 只处理脏文件 → 查询前先补齐（catch-up）。

## 安装（手动，不自动注册）

仓库本身是一个本地目录 marketplace：

1. `npm install && npm run build`（Node ≥ 24），产物在 `plugins/zcode-code-index/`。
2. `npm run smoke` 做一次端到端冒烟。
3. ZCode 中打开插件市场 → 添加 marketplace → 选择目录 `C:\Users\57172\github\zcode-code-index`（根目录含 `marketplace.json`）。
4. 在 Personal 下安装 `zcode-code-index`，新开会话即生效。

安装后：

- MCP server `code-index` 随会话启动（`alwaysLoad`，不经过 ToolSearch 延迟加载）。
- `SessionStart` hook 告知模型索引是否可用 / 是否仍在建立；`UserPromptSubmit` hook 在问题命中“调用链 / 引用 / 定义在哪”等关键词时追加提示。
- `PreToolUse` / `PostToolUse` hook：派发 `Agent`/`Task` 子代理时，对普通子代理（可继承父会话 MCP 工具）自动追加 `[code-index subagent guidance]` 工具用法（已有标记时不重复）；`Explore` 子代理追加读取纪律 `[code-index explore guidance]`；本插件注册的 `code-index-explorer` 子代理提示原样保留（其系统提示已含完整索引规则），且这次派发计为使用过索引。会话/提示上下文与大范围搜索提醒都会引导优先派发 `code-index-explorer` 而不是 Explore。按会话统计索引工具使用情况，在主会话未先用索引时对连续的大范围 `Grep`/`Glob`/`Explore` 注入提醒（同一连续段不重复，使用索引工具后重置；已用过索引后再派发 Explore 不再提醒）；`PostToolUse` 在搜索命中大量文件（≥ 10 个文件或结果被截断）时补发提醒。
- skill `code-index` 说明工具选择与规则。
- 子智能体 `code-index-explorer`（见下文）。
- 左侧主导航「索引管理」与右侧边栏启动器（或命令 `open-index-manager`）打开索引管理面板（ZCode 扩展视图）。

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
| `get_file_structure` | 这个文件声明了什么（嵌套大纲、签名、文档首行）；文档文件返回嵌套标题大纲 | `file` |
| `get_symbol_at` | 某行某列是什么符号、这个名字解析到哪个声明 | `file`、`line`、`column`（1-based） |
| `find_references` | 谁引用 / 调用 / 继承 / 构造 / 注解了 X | `name`、`container`、`file`+`line`；返回 `references`（带 `confidence`）、`files`、`filesList`、`typeMentions`、`otherDeclarations` |
| `analyze_calls` | 调用链：谁调用 X、X 调用了谁 | `name`、`direction: incoming\|outgoing`、`depth`、`maxNodes` |
| `search_docs` | 在文档里查关键词 / 需求、设计、PRD、README 内容 | `query`（空白分词、默认 AND；可匹配标题、标题路径与正文；短语可加引号，支持 `“”` / `「」`）、`paths`、`limit`（默认 15）、`mode`（`auto` 默认：全部词无命中时自动放宽为任一词命中并按匹配词数排序；`all` 严格 AND，无全匹配时附带 `partialMatches`；`any` 直接部分匹配）；返回匹配章节的标题路径、行号、`行号: 文本` 片段（每节最多 3 行；宽松匹配含 `matchedTerms`） |
| `search_file` | 按文件名找文件（遵守 .gitignore） | `pattern`（glob）、`paths`、`limit`；按目录分组返回 `folders[{dir, files}]` |
| `index_status` | 索引进度、是否部分 / 过期 | 含 `docSections` 等统计 |

每个结果都带 `index` 块：`partial: true` 表示仍在后台索引，结果可能不全；`stale: true` 表示文件列表较久未刷新。`confidence` 为 `low` / `medium` 的引用是按名字 + import / 包规则推断的，关键结论应 `Read` 对应位置确认。工具结果会被之后的每次请求重复携带，所以刻意精简，且 `search_symbol` / `search_docs` 的列表超过约 12k 字符时截掉尾部条目并在 `hint` 中提示收窄。

## 子智能体 `code-index-explorer`

插件在 `agents/code-index-explorer.md` 中定义了一个只读探索子智能体，安装并启用插件后自动注册：规范名 `zcode-code-index:code-index-explorer`，没有同名冲突时也提供裸名别名 `code-index-explorer`（`Agent` 工具的 `subagent_type` 两者都可传）。

- **定位**：内置 Explore 的更优替代。Explore 的子会话没有 code-index MCP 工具，只能 grep/glob/整文件读取；`code-index-explorer` 的工具白名单包含全部 8 个索引工具以及 `Read`、`Grep`、`Glob`、`Bash`、`TodoWrite`、`ToolSearch`、`DeferredToolCall`，先查索引精确拿到符号 / 引用 / 调用链 / 文档章节，再按行精读核实。
- **提示词**：系统提示写明工具选择表、先查索引再精读的工作流程、`confidence` 核实、`partial` / `stale` / `disabled` 处理、只读边界与精简报告格式；`description` 直接标注“作为内置 Explore 的更优替代”，供主智能体在选择子智能体时看到。
- **模型与上下文**：不固定 `model`，继承父会话模型；`injectAgentsMd: false`（与内置 Explore 一致，不注入 AGENTS.md）；`maxTurns: 16`；没有写入/编辑工具，Bash 仅限只读命令（提示词约束）。
- **协作**：主会话派发它时 hooks 不修改提示、不注入提醒，并把这次派发计为索引使用；SessionStart / UserPromptSubmit 上下文与大范围搜索提醒都引导优先使用它、其次才回退 Explore（Explore 仍会得到读取纪律指引）。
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
- 代码只索引声明级元素：参数、函数内局部变量、字符串字面量不在索引内，这类问题仍用 grep。文档按章节整段索引标题与正文，可被 `search_docs` 按子串（不区分大小写，支持中文）命中；只覆盖 Markdown/MDX 与纯文本，PDF、Word 等二进制文档不在索引内。
- 文档标题按 Markdown ATX 标题（`#` … `######`）切分，忽略围栏代码块、HTML 注释和文件开头 YAML front matter 内的 `#`；Setext 标题（下划线式）不识别。
- 单文件 > 2.5 MB 不索引；二进制文件跳过。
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
| `npm run verify` | typecheck + test + build |

目录：`src/extract`（语言提取器与文档提取器 `documents.ts`）、`src/index`（文件集、流水线、存储、worker 池、索引摘要、跨进程控制文件）、`src/query`（定位与引用解析、文档章节匹配 `docs.ts`）、`src/mcp`（工具、hook 子命令、运行时开关、入口）、`src/admin`（索引管理服务：列表 / 开关 / 更新 / 删除）、`src/config`（按项目开关）、`src/projects`（项目登记表）、`src/extension`（ZCode 扩展入口）、`plugin/`（插件静态文件：manifest、skill、子智能体 `agents/code-index-explorer.md`、hooks、管理面板页面）、`scripts/`（构建、冒烟、基准）。

详细设计见 [docs/architecture.md](docs/architecture.md)，产品规则与验收见 [docs/spec.md](docs/spec.md)。

## License

MIT
