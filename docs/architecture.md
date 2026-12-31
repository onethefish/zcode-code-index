# 架构

## 目标

让 ZCode 自身具备“符号定义 / 引用 / 调用关系”的查询能力，不依赖 IDEA。参照 IntelliJ 文件索引的核心思路，但运行在 ZCode 插件运行时的边界内：

- MCP 进程按会话隔离、会话结束即被终止 → 索引必须落盘、可跨进程续跑。
- 多个会话可能同时打开同一工作区 → 单写者（文件锁）+ 多读者（WAL）。
- hook 进程优先走轻量入口 `hook.mjs`（无 MCP SDK 依赖、启动快）：Bash 直连 Node 调用，其余经 `advise-*`（POSIX sh）调用；Node 不可用时静默退出。

## 分层与依赖方向

```
plugin/            静态清单与提示层（manifest、.mcp.json、hooks.json、skill、子智能体 agents/、扩展视图页面）
src/mcp            会话进程：MCP server（10 个工具）、运行时开关 / 控制文件、hook 逻辑与轻量入口 hook-main（打包为 hook.mjs）
src/extension      ZCode 扩展入口（activate/deactivate、视图工具、命令）
   │ 依赖
src/admin          索引管理服务：列出 / 开关 / 更新 / 删除（与 MCP 进程共享锁与控制文件）；
                   大型未缓存索引的统计由独立 worker（summary-worker）计算，不阻塞扩展宿主主线程
src/query          定位符号、解析引用、引用查找、调用树、文档章节匹配与标题大纲、声明源码及项目文本查询
src/index          流水线：文件集扫描 → stamp 差分 → worker 索引 → SQLite；摘要、控制文件
src/config         按项目开关（settings.json：zcodeProjects + projects 镜像）
src/projects       ZCode 项目库只读解析（projects / project_roots）、项目上下文解析、登记表（projects.jsonl）
   │ 依赖
src/extract        tree-sitter 运行时与各语言提取器（纯函数：tree + source → FileIndexData）；
                   vue.ts 通过 prepare 钩子把 <template>/<style> 等屏蔽为等长空白后复用 TS/TSX 语法解析脚本，
                   再独立扫描模板引用；文档提取器 documents.ts（Markdown/MDX 按 ATX 标题切节、txt 整文件一节，纯文本处理不依赖 tree-sitter）
src/util           路径、日志、原子写
```

扩展宿主进程（常驻，单例）与每个会话的 MCP 进程相互独立：面板的索引更新在扩展进程内起 `IndexPipeline`（与 MCP 进程争用同一文件锁，单写者规则不变）；MCP 进程通过 2 秒一次的维护轮询感知 `settings.json` 开关与 `control.json` 删除请求，及时关闭数据库并释放锁。依赖只向下；`query` 通过流水线请求刷新，`extract` 不知道存储。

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
| Hook 提醒状态 | `<dataDir>/hook-state/<会话摘要>.json` | 仅用于控制提醒和去重。派发或状态查询会重置计数。新文件不含原始会话 ID、工具调用 ID 和工作目录。缺少会话 ID 时不跨调用累计。7 天过期清理 |
| 宿主用量 | `~/.zcode/cli/db/db.sqlite` 或 `ZCODE_SESSION_DB_PATH` | 只读三张用量表、会话父链和按需核对的工具位置。在独立 worker 中汇总。无写入、迁移或读写模式回退 |
| 插件分析 | `<dataDir>/usage.sqlite` | 首次选择开启才创建。独立于项目开关、索引和提醒状态。仅扩展视图可切换或清除 |

## 使用分析的数据流

