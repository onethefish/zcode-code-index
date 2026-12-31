# 产品规格（spec）

## 定位

ZCode 自带的代码与文档索引能力：对 ZCode 项目（可包含多个源文件夹）建立符号 / 引用 / 调用关系索引，并索引 Markdown / 纯文本文档的章节与正文（标题大纲、关键词检索），模型在需要时**主动**查询，减少 grep 与大范围 Explore。不依赖 IDEA 或其 MCP。

## 规则

1. **持久与增量**：索引按项目落盘，key 为主源文件夹路径哈希；项目与其全部源文件夹来自 ZCode 本地项目库（`~/.zcode/v2/tasks-index.sqlite` 的 `projects` / `project_roots`，只读），找不到项目时退化为单文件夹项目。会话重启复用；根据 stamp（size / mtime / 语言）变化重新解析，内容校验失败可触发单文件刷新；删除的文件级联清理。
2. **查询前补齐**：任何工具调用前先 `ensureFresh`——扫描到期则扫描，待处理文件 ≤ 2000 时同步补齐后再回答；更大量在后台继续，结果标 `index.partial: true`。
3. **触碰即校验**：`get_file_structure` / `get_symbol_at` / `read_symbol`（指定文件时）只对扫描清单内的目标文件优先检查，变了就立刻重建该文件，不等全局扫描。
4. **失败不空转**：解析失败（含 tree-sitter abort）的文件保持 `error` 直到文件变化；每个进程启动时重试一次。单批写入失败逐文件重试，不阻塞队列。
5. **单写多读**：同一项目同一时刻只有一个进程写库（文件锁）；所有进程可读。
6. **诚实标注**：结果附 `index` 块（state、partial、stale、progress）；引用解析附 `confidence`；同名声明列入 `otherDeclarations`。
7. **主动使用**　工具配置 `alwaysLoad`。插件随包提供 skill、hooks 和可选只读角色 `zcode-code-index:code-index-explorer`，尊重用户的角色选择。业务流程问题优先复用证据，浅查调用主链，再核实关键方法；去掉/下线/删除的收益与影响面问题提示用 `find_references`、`search_symbol`、`search_docs`。派发任务时限制范围、标明证据与缺口。内置 Explore 只追加阅读建议，其他角色附加简短工具指引，插件自己的角色保留原提示。连续两次广搜（含 `Bash` 内递归 `grep`/`rg`/`find`，排除单文件、stdin 管道过滤与未索引目录）或一次大结果（含 Bash 输出转存）提醒一次，使用工具后重置。关闭索引后仅会话开始说明状态。
8. **边界**：代码只索引声明级元素；不做类型检查；Vue SFC 只解析 `<script>` / `<script setup>`（TS / TSX / JS）与 `<template>`，不索引 `<style>` 和自定义块，模板只记录引用的脚本绑定（组件标签、事件处理器、指令 / 绑定表达式、插值），`v-for` / `v-slot` 局部变量与未在脚本声明或导入的名字不记录；Options API 成员、`defineProps` / `defineOptions` 与组件级符号（`defineOptions` / `name` 选项或文件名）计入符号。文档索引 Markdown（`.md`/`.markdown`/`.mdx`，按 ATX 标题切分章节，忽略围栏代码块、HTML 注释与开头 YAML front matter）与纯文本（`.txt`，整文件一节），不索引 PDF/Word 等二进制文档；单文件 > 2.5 MB 不索引；二进制跳过；使用 Git 清单过滤被忽略的未跟踪文件，无 Git 时沿用目录遍历规则。
9. **按项目开关与管理**：每个项目默认开启，可在扩展视图「索引管理」中关闭 / 重新开启，作用于该项目的全部源文件夹；开关持久化在 `<dataDir>/settings.json`（项目级 `zcodeProjects.<projectId>`，并镜像到各源文件夹 `projects.<rootKey>`；无项目级记录时兼容旧的按文件夹开关，任一文件夹关闭即项目关闭）。关闭时该项目不建立也不使用索引（MCP 工具返回 `disabled: true` / `state: "disabled"`，hooks 不再提示查索引，已打开的后台流水线在约 2 秒内关闭并释放锁）；重新开启后，当前可见或已有 MCP 会话的项目自动恢复索引。面板可按项目主动「更新索引」（立即扫描全部源文件夹并增量补齐）与「删除索引」（同时关闭开关；数据库被会话占用时通过同目录 `control.json` 延迟到该进程释放后删除）。不属于任何 ZCode 项目的独立文件夹按单文件夹项目管理，遗留索引目录显示为可删除的「未关联索引」。
10. **多源文件夹**：单源文件夹项目的文件路径保持相对主源文件夹；多源文件夹项目把全部源文件夹的文件以绝对路径（posix）存进同一索引库，跨源文件夹合并查询；`file` 接受绝对路径或 `<源文件夹名>/<相对路径>`，`paths` 过滤支持相对路径（作用于每个源文件夹）、`<源文件夹名>/...` 或绝对路径；结果 `index.roots` / `index_status.roots` 列出全部源文件夹（仅多源文件夹时出现在 `index` 块）。项目源文件夹变化时运行时在维护轮询中检测并重建流水线。
11. **结果体积有界**：工具结果进入上下文后会随之后的每次请求重复携带，所以结果刻意精简（`search_symbol` 命中不重复输出 `qualifiedName` / `modifiers` / `id` / `column`，`container` 去掉文件包名前缀；`search_docs` 每节最多 3 行 `行号: 文本` 片段、每行截到 160 字符；`search_file` 按目录分组；大纲叶子不带空 `children`），且 `search_symbol` / `search_docs` 的列表序列化超过约 12k 字符时截掉尾部（最不相关）条目并在 `hint` 中提示收窄。
12. **自动建库**。扩展激活时和工作台可见会话变化时，按项目去重并依次更新新打开的已启用项目，优先处理焦点项目。MCP 会话启动也主动打开当前项目的索引。首次建库无需调用工具，未打开的历史项目不会批量建库。

