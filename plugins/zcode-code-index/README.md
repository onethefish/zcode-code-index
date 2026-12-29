# zcode-code-index

ZCode 插件：为工作区维护一份**持久的代码索引**（符号、引用、调用关系），以 MCP 工具暴露，并通过 skill 与 hooks 让 ZCode 在遇到“X 在哪定义 / 谁调用 X / 这个文件声明了什么”这类问题时**主动查索引**，而不是 grep 或大范围 Explore。不依赖 IDEA。

- 解析：tree-sitter（Java、Kotlin、TypeScript / TSX / JavaScript、Python、Go）。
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
- skill `code-index` 说明工具选择与规则。

## 工具

| 工具 | 回答的问题 | 关键参数 |
| --- | --- | --- |
| `search_symbol` | X 在哪定义、有哪些同名声明 | `query`（精确 → 前缀 → 包含）、`kind`、`container`、`paths`、`limit` |
| `get_file_structure` | 这个文件声明了什么（嵌套大纲、签名、文档首行） | `file` |
| `get_symbol_at` | 某行某列是什么符号、这个名字解析到哪个声明 | `file`、`line`、`column`（1-based） |
| `find_references` | 谁引用 / 调用 / 继承 / 构造 / 注解了 X | `name`、`container`、`file`+`line`；返回 `references`（带 `confidence`）、`files`、`filesList`、`typeMentions`、`otherDeclarations` |
| `analyze_calls` | 调用链：谁调用 X、X 调用了谁 | `name`、`direction: incoming\|outgoing`、`depth`、`maxNodes` |
| `search_file` | 按文件名找文件（遵守 .gitignore） | `pattern`（glob） |
| `index_status` | 索引进度、是否部分 / 过期 | — |

每个结果都带 `index` 块：`partial: true` 表示仍在后台索引，结果可能不全；`stale: true` 表示文件列表较久未刷新。`confidence` 为 `low` / `medium` 的引用是按名字 + import / 包规则推断的，关键结论应 `Read` 对应位置确认。

## 工作方式

```
ZCode 会话启动
  └─ MCP server（stdio）
       ├─ 打开项目索引 projects/<key>/index.sqlite（key = 工作区根路径哈希）
       ├─ scan：git ls-files（含 untracked，遵守 .gitignore）→ stat → 与 stamp 比较 → 脏文件入队
       │   └─ 非工作区 / 非 git：目录遍历兜底（忽略 node_modules、.git、dist …）
       ├─ index：worker 线程池（≤ 8）解析 + 提取 → 主线程批量写 SQLite
       │   └─ 每个进程持有文件锁轮转写库；其它进程只读（WAL）
       └─ query：先 ensureFresh（扫描到期则扫、小批量脏文件先补齐）再回答
           └─ 查询直接触碰的文件立即 stat 校验并优先重建，不等全局扫描
```

- **增量**：只重新解析 size/mtime 变化的文件；删除的文件级联清理。解析失败的文件保持失败直到文件变化（每个进程重试一次）。
- **并发**：worker 线程做解析/提取，主线程只做写库与查询；tree-sitter abort 时该 worker 退出并由池重启。
- **日志**：`<dataDir>/logs/index.log`（JSON lines）。设置 `ZCODE_CODE_INDEX_DEBUG=1` 同时输出到 stderr 并记录 debug 级。

## 限制

- tree-sitter 不做类型检查：同名符号靠 `container` / 文件 / 行号消歧；跨语言（例如 Kotlin 调 Java）的解析只在同一语言家族规则内推断。
- 只索引声明级元素：参数、函数内局部变量、字符串字面量不在索引内，这类问题仍用 grep。
- 单文件 > 2.5 MB 不索引；二进制文件跳过。
- 首次打开大仓库需要几十秒到几分钟（ZCode 仓库 9.5k 文件约 15 s），期间查询返回部分结果。
- TypeScript 编译器精确解析（Phase 2）尚未实现。

## 开发

| 命令 | 作用 |
| --- | --- |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | vitest（提取器、流水线、worker 池、工具层） |
| `npm run build` | esbuild 打包 MCP server 与 worker，复制语法 WASM，组装 `plugins/zcode-code-index/` |
| `npm run smoke` | 对构建产物做端到端冒烟（stdio JSON-RPC、真实 worker、重启复用、hook 两种模式） |
| `npm run bench -- <projectDir> [--keep]` | 对真实仓库计时冷启动与查询；`BENCH_QUERIES` 可传 JSON 查询列表 |
| `npm run verify` | typecheck + test + build |

目录：`src/extract`（语言提取器）、`src/index`（文件集、流水线、存储、worker 池）、`src/query`（定位与引用解析）、`src/mcp`（工具、hook 子命令、入口）、`plugin/`（插件静态文件：manifest、skill、hooks）、`scripts/`（构建、冒烟、基准）。

详细设计见 [docs/architecture.md](docs/architecture.md)，产品规则与验收见 [docs/spec.md](docs/spec.md)。

## License

MIT
