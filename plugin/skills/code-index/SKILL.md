---
name: code-index
description: 定位符号、核对方法源码、梳理业务执行流程或调用链、查引用与影响范围，搜索配置、SQL、前端文案和项目文档。Use for symbol lookup, call paths, source snippets and project text search.
when_to_use: 询问代码位置、业务如何执行、文件结构、调用方、使用方、需求或设计文档内容时
license: MIT
---

# 工作区代码索引

索引随项目启用。先复用对话中的证据，只查询回答问题尚缺的部分。遇到 `disabled: true` 或 `state: "disabled"` 时停止调用索引工具，改用常规搜索和按行读取。

## 选择最短路径

- **单点问题**用 `search_symbol` 查声明或 `get_symbol_at` 查位置。有名称和容器或准确的文件与行号时，直接用 `read_symbol` 读目标方法。重名先核对候选和签名，必要时加 kind。确认位置后无需通读所在文件。
- **业务流程**先定位入口。只有业务词时用 `search_text` 查路由、配置、SQL 或界面文案。优先浅查 `analyze_calls`（outgoing，depth 1，maxNodes 12），核实关键条件、状态变化、最终结果。找上游用 incoming，找引用、实现和继承用 `find_references`。只在主链缺失、证据冲突或明确要求的分支继续展开。静态推断有误差，尤其要核对 medium / low、同名方法和异步边界。
- **未知结构**用 `search_file` 按 glob 找文件，`get_file_structure` 优先 detail=minimal 和 kinds=["method"]。复用现有大纲和片段。长方法先用路径限定的 `search_text` 找关键行，再用 Read 的 offset/limit 小范围核实。避免重复读取和连续切片通读。
- **文档**用 `search_docs` 查 Markdown / MDX / 纯文本章节，多词默认先全部匹配再放宽，严格匹配用 mode=all。需要标题树再查文件大纲。

多源项目可直接传结果中的绝对路径，paths 支持相对路径或唯一源文件夹名前缀。命中过多用 paths、extensions、kind 或更具体的关键词缩小范围。留意 truncated、index.partial 和 index.stale，必要时查 `index_status`。未命中不能证明不存在。

## 主会话与委派

简单问题就地回答。确需委派时尊重用户选定的角色，只交给它一个明确的缺口，附已有证据、相关路径和行范围、要核实的判断与停止条件。不要让多个任务重查同一链路。可选只读角色 `zcode-code-index:code-index-explorer` 可直接查索引。内置 Explore 无索引工具，给它具体位置即可。hooks 自动补充简短指引。

证据足够即停。结论先行，按主链列出已核实的事实及 `file:line`，单列未确认项。不要复述工具输出或粘贴大段源码。
