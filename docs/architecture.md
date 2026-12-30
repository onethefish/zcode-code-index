# 架构

## 目标

让 ZCode 自身具备“符号定义 / 引用 / 调用关系”的查询能力，不依赖 IDEA。参照 IntelliJ 文件索引的核心思路，但运行在 ZCode 插件运行时的边界内：

- MCP 进程按会话隔离、会话结束即被终止 → 索引必须落盘、可跨进程续跑。
- 多个会话可能同时打开同一工作区 → 单写者（文件锁）+ 多读者（WAL）。
- hook 进程里没有 Node 兜底 → hook 用 POSIX sh，Node 可用时才执行逻辑。

## 分层与依赖方向

```
plugin/            静态清单与提示层（manifest、.mcp.json、hooks.json、skill、子智能体 agents/、扩展视图页面）
src/mcp            会话进程：MCP server（8 个工具）、运行时开关 / 控制文件、hook 子命令
src/extension      ZCode 扩展入口（activate/deactivate、视图工具、命令）
   │ 依赖
src/admin          索引管理服务：列出 / 开关 / 更新 / 删除（与 MCP 进程共享锁与控制文件）；
                   大型未缓存索引的统计由独立 worker（summary-worker）计算，不阻塞扩展宿主主线程
src/query          定位符号、解析引用、引用查找、调用树、文档章节匹配与标题大纲（只读）
src/index          流水线：文件集扫描 → stamp 差分 → worker 索引 → SQLite；摘要、控制文件
src/config         按项目开关（settings.json：zcodeProjects + projects 镜像）
src/projects       ZCode 项目库只读解析（projects / project_roots）、项目上下文解析、登记表（projects.jsonl）
   │ 依赖
src/extract        tree-sitter 运行时与各语言提取器（纯函数：tree + source → FileIndexData）；
                   文档提取器 documents.ts（Markdown/MDX 按 ATX 标题切节、txt 整文件一节，纯文本处理不依赖 tree-sitter）
src/util           路径、日志、原子写
```

扩展宿主进程（常驻，单例）与每个会话的 MCP 进程相互独立：面板的索引更新在扩展进程内起 `IndexPipeline`（与 MCP 进程争用同一文件锁，单写者规则不变）；MCP 进程通过 2 秒一次的维护轮询感知 `settings.json` 开关与 `control.json` 删除请求，及时关闭数据库并释放锁。依赖只向下；`query` 不写库，`extract` 不知道存储。

## 状态所有者

| 状态 | 所有者 | 说明 |
| --- | --- | --- |
| 可索引文件集 | `IndexPipeline.scan`（内存，每次扫描重建） | 来自 `git ls-files`，无 git 时目录遍历；含支持语言的源码文件和 Markdown/MDX/txt 文档，排除二进制与超大文件 |
| 每文件 stamp（size / mtime / hash / status） | `IndexStore.files`（SQLite，持久） | 唯一事实来源；扫描与优先级检查都以它为准 |
| 符号 / 引用 / 类型引用 / import / 文档章节 | `IndexStore`（SQLite，持久） | 以文件为单位整体替换（`replaceFileData`）；文档章节存标题、标题路径、行范围与小写化正文副本供子串检索 |
| 行计数器 | `IndexPipeline.counters`（内存） | 由写路径的 delta 维护，打开时从库加载；`status()` 只读内存 |
| 进度 / 状态 | `IndexPipeline.indexing`（内存） | `status()` 产出 `scanning / indexing / ready / error` |
| 写权 | `<dataDir>/projects/<key>/index.lock` 文件 | 持锁者写库；15 分钟无心跳视为过期 |
| 每项目开关 | `<dataDir>/settings.json` | `zcodeProjects.<projectId>` 为项目级真值，`projects.<rootKey>` 为各源文件夹镜像；扩展面板写；MCP 进程与 hooks 读；缺失或损坏按开启处理 |
| 项目与源文件夹 | `~/.zcode/v2/tasks-index.sqlite`（`projects` / `project_roots`） | ZCode 拥有；插件只读（按文件 mtime 缓存）；按工作目录反查项目并优先匹配主源文件夹 |
| 延迟删除请求 | `<dataDir>/projects/<key>/control.json` | 面板写；MCP 进程在维护轮询中关闭自身句柄后删除索引文件并清除请求 |
| 管理任务进度 | `IndexAdminService.jobs`（扩展进程内存） | 面板轮询 `list_projects` 读取；任务结束保留最近结果 |
| 管理面板统计缓存 | `<dataDir>/projects/<key>/summary.json` | `IndexPipeline` 在扫描 / 索引（节流）/ 结束 / 关闭时写入；记录 `index.sqlite` 与 WAL 的 size/mtime 签名；`IndexAdminService` 只读它，不打开索引库；缓存缺失且库较大时由 `summary-worker.mjs` 后台计算并回写 |
| 预工具 hook 会话统计 | `<dataDir>/hook-state/<session>.json` | `PreToolUse` 写入本会话索引工具调用次数、连续未使用索引的大范围搜索次数、当前连续段是否已提醒；`PostToolUse` 读取后按需补发提醒；7 天过期清理 |

