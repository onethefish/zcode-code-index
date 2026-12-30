# 产品规格（spec）

## 定位

ZCode 自带的代码与文档索引能力：对 ZCode 项目（可包含多个源文件夹）建立符号 / 引用 / 调用关系索引，并索引 Markdown / 纯文本文档的章节与正文（标题大纲、关键词检索），模型在需要时**主动**查询，减少 grep 与大范围 Explore。不依赖 IDEA 或其 MCP。

## 规则

1. **持久与增量**：索引按项目落盘，key 为主源文件夹路径哈希；项目与其全部源文件夹来自 ZCode 本地项目库（`~/.zcode/v2/tasks-index.sqlite` 的 `projects` / `project_roots`，只读），找不到项目时退化为单文件夹项目。会话重启复用；只有 stamp（size / mtime / 语言）变化的文件重新解析；删除的文件级联清理。
2. **查询前补齐**：任何工具调用前先 `ensureFresh`——扫描到期则扫描，待处理文件 ≤ 2000 时同步补齐后再回答；更大量在后台继续，结果标 `index.partial: true`。
3. **触碰即校验**：`get_file_structure` / `get_symbol_at` 直接 stat 目标文件，变了就立刻重建该文件，不等全局扫描。
4. **失败不空转**：解析失败（含 tree-sitter abort）的文件保持 `error` 直到文件变化；每个进程启动时重试一次。单批写入失败逐文件重试，不阻塞队列。
5. **单写多读**：同一项目同一时刻只有一个进程写库（文件锁）；所有进程可读。
6. **诚实标注**：结果附 `index` 块（state、partial、stale、progress）；引用解析附 `confidence`；同名声明列入 `otherDeclarations`。
7. **主动使用**：工具 `alwaysLoad`；插件通过 `agents/code-index-explorer.md` 注册只读探索子智能体（规范名 `zcode-code-index:code-index-explorer`，无冲突时裸名 `code-index-explorer`）：工具白名单包含全部索引工具以及 `Read` / `Grep` / `Glob` / `Bash` / `TodoWrite` / `ToolSearch` / `DeferredToolCall`，继承父会话模型、`injectAgentsMd: false`，系统提示内置工具选择、先查索引再按行精读、`confidence` 核实、`disabled` 回退与只读纪律，定位为内置 Explore 的更优替代；skill 说明何时用哪个工具并引导优先派发该子智能体；`SessionStart` 与 `UserPromptSubmit` hook 在合适时机提醒模型并引导优先派发 `code-index-explorer`；`PreToolUse` / `PostToolUse` hook 在每次 `Agent`/`Task` 派发提示末尾追加固定指引（已有标记不重复）：能继承 MCP 工具的子代理得到索引工具指引 `[code-index subagent guidance]`，没有索引工具的 `Explore` 得到读取纪律指引 `[code-index explore guidance]`（只读所需行范围、长文件先 `grep -n` 定位、命令输出从简、报告精简——实测会话中 Explore 整文件读取占了总会话 token 的大头），`code-index-explorer` 的提示保持不变且这次派发计为索引使用；按会话统计索引工具使用情况，对工作区/目录级 `Grep`/`Glob` 与 `Explore` 派发连续未使用索引时提醒一次（使用任一索引工具后重置），并在 `Grep`/`Glob` 返回大量文件（≥ 10 或截断）时补发提醒。hook 失败不影响会话。
11. **结果体积有界**：工具结果进入上下文后会随之后的每次请求重复携带，所以结果刻意精简（`search_symbol` 命中不重复输出 `qualifiedName` / `modifiers` / `id` / `column`，`container` 去掉文件包名前缀；`search_docs` 每节最多 3 行 `行号: 文本` 片段、每行截到 160 字符；`search_file` 按目录分组；大纲叶子不带空 `children`），且 `search_symbol` / `search_docs` 的列表序列化超过约 12k 字符时截掉尾部（最不相关）条目并在 `hint` 中提示收窄。
8. **边界**：代码只索引声明级元素；不做类型检查；文档索引 Markdown（`.md`/`.markdown`/`.mdx`，按 ATX 标题切分章节，忽略围栏代码块、HTML 注释与开头 YAML front matter）与纯文本（`.txt`，整文件一节），不索引 PDF/Word 等二进制文档；单文件 > 2.5 MB 不索引；二进制跳过；不读取 `.gitignore` 忽略的文件。
9. **按项目开关与管理**：每个项目默认开启，可在扩展视图「索引管理」中关闭 / 重新开启，作用于该项目的全部源文件夹；开关持久化在 `<dataDir>/settings.json`（项目级 `zcodeProjects.<projectId>`，并镜像到各源文件夹 `projects.<rootKey>`；无项目级记录时兼容旧的按文件夹开关，任一文件夹关闭即项目关闭）。关闭时该项目不建立也不使用索引（MCP 工具返回 `disabled: true` / `state: "disabled"`，hooks 不再提示查索引，已打开的后台流水线在约 2 秒内关闭并释放锁）；重新开启后无需重开会话，下次调用惰性恢复。面板可按项目主动「更新索引」（立即扫描全部源文件夹并增量补齐）与「删除索引」（同时关闭开关；数据库被会话占用时通过同目录 `control.json` 延迟到该进程释放后删除）。不属于任何 ZCode 项目的独立文件夹按单文件夹项目管理，遗留索引目录显示为可删除的「未关联索引」。
10. **多源文件夹**：单源文件夹项目的文件路径保持相对主源文件夹；多源文件夹项目把全部源文件夹的文件以绝对路径（posix）存进同一索引库，跨源文件夹合并查询；`file` 接受绝对路径或 `<源文件夹名>/<相对路径>`，`paths` 过滤支持相对路径（作用于每个源文件夹）、`<源文件夹名>/...` 或绝对路径；结果 `index.roots` / `index_status.roots` 列出全部源文件夹（仅多源文件夹时出现在 `index` 块）。项目源文件夹变化时运行时在维护轮询中检测并重建流水线。