1. 视图工具 `usage_report` 接受 1、7、30 天窗口。一次性 `usage-worker.mjs` 读取统计快照后退出。项目列表轮询和 MCP 调用不打开宿主会话库。`src/usage/host.ts` 使用只读连接、`query_only` 和读事务，限制等锁时间。对已知工具筛选后按 `(session_id, turn_id)` 分组，再分别关联轮次、主轮模型请求、首次完成后的各类工具。宿主的 `turn_usage` 以此组合为主键。模型或轮次表不兼容时仍显示可用指标。
2. `src/mcp/main.ts` 的统一入口只在开启时对实际响应分类。计量最终文本，嵌套 `calls.truncated` 也算截断。定位声明失败附带的附近候选与明确的歧义分开处理。只在内存比对文件、行、列、名称、类型组成的摘要。仅接受同一进程、同一轮、同一运行范围内，开始时间晚于候选返回的源码读取。最多缓存 256 个轮次范围，每组最多 256 个候选和 256 个成员。进程重启、开关变化或淘汰会使未完成关联失效。
3. MCP 优先从 `ctx.mcpReq._meta["com.zcode/request-context"]` 读取 `session_id`、`turn_id` 和 `runtime_scope`，兼容扁平元数据。Hook 使用载荷内的驼峰或下划线字段。用插件库中的随机密钥为会话与轮次组合计算 HMAC。返回面板的只有汇总，不传密钥或轮次标识。缺少 ID 时不使用目录、PID 或时间推断。
4. `UserPromptSubmit` 只记录规则类别，混合问题按流程、文档、收益/影响面（归入引用与调用）、其余符号类（引用或定义）、其他的优先级归入一类。按轮累计采用、命中、引导、提醒、尝试、派发和实际状态查询，未分类和关闭项目单列。既有 `PreToolUse` 提醒状态中的 `indexCalls` 不作为采用证据。
5. `src/usage/store.ts` 只写固定字段。MCP 将数值与枚举交给下一次事件循环写入，Hook 在短事务内写入。开关和清除操作更换记录代次，迟到的旧写入会丢弃。清除还会重置关联密钥。写入和切换时清理 7 天前的事件，报表始终排除过期记录。锁冲突或损坏时跳过统计，插件工具和 Hook 仍返回原结果。
6. `src/usage/navigation.ts` 在启用统计且有本机对应回调时才运行。按 HMAC 轮次、工具结果类别和回调时间筛选，再用宿主会话和工具调用 ID 连接 `tool_usage` 与 `part`，校验名称、完成状态和截断。SQLite 在内存中核验普通 Read 的制表符行号前缀是否连续，拒绝偏移或限行矛盾、行号跳跃、未编号输出和超过 1 MiB 的工具记录。只投影定位和计量字段，不将源码或对话正文交给 JS。相对路径以宿主会话目录解析，绝不按文件名后缀猜测。只计后续启动的同轮读取。候选按歧义调用去重，字节按 Read 去重。直接命中和原有按轮恢复率在缺失宿主位置时仍可用。停用后不再访问工具位置，重新开启或清除时重置核对起点。
7. `src/usage/families.ts` 按请求开始时间过滤 `model_usage`，以物理请求 `id` 去重，分别计量主会话的 `main_turn` 和子会话的 `subagent`。每个请求只能归入一条完整的 `session.parent_id` 父链。父链缺失、循环、角色或重复 ID 内容冲突则排除。以整组窗口内是否观察到索引查询分层，主轮数单列，绝不根据相近时间或共享 trace 推测问题归属。不累加父子耗时。该汇总独立于旧的同轮指标，不计算节省。
8. `pathMiss` 是 `search_text` 专有结果类别（载荷含 `pathMiss: true`）：`paths` 过滤连一个已索引文件都未匹配到时产生，与扫描过文件的真实 `empty` 分开计数，仍计入调用分母且不算命中。`pathMiss` 不是截断，不改变 `truncated` 与 `reasons`。`src/usage/report.ts` 在不改表结构的前提下按 `(at, rowid)` 顺序在内存遍历 `events`，对每个匿名轮次的首个可关联查询回调记录是否为 `empty`/`pathMiss`，再累计同轮后续查询回调次数与是否命中，得出 `firstEmpty`（turns、pathMissTurns、retried、laterHit、abandoned）。`hint` 与路径参数不写入 `usage.sqlite`。

## 事件顺序