## 事件顺序

```
open()
  ├─ 校验 index_version，不符则 clear()
  ├─ 上一进程失败的文件重置为 pending（每进程一次）
  └─ scheduleScan()                         ── 后台立即开始预热

tool call
  ├─ runtime.pipelineForTool()
  │    ├─ 解析项目上下文：工作目录 → ZCode 项目（全部源文件夹 / 项目级开关）或独立文件夹
  │    ├─ 项目源文件夹 / 主源文件夹变化 → 关闭旧流水线，按新布局惰性重建
  │    ├─ 应用 control.json（删除请求 → 关闭流水线、删除索引文件）
  │    ├─ 项目被关闭 → 关闭流水线并返回 null → 工具返回 state: "disabled"
  │    └─ 开启 → 惰性 open()（首次调用才打开）
  └─ ensureFresh()
       ├─ 扫描到期 → scheduleScan()；已有扫描在跑 → 等它结束
       ├─ pending ≤ 2000 → waitUntilComplete（查询前补齐）
       └─ 返回 status（partial / stale 由调用方带给模型）

scan (doScan)
  ├─ 逐源文件夹列文件 + stat（多源文件夹：路径存为绝对 posix 路径；单源文件夹：保持相对路径）
  ├─ 合并去重（嵌套/重叠源文件夹只保留一份）
  ├─ 与 stamps 比较 → dirty（新增或 size/mtime/lang 变化）、removed
  ├─ 一个事务：删 removed（级联）、upsert dirty 为 pending
  └─ scheduleIndexing()

indexing (runIndexing)
  ├─ 取锁（非本进程且持有者存活 → 退出，等对方）
  ├─ 循环：pendingFiles（优先级路径优先）→ 分批 24 个 → 池执行
  │    worker: 读 → 二进制检查 → 解析 → 提取 → 结果 + hash（从不抛出）
  │    主线程: 一个事务写一批；失败则逐文件重试，坏文件标 error
  │    后台期间每 30 秒做一次 wal_checkpoint(PASSIVE)，并节流刷新 summary.json
  ├─ 直到无 pending 或 20 轮
  └─ 写 indexed_at，wal_checkpoint(TRUNCATE)，刷新 summary.json，无 pending 时释放锁
```

优先级：`prioritize(paths)` 直接 `stat` 这些文件，stamp 变了就立刻入队并插队，不等下一次扫描；索引运行期间全局扫描最疏 2 分钟一次，避免与写库争抢主线程。

## worker 池

- 固定大小 `min(8, cpus - 1)`，任务批 24 个文件，每 worker 同时最多 2 批在途（1 批在算、1 批排队）。
- 结果通过 `postMessage` 传回（结构化克隆），附带 `batchMs`（worker 自身耗时）与 `ipcMs`（传输耗时），用于定位瓶颈。
- worker 遇到 tree-sitter abort（`Aborted()` 等）→ 上报结果并标记 `exiting` → 退出；主线程收到后立即把该槽位置空并重启一个 worker，避免把下一个任务发给正在退出的线程。
- 全部 worker 死亡且无法重启 → 退化为当前线程内联索引，保证不中断。
- worker 的 stdout 被丢弃（主进程 stdout 是 JSON-RPC 通道），stderr 手工转发。

## 存储结构

`node:sqlite`，WAL，`synchronous = NORMAL`，`wal_autocheckpoint = 0`（Windows 上自动 checkpoint 让批量写入慢 5 倍），改为索引过程中每 30 秒 `wal_checkpoint(PASSIVE)` 一次、每轮结束 `wal_checkpoint(TRUNCATE)` 一次，并设 `journal_size_limit = 256MB`，避免进程被强杀时遗留数 GB 的 WAL（下次打开会触发漫长的 WAL 恢复）。

| 表 | 内容 | 索引 |
| --- | --- | --- |
| `files` | path（项目相对、posix）、lang、package、size、mtime_ms、content_hash、status、error | path UNIQUE |
| `symbols` | 声明级符号：name、kind、container、qualified_name、range、signature、doc、modifiers | name_lower、qualified_name、(file_id, line) |
| `refs` | 引用：name、kind（call/type/value/import/extends/implements/new/annotation）、range、receiver、container | (name_lower, kind)、(file_id, line) |
| `type_uses` | 纯类型提及按 (file_id, name_lower) 聚合计数 | name_lower |
| `imports` | file_id → module、items | (file_id, module) |
| `doc_sections` | 文档章节：title/title_lower、path/path_lower（标题面包屑）、level、line、end_line、content_start_line、content/content_lower | (file_id, line) |