## 接口

MCP server `code-index`（stdio，Node ≥ 24），工具：

- `search_symbol(query, mode?, kind?, paths?, limit?)` → `symbols[{name, kind, container?, file, line, endLine?, signature, doc?}], total, truncated, index`（`container` 去掉文件包名前缀，可直接回传给 `container` 入参——按后缀匹配；`limit` 默认 30，序列化超过约 12k 字符时截掉尾部并在 `hint` 提示）
- `get_file_structure(file)` → `outline[]`（源码：嵌套 `{kind, name, line, endLine?, signature, doc?, children?}`，叶子不带空 `children`、单行声明不带 `endLine`；文档：`kind: "document"`, `outline[]` 为嵌套标题 `{name, level, line, endLine, children?}`）
- `get_symbol_at(file, line, column)` → `symbol, enclosing, resolved.resolutions[{symbol, confidence}]`（`symbol` 为完整形式，含 `qualifiedName`）
- `find_references(name, container?, file?, line?, kind?)` → `references[{file, line, kind, receiver?, in, confidence}], files, filesList, typeMentions, otherDeclarations`
- `analyze_calls(name, container?, file?, line?, direction, depth?, maxNodes?)` → `tree{symbol, file, line, children[{symbol|fileLevel, via[]}]}`
- `search_docs(query, paths?, limit?, mode?)` → `matches[{file, headingPath, level, line, endLine, lines["line: text"], matchedTerms?}], total, truncated, relaxed?, partialMatches?, index`；query 空白分词默认 AND（每个词需出现在同一章节的标题、标题路径或正文中），双引号/中文引号内为短语，不区分大小写、支持中文子串；每节最多 3 行命中、每行截到 160 字符；`paths` 在 SQL 中下推过滤；`mode: "auto"`（默认）在全部词无命中时放宽为任一词命中、按匹配词数与相关度排序并附带 `matchedTerms`/`relaxed: true`/`hint`，`mode: "all"` 严格 AND 但无全匹配时附带最好的几条 `partialMatches`（免得再跑一轮），`mode: "any"` 直接部分匹配；排序对出现次数封顶并降低隐藏目录权重
- `search_file(pattern, paths?, limit?)` → `folders[{dir, files[]}]`（按目录分组，完整路径 = `dir` + `/` + 文件名；超过 `limit` 时带 `hint`）
- `index_status()` → `state, filesIndexed, filesPending, filesFailed, symbols, references, docSections, indexing, partial, stale, projectRoot, roots`

