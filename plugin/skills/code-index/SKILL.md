---
name: code-index
description: 查找符号定义、文件大纲、符号引用、调用链（谁调用/调用了谁）时使用本工作区的代码索引工具，替代 grep 和大范围 Explore。Use for where-is-X-defined, what a file declares, who calls/uses/extends X, and call chains.
when_to_use: 问题涉及符号定义位置、文件结构、引用/使用方、调用关系或影响范围；已知名字要定位声明；动手前先了解一个大文件声明了什么
license: MIT
---
# 代码索引（code-index）

本插件在后台为 ZCode 项目维护一份**增量代码索引**（Java、Kotlin、TypeScript/TSX/JavaScript、Python、Go），覆盖项目的全部源文件夹（一个项目可以有多个源文件夹），并以 MCP 工具暴露。会话开始时自动建立或刷新；首次打开大仓库需要几十秒到几分钟，期间工具返回部分结果。索引可在 ZCode 的「索引管理」面板中按项目启用/关闭、手动更新或删除；如果当前项目被关闭，工具会返回 `state: "disabled"`。

## 工具选择

| 问题 | 用哪个 |
| --- | --- |
| X 在哪定义 / 有哪些同名声明 / 重载 | `search_symbol`；要看某处名字解析到哪用 `get_symbol_at` |
| 这个文件声明了什么 / 先了解结构 | `get_file_structure` |
| 这一行上的名字是什么 / 跳转到定义 | `get_symbol_at` |
| 谁用了 X / 谁继承、实现、构造了 X | `find_references` |
| 谁调用 X / X 调用了谁 / 调用链、影响范围 | `analyze_calls`（`incoming` = 调用者，`outgoing` = 被调用） |
| 按文件名找文件（遵守 .gitignore） | `search_file` |
| 结果不全、确认索引进度 | `index_status` |

## 规则

1. 只要问题能落到“名字 → 声明 / 引用 / 调用”，**先查索引**，再按需 `Read` 具体行复核。不要用 grep 搜类名、函数名来推调用链：同名无关函数会混进来。
2. 同名声明多时，用 `container`（外层类型或命名空间）或 `file` + `line` 消歧；结果里的 `otherDeclarations` 提示还有同名声明。
3. 每个结果带 `index` 块：`partial: true` 表示仍在后台索引，结果可能不全，看 `progress` 后稍后重试或换更具体的查询；`stale: true` 表示文件列表较久没刷新。
4. `confidence` 为 `low` / `medium` 的解析是按名字 + import / 包规则推断的（tree-sitter 不做类型检查）。关键结论要 `Read` 对应位置确认后再引用。
5. 索引只覆盖声明级元素：参数、函数内局部变量、字符串字面量不在索引里，这类问题用 grep。
6. 结果里的路径：单源文件夹项目相对主源文件夹（见 `index.projectRoot`，与旧版一致）；多源文件夹项目的路径为绝对路径，`index.roots`（或 `index_status.roots`）列出全部源文件夹。`file` 参数可直接传结果中的路径，也接受 `<源文件夹名>/<相对路径>`；`paths` 过滤可用相对路径（应用于每个源文件夹）、`<源文件夹名>/...` 或绝对路径。
7. 如果任何索引工具返回 `disabled: true` 或 `state: "disabled"`，说明用户已在该项目关闭索引：本会话不要再调用索引工具，改用常规的 grep / 文件搜索 / Read / Explore。

## 典型流程

- **调用链**：`search_symbol` 定位 → `analyze_calls`（`depth` 2）→ 对关键节点 `get_file_structure` → 只 `Read` 需要的行。
- **改动前的影响评估**：`find_references`（先看 `filesList`）+ `analyze_calls` `incoming`。
- **接手大文件**：`get_file_structure` → 只读需要的范围。
- **给 Explore 子智能体派活前**：先用索引拿到精确的文件与行号，把范围缩小后再派发。