## 接口

MCP server `code-index`（stdio，Node ≥ 24），工具：

- `search_symbol(query, mode?, kind?, paths?, limit?)` → `symbols[{name, kind, container?, file, line, endLine?, signature, doc?}], total, truncated, index`（`container` 去掉文件包名前缀，可直接回传给 `container` 入参——按后缀匹配；`limit` 默认 30，序列化超过约 12k 字符时截掉尾部并在 `hint` 提示）
- `read_symbol(name?, container?, file?, line?, column?, kind?, maxLines?, maxChars?, includeCalls?)` 接受声明名称或文件与行号。行列从 1 开始。范围非法、路径冲突、索引或哈希不符时不返回源码。
  - 源码结果含 `symbol, startLine, endLine, source, truncated`。默认最多 120 行，上限 400 行。精确方法和小类型支持部分预览，能完整容纳的类型仍返回全文。
  - 类型超过默认行数或字符预算且本次无法完整返回时，给 `mode: "outline", symbol, reason, truncated: true, outline[{name, kind, line, column, endLine}], total, outlineTruncated, hint`。优先直接可调用成员，无可调用成员时列其他直接成员。上限 24 项，按 `symbol.file` 和成员行列读取。
  - 定位歧义或未命中给 `error, candidates, total, truncated, hint`。`total` 只计原条件匹配数。至多 8 项，歧义时给匹配项，未命中时建议同名或附近声明。有文件约束时不跨文件。按候选的 file、line、column、name 和 kind 消歧，预算允许时附签名。
  - 候选可含 `hasBody`，缺失表示未知。完整就绪的索引中，同名同种类匹配只有一个带体、其余均确认无体时，预算允许就附 `retry{file,line,column,name,kind}`。不自动返回源码或据此确定调用目标。
  - `includeCalls` 默认为 false。开启时函数、方法和构造器附 `calls{direction: "outgoing", targets[{symbol, kind, file, line, column, via[{line, column, kind, confidence}]}], truncated, reasons}`。按完整声明解析最多 64 个调用点、8 个直接下游、每个目标 3 个调用点。调用点属于当前源码文件。图或字符限制分别记为 `graphLimit`、`maxChars`。源码和调用关系共用返回预算，截断分别标记。
