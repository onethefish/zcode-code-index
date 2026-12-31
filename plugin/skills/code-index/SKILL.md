---
name: code-index
description: 定位符号、核对方法源码、梳理业务执行流程或调用链、查引用与影响范围，搜索配置、SQL、前端文案和项目文档。Use for symbol lookup, call paths, source snippets and project text search.
when_to_use: 询问代码位置、业务如何执行、文件结构、调用方、使用方、需求或设计文档内容时
license: MIT
---

# 工作区代码索引

先复用已有证据。每次只补一个会影响判断的缺口，足以回答就停。索引返回 disabled 时停止索引查询，使用限定范围的常规只读工具。

## 选择最短路径

- **流程入口**　先复用已知位置。陌生文件先查一次 `get_file_structure`（detail=minimal），再按方法核实。相邻实现可以合并为一次带 offset/limit 的 Read。遇到同名声明，`hasBody` 只表示有无方法体，核对接收者、签名后可直接将 `retry` 作为 `read_symbol` 参数。多个实现时结合调用方与绑定配置确认。
- **定位**　文件名用 `search_file`，声明用 `search_symbol`，位置解析用 `get_symbol_at`，引用、实现和继承用 `find_references`。只问位置时给出位置即可。
- **关键方法**　直接 `read_symbol`，同时需要下游就加 `includeCalls: true`。用 name + container 或准确的 file + line。不要用 line=1 试读文件。定位失败时核对候选签名，按其 file、line、column、name、kind 重试。大类返回大纲时直接选方法，缺结构时才查 `get_file_structure`（detail=minimal，kinds=["method","constructor"]）。
- **业务流程**　只有业务词时用 `search_text` 查路由、配置、SQL 或界面文案，context 取 0–5。只需调用关系或缺上游时用 `analyze_calls`（outgoing 或 incoming，depth 1，maxNodes 12）。不重查已有的直接调用。按需核对 medium / low、接口分派和异步边界。核实入口、关键判断、状态变化和结果后结束，仅追查影响结论的缺口、冲突或明确要求的分支。
- **收益与影响面**　分析去掉、下线或删除某功能的收益与影响时，用 `find_references` 查消费方与写入点、`search_symbol` 定位入口，并用 `search_docs` 核对设计契约与约束，避免只用宽词 grep 注释漏读规则。
- **文档**　用 `search_docs` 查 Markdown / MDX / 纯文本章节，多词默认先全部匹配再放宽，严格匹配用 mode=all。需要标题树再查文件大纲。

沿用多源项目返回的绝对路径。命中过多用 paths、extensions、kind 或具体词收窄。`search_text` 空结果先看 `hint` 和 `pathMiss`：`paths` 必须是真实存在的目录或文件前缀（多源可用 `<源文件夹名>/<子路径>` 或绝对路径），按提示放宽路径重试一次或先用 `search_file` 确认目录，不要因一次路径写错就放弃索引改用全仓 shell grep。长方法先限定路径搜索关键条件，再用 Read 的 offset/limit 核实小段。复用大纲和片段，避免重复搜索、连续切片通读或再用 Bash 复查。工具不可用或覆盖不足时，按需用 Grep / Glob / Read，仍有缺口才用限范围、限输出的只读 Bash。结合 truncated、calls.truncated、index.partial 和 index.stale 判断覆盖范围，必要时查 `index_status`。未命中不能证明不存在。

## 主会话与委派

简单问题就地回答。按用户指定的角色和范围委派，附已知证据、文件行范围、一个待核实问题与停止条件。主会话处理互不重叠的分支，复用子报告，仅在缺证或冲突时补读，避免父子同时全仓探索或重复整读。可选只读角色 `zcode-code-index:code-index-explorer` 可直接查索引。给内置 Explore 提供具体位置。

默认请子智能体简短返回结论、关键主链与精确的 `file:line`，仅列影响判断的未确认项。省略搜索过程和大段源码。明确要求详细调查时按要求展开。