`INDEX_VERSION` 变化时整个库清空重建。

## 引用解析（查询时）

不做类型检查，按名字 + 作用域规则打分：

- 同文件 +8；receiver 与声明容器同名 +4；方法 / 函数 +1。
- 语言家族可见性：Java/Kotlin 同包或显式 import 可见，否则 −100；Go 同目录可见、import 可见、未导出不可见；TS/JS/Python 相对 / 路径 import 匹配 +5、同目录 +2。
- 得分最高的声明为解析结果；差距不足时多个候选并列并给出 `confidence`。

调用树在引用解析之上做 BFS（去环、节点预算），`via` 记录调用点。

## 主动使用层

- `.mcp.json` 中 `alwaysLoad: true`：工具不进入 ToolSearch 延迟加载。
- 子智能体 `agents/code-index-explorer.md`：只读探索子智能体，工具白名单为 8 个索引工具 + Read / Grep / Glob / Bash / TodoWrite / ToolSearch / DeferredToolCall，继承父模型、`injectAgentsMd: false`、`maxTurns: 16`；系统提示内置工具选择、按行精读、confidence 核实、disabled 回退与报告格式，定位为 Explore 的更优替代。插件启用后由 ZCode 注册为 `zcode-code-index:code-index-explorer`（无冲突时有裸名 `code-index-explorer`）。
- skill `code-index`：工具选择表、规则（先查索引、消歧、partial/stale、confidence 限制、代码仅声明级、文档关键词用 `search_docs`）与子智能体派发指引（优先 `code-index-explorer`，Explore 需先给精确路径与行号范围）。
- `SessionStart`：根据索引库是否存在提示“索引可用 / 正在建立”，并同时指向代码工具、`search_docs` 与优先派发 `code-index-explorer`。
- `UserPromptSubmit`：问题命中调用链 / 引用 / 定义关键词，或命中文档 / 需求 / PRD / README 等文档关键词时追加 `additionalContext`。
- `PreToolUse`（matcher `Grep|Glob|Explore|Agent|Task|mcp__.*code-index.*`）：
  - 任一个 code-index MCP 工具调用，或派发 `code-index-explorer` 子智能体（裸名 / 规范名）→ 重置本会话连续未使用索引计数与提醒标记（派发专用探索子智能体视为使用过索引，且不改写其提示）；
  - `Agent` / `Task` 派发 → 对其他子代理通过 `updatedInput` 在 `prompt` 末尾追加固定指引（`[code-index subagent guidance]` 标记，已有不重复；Explore 追加读取纪律 `[code-index explore guidance]`），子代理不依赖自身 hook 即可看到指引；该 hook 同时注册在工具事件上，子代理会话中的工具调用（宿主同样触发插件 hook 时）沿用同一套提醒与统计；
  - 工作区/目录级 `Grep`/`Glob` 或 `Explore` 派发 → 递增连续未使用索引计数（单文件路径及 `node_modules`/`.git`/`dist` 等未索引目录不计），达到 2 次且当前连续段未提醒 → 注入一次 `additionalContext` 提醒；同一连续段不重复，直到再次使用索引工具后重置。
- `PostToolUse`（matcher `Grep|Glob`）：返回 `numFiles >= 10` 或 `truncated: true` 且当前连续段尚未提醒时补发一次提醒。
- hooks 为 POSIX sh：`run-hook.cmd`（cmd/sh 多语言启动器）→ `advise-*` 脚本 → 有 `node` 时调用 `mcp-server.mjs hook …`，否则 `advise-session` / `advise-prompt` 输出静态提示、`advise-tool-pre` / `advise-tool-post` 静默；任何失败都静默放行（`onError: allow`，退出码 0）。

## 与 IntelliJ 的对照

| IntelliJ | 本插件 |
| --- | --- |
| `FileBasedIndex` 扩展 + `DataIndexer.map(FileContent)` | `LanguageExtractor.extract(tree, source)` |
| 可索引文件集（`IndexableFileSet`，排除规则） | `git ls-files` + 扩展名 + 大小 / 二进制过滤 |
| `IndexingStamp` / `ChangedFilesCollector` 增量 | size/mtime stamp 差分 + 查询触碰文件的即时 stat 校验 |
| dumb mode / `ensureUpToDate` | `ensureFresh`：小批量同步补齐，大批量后台 + partial |
| `MapReduceIndex` forward + inverted（mmap 文件） | SQLite 表 + 二级索引，按文件整体替换 |
| PSI 解析（精确） | tree-sitter + 名字 / 可见性打分（近似） |
