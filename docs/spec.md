# 产品规格（spec）

## 定位

ZCode 自带的代码索引能力：对工作区建立符号 / 引用 / 调用关系索引，模型在需要时**主动**查询，减少 grep 与大范围 Explore。不依赖 IDEA 或其 MCP。

## 规则

1. **持久与增量**：索引按工作区（`workspaceIdentity?.trim() || workspacePath` 对应的根路径哈希）落盘；会话重启复用；只有 stamp（size / mtime / 语言）变化的文件重新解析；删除的文件级联清理。
2. **查询前补齐**：任何工具调用前先 `ensureFresh`——扫描到期则扫描，待处理文件 ≤ 2000 时同步补齐后再回答；更大量在后台继续，结果标 `index.partial: true`。
3. **触碰即校验**：`get_file_structure` / `get_symbol_at` 直接 stat 目标文件，变了就立刻重建该文件，不等全局扫描。
4. **失败不空转**：解析失败（含 tree-sitter abort）的文件保持 `error` 直到文件变化；每个进程启动时重试一次。单批写入失败逐文件重试，不阻塞队列。
5. **单写多读**：同一项目同一时刻只有一个进程写库（文件锁）；所有进程可读。
6. **诚实标注**：结果附 `index` 块（state、partial、stale、progress）；引用解析附 `confidence`；同名声明列入 `otherDeclarations`。
7. **主动使用**：工具 `alwaysLoad`；skill 说明何时用哪个工具；`SessionStart` 与 `UserPromptSubmit` hook 在合适时机提醒模型。hook 失败不影响会话。
8. **边界**：只索引声明级元素；不做类型检查；单文件 > 2.5 MB 不索引；二进制跳过；不读取 `.gitignore` 忽略的文件。

## 接口

MCP server `code-index`（stdio，Node ≥ 24），工具：

- `search_symbol(query, mode?, kind?, container?, paths?, limit?)` → `symbols[{name, kind, qualifiedName, container, file, line, column, signature, doc}], total, index`
- `get_file_structure(file)` → `outline[]`（嵌套，含 `kind, name, range, signature, doc, children`）
- `get_symbol_at(file, line, column)` → `symbol, ref, resolved.resolutions[{symbol, confidence, score}]`
- `find_references(name, container?, file?, line?, kind?)` → `references[{file, line, column, kind, receiver, confidence}], files, filesList, typeMentions, otherDeclarations`
- `analyze_calls(name, container?, file?, line?, direction, depth?, maxNodes?)` → `tree{symbol, file, line, children[{symbol|fileLevel, via[]}]}`
- `search_file(pattern)` → `files[]`
- `index_status()` → `state, filesIndexed, filesPending, filesFailed, symbols, references, indexing, partial, stale, projectRoot`

hook 子命令：`mcp-server.mjs hook session-start|prompt`（读 stdin JSON，输出 `hookSpecificOutput.additionalContext`，从不失败）。

环境变量：`ZCODE_PROJECT_DIR`（工作区根）、`ZCODE_PLUGIN_DATA`（数据目录）、`ZCODE_CODE_INDEX_DEBUG`（调试日志）。

## 验收场景

| 场景 | 验证 |
| --- | --- |
| 临时项目（TS + Java）冷启动、全部 7 个工具、重启复用、两种 hook、sh 包装器 | `npm run smoke`（已通过） |
| 提取器输出契约（符号种类、容器、引用种类、import、CRLF、破损输入不抛错） | `tests/extract/*.test.ts` |
| 只重索引变化文件；删除级联；跨进程复用；版本变化重建；失败文件不反复重试；大小写不同的类型提及合并；触碰文件即时重建 / 未变化不动 | `tests/index/pipeline.test.ts` |
| worker 退出后重启且不丢排队任务 | `tests/index/pool.test.ts` |
| 同名消歧、import 可见性解析、调用树、位置查询、glob 文件搜索 | `tests/mcp/tools.test.ts` |
| 真实仓库冷启动与查询延迟 | `npm run bench -- <projectDir>`（ZCode 仓库：9,556 文件冷启动 15 s，查询 10–35 ms，0 失败） |