```
扩展激活 / workbench.onDidChange
  ├─ 获取可见会话的工作目录，按项目去重，焦点项目优先
  ├─ 宿主只提供 visibleSessions 时，每隔约 2 秒检查一次可见会话
  └─ 新出现或布局变化的已启用项目依次执行后台更新，复用管理面板的任务

MCP 启动 / 每隔约 2 秒维护 / 工具调用 → 串行检查
  ├─ 解析当前项目、源文件夹和项目级开关，处理 control.json 删除请求
  ├─ 停用或仍待删除 → 关闭流水线并跳过建库
  └─ 启用 → 打开或复用流水线，源文件夹变化时按新布局重新打开

open()（扩展和 MCP 共用）
  ├─ 校验 index_version，不符则 clear()
  ├─ 上一进程失败的文件重置为 pending（每进程一次）
  └─ scheduleScan()                         ── 后台立即开始预热

tool call
  ├─ runtime.pipelineForTool() → 执行上述串行检查，停用时返回 state: "disabled"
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

优先级：`prioritize(paths)` 只对扫描清单中的路径立即检查，未列出的路径交给扫描器确认，stamp 变了就立刻入队并插队，不等下一次扫描；索引运行期间全局扫描最疏 2 分钟一次，避免与写库争抢主线程。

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
| `symbols` | 声明级符号含 name、kind、container、qualified_name、range、signature、doc、modifiers、has_body | name_lower、qualified_name、(file_id, line) |
| `java_types` | Java 字段声明位置的类型，以及局部变量或参数作接收者时调用点的类型，去除泛型参数。随文件重建或删除 | (file_id, line, col) |
| `refs` | 引用：name、kind（call/type/value/import/extends/implements/new/annotation）、range、receiver、container | (name_lower, kind)、(file_id, line) |
| `type_uses` | 纯类型提及按 (file_id, name_lower) 聚合计数 | name_lower |
| `imports` | file_id → module、items | (file_id, module) |
| `doc_sections` | 文档章节：title/title_lower、path/path_lower（标题面包屑）、level、line、end_line、content_start_line、content/content_lower | (file_id, line) |

0.10.0 使用 `INDEX_VERSION = "4"`。打开旧库时在写事务内复查并补齐 `symbols.has_body`，再按原有格式版本机制自动重建。Java、TypeScript、Kotlin、Go 提取器按语法节点记录方法或函数是否带体，解析错误或不支持的声明保留 NULL。来自同一模块的多条 import 在写入前合并。

## 引用解析（查询时）

不做类型检查，按名字 + 作用域规则打分：

- 同文件 +8；receiver 与声明容器同名 +4；方法 / 函数 +1。
- 语言家族可见性：Java/Kotlin 同包或显式 import 可见，否则 −100；Go 同目录可见、import 可见、未导出不可见；TS/JS/Vue/Python 相对 / 路径 import 匹配 +5、同目录 +2。
- 得分最高的声明为解析结果；差距不足时多个候选并列并给出 `confidence`。

Java 方法调用优先按声明查找。在字段所属文件解析类型，检查显式导入、同包和通配导入，再沿 `extends` / `implements` 查找最近的声明。继承遍历按类型去重，最多访问 64 个类型。已知字段的类型或外部基类找不到时，不将同名方法作为确定调用。无法推断的接收者表达式只能产生低置信候选。静态索引不做完整的重载选择或运行时分派。

调用树按调用点顺序深度优先展开。根占一个节点，每次添加子节点前先检查总预算和子节点上限。递归边与文件级调用均为计数的叶节点。每条关系保留最多三个 `via` 调用点及各自的 `confidence`。超出节点、调用点或候选数量限制时标记 `truncated`，指定深度本身是查询范围。

## 声明读取和文本检索

- 流水线固定源目录的真实路径，并缓存最近一次扫描的文件键。两个工具与索引 worker 共用 `source-file.ts`，在读取前核对根目录、真实路径、文件种类、大小、打开后文件身份，按预检长度读取并复查时间戳。项目内重定向的链接也跳过。
- `read_symbol` 严格匹配文件路径和容器后缀。同一相对路径出现在多个源根时要求明确路径。无文件且声明不唯一时只给索引候选。指定文件或匹配到唯一声明后，检查文件状态、原始字节哈希，并在异步读取后复查文件和符号。发现不一致时拒绝返回源码或大纲，必要时触发重新索引。行列从 1 开始，列按 UTF-16 计，结束列不包含在内。
- 歧义分支在裁剪到 8 项和字符预算前检查所有匹配。仅索引就绪、未过期且所有同名同类候选的标记已知、恰有一个带方法体时，优先列出该项并按预算附精确 `retry`。标记不证明继承或运行时分派。原查询仍返回歧义，重试走同一定位和校验路径。
- 声明定位与候选建议分开。仅按位置读取时选择最内层声明，落在类型内的成员间隙时给候选。名称或种类不能将方法内的位置改指到外层类型。无匹配时先按名称、容器和种类排序，再比较行列距离。建议不参与自动选择。
- 声明可完整返回时保留源码。超出默认读取预算且本次无法读全的类型改给直接可调用成员的行列大纲。容器和源码范围共同限定成员，排除嵌套类型的方法和同文件的其他类型。缺少可调用成员时退到其他直接成员。
- `includeCalls` 在确认函数、方法或构造器后调用同一个 `callTree`。SQLite 按文件、限定名、起止行列和引用种类筛选下游调用点，多取一个判断是否超过 64 个。深度 1，节点上限 9（包括根），每个调用点最多保留 2 个候选。结果省略重复的调用方路径。调用关系可使用源码之外的剩余空间，长方法为调用关系预留约三分之一总预算。最外层 `truncated` 标注源码，`calls.truncated` 单独标注关系。下游是静态索引中的候选，未逐个打开目标文件验证。
- `search_text` 在 MCP 入口校验整数类型、最小结果数及最小字符预算。工具层按合法区间限幅后再扫描，调整值计入返回预算。按清单做路径和扩展名过滤后，直接扫描 UTF-8 文件。按行取首个字面量命中，长行在命中周围保留片段。达到结果、字符、扫描文件数或字节上限后停止，返回截断原因。零命中时按 `paths` 是否匹配到文件（`pathFiles`，与受 `extensions` 影响的 `scanned` 分开计）、`maxChars`/`scanBudget` 原因和查询形态生成 `hint`；`pathFiles === 0` 且指定了非空 `paths` 前缀时附 `pathMiss: true`。`hint` 只在最终零命中时挂载，若超出 `maxChars` 会先移除 `hint` 再按既有预算规则收敛。两项工具都按实际紧凑 JSON 长度控制返回预算。

## 主动使用层

- `.mcp.json` 中 `alwaysLoad: true`：工具不进入 ToolSearch 延迟加载。
- 插件可选只读角色 `zcode-code-index:code-index-explorer` 可直接用 10 个索引工具。保留父模型、`injectAgentsMd: false` 和 `maxTurns: 16`。构建脚本原样复制角色定义，冒烟测试检查打包后的头部字段。按 [ZCode 字段说明](https://zcode.z.ai/cn/docs/subagents) 与 [子智能体设计](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/design/v2/tool/07-subagent.md)，轮数针对一次子智能体调用的内部查询循环。宿主的 `turnId` 是会话事件标识。一个标识下可观察到多次模型请求，工具调用数也不能推出内部循环计数。插件不计数也不中断宿主循环，具体宿主版本如何执行该配置未验证。
- skill 与 `SessionStart` 说明工具选择和委派范围，保留用户选择的角色。`UserPromptSubmit` 识别符号、文档、业务流程以及“去掉/下线/删除 + 收益/影响/代价”的影响面问题（归入 `reference` 类别）。关键方法和直接下游可一次读取，只需关系或缺上游才浅查 `analyze_calls`。复用大纲、路径和搜索结果，主链足以回答便停止。子报告默认简短给出结论、带行号的关键证据和重要缺口，详细程度服从用户要求。
- `PreToolUse`（matcher `Grep|Glob|Explore|Agent|Task|mcp__.*code-index.*`，另有 `Bash` 单独条目直连 `node hook.mjs pre-tool`）：
  - 任一个 code-index MCP 工具调用，或派发 `code-index-explorer` 子智能体（裸名 / 规范名）→ 重置本会话连续未使用索引计数与提醒标记（派发专用探索子智能体视为使用过索引，且不改写其提示）；
  - `Agent` / `Task` 派发 → 对其他子代理通过 `updatedInput` 在 `prompt` 末尾追加固定指引（`[code-index subagent guidance]` 标记，已有不重复；Explore 追加读取纪律 `[code-index explore guidance]`），子代理不依赖自身 hook 即可看到指引；该 hook 同时注册在工具事件上，子代理会话中的工具调用（宿主同样触发插件 hook 时）沿用同一套提醒与统计；
  - 工作区/目录级 `Grep`/`Glob` 或 `Explore` 派发 → 递增连续未使用索引计数（单文件路径及 `node_modules`/`.git`/`dist` 等未索引目录不计），达到 2 次且当前连续段未提醒 → 注入一次 `additionalContext` 提醒；同一连续段不重复，直到再次使用索引工具后重置。
  - `Bash` 命令先经 `looksLikeShellSearch` 快速预筛（无 `grep`/`rg`/`find` 字样直接返回，不读项目库和配置）；命中后用引号感知的分词器按 `;`/`&&`/`||`/`|` 切分命令段并跟踪段内 `cd`，跳过 `>` 重定向目标。递归 `grep -r`（`-r`/`-R` 或 `--recursive`）、默认递归的 `rg`、通配符/目录目标的普通 `grep` 与 `find` 起始目录按目录广搜处理；单文件目标、管道后无显式文件参数的 `grep`/`rg`（stdin 过滤）、不存在路径及未索引目录段不计入。识别到广搜后复用同一 `consecutiveSearchCalls` / `reminderShown` 状态机。
- `PostToolUse`（matcher `Grep|Glob` 走原包装器，matcher `Bash` 直连 `node hook.mjs post-tool`）：Grep/Glob 返回 `numFiles >= 10` 或 `truncated: true` 且当前连续段尚未提醒时补发一次提醒；`Bash` 中 `grep`/`rg`/`find` 命令结果含 `<persisted-output>` 或 `Output too large` 时同样补发一次 `large` 提醒（输出已超大即视为广搜证据，显式多文件目标也覆盖，非搜索命令由快速预筛跳过）。
- hooks 运行时：`src/mcp/hook-main.ts` 打包为独立的 `hook.mjs`，只依赖 `hooks.ts` 与 Node 内置模块，不加载 MCP SDK / zod / 工具实现，冷启动约 60ms。`Bash` 条目直接 `node "${CLAUDE_PLUGIN_ROOT}/hook.mjs" <kind>`，失败才回退 `sh run-hook.cmd advise-tool-*`，避免每次 shell 调用都承担 `sh → cmd → bash` 的多进程开销。四个 `advise-*` 脚本也优先执行存在的 `hook.mjs`，缺失时回退 `mcp-server.mjs hook …`；`mcp-server.mjs hook` 保留兼容。所有路径都在 `node` 缺失或异常时静默放行（`onError: allow`，脚本退出码 0）。

## 与 IntelliJ 的对照

| IntelliJ | 本插件 |
| --- | --- |
| `FileBasedIndex` 扩展 + `DataIndexer.map(FileContent)` | `LanguageExtractor.prepare(source)`（可选，`.vue` 屏蔽）+ `extract(tree, source, path)` |
| 可索引文件集（`IndexableFileSet`，排除规则） | `git ls-files` + 扩展名 + 大小 / 二进制过滤 |
| `IndexingStamp` / `ChangedFilesCollector` 增量 | size/mtime stamp 差分 + 查询触碰文件的即时 stat 校验 |
| dumb mode / `ensureUpToDate` | `ensureFresh`：小批量同步补齐，大批量后台 + partial |
| `MapReduceIndex` forward + inverted（mmap 文件） | SQLite 表 + 二级索引，按文件整体替换 |
| PSI 解析（精确） | tree-sitter + 名字 / 可见性打分（近似） |