- `search_text(query, paths?, extensions?, caseSensitive?, limit?, context?, maxChars?)` → `matches[{file, line, column, text, before?, after?, clipped?}], scanned, skipped, truncated, reasons, adjusted?, pathMiss?, hint?`。单行字面量默认不区分大小写，每行一次，默认 30 行。整数 context 限幅至 0–5，正整数 limit 封顶 200，maxChars 最小 512、封顶 24000。调整时返回生效值，例如 `context: 6` 得到 `adjusted: {"context":5}`。按清单筛选后最多扫描 5000 个文件或 64 MiB。两项工具的紧凑 JSON 字符预算默认 8000，包含转义和元数据。零命中时返回 `hint` 引导下一步；指定 `paths` 但匹配到的已索引文件数为 0（`pathFiles === 0`）时附 `pathMiss: true`（`extensions` 单独过滤为 0 不算 `pathMiss`），`pathMiss` 不改变 `truncated`/`reasons`。
- `get_file_structure(file, detail?, kinds?)`（默认 full，minimal 省略签名和文档并始终给出 endLine，kinds 过滤保留祖先，文档不受影响） → `outline[]`（源码：嵌套 `{kind, name, line, endLine?, signature, doc?, children?}`，叶子不带空 `children`、单行声明不带 `endLine`；文档：`kind: "document"`, `outline[]` 为嵌套标题 `{name, level, line, endLine, children?}`）
- `get_symbol_at(file, line, column)` → `symbol, enclosing, resolved.resolutions[{symbol, confidence}]`（`symbol` 为完整形式，含 `qualifiedName`）
- `find_references(name?, container?, file?, line?, kind?)` → `references[{file, line, kind, receiver?, in, confidence}], files, filesList, typeMentions, otherDeclarations`
- `analyze_calls(name?, container?, file?, line?, direction, depth?, maxNodes?)` → `nodes, truncated, tree{symbol, file, line, children[{symbol|fileLevel, via[{file, line, column, kind, receiver?, confidence}]}]}`。根、文件级和递归叶均计入预算，节点上限 1000，默认 200。
- `search_docs(query, paths?, limit?, mode?)` → `matches[{file, headingPath, level, line, endLine, lines["line: text"], matchedTerms?}], total, truncated, relaxed?, partialMatches?, index`；query 空白分词默认 AND（每个词需出现在同一章节的标题、标题路径或正文中），双引号/中文引号内为短语，不区分大小写、支持中文子串；每节最多 3 行命中、每行截到 160 字符；`paths` 在 SQL 中下推过滤；`mode: "auto"`（默认）在全部词无命中时放宽为任一词命中、按匹配词数与相关度排序并附带 `matchedTerms`/`relaxed: true`/`hint`，`mode: "all"` 严格 AND 但无全匹配时附带最好的几条 `partialMatches`（免得再跑一轮），`mode: "any"` 直接部分匹配；排序对出现次数封顶并降低隐藏目录权重
- `search_file(pattern, paths?, limit?)` → `folders[{dir, files[]}]`（按目录分组，完整路径 = `dir` + `/` + 文件名；超过 `limit` 时带 `hint`）
- `index_status()` → `state, filesIndexed, filesPending, filesFailed, symbols, references, docSections, indexing, partial, stale, projectRoot, roots`

扩展（`.zcode-plugin/plugin.json` 的 `extension`）以 `extension-main.mjs` 为入口。视图 `index-manager` 提供项目工具 `list_projects`、`set_project_enabled`、`update_project`、`delete_project`，以及 `usage_report(days: 1 | 7 | 30)`、`set_usage_enabled(enabled)` 和 `clear_usage()`。命令为 `open-index-manager`，在 `nav.primary` 与 `sidePane.launcher` 提供入口。

使用分析保留按轮恢复和采用率，另按调用区分直接返回、同轮精确重试、普通 Read 完整包含候选实现或仅有交集、结构后同文件阅读及字节，并单列 `search_text` 的 `pathMiss`（不计入 `empty`、不算命中）与每轮首查 `empty`/`pathMiss` 后的同轮再查/后续命中/未再查索引指标。仅开启插件统计时核对宿主位置。主子会话按完整父链、请求 ID 与请求时间窗汇总，无法归属的样本单列。用量只读 `ZCODE_SESSION_DB_PATH` 或本机会话库，路径、源码、查询、hint 与对话正文不进入分析库和报表。

hook 子命令：`mcp-server.mjs hook session-start|prompt|pre-tool|post-tool`（读 stdin JSON，输出 `hookSpecificOutput.additionalContext`；`pre-tool` 可带 `updatedInput` 改写子代理派发提示；从不失败）。轻量入口 `hook.mjs session-start|prompt|pre-tool|post-tool` 使用同一 `runHook` 逻辑，供 Bash PreToolUse/PostToolUse 直连及 `advise-*` 优先调用。

环境变量：`ZCODE_PROJECT_DIR`（会话主源文件夹/工作目录）、`ZCODE_PLUGIN_DATA`（数据目录）、`ZCODE_CODE_INDEX_DEBUG`（调试日志）、`ZCODE_CODE_INDEX_PROJECT_DB`（可选，覆盖 ZCode 项目库路径，主要供测试）。