扩展（`.zcode-plugin/plugin.json` 的 `extension`）：入口 `extension-main.mjs`，视图 `index-manager`（`extension-view-index-manager.js`，提供 `list_projects` / `set_project_enabled` / `update_project` / `delete_project` 四个视图工具），命令 `open-index-manager`，并在 `nav.primary` 与 `sidePane.launcher` 提供入口。

hook 子命令：`mcp-server.mjs hook session-start|prompt|pre-tool|post-tool`（读 stdin JSON，输出 `hookSpecificOutput.additionalContext`；`pre-tool` 可带 `updatedInput` 改写子代理派发提示；从不失败）。

环境变量：`ZCODE_PROJECT_DIR`（会话主源文件夹/工作目录）、`ZCODE_PLUGIN_DATA`（数据目录）、`ZCODE_CODE_INDEX_DEBUG`（调试日志）、`ZCODE_CODE_INDEX_PROJECT_DB`（可选，覆盖 ZCode 项目库路径，主要供测试）。

## 验收场景

| 场景 | 验证 |
| --- | --- |
| 临时项目（TS + Java + Markdown）冷启动、全部 8 个工具（含 `search_docs`）、重启复用、四类 hook、sh 包装器 | `npm run smoke`（已通过） |
| 提取器输出契约（符号种类、容器、引用种类、import、CRLF、破损输入不抛错） | `tests/extract/*.test.ts` |
| 只重索引变化文件；删除级联；跨进程复用；版本变化重建；失败文件不反复重试；大小写不同的类型提及合并；触碰文件即时重建 / 未变化不动 | `tests/index/pipeline.test.ts` |
| worker 退出后重启且不丢排队任务 | `tests/index/pool.test.ts` |
| 同名消歧、import 可见性解析、调用树、位置查询、glob 文件搜索、文档关键词检索与文档大纲 | `tests/mcp/tools.test.ts` |
| 文档提取：Markdown 标题切分/嵌套路径/围栏代码块忽略/CRLF、纯文本章节、增量与删除级联 | `tests/extract/documents.test.ts`、`tests/index/pipeline.test.ts` |
| 项目开关默认开启 / 持久化 / 损坏恢复；项目登记表容错 | `tests/config/settings.test.ts` |
| 管理服务：列出项目、更新进度、开关、删除；运行时惰性开关、停用释放锁、延迟删除、closed 状态 hook | `tests/admin/service.test.ts`、`tests/mcp/runtime.test.ts` |
| 子代理派发指引追加；`code-index-explorer` 派发不追加指引且计为索引使用；连续大范围 Grep/Glob/Explore 未用索引只提醒一次并在使用索引后重置；PostToolUse 大结果提醒；单文件/未索引目录不计数；禁用项目静默 | `tests/mcp/hooks.test.ts` |
| 构建产物包含 `agents/code-index-explorer.md` 且 manifest 声明 `agents`；会话上下文引导优先派发 `code-index-explorer`；其派发提示保持不变 | `npm run smoke` |
| 多源文件夹项目：ZCode 项目库读取/主源优先匹配；流水线绝对路径存储、跨源查询、`paths`/标签过滤、次级源触碰重建；运行时全源索引与项目级开关 | `tests/projects/zcode-projects.test.ts`、`tests/index/multi-root.test.ts`、`tests/mcp/runtime.test.ts` |
| 构建产物：禁用项目时工具返回 `state: "disabled"`、hook 静默；重新启用后恢复；扩展面板列出/更新/开关/删除多源文件夹项目并联动活跃 MCP 进程清理 | `npm run smoke` |
| 真实仓库冷启动与查询延迟 | `npm run bench -- <projectDir>`（ZCode 仓库：9,556 文件冷启动 15 s，查询 10–35 ms，0 失败） |
