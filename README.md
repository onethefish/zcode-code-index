<div align="center">

# ZCode Code Index

**在 ZCode 里按声明、引用和调用关系检索代码与文档。**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![ZCode Plugin](https://img.shields.io/badge/ZCode-Plugin-2563eb?style=flat-square)](https://github.com/onethefish/zcode-code-index)

给 [ZCode](https://zcode.z.ai) 桌面版用的代码与文档索引插件。用声明、引用、调用关系和源码片段回答“入口在哪”“谁调用它”“业务流程如何执行”。也能在配置、SQL 和前端文件中查找业务词。插件自带 MCP 工具、skill、hooks 和可选的只读探索角色，安装后无需修改全局提示词或个人协作设置。不依赖 IDEA。

简体中文

</div>

## 快速开始

### 你需要准备什么

- **ZCode 桌面版**：需要支持扩展视图的较新版本（扩展插件 API 1.4.0 及以上）。
- **Node.js 24 或更高版本**：插件不打包 Node 运行时，MCP 服务和 hooks 通过 `node` 启动，并使用 Node 内置的 `node:sqlite`。可在终端执行 `node -v` 检查，低于 v24 时请先升级。
- **一个 ZCode 项目**：单源文件夹或多源文件夹均可，索引覆盖项目的全部源文件夹。Git 可选：有 Git 时按 `git ls-files`（遵守 `.gitignore`）确定文件集，没有时按内置忽略目录遍历。
- **不需要安装数据库、Python 或其他服务**：语言语法 WASM 随插件打包，索引是本机 SQLite 文件，不需要额外配置。
- **网络**：安装和更新插件需要访问 GitHub；插件运行时不联网，索引只写本机数据目录。

### 安装方法

#### 方法一：在 ZCode 插件市场安装（推荐）

1. 打开 ZCode 的 **插件市场 / Plugin Marketplace**。
2. 点击 **添加 / Add → 添加插件市场 / Add Plugin Marketplace**。
3. 粘贴本仓库地址：

   ```text
   https://github.com/onethefish/zcode-code-index
   ```

4. 点击 **添加 / Add**，添加成功后打开 **个人 / Personal**。
5. 找到 **zcode-code-index-marketplace** 市场中的 **ZCode 代码索引**（英文显示为 **ZCode Code Index**）。
6. 点击 **安装 / Install**。
7. **重新加载扩展**（命令中心搜索「重新加载扩展」）或完全退出并重新打开 ZCode，让扩展视图和 hooks 生效。
8. 打开 **设置 → 插件 / Settings → Plugins**，确认 **ZCode 代码索引** 已启用且没有诊断错误。
9. **新建一个会话**（或新任务），使 `code-index` MCP 工具、技能和 hooks 在新会话中生效。

> 如果当前网络无法直接访问 GitHub，可以先克隆或下载本仓库，然后使用下面「添加本地目录」的方法。

#### 方法二：添加本地目录

1. 克隆本仓库或下载 ZIP 并解压：

   ```bash
   git clone https://github.com/onethefish/zcode-code-index.git
   ```

2. 打开 ZCode 的 **插件市场 → 添加 → 添加插件市场**。
3. 粘贴 `zcode-code-index` **项目根目录**的绝对路径（包含 `marketplace.json` 的那一层，不要选 `plugins/zcode-code-index` 子目录），点击添加。
4. 进入 **个人 → zcode-code-index-marketplace**，找到 **ZCode 代码索引** 并点击 **安装**。
5. 重新加载扩展或重新打开 ZCode，然后新开会话。

仓库已经包含可直接使用的插件产物 `plugins/zcode-code-index/`，普通安装不需要先执行 `npm install` 或 `npm run build`。

#### 方法三：命令行安装（可选）

已经安装 `zcode` 命令行工具的用户可以执行：

```bash
zcode plugins marketplace add https://github.com/onethefish/zcode-code-index --scope user
zcode plugins install zcode-code-index@zcode-code-index-marketplace --scope user
```

安装后重新加载扩展或重启 ZCode，并新开会话。

#### 从源码构建（开发或本地修改）

仓库已提交打包好的 `plugins/zcode-code-index/`。修改源码后执行：

```bash
npm ci
npm run verify
```

`npm run verify` 依次执行 typecheck、test、build 和 smoke，并重新组装 `plugins/zcode-code-index/`。构建完成后按「方法二」或「方法三」重新安装或更新插件，重新加载扩展或重启 ZCode。

### 确认安装成功

- 左侧主导航出现 **索引管理**，点击后在右侧面板打开索引管理视图。
- 也可以从右侧边栏启动器打开，或在命令面板执行 **打开索引管理**（命令 `open-index-manager`）。
- 索引管理面板列出 ZCode 项目（及其全部源文件夹）与索引状态，包括已索引文件数、待处理、失败、符号数、引用数、文档章节数、占用空间和最近更新时间。
- 在 **设置 → 插件** 中可以看到 **ZCode 代码索引** 已启用且没有诊断错误；`code-index` 的 MCP server 配置了 `alwaysLoad`。
- 在任务里提问「某个符号在哪定义」或「谁调用了这个方法」，Agent 应调用 `search_symbol`、`find_references` 等索引工具；新会话启动时 `SessionStart` 也会提示当前项目的索引状态。
- 若插件列表提示版本不兼容，请先把 ZCode 更新到支持扩展插件 API 1.4.0 及以上的版本，再重新加载扩展或重启。

### 第一次使用

1. **打开项目**。插件激活后立即在后台为当前可见的项目建立索引，之后打开或切换项目也会自动启动。无需先提问、调用工具或点击「更新索引」。大仓库首次建库可能需要几十秒到几分钟，期间查询可能返回部分结果并带 `index.partial: true`。可用索引管理面板或 `index_status` 查看进度。
2. **查看与调整索引**：打开 **索引管理** 查看每个项目的全部源文件夹、索引状态与占用空间；可以按项目开关、点「更新索引」增量补齐变化文件、点「删除索引」清除后重建（详见下文「索引管理」）。
3. **让 Agent 查询代码**：直接用自然语言提问，例如“直播审核是如何执行的”“`execute` 在哪定义”“谁调用了这个方法”；Agent 会按需使用 `search_symbol`、`read_symbol`、`search_text`、`analyze_calls` 等 10 个索引工具。插件自带的 `code-index` 技能和 hooks 会引导先查索引、复用已有证据。
4. **委派只读探索角色（可选）**：需要按范围调查调用链或业务流程时，派发 `code-index-explorer` 子智能体（`Agent` 工具的 `subagent_type` 可传 `zcode-code-index:code-index-explorer` 或裸名 `code-index-explorer`）。
5. **按需关闭或清理**。在索引管理关闭项目开关后，索引工具返回 `disabled: true` / `state: "disabled"`，hooks 不再提示查索引，MCP 进程约 2 秒内释放写锁。重新开启后，已打开的项目自动增量补齐，无需重启 ZCode。

## 覆盖范围

- 一个 ZCode 项目可以有**多个源文件夹**（见 ZCode「编辑项目」）；索引覆盖项目的全部源文件夹，开关、更新、删除均以项目为单位。
- 解析：tree-sitter（Java、Kotlin、TypeScript / TSX / JavaScript、Vue SFC、Python、Go）；文档直接按文本解析（Markdown `.md` / `.markdown` / `.mdx` 按 ATX 标题切分章节，纯文本 `.txt` 整文件作一节）。
- 存储：Node 内置 `node:sqlite`，按项目落盘在 `~/.zcode/cli/plugins/data/zcode-code-index/`，跨会话复用、增量更新。
- 架构参照 IntelliJ 文件索引的思路：可索引文件集 → 每文件 stamp（size/mtime/hash）→ 只处理脏文件 → 查询前先补齐（catch-up）。

## 索引管理（按项目开关，支持多源文件夹）

「索引管理」面板列出 ZCode 的项目（名称、全部源文件夹、主源文件夹标记、目录缺失提示），以及不属于任何 ZCode 项目的独立文件夹/遗留索引目录，并显示每个项目的索引状态（已索引文件数、待处理、失败、符号数、引用数、文档章节数、占用空间、最近更新时间；更新中显示进度）：

面板展示统计数据时优先读取索引目录内的轻量缓存 `summary.json`。缓存缺失的大型索引由后台 worker（`summary-worker.mjs`）统计并回写，期间项目卡片显示“正在后台统计索引数据…”。

- 项目与源文件夹信息来自 ZCode 的本地项目库 `~/.zcode/v2/tasks-index.sqlite`（只读 `projects` / `project_roots` 表）。一个源文件夹还可能同时属于不同项目，因此索引目录与项目开关分开记录；单源文件夹项目继续使用原来的主源文件夹哈希目录。
- **开关**：按项目启用 / 关闭代码索引，默认开启，作用于该项目的**全部源文件夹**。切换立即写入 `<dataDir>/settings.json`（项目级 `zcodeProjects.<projectId>.enabled`，并在各源文件夹的 `projects.<rootKey>.enabled` 写镜像以兼容旧版与共享文件夹），无需重启 ZCode 或重开会话：
  - 关闭后，属于该项目的 MCP 进程在约 2 秒内关闭数据库、停止后台索引并释放写锁；所有索引工具返回 `disabled: true` / `state: "disabled"`，hooks 不再提示模型查索引（SessionStart 会说明该项目已关闭）。
  - 重新开启后，当前可见或已有 MCP 会话的项目自动复用已有数据并增量补齐。其他项目在下次打开时自动处理。
  - 兼容 0.2.x 的按文件夹开关：没有项目级记录时，任一源文件夹被显式关闭即视为项目关闭。
- **更新索引**：立即扫描项目的全部源文件夹并增量补齐变化文件（索引不存在时创建；目录不存在的源文件夹跳过）；后台任务运行，面板显示扫描 / 索引 / 等待其他会话写入的进度。多会话同时写同一项目时沿用文件锁，只有一个进程实际写库。
- **删除索引**：关闭该项目的开关并删除该项目索引目录（`projects/<主源文件夹哈希>/index.sqlite*` 与 `index.lock`）。若某个会话仍持有数据库句柄（Windows 上无法直接删除），则写入同目录 `control.json`，对应 MCP 进程关闭自身句柄后完成删除；会话内下次调用时保持关闭状态，不会立刻重建。删除后保留项目项。重新打开开关后，当前项目会自动重建，其他项目也可点击「更新索引」手动重建。
- **多源文件夹索引与路径**：项目只有一个源文件夹时，工具返回的路径仍相对主源文件夹（与旧版一致）；项目有多个源文件夹时，所有文件路径以绝对路径形式存储与返回，结果里的 `index.roots` / `index_status.roots` 列出全部源文件夹。`file` 参数支持绝对路径，或 `<源文件夹名>/<相对路径>`；`paths` 过滤支持相对路径（应用到每个源文件夹）、`<源文件夹名>/...` 或绝对路径。
- **数据文件**：索引落在 `<dataDir>/projects/<key>/`（key = 主源文件夹路径哈希，含 `index.sqlite*` 与统计缓存 `summary.json`）；`<dataDir>/projects.jsonl` 记录最近打开过的文件夹；`<dataDir>/settings.json` 保存项目/文件夹开关；`<dataDir>/logs/index.log` 记录 MCP 与扩展面板的日志。`<dataDir>` 是 ZCode 提供给插件的 `ZCODE_PLUGIN_DATA`，与扩展入口的 `ctx.extension.dataPath` 相同。

## 使用分析

打开 **索引管理 → 使用分析**，选择近 1、7 或 30 天，点 **刷新** 获取本机所有项目的快照。项目列表的自动刷新不会查询会话库。两个数据源独立工作，不跨来源相加。

**宿主记录** 可直接查看。扩展只读本机 `~/.zcode/cli/db/db.sqlite`，也可通过扩展宿主环境变量 `ZCODE_SESSION_DB_PATH` 指定会话库。基础报表使用 `tool_usage`、`turn_usage`、`model_usage` 和 `session` 的父子关系。缺库、锁库或结构不兼容时，面板提示缺失范围。横线表示无样本或未知。

- 以工具启动时间筛选，识别 `mcp__plugin_zcode-code-index_code-index__` 和 `mcp__code-index__` 两个前缀。九个查询和读取工具合计，`index_status` 单列。展示完成、异常、取消、其他状态、输出字节及有计时的完成调用耗时。完成的调用也可能返回空结果或错误。
- 每个会话与轮次组合只统计一次。整轮模型请求、工具调用、耗时与 Token 包含同轮其他工作。缓存读取已包含在输入中。`main_turn` 请求和 Token 仅供独立核对。**不能据此推算插件消耗或节省的 Token。**
- 以首次完成的查询或读取为界，只统计同轮此后启动的 Read、Grep、Glob、Shell（含 Bash、PowerShell）和委派（Agent、Task、Explore）。同轮可出现多种工具。后续阅读可能用于核实、补充或测试，不能单凭顺序判断检索失败。
- **主会话与子会话用量** 覆盖窗口内开始的模型请求。按明确的父子关系追溯到主会话，分别汇总观察到索引调用和未观察到调用的会话组。任一成员调用九种查询工具之一即归入前者。仅算主会话的 `main_turn` 和子会话的 `subagent`，按请求 ID 去重，排除自动标题、父链缺失、循环或身份冲突的记录。字段齐全的用量样本分别展示缓存读、未缓存输入（输入减缓存读）、输出与宿主总 Token。
- 同一主会话可能有多次提问或补充回答。会话组显示多轮数量，不能视作单个问题的消耗。并行任务只合计请求和 Token，不累加墙钟时间。原有同轮时长之和可能含重叠。这里的两组数据不是受控对照，不能由差额推算插件节省或费用。

**插件统计默认关闭**。点 **开启统计** 后才开始记录，覆盖所选时间范围内最近 7 天的事件，无法补录历史。点 **停止记录** 可保留已有数据。点 **清除统计** 并确认会清空全部插件分析事件并重置关联标识，保留开关、索引、提醒状态和宿主数据。

| 指标 | 口径 |
| --- | --- |
| 命中率 | 返回非空匹配、源码或类型大纲的次数除以九种工具实际进入 MCP 回调的次数。仅有文档部分建议、未找到时的附近候选、无引用、只有根节点的调用树均不算命中。空结果也可能正确；`pathMiss` 计入分母但不计入 `empty` |
| 路径未匹配（pathMiss） | `search_text` 指定了 `paths`，但没有任何已索引文件落在这些前缀下（路径写错、层级不对、被 Git 忽略或不在索引内）。与扫描了文件后的真实空结果 `empty` 分开统计，便于区分“路径给错”与“确实没这个词”。若由 `extensions` 过滤导致 0 文件可扫，不计入 `pathMiss` |
| 首查空结果后续行为 | 每轮首个可关联查询回调返回 `empty` 或 `pathMiss` 的轮次中，同轮再查索引、后续命中与未再查索引的轮次和比例。按回调完成时间（同毫秒按写入顺序）排序，含同轮并行调用；未再查索引可能改用了普通搜索或 Read，不能单独视为回答失败 |
| 歧义恢复率 | 分母为返回可跟踪声明候选的歧义轮次。分子要求同轮随后发起的 `read_symbol` 确实返回其中一个声明的源码 |
| 直接返回源码 | 返回非空源码的 `read_symbol` 调用数 / 该工具全部回调数，含成功重试。宿主完成、候选和大纲都不等于读到源码 |
| 歧义后重试命中 | 按歧义调用计数。要求同轮同运行范围，随后发起的 `read_symbol` 真正读到所列声明，文件、起止行、起始列、名称和种类一致 |
| Read 覆盖实现 | 分母为有明确方法体候选且可关联的歧义调用。后续普通 Read 在同轮、同文件完整包含某个候选的行区间才计入。仅部分重叠单列。一次读取可以覆盖多个歧义调用，字节只计一次 |
| 结构后阅读 | 按非空 `get_file_structure` 大纲计数。看同轮随后是否有可核验的同文件 Read，首次可核验的读取是否指定正整数 `limit`。后续字节按全部符合条件的 Read 去重，重复大纲不会重复计入 |
| 大纲后读成员 | 以 `read_symbol` 返回且列出成员的类型大纲为起点，同轮实际读到所列成员源码才计入。只看结构的问题拿到大纲也可能足够 |
| 采用率 | 按已有问题匹配规则，统计有会话和轮次标识、项目索引已启用的适用轮次，包括从未查索引的轮次。实际进入查询或读取回调才算采用，有命中再单列。工具尝试、助手派发、状态查询、提示和提醒分别展示 |
| 耗时与体积 | 插件侧统计从进入工具执行到生成响应文本的服务端耗时和 UTF-8 字节。宿主侧计时边界可能不同。截断、索引尚未完成（`partial`）或扫描过期（`stale`）是可重叠的返回标记 |

**源码核实路径** 只在开启统计期间刷新时核对位置，限本次开启以来且在最近 7 天和所选窗口内的已记录回调。离线 worker 在宿主库内从 `part` 的工具记录提取定位字段和 Read 实际返回的连续行号，按会话目录解析相对路径。不会给普通 Read 增加 Hook，不读取对话消息或将源码传到面板。跨轮、同名异路径、先启动的并行读取、失败、截断和仅有请求范围的记录不能证明覆盖。停止后暂停核对，重新开启从新时段开始。普通 Read 与重试可以同时命中，覆盖不能证明答案正确。

原有歧义恢复率和大纲后读成员按轮统计，只在同一 MCP 进程的内存中比对。缺少标识、宿主未保留工具位置、未运行 Hook、SDK 在回调前拒绝参数、进程重启、存储繁忙等都会减少可用样本。新旧指标分母不同，不应相加。

新增统计保存在插件数据目录的 `usage.sqlite`。只记录时间、类别、标记、耗时、字节和经本机随机密钥处理的轮次标识。写入或调整开关时清理超过 7 天的事件。统计不保存提示词、搜索词、源码、路径、符号名、工具参数、原始标识、完整请求元数据或错误正文，不联网。无法记录时跳过该次统计。

## 提示与 hooks

- `SessionStart` 提示索引状态，并提醒空结果先按 `hint`/`pathMiss` 核对路径再退回 shell grep。`UserPromptSubmit` 识别定义、引用、调用链、文档、业务流程，以及“去掉/下线/删除某功能的收益或影响”类问题（归入引用与调用类采用率统计，提示用 `find_references`、`search_symbol`、`search_docs`）。单独要求“执行 npm test”或“去掉按钮圆角”不会触发专项提示。
- 连续两次大范围搜索未使用索引，或单次结果范围过大时，hooks 最多提醒一次，调用任一索引工具会重置提醒：
  - 大范围工具搜索：工作区/目录级 `Grep`、`Glob` 或 `Explore` 派发；已使用索引后的 `Explore` 派发不计入连续次数。
  - 大范围 shell 搜索（`Bash`）：递归 `grep -r`/`rg` 与非递归通配符/目录 `grep`、`find` 目录搜索；单文件搜索、管道后无文件参数的 `grep`（过滤 stdin）、重定向目标以及 `node_modules`/`target`/`dist` 等未索引目录不计入。
  - 大结果提醒：Grep/Glob 结果涉及至少 10 个文件或截断；Bash 中 `grep`/`rg`/`find` 命令输出过大转存（`<persisted-output>` / `Output too large`，即使目标是显式多文件也会提醒一次）。
- 为降低每次工具调用的开销，hooks 优先运行不依赖 MCP SDK 的轻量入口 `hook.mjs`。`Bash` 的 PreToolUse/PostToolUse 直接执行 `node hook.mjs`（跳过 Windows 上 `sh → cmd → bash` 多层包装），非搜索类 shell 命令在读取项目库和配置前直接退出。其余 hooks 由 `advise-*` 包装脚本优先调用 `hook.mjs`，缺失时回退 `mcp-server.mjs hook …`；`Bash` 直连失败时也会回退到包装脚本。Windows 下包装脚本通过 `run-hook.cmd` 查找 Git Bash；没有 Node 或 bash 时静默退出，不阻塞会话，也不影响 MCP 工具。

## 工具

| 工具 | 回答的问题 | 关键参数 |
| --- | --- | --- |
| `search_symbol` | X 在哪定义、有哪些同名声明 | `query`（精确 → 前缀 → 包含）、`mode`、`kind`、`paths`、`limit`（默认 30）；命中精简为 `name`、去包名的 `container`、`file:line`、`signature` |
| `read_symbol` | 核实声明源码，可附直接下游 | `name` + 可选 `container`、`kind`、`file`，或 `file` + `line`，可加 `column`。支持 `includeCalls`、`maxLines`、`maxChars` |
| `search_text` | 查找字符串、配置键、SQL、前端文案等 | `query`、`paths`、`extensions`、`caseSensitive`、`limit`、`context`、`maxChars`；空结果附 `hint`，`paths` 无文件匹配时带 `pathMiss: true` |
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
- **同名方法**　候选的 `hasBody: true` 表示语法树发现方法体，`false` 表示仅声明，缺失表示无法确认。就绪索引中同名同类的匹配仅有一个带方法体且其余均为声明时，预算允许就附 `retry`。核对接收者和签名后可直接传给 `read_symbol`。它仍会校验定位和文件哈希。接口默认方法也可以有方法体，实际调用目标需要结合调用方和绑定配置判断。
- **直接调用**　`includeCalls` 默认关闭，只对函数、方法和构造器生效。`calls.targets` 给出完整声明静态推断的直接下游，最多 8 个，每个目标至多 3 个 `via` 调用点。调用点的行列属于当前 `symbol.file`，各有 `confidence`。即使源码被截断，调用点也可能在片段外。`calls.truncated` 和 `calls.reasons` 独立报告图上限（`graphLimit`，含最多解析 64 个调用点）和输出预算（`maxChars`）。空列表不能排除未解析的调用。
- **文本搜索**　`search_text` 按文件清单顺序扫描 UTF-8 文本，不建全文库。单行字面量最长 256 个字符，默认忽略大小写，每行仅返回首次命中的行列和片段。可用 `paths` 限目录或文件（必须是真实存在的目录/文件前缀，不是 glob；多源相对路径应用到每个源根，`<源文件夹名>/<子路径>` 或绝对路径只选一个源根），`extensions` 如 `["sql","yml"]`。默认 30 行命中，上限 200 行。前后文 `context` 各 0–5 行。每次最多检查 5000 个文件或读取 64 MiB，`scanned` 为实际读取检查数，`skipped` 记录跳过原因，`reasons` 标注 `limit`、`maxChars`、`scanBudget` 或 `lineClipped`。结果不承诺全库命中总数。零命中时附 `hint` 给出下一步建议（路径修正、放宽 `paths`、缩短字面量或改用 `search_symbol`/`search_docs` 等）；若 `paths` 连一个已索引文件都没匹配到（`pathMiss: true`），`hint` 会明确提示检查 `paths` 而非当作“索引里没有该词”。`pathMiss` 不设置 `truncated`，提示也不会把结果撑超 `maxChars`。
- **搜索限幅**　`search_text` 将整数 `context` 限定为 0–5，将过大的 `limit` 和 `maxChars` 分别限制到 200、24000。`adjusted` 只记录调整过的参数及生效值。上下文还受文件边界与字符预算约束。非整数、非正 `limit` 或小于 512 的字符预算仍会被拒绝。
- **输出体积**　`read_symbol` 和 `search_text` 每次默认限制为 8000 个字符，`maxChars` 可选 512–24000，按紧凑 JSON 的 UTF-16 长度计算，包含元数据、转义和附带的调用关系。结果被截断时优先缩小范围。`search_symbol` / `search_docs` 保留约 12k 字符的列表预算。
- **调用与证据**　`maxNodes` 含根、递归叶和文件级节点，默认 200，上限 1000。每个 `via` 调用点有 `confidence`。静态推断无法确认运行时分派。外部基类缺失可能导致链路不完整，特别是 medium / low 的关系要核实。留意 `index.partial`（仍在索引）和 `index.stale`（清单较久未刷新）。

## 子智能体 `code-index-explorer`

插件在 `agents/code-index-explorer.md` 中定义了一个只读探索子智能体，安装并启用插件后自动注册：规范名 `zcode-code-index:code-index-explorer`，没有同名冲突时也提供裸名别名 `code-index-explorer`（`Agent` 工具的 `subagent_type` 两者都可传）。

- 定义中列出全部 10 个索引工具，沿用父会话模型，保留 `injectAgentsMd: false` 和 `maxTurns: 16`。按 [ZCode 子智能体说明](https://zcode.z.ai/cn/docs/subagents) 和 [CLI 设计文档](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/design/v2/tool/07-subagent.md)，该字段针对单次调用的内部查询循环。宿主 `turnId`、模型请求次数和工具调用次数不能直接互换。插件只提供配置和停止指引，无法据此保证最多 16 次请求或工具调用。
- 简单问题直接回答。梳理流程时先复用证据，陌生文件先查精简结构，再按方法或 Read 的 offset/limit 核实。相邻实现可以合读。委派时带上已知证据、文件范围和一个待核实问题，主会话处理其他分支并复用子报告，避免重复整读。必要时才用限范围的只读 Bash。
- 默认报告以一句结论开头，流程通常列 3–5 条关键事实及精确的 `file:line`，只补充影响判断的未确认项。600 字是建议篇幅，明确要求详细调查时按需展开。只读与篇幅均由角色指引约束。
- 派发 `code-index-explorer` 会重置连续搜索提醒，hooks 保持提示原样。使用分析单列派发，只有实际查询或读取才算采用。内置 Explore 无索引工具，仅收到读取范围提示。其他角色得到简短的工具建议，同一标记不重复追加。插件不自动派发任务或更换角色。
- **索引被关闭时**：工具返回 `disabled: true` / `state: "disabled"`，它会在报告中说明并回退到常规只读搜索（此时也可改用 Explore）。

## 工作方式

```
扩展激活 / 可见会话变化 → 优先处理焦点项目，按项目去重并依次更新
MCP server 启动 → 主动检查当前会话项目，之后每隔约 2 秒检查开关和源文件夹变化
  └─ 两个入口复用同一套索引流水线和项目写锁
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
- Vue SFC（`.vue`）：索引 `<script>` / `<script setup>`（TypeScript / TSX / JavaScript）与 `<template>`；`<style>` 和自定义块不索引。Options API（`methods` / `computed` / `props` / `data` / `setup` 返回对象）与 `defineProps` / `defineOptions` 宏（含本地 `interface` / `type` 引用）会生成组件内符号；组件名取 `defineOptions` / `name` 选项或文件名（`index.vue` 取上级目录）。模板记录组件标签（PascalCase 或 kebab-case）、事件处理器、指令 / 绑定表达式与 `{{ }}` 插值中引用的脚本绑定；`v-for` / `v-slot` 局部变量不记录，未在脚本中声明或导入的名字会被过滤。
- 文档标题按 Markdown ATX 标题（`#` … `######`）切分，忽略围栏代码块、HTML 注释和文件开头 YAML front matter 内的 `#`；Setext 标题（下划线式）不识别。
- `read_symbol` 和 `search_text` 共用最近扫描的文件清单和单文件 2,500,000 字节上限。Git 通过 `ls-files` 列出已跟踪及未被忽略的未跟踪文件，非 Git 或 Git 不可用时按内置忽略目录遍历。新建文件或忽略规则变化可能要等下一轮扫描。拒绝越界路径，跳过链接重定向、非普通文件、二进制及无效 UTF-8。
- 首次打开大仓库需要几十秒到几分钟（ZCode 仓库 9.5k 文件约 15 s），期间查询返回部分结果。
- TypeScript 编译器精确解析（Phase 2）尚未实现。

## 常见问题

**插件市场里添加后找不到插件，或安装失败？**
确认粘贴的是仓库地址 `https://github.com/onethefish/zcode-code-index`；如果使用本地目录，确认选中的是包含 `marketplace.json` 的项目根目录，而不是 `plugins/zcode-code-index` 子目录。添加后刷新市场，再进入「个人」安装；如果提示不兼容，请先更新 ZCode 到支持扩展插件 API 1.4.0 及以上的版本。

**安装后左侧没有「索引管理」，或点击后打不开？**
先执行 **重新加载扩展**，或完全退出并重新打开 ZCode。索引管理面板是 ZCode 扩展视图，仅在 **ZCode 桌面版本地工作区** 中显示；Web、手机远控和远程工作区不显示扩展视图，但 MCP 工具与 hooks 仍可在加载插件 MCP 的会话中使用。

**索引工具不可用，或 MCP server `code-index` 启动失败？**
先确认本机 `node -v` 为 v24 或更高版本（插件依赖 Node 内置的 `node:sqlite`）。如果 ZCode 的受限运行环境没有传入自建 Node 路径，请把 Node 安装目录加入系统 `PATH` 后完全重启 ZCode。

**Agent 为什么没有调用索引工具？**
安装或更新插件后，请 **新建一个会话**（旧会话可能保留旧的工具目录），并确认插件在 **设置 → 插件** 中已启用，MCP server `code-index` 连接正常。也可以先在任务里明确说「调用 code-index 工具查看当前索引状态」或「搜索符号 xxx」。如果工具列表为空，检查 ZCode 的 MCP 状态并重新加载扩展。

**Windows 上看不到 hooks 提示？**
hooks 脚本是 POSIX sh，Windows 下由 `run-hook.cmd` 查找 Git Bash（PATH 或常见安装目录中的 `bash.exe`）执行。没有 Git Bash 时 hooks 静默退出、不阻塞会话，MCP 工具不受影响；安装 Git for Windows 后重启 ZCode 即可。

**刚打开项目时查询不完整或没有结果？**
首次索引大仓库需要几十秒到几分钟，期间结果会带 `index.partial: true`，可调用 `index_status` 或打开索引管理查看进度，等索引完成后再查询。未命中不能证明不存在，可结合 `index.partial` / `index.stale` 判断覆盖范围。

**索引管理一直显示「正在后台统计索引数据…」或很久没更新？**
项目列表优先读取轻量统计缓存 `summary.json`。缓存缺失的大型索引由后台 worker（`summary-worker.mjs`）统计并回写，完成后会自动更新显示。如果长时间没有变化，可以检查 `<dataDir>/logs/index.log`，并确认没有多个会话同时写同一个项目（多会话共享文件锁，只有一个进程实际写库，其余显示等待）。

**工具返回 `disabled: true` / `state: "disabled"`？**
表示该项目在索引管理中被关闭。重新开启该项目的开关后，当前可见或已有 MCP 会话的项目自动增量补齐，已有数据保留复用，无需重启 ZCode。

**为什么多源文件夹项目返回的是绝对路径？**
项目有多个源文件夹时，所有文件路径以绝对路径形式存储与返回，结果里的 `index.roots` / `index_status.roots` 列出全部源文件夹；`file` 参数支持绝对路径或 `<源文件夹名>/<相对路径>`。单源文件夹项目沿用相对路径。

**如何彻底删除索引数据？**
在索引管理中对项目点「删除索引」，会同时关闭开关并删除该项目索引目录；若某个会话仍持有数据库句柄，会写入 `control.json`，待对应 MCP 进程关闭句柄后完成删除。也可以禁用或卸载插件后手动删除插件数据目录（默认 `~/.zcode/cli/plugins/data/zcode-code-index/`）；卸载插件不会自动删除个人数据。

## 更新与卸载

### 更新插件

1. 在 ZCode **插件市场 → 市场源** 中刷新 `zcode-code-index-marketplace`。
2. 回到 **个人 → zcode-code-index-marketplace → ZCode 代码索引**，点击 **更新 / Update**（或重新安装）。
3. 重新加载扩展或重启 ZCode，然后新开会话，使新的扩展视图、MCP 工具和技能生效。

使用命令行时等价于：

```bash
zcode plugins marketplace update zcode-code-index-marketplace
zcode plugins install zcode-code-index@zcode-code-index-marketplace --scope user
```

0.10.0 将索引格式从 3 升至 4，增加方法体标记。已启用的项目首次打开旧索引时自动重建，期间结果可能不完整。保留项目开关和已有插件统计。

### 卸载插件

1. 打开 **设置 → 插件**，找到 **ZCode 代码索引** 并卸载（或禁用）。
2. 重新加载扩展或重启 ZCode。
3. 如需同时删除索引数据、日志和项目开关记录，按需清理插件数据目录 `~/.zcode/cli/plugins/data/zcode-code-index/`（卸载插件不会自动删除个人数据）。

## 平台与使用边界

- **桌面本地工作区**：索引管理面板作为扩展视图运行在 ZCode Desktop 的插件沙箱中，仅桌面本地工作区支持。
- **Web / 手机远控 / 远程工作区**：不显示扩展视图；MCP 工具和 hooks 由插件运行时启动，在加载插件 MCP 的会话中可用。
- **数据与隐私**：插件运行时不联网；索引库、统计缓存和日志只写入本机插件数据目录，不会上传代码或查询内容。
- **只读扫描**：索引只读取项目源文件夹中的文件（遵守 `.gitignore`），不会修改项目文件。
- **权限与开关**：索引按项目开关（默认开启），可随时在索引管理关闭；关闭后工具返回 disabled，hooks 停止提示。

## 版本更新

### 0.11.0

- `search_text` 空结果自恢复：区分 `paths` 未匹配任何已索引文件（返回 `pathMiss: true`）与真实空结果、扩展名过滤无文件、预算截断，并附带具体 `hint`（含多根 `<源文件夹名>/<子路径>` 说明），避免一次路径写错被误判为“索引无数据”后弃用索引。
- 主动使用引导补强：SessionStart 提示空结果先看 `hint`；`UserPromptSubmit` 新增“去掉/下线/删除的收益与影响”类问题识别并给出 `find_references` + `search_docs` 引导；skill 增加收益影响面与 `pathMiss` 处理说明。
- hooks 覆盖 `Bash` 内的宽泛 `grep`/`rg`/`find` 与大输出转存提醒，同时排除单文件、stdin 管道过滤和未索引目录。新增独立打包的轻量入口 `hook.mjs`（不加载 MCP SDK），Bash hook 直连 Node 并对普通命令快速退出，避免给每条 shell 命令增加多层 shell 包装开销。
- 使用分析新增 `pathMiss` 结果分类（与 `empty` 分列、不计命中）和“首查空结果后的同轮行为”（再查比例、后续命中、未再查索引轮次），沿用原表结构与匿名轮次键，不保存路径、hint 或查询内容。
- 沿用索引格式 4，升级无需重建索引。

### 0.10.0

- 同名声明候选新增方法体标记。有唯一方法体且证据充分时提供可复制的 `retry` 参数。工作流与委派提示引导先查结构、按范围核实和复用已有证据。
- 使用分析区分直接源码命中、同轮索引重试、普通 Read 完整覆盖与部分重叠，显示结构后的同文件限行读取和去重字节。位置核对沿用可关闭、可清除的本机统计。
- 宿主提供可靠关联时，按请求去重展示主会话、子会话和合计用量，单列缓存读、未缓存输入与输出，并标明多轮组和未关联样本。
- 索引格式升级为 4，已启用项目首次打开旧索引时自动重建。

### 0.9.0

- 索引管理新增「使用分析」。只读汇总本机 ZCode 的工具调用、耗时、返回字节、同轮模型请求与 Token，并展示后续阅读和搜索情况。
- 可选择开启插件统计，查看命中率、歧义恢复率、大纲后成员读取和各类问题的采用率。统计默认关闭，仅在本机记录，支持随时停止和清除。
- 沿用现有索引格式，升级无需重建索引。

### 0.8.1

- 修复索引管理面板“最近更新”列过窄导致时间被截断的问题：时间单元格占两列显示完整日期时间，并支持悬停查看完整值。

### 0.8.0

- 新增 Vue 单文件组件（`.vue`）索引：解析 `<script>` / `<script setup>`，支持 Options API（`methods` / `computed` / `props` / `data` / `setup`）与 `defineProps` / `defineOptions` 宏。
- 每个 `.vue` 生成组件级符号（取 `defineOptions` / `name` 选项或文件名），模板中的组件标签、事件处理器、指令 / 绑定表达式与插值引用会被索引，可用于跨文件 `find_references`、`get_symbol_at` 与 `analyze_calls`。
- 沿用索引格式 3，非 Vue 项目无需重建索引；开启的项目在下次扫描时自动纳入 `.vue` 文件。

### 0.7.2

- 插件激活时为当前可见的项目自动建库，打开其他项目时自动更新。扩展优先处理焦点项目，同一项目的多个可见会话共用一次更新。未打开的历史项目不会批量建库。
- MCP 会话启动时也主动检查当前项目，覆盖没有工作台事件的场景。关闭或删除索引后保持停用，重新开启后自动恢复当前项目的索引。
- 会话提示区分尚无索引、结果可能不完整和索引可用。扩展更新索引后，已有 MCP 会话在查询时同步统计数据。

### 0.7.1

- `read_symbol` 读不全大型类型时返回成员大纲，定位失败时给出可重试的候选。核实关键方法可加 `includeCalls: true`，一起查看直接下游及调用点。
- `search_text` 自动限制整数上下文和过大的查询预算。例如传入 `context: 6` 仍会搜索，并报告 `adjusted.context: 5`。
- 可选角色 `code-index-explorer` 默认简短报告主链和证据。插件自带的技能与 hooks 引导按缺口查询、复用结果，保留用户选择的角色。
- 沿用 0.7.0 的索引格式 3，升级无需为本次修改重建索引。

### 0.7.0

- 新增 `read_symbol` 与 `search_text`，分别用于核对一个声明和查找项目文本。
- 调用树严格计算节点数，每个调用点附置信度。Java 优先沿字段声明类型和可定位的继承关系查找方法。
- 业务流程问题优先浅查主链。大纲可以仅返回指定类型及必要的父级。
- 索引格式升级到 3。已启用的项目首次打开旧索引时会自动重建，期间结果可能不完整。项目开关保留。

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