## 验收场景

| 场景 | 验证 |
| --- | --- |
| 宿主只读、可选记录与清除、并行及跨轮排除、连续行号与多候选覆盖、主子请求去重、多轮及缺失父链、中英文面板、`pathMiss` 分类与首查空结果后续统计（不保存 hint） | `tests/usage/*.test.ts` |
| 临时项目（TS + Java + Markdown）冷启动、全部 10 个工具、版本与白名单一致性、禁用分支、重启复用、四类 hook、sh 包装器 | `npm run smoke`（已通过） |
| 提取器输出契约（符号种类、容器、引用种类、import、CRLF、破损输入不抛错） | `tests/extract/*.test.ts` |
| 只重索引变化文件；删除级联；跨进程复用；版本变化重建；失败文件不反复重试；大小写不同的类型提及合并；触碰文件即时重建 / 未变化不动 | `tests/index/pipeline.test.ts` |
| worker 退出后重启且不丢排队任务 | `tests/index/pool.test.ts` |
| 同名消歧、import 可见性解析、调用树、位置查询、glob 文件搜索、文档关键词检索与文档大纲 | `tests/mcp/tools.test.ts` |
| Java 声明类型、继承、同名误报、递归与文件级调用预算、最小大纲 | `tests/query/calls.test.ts` |
| 大型类型保护、显式预算、附近候选、同一行重载、直接调用的节点和字符预算、哈希失效 | `tests/mcp/declaration.test.ts`、`tests/query/calls.test.ts` |
| 文本搜索限幅、路径边界、链接、忽略、字节与返回字符边界、多源路径冲突、`pathMiss`/`hint` 区分与紧预算收敛 | `tests/mcp/source.test.ts`、`tests/index/multi-root.test.ts` |
| 文档提取：Markdown 标题切分/嵌套路径/围栏代码块忽略/CRLF、纯文本章节、增量与删除级联 | `tests/extract/documents.test.ts`、`tests/index/pipeline.test.ts` |
| Vue SFC：`<script setup>` / 双 script / TSX 语法 / Options API / `defineProps`（内联、数组、对象、本地 interface / type） / `defineOptions`；组件符号与模板引用（组件标签、事件、指令、插值、模板字符串、`v-for` / `v-slot` 作用域）、CRLF、破损输入；跨文件组件引用、模板调用树、结构/定位/源码工具 | `tests/extract/vue.test.ts`、`tests/query/vue.test.ts` |
| 项目开关默认开启 / 持久化 / 损坏恢复；项目登记表容错 | `tests/config/settings.test.ts` |
| 管理服务：列出项目、更新进度、开关、删除；激活和切换项目自动建库、运行时开关、停用释放锁、延迟删除、closed 状态 hook | `tests/admin/service.test.ts`、`tests/extension/activation.test.ts`、`tests/mcp/runtime.test.ts` |
| 子代理派发指引追加；`code-index-explorer` 派发不追加指引且计为索引使用；连续大范围 Grep/Glob/Explore 及 Bash 广搜（排除单文件/管道 stdin/未索引目录）未用索引只提醒一次并在使用索引后重置；PostToolUse 大结果与 Bash 输出转存提醒；收益影响面提问归入 reference；禁用项目静默 | `tests/mcp/hooks.test.ts` |
| 构建产物包含角色、技能和 `maxTurns: 16` 声明，角色可选且派发提示不变。验证 MCP 的 `includeCalls`、候选重试、大类大纲、`context: 6` 及非法输入。只检查打包配置，不验证宿主的循环计数 | `npm run smoke` |
| 多源文件夹项目：ZCode 项目库读取/主源优先匹配；流水线绝对路径存储、跨源查询、`paths`/标签过滤、次级源触碰重建；运行时全源索引与项目级开关 | `tests/projects/zcode-projects.test.ts`、`tests/index/multi-root.test.ts`、`tests/mcp/runtime.test.ts` |
| 构建产物：禁用项目时工具返回 `state: "disabled"`、hook 静默；重新启用后恢复；扩展面板列出/更新/开关/删除多源文件夹项目并联动活跃 MCP 进程清理 | `npm run smoke` |
| 真实仓库冷启动与查询延迟 | `npm run bench -- <projectDir>`（ZCode 仓库：9,556 文件冷启动 15 s，查询 10–35 ms，0 失败） |
