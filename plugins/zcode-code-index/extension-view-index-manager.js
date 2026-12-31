<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Index Manager</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: var(--color-background-primary, #ffffff);
      --bg-soft: var(--color-background-secondary, #f5f5f5);
      --card: var(--color-background-primary, #ffffff);
      --fg: var(--color-text-primary, #1f2328);
      --muted: var(--color-text-secondary, #6b7280);
      --border: var(--color-border-primary, rgba(128, 128, 128, 0.24));
      --ghost: var(--color-background-ghost, rgba(128, 128, 128, 0.12));
      --accent: var(--color-ring-primary, #2563eb);
      --accent-soft: rgba(37, 99, 235, 0.12);
      --ok: #16a34a;
      --ok-soft: rgba(22, 163, 74, 0.12);
      --warn: #d97706;
      --warn-soft: rgba(217, 119, 6, 0.14);
      --danger: #dc2626;
      --danger-soft: rgba(220, 38, 38, 0.1);
      --radius: var(--border-radius-md, 8px);
      --radius-sm: var(--border-radius-sm, 5px);
      --font: var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif);
      --mono: var(--font-mono, ui-monospace, "SF Mono", Menlo, Consolas, monospace);
    }
    html[data-theme="dark"] {
      color-scheme: dark;
      --bg: var(--color-background-primary, #151619);
      --bg-soft: var(--color-background-secondary, #1c1e22);
      --card: var(--color-background-primary, #1a1c20);
      --fg: var(--color-text-primary, #e8eaed);
      --muted: var(--color-text-secondary, #9aa0a6);
      --border: var(--color-border-primary, rgba(255, 255, 255, 0.14));
      --ghost: var(--color-background-ghost, rgba(255, 255, 255, 0.08));
      --accent: var(--color-ring-primary, #7aa2ff);
      --accent-soft: rgba(122, 162, 255, 0.16);
      --ok: #4ade80;
      --ok-soft: rgba(74, 222, 128, 0.14);
      --warn: #fbbf24;
      --warn-soft: rgba(251, 191, 36, 0.16);
      --danger: #f87171;
      --danger-soft: rgba(248, 113, 113, 0.14);
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; }
    body {
      background: var(--bg);
      color: var(--fg);
      font: 12px/1.5 var(--font);
      overflow: hidden;
    }
    #app {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      padding: 14px 16px 12px;
      gap: 10px;
    }
    .head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex: none; }
    .title { display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 600; }
    .title svg { width: 17px; height: 17px; color: var(--accent); flex: none; }
    .subtitle { margin-top: 2px; color: var(--muted); font-size: 11.5px; }
    .head-actions { display: flex; align-items: center; gap: 6px; flex: none; }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 5px;
      height: 26px; padding: 0 10px;
      border: 1px solid var(--border); border-radius: var(--radius-sm);
      background: var(--card); color: var(--fg);
      font: inherit; font-size: 11.5px; cursor: pointer; white-space: nowrap;
      transition: background 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
    }
    .btn:hover:not(:disabled) { background: var(--ghost); }
    .btn:disabled { opacity: 0.5; cursor: default; }
    .btn.primary { border-color: var(--accent); color: var(--accent); }
    .btn.danger { color: var(--danger); }
    .btn.danger.solid { background: var(--danger); border-color: var(--danger); color: #fff; }
    .btn.ghost { background: transparent; }
    .summary { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: none; }
    .chip {
      display: inline-flex; align-items: baseline; gap: 6px;
      padding: 4px 10px; border: 1px solid var(--border); border-radius: 999px;
      background: var(--bg-soft); color: var(--muted); font-size: 11px;
    }
    .chip b { color: var(--fg); font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
    .chip.dir { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block; line-height: 1.5; }
    .notice {
      flex: none; padding: 7px 10px; border-radius: var(--radius-sm);
      border: 1px solid var(--border); background: var(--bg-soft); color: var(--fg); font-size: 11.5px;
      white-space: pre-wrap; word-break: break-word;
    }
    .notice.ok { border-color: transparent; background: var(--ok-soft); color: var(--ok); }
    .notice.error { border-color: transparent; background: var(--danger-soft); color: var(--danger); }
    .notice.warn { border-color: transparent; background: var(--warn-soft); color: var(--warn); }
    .list { flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 9px; padding-right: 2px; }
    .card {
      flex: none;
      border: 1px solid var(--border); border-radius: var(--radius);
      background: var(--card); padding: 11px 12px;
      display: flex; flex-direction: column; gap: 9px;
    }
    .card.current { border-color: color-mix(in srgb, var(--accent) 45%, var(--border)); }
    .card.off .proj-name .name { color: var(--muted); }
    .card-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .proj-info { min-width: 0; flex: 1 1 200px; }
    .proj-name { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
    .proj-name .name { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
    .badge {
      display: inline-flex; align-items: center; height: 18px; padding: 0 7px; border-radius: 999px;
      font-size: 10.5px; font-weight: 500; white-space: nowrap;
    }
    .badge.current { background: var(--accent-soft); color: var(--accent); }
    .badge.on { background: var(--ok-soft); color: var(--ok); }
    .badge.off { background: var(--ghost); color: var(--muted); }
    .badge.none { background: var(--warn-soft); color: var(--warn); }
    .badge.pending { background: var(--danger-soft); color: var(--danger); }
    .proj-path { margin-top: 3px; color: var(--muted); font-family: var(--mono); font-size: 10.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .roots { margin-top: 4px; display: flex; flex-direction: column; gap: 3px; }
    .root-row { display: flex; align-items: center; gap: 5px; min-width: 0; color: var(--muted); font-size: 10.5px; }
    .root-row svg { width: 12px; height: 12px; flex: none; opacity: 0.7; }
    .root-row .root-path { font-family: var(--mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .root-row .badge { height: 16px; padding: 0 6px; font-size: 10px; }
    .badge.primary { background: var(--accent-soft); color: var(--accent); }
    .badge.missing { background: var(--warn-soft); color: var(--warn); }
    .badge.legacy { background: var(--ghost); color: var(--muted); }
    .proj-hint { margin-top: 3px; color: var(--muted); font-size: 11px; }
    .card-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; flex: none; }
    .switch-wrap { display: inline-flex; align-items: center; gap: 6px; margin-right: 2px; color: var(--muted); font-size: 11px; }
    .switch {
      position: relative; width: 32px; height: 18px; padding: 0; border: 0; border-radius: 999px;
      background: var(--border); cursor: pointer; transition: background 0.15s ease;
    }
    .switch .knob {
      position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%;
      background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
      transition: transform 0.15s ease;
    }
    .switch[aria-checked="true"] { background: var(--ok); }
    .switch[aria-checked="true"] .knob { transform: translateX(14px); }
    .switch:disabled { opacity: 0.5; cursor: default; }
    .job { display: flex; flex-direction: column; gap: 4px; padding: 7px 9px; border-radius: var(--radius-sm); background: var(--bg-soft); }
    .job.hidden { display: none; }
    .job-line { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--muted); font-size: 11px; }
    .job-line b { color: var(--fg); font-weight: 600; }
    .bar { height: 5px; border-radius: 999px; background: var(--border); overflow: hidden; }
    .bar > i { display: block; height: 100%; border-radius: inherit; background: var(--accent); transition: width 0.2s ease; }
    .bar.indeterminate > i { width: 35%; animation: slide 1.1s ease-in-out infinite; }
    @keyframes slide { 0% { transform: translateX(-100%); } 100% { transform: translateX(300%); } }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(82px, 1fr)); gap: 6px; }
    .stat { min-width: 0; padding: 6px 8px; border-radius: var(--radius-sm); background: var(--bg-soft); }
    .stat.wide { grid-column: span 2; }
    @media (max-width: 190px) { .stat.wide { grid-column: auto; } }
    .stat .k { color: var(--muted); font-size: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .stat .v { margin-top: 1px; font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .stat .v.warn { color: var(--warn); }
    .stat .v.danger { color: var(--danger); }
    .empty {
      flex: 1 1 auto; display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 8px; padding: 30px 20px; color: var(--muted); text-align: center;
    }
    .empty[hidden] { display: none; }
    .empty svg { width: 30px; height: 30px; opacity: 0.5; }
    .loading { color: var(--muted); font-size: 11.5px; padding: 8px 2px; }
    .loading[hidden] { display: none; }
    .list::-webkit-scrollbar { width: 8px; }
    .list::-webkit-scrollbar-thumb { background: var(--border); border-radius: 999px; }
    [hidden] { display: none !important; }
    .nav, .range { display: flex; align-items: center; gap: 4px; }
    .nav { border-bottom: 1px solid var(--border); }
    .nav button { border: none; border-bottom: 2px solid transparent; border-radius: 0; background: transparent; height: 30px; }
    .nav button[aria-pressed=true] { border-color: var(--accent); color: var(--accent); font-weight: 600; }
    #usage-range { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
    .range { background: var(--bg-soft); border-radius: var(--radius-sm); padding: 2px; }
    .range button { height: 23px; background: transparent; color: var(--muted); border-color: transparent; }
    .range button[aria-pressed=true] { background: var(--card); color: var(--fg); border-color: var(--border); }
    #usage { font-variant-numeric: tabular-nums; }
    #usage .card { min-width: 0; gap: 8px; }
    #usage h2 { font-size: 13px; font-weight: 600; margin: 0; }
    .usage-note { color: var(--muted); font-size: 11.5px; overflow-wrap: anywhere; }
    .usage-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
    @media (max-width: 525px) { .usage-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 280px) { .usage-grid { grid-template-columns: 1fr; } }
    .usage-grid .stat { padding: 8px 10px; }
    .usage-grid .k { font-size: 11px; white-space: normal; }
    .usage-grid .v { font-size: 15px; line-height: 1.4; white-space: normal; overflow-wrap: anywhere; }
    .usage-grid small { color: var(--muted); font-size: 11px; font-weight: normal; }
    #usage summary { cursor: pointer; color: var(--accent); padding: 3px 0; }
    .table-wrap { max-width: 100%; overflow-x: auto; scrollbar-width: thin; scrollbar-color: var(--border) transparent; }
    #usage table { width: 100%; border-spacing: 0; white-space: nowrap; font-size: 11.5px; text-align: right; }
    #usage th, #usage td { padding: 5px 7px; border-bottom: 1px solid var(--border); }
    #usage th { color: var(--muted); font-size: 11px; font-weight: 500; }
    #usage tr:last-child td { border-bottom: 0; }
    #usage tr > :first-child { position: sticky; left: 0; background: var(--card); text-align: left; padding-left: 0; }
    #usage tbody tr:hover td { background: var(--bg-soft); }
    #usage .meter { height: 3px; background: var(--accent-soft); margin: 3px 0; border-radius: 2px; }
    #usage .meter i { display: block; height: 100%; border-radius: inherit; background: var(--accent); }
    #usage .card-top { align-items: center; }
  </style>
</head>
<body>
  <div id="app">
    <header class="head">
      <div>
        <div class="title">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 3 3 7.5 12 12l9-4.5L12 3Z"></path>
            <path d="M3 12l9 4.5 9-4.5"></path>
            <path d="M3 16.5 12 21l9-4.5"></path>
          </svg>
          <span id="title">索引管理</span>
        </div>
        <div class="subtitle" id="subtitle"></div>
      </div>
      <div class="head-actions">
        <button class="btn ghost" id="refresh" type="button"></button>
      </div>
    </header>

    <nav class="nav">
      <button class="btn" id="projects-tab" type="button" aria-controls="list" aria-pressed="true"></button>
      <button class="btn" id="usage-tab" type="button" aria-controls="usage" aria-pressed="false"></button>
    </nav>
    <section class="summary" id="summary"></section>
    <section id="usage-range" hidden>
      <div class="range" id="period"></div>
      <span class="usage-note" id="as-of"></span>
    </section>

    <div id="notice" class="notice" hidden></div>

    <main id="usage" class="list" hidden></main>
    <main id="list" class="list"></main>
    <div id="loading" class="loading" hidden></div>
    <div id="empty" class="empty" hidden>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2"></rect>
        <path d="M3 9h18"></path>
        <path d="M9 14h6"></path>
      </svg>
      <div id="emptyText"></div>
    </div>
  </div>

  <script>
    (function () {
      "use strict";

      var TEXT = {
        zh: {
          title: "索引管理",
          subtitle: "按项目启用、关闭、更新或删除代码索引",
          refresh: "刷新",
          projects: "项目",
          enabledCount: "已启用",
          space: "索引占用",
          enabled: "已启用",
          disabled: "已关闭",
          current: "当前工作区",
          noIndex: "无索引",
          pendingDelete: "待会话释放后删除",
          indexSwitch: "索引",
          update: "更新索引",
          updating: "更新中…",
          delete: "删除索引",
          confirmDelete: "确认删除？",
          cancel: "取消",
          filesIndexed: "已索引文件",
          pending: "待处理",
          failed: "失败",
          symbols: "符号",
          refs: "引用",
          docSections: "文档章节",
          size: "占用空间",
          updated: "最近更新",
          never: "—",
          empty: "还没有索引项目。打开一个项目并运行一次会话后，它会出现在这里。",
          bridgeError: "当前环境不支持扩展面板调用",
          loadFailed: "加载失败",
          deleteFailed: "删除失败",
          deleteHint: "再次点击“确认删除？”执行删除；删除会关闭该项目的索引并删除其所有源文件夹的索引数据。",
          rootsCount: "{n} 个源文件夹",
          primary: "主要",
          missingFolder: "目录不存在",
          legacyBadge: "未关联的索引",
          legacyHint: "这是没有对应项目的旧索引目录，只会占用空间，可直接删除。",
          sourceFolders: "源文件夹",
          updateStarted: "已开始更新索引。",
          deleteDone: "索引已删除，且该项目索引已关闭。",
          deletePending: "删除请求已提交：相关会话释放索引文件后会自动删除。",
          enabledMsg: "已启用该项目的代码索引。",
          disabledMsg: "已关闭该项目的代码索引。",
          phaseStarting: "准备中",
          phaseScanning: "扫描文件",
          phaseIndexing: "解析并写入索引",
          phaseWaiting: "等待其他会话完成写入",
          phaseReady: "就绪",
          phaseError: "出错",
          jobFailed: "更新失败",
          jobProgress: "已完成 {done}/{total}",
          missing: "尚未建立索引",
          disabledHint: "索引已关闭：代理不会查询，该项目所有源文件夹也不会自动建立索引。",
          statsPending: "正在后台统计索引数据，请稍候…",
          runtimeInfo: "数据目录：{dir}"
        },
        en: {
          title: "Index Manager",
          subtitle: "Enable, disable, update or delete the code index per project",
          refresh: "Refresh",
          projects: "Projects",
          enabledCount: "Enabled",
          space: "Index storage",
          enabled: "Enabled",
          disabled: "Disabled",
          current: "Current workspace",
          noIndex: "No index",
          pendingDelete: "Delete pending release",
          indexSwitch: "Index",
          update: "Update index",
          updating: "Updating…",
          delete: "Delete index",
          confirmDelete: "Confirm delete?",
          cancel: "Cancel",
          filesIndexed: "Indexed files",
          pending: "Pending",
          failed: "Failed",
          symbols: "Symbols",
          refs: "References",
          docSections: "Doc sections",
          size: "Storage",
          updated: "Last update",
          never: "—",
          empty: "No indexed projects yet. Open a project and start a session once; it will appear here.",
          bridgeError: "This environment cannot call the extension panel API",
          loadFailed: "Failed to load",
          deleteFailed: "Delete failed",
          deleteHint: "Click \"Confirm delete?\" to proceed; deleting turns the project's index off and removes index data for all of its source folders.",
          rootsCount: "{n} source folders",
          primary: "Primary",
          missingFolder: "Folder missing",
          legacyBadge: "Unlinked index",
          legacyHint: "This old index directory does not belong to any project; delete it to reclaim space.",
          sourceFolders: "Source folders",
          updateStarted: "Index update started.",
          deleteDone: "Index deleted and the project's index switch turned off.",
          deletePending: "Delete requested: live sessions will remove the files after releasing the database.",
          enabledMsg: "Code indexing enabled for this project.",
          disabledMsg: "Code indexing disabled for this project.",
          phaseStarting: "Starting",
          phaseScanning: "Scanning files",
          phaseIndexing: "Parsing and writing index",
          phaseWaiting: "Waiting for another session to finish writing",
          phaseReady: "Ready",
          phaseError: "Error",
          jobFailed: "Update failed",
          jobProgress: "{done}/{total} done",
          missing: "No index yet",
          disabledHint: "Index is off: agents will not query it and none of this project's source folders will be indexed automatically.",
          statsPending: "Collecting index statistics in the background…",
          runtimeInfo: "Data directory: {dir}"
        }
      };

      var state = {
        locale: "zh",
        analytics: false,
        days: 30,
        report: null,
        fetching: false,
        confirmClear: false,
        projects: [],
        dataDir: "",
        loading: false,
        loadedOnce: false,
        busy: {},
        confirmKey: null,
        confirmTimer: null,
        notice: null,
        noticeTimer: null
      };

      function localeIsZh(locale) {
        return !/^en/i.test(String(locale || "zh"));
      }

      function t(key, params) {
        var table = TEXT[state.locale] || TEXT.zh;
        var value = table[key] != null ? table[key] : (TEXT.zh[key] != null ? TEXT.zh[key] : key);
        if (params) {
          Object.keys(params).forEach(function (name) {
            value = value.replace(new RegExp("\\{" + name + "\\}", "g"), String(params[name]));
          });
        }
        return value;
      }

      function $(id) { return document.getElementById(id); }

      function esc(value) {
        return String(value == null ? "" : value)
          .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
      }

      function fmtNumber(value) {
        var n = Number(value || 0);
        if (!isFinite(n)) return "0";
        try { return n.toLocaleString(localeIsZh(state.locale) ? "zh-CN" : "en-US"); } catch (e) { return String(n); }
      }

      function fmtBytes(bytes) {
        var n = Number(bytes || 0);
        if (!isFinite(n) || n <= 0) return "—";
        var units = ["B", "KB", "MB", "GB", "TB"];
        var index = 0;
        while (n >= 1024 && index < units.length - 1) { n /= 1024; index++; }
        return (index === 0 ? Math.round(n) : n.toFixed(n >= 10 ? 0 : 1)) + " " + units[index];
      }

      function fmtTime(iso) {
        if (!iso) return t("never");
        var date = new Date(iso);
        if (isNaN(date.getTime())) return t("never");
        try {
          return date.toLocaleString(localeIsZh(state.locale) ? "zh-CN" : "en-US", {
            year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
          });
        } catch (e) {
          return date.toISOString();
        }
      }

      function phaseLabel(phase) {
        switch (phase) {
          case "starting": return t("phaseStarting");
          case "scanning": return t("phaseScanning");
          case "indexing": return t("phaseIndexing");
          case "waiting": return t("phaseWaiting");
          case "error": return t("phaseError");
          case "ready": return t("phaseReady");
          default: return String(phase || "");
        }
      }

      function applyHostContext() {
        var zc = window.zcode;
        var hc = (zc && zc.hostContext) || {};
        var theme = hc.theme || document.documentElement.dataset.theme || "light";
        document.documentElement.dataset.theme = String(theme).toLowerCase().indexOf("dark") >= 0 ? "dark" : "light";
        var vars = hc.styles && hc.styles.variables;
        if (vars && typeof vars === "object") {
          Object.keys(vars).forEach(function (name) {
            if (name.indexOf("--") === 0 && typeof vars[name] === "string") {
              document.documentElement.style.setProperty(name, vars[name]);
            }
          });
        }
        if (hc.locale) {
          var next = localeIsZh(hc.locale) ? "zh" : "en";
          if (next !== state.locale) {
            state.locale = next;
            renderChrome();
            render();
          }
        }
      }

      function setNotice(kind, message, persistent) {
        state.notice = message ? { kind: kind, message: message, persistent: !!persistent } : null;
        if (state.noticeTimer) { clearTimeout(state.noticeTimer); state.noticeTimer = null; }
        renderNotice();
        if (state.notice && !persistent) {
          state.noticeTimer = setTimeout(function () {
            state.notice = null;
            state.noticeTimer = null;
            renderNotice();
          }, 5000);
        }
      }

      function renderNotice() {
        var el = $("notice");
        if (!state.notice) { el.hidden = true; el.textContent = ""; el.className = "notice"; return; }
        el.hidden = false;
        el.className = "notice " + (state.notice.kind || "");
        el.textContent = state.notice.message;
      }

      async function callTool(name, args) {
        var zc = window.zcode;
        if (!zc || typeof zc.callTool !== "function") throw new Error(t("bridgeError"));
        var result = await zc.callTool(name, args || {});
        var data = result && result.structuredContent;
        if (!data && result && Array.isArray(result.content)) {
          var textPart = null;
          for (var i = 0; i < result.content.length; i++) {
            var part = result.content[i];
            if (part && typeof part.text === "string") { textPart = part.text; break; }
          }
          if (textPart) {
            try { data = JSON.parse(textPart); } catch (e) { data = null; }
          }
        }
        if (result && result.isError) {
          var detail = (data && (data.error || data.message)) ||
            (result.content && result.content[0] && result.content[0].text) || "error";
          throw new Error(String(detail));
        }
        return data || {};
      }

      function renderChrome() {
        document.documentElement.lang = state.locale === "zh" ? "zh-CN" : "en";
        $("title").textContent = t("title");
        $("subtitle").textContent = state.analytics ? tr("本机所有项目 · 离线汇总", "All projects on this device · Offline") : t("subtitle");
        $("projects-tab").textContent = t("projects");
        $("usage-tab").textContent = tr("使用分析", "Usage");
        $("projects-tab").setAttribute("aria-pressed", String(!state.analytics));
        $("usage-tab").setAttribute("aria-pressed", String(state.analytics));
        $("summary").hidden = $("list").hidden = state.analytics;
        $("usage").hidden = $("usage-range").hidden = !state.analytics;
        if (state.analytics) $("empty").hidden = true;
        $("refresh").textContent = t("refresh");
        $("emptyText").textContent = t("empty");
      }

      function renderSummary(projects) {
        var enabled = 0;
        var bytes = 0;
        var folders = 0;
        for (var i = 0; i < projects.length; i++) {
          if (projects[i].enabled) enabled++;
          bytes += Number(projects[i].stats && projects[i].stats.bytes || 0);
          folders += Array.isArray(projects[i].roots) ? projects[i].roots.length : 0;
        }
        var html =
          '<span class="chip"><b>' + esc(fmtNumber(projects.length)) + '</b>' + esc(t("projects")) + '</span>' +
          '<span class="chip"><b>' + esc(fmtNumber(folders)) + '</b>' + esc(t("sourceFolders")) + '</span>' +
          '<span class="chip"><b>' + esc(fmtNumber(enabled)) + '</b>' + esc(t("enabledCount")) + '</span>' +
          '<span class="chip"><b>' + esc(fmtBytes(bytes)) + '</b>' + esc(t("space")) + '</span>';
        if (state.dataDir) {
          html += '<span class="chip dir" title="' + esc(state.dataDir) + '">' + esc(t("runtimeInfo", { dir: state.dataDir })) + '</span>';
        }
        $("summary").innerHTML = html;
      }

      function statCell(label, value, cls, wide) {
        var text = value == null ? "" : String(value);
        return '<div class="stat' + (wide ? " wide" : "") + '"><div class="k">' + esc(label) + '</div>' +
          '<div class="v' + (cls ? " " + cls : "") + '" title="' + esc(text) + '">' + esc(text) + '</div></div>';
      }

      function renderJob(job) {
        if (!job) return "";
        var running = job.status === "running";
        var phase = phaseLabel(job.phase);
        var bar = "";
        var progress = job.progress;
        if (running) {
          var line = "";
          if (job.phase === "error") line = t("jobFailed");
          else if (phase) line = phase;
          var detail = "";
          if (progress && progress.total > 0) {
            var percent = Math.max(0, Math.min(100, Math.round((progress.done / progress.total) * 100)));
            detail = t("jobProgress", { done: fmtNumber(progress.done), total: fmtNumber(progress.total) });
            bar = '<div class="bar"><i style="width:' + percent + '%"></i></div>';
          } else {
            bar = '<div class="bar indeterminate"><i></i></div>';
          }
          if (!detail && job.filesPending > 0) detail = t("pending") + " " + fmtNumber(job.filesPending);
          return '<div class="job">' +
            '<div class="job-line"><span><b>' + esc(line) + '</b></span><span>' + esc(detail) + '</span></div>' +
            bar + '</div>';
        }
        if (job.status === "error") {
          return '<div class="job"><div class="job-line"><span><b>' + esc(t("jobFailed")) + '</b></span><span>' +
            esc(job.error || "") + '</span></div></div>';
        }
        return "";
      }

      function renderRoots(project) {
        var roots = Array.isArray(project.roots) ? project.roots : [];
        if (roots.length === 0) {
          if (!project.root) return "";
          roots = [{ root: project.root, isPrimary: true, exists: true }];
        }
        var folderIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"></path></svg>';
        var rows = [];
        for (var i = 0; i < roots.length; i++) {
          var root = roots[i] || {};
          var tags = "";
          if (roots.length > 1 && root.isPrimary) tags += '<span class="badge primary">' + esc(t("primary")) + '</span>';
          if (root.exists === false) tags += '<span class="badge missing">' + esc(t("missingFolder")) + '</span>';
          rows.push('<div class="root-row" title="' + esc(root.root || "") + '">' + folderIcon +
            '<span class="root-path">' + esc(root.root || "") + '</span>' + tags + '</div>');
        }
        return '<div class="roots">' + rows.join("") + '</div>';
      }

      function renderCard(project) {
        var stats = project.stats || {};
        var job = project.job;
        var running = !!(job && job.status === "running");
        var statsPending = stats.statsPending === true && !running;
        var pendingValue = statsPending ? "…" : null;
        var busy = !!state.busy[project.key];
        var confirming = state.confirmKey === project.key;
        var legacy = project.legacy === true;
        var roots = Array.isArray(project.roots) ? project.roots : [];
        var classes = "card" + (project.current ? " current" : "") + (project.enabled && !legacy ? "" : " off");
        var badges = "";
        if (project.current) badges += '<span class="badge current">' + esc(t("current")) + '</span>';
        if (legacy) {
          badges += '<span class="badge legacy">' + esc(t("legacyBadge")) + '</span>';
        } else {
          badges += project.enabled
            ? '<span class="badge on">' + esc(t("enabled")) + '</span>'
            : '<span class="badge off">' + esc(t("disabled")) + '</span>';
        }
        if (roots.length > 1) badges += '<span class="badge off">' + esc(t("rootsCount", { n: roots.length })) + '</span>';
        if (!project.indexExists && !running) badges += '<span class="badge none">' + esc(t("noIndex")) + '</span>';
        if (project.pendingDelete) badges += '<span class="badge pending">' + esc(t("pendingDelete")) + '</span>';

        var hint = legacy
          ? '<div class="proj-hint">' + esc(t("legacyHint")) + '</div>'
          : !project.enabled
            ? '<div class="proj-hint">' + esc(t("disabledHint")) + '</div>'
            : (!project.indexExists && !running ? '<div class="proj-hint">' + esc(t("missing")) + '</div>' : "");
        if (statsPending) hint += '<div class="proj-hint">' + esc(t("statsPending")) + '</div>';

        var deleteBtn = confirming
          ? '<button class="btn danger solid" type="button" data-action="confirm-delete" data-key="' + esc(project.key) + '"' + (busy ? " disabled" : "") + '>' + esc(t("confirmDelete")) + '</button>' +
            '<button class="btn" type="button" data-action="cancel-delete" data-key="' + esc(project.key) + '">' + esc(t("cancel")) + '</button>'
          : '<button class="btn danger" type="button" data-action="delete" data-key="' + esc(project.key) + '"' + (busy || project.pendingDelete ? " disabled" : "") + '>' + esc(t("delete")) + '</button>';

        var updateLabel = running ? t("updating") : t("update");
        var updateDisabled = busy || running || project.pendingDelete || legacy || roots.length === 0;
        var controls = "";
        if (!legacy && roots.length > 0) {
          controls =
            '<span class="switch-wrap">' + esc(t("indexSwitch")) +
              '<button class="switch" type="button" role="switch" aria-checked="' + (project.enabled ? "true" : "false") + '" aria-label="' + esc(t("indexSwitch")) + '" data-action="toggle" data-key="' + esc(project.key) + '"' + (busy ? " disabled" : "") + '><span class="knob"></span></button>' +
            '</span>' +
            '<button class="btn" type="button" data-action="update" data-key="' + esc(project.key) + '"' + (updateDisabled ? " disabled" : "") + '>' + esc(updateLabel) + '</button>';
        }

        var html = '<article class="' + classes + '" data-key="' + esc(project.key) + '">' +
          '<div class="card-top">' +
            '<div class="proj-info">' +
              '<div class="proj-name"><span class="name" title="' + esc(project.name || project.key) + '">' + esc(project.name || project.key) + '</span>' + badges + '</div>' +
              renderRoots(project) +
              hint +
            '</div>' +
            '<div class="card-actions">' +
              controls +
              deleteBtn +
            '</div>' +
          '</div>' +
          renderJob(job) +
          '<div class="stats">' +
            statCell(t("filesIndexed"), pendingValue || fmtNumber(stats.filesIndexed)) +
            statCell(t("pending"), pendingValue || fmtNumber(stats.filesPending), stats.filesPending > 0 ? "warn" : "") +
            statCell(t("failed"), pendingValue || fmtNumber(stats.filesFailed), stats.filesFailed > 0 ? "danger" : "") +
            statCell(t("symbols"), pendingValue || fmtNumber(stats.symbols)) +
            statCell(t("refs"), pendingValue || fmtNumber(stats.refs)) +
            statCell(t("docSections"), pendingValue || fmtNumber(stats.docSections)) +
            statCell(t("size"), fmtBytes(stats.bytes)) +
            statCell(t("updated"), fmtTime(stats.indexedAt), "", true) +
          '</div>' +
        '</article>';
        return html;
      }

      function tr(zh, en) { return state.locale === "zh" ? zh : en; }
      function number(n) { return n == null ? "—" : fmtNumber(n); }
      function ratio(n, total) { return total ? number(Math.round(n * 1000 / total) / 10) + "%" : "—"; }
      function count(n, total) { return number(n) + " / " + number(total); }
      function note(text) { return '<div class="usage-note">' + esc(text) + '</div>'; }
      function details(label, html) { return '<details><summary>' + esc(label) + '</summary>' + html + '</details>'; }
      function section(title, html, action) {
        return '<section class="card"><div class="card-top"><h2>' + esc(title) + '</h2>' + (action || "") + '</div>' + html + '</section>';
      }
      function grid(items) {
        return '<div class="usage-grid">' + items.map(function (item) {
          return '<div class="stat"><div class="k">' + esc(item[0]) + '</div><div class="v">' + esc(item[1]) +
            '</div>' + (item[2] ? '<small>' + esc(item[2]) + '</small>' : '') + '</div>';
        }).join("") + '</div>';
      }
      function table(labels, rows, total) {
        return '<div class="table-wrap" tabindex="0"><table><thead><tr>' +
          labels.map(function (s) { return '<th scope="col">' + esc(s) + '</th>'; }).join("") +
          '</tr></thead><tbody>' + rows.map(function (row) {
            return '<tr>' + row.map(function (value, i) {
              const bar = !i && total ? '<div class="meter"><i style="width:' + (100 * row[1] / total) + '%"></i></div>' : "";
              return '<td>' + esc(typeof value === "string" ? value : number(value)) + bar + '</td>';
            }).join("") + '</tr>';
          }).join("") + '</tbody></table></div>';
      }

      function hostPanel(host) {
        const title = tr("宿主记录", "Host activity");
        const calls = tr("调用", "Calls"), turns = tr("轮次", "Turns"), bytes = tr("返回字节", "Bytes");
        const tool = tr("工具", "Tool"), complete = tr("完成", "Done"), error = tr("异常", "Errors");
        if (host.error) {
          const reasons = {
            missing: tr("找不到本机 ZCode 会话库。", "ZCode session database not found."),
            schema: tr("会话库缺少兼容的用量表或字段。", "Incompatible usage schema."),
            busy: tr("会话库正被占用，稍后可刷新重试。", "Database busy. Refresh to retry."),
            unavailable: tr("无法只读打开会话库，请检查权限和数据库。", "Check database access and permissions.")
          };
          return section(title, note(reasons[host.error]) + note(tr("宿主用量未知。插件统计可独立使用。", "Host usage unknown. Plugin statistics are independent.")));
        }
        const coverage = tr(`按调用开始时间统计，覆盖 ${host.days} 个活跃日。排除 ${host.probes} 次状态查询，${host.unlinked} 次调用缺少会话或轮次标识。`,
          `By start time across ${host.days} active days. ${host.probes} status checks excluded. ${host.unlinked} calls lack session or turn IDs.`);
        if (!host.calls) return section(title, note(tr("这段时间没有可识别的索引查询或读取。", "No recognized queries or reads in this range.")) + note(coverage));
        const active = host.tools.filter(r => r.calls);
        const timing = table([tool, tr("计时样本", "Timed"), "P50 ms", "P95 ms", tr("最大 ms", "Max ms"), tr("体积样本", "Sized")],
          active.map(r => [r.name, count(r.timed, r.completed), r.median, r.p95, r.max, count(r.measured, r.calls)]));
        let html = section(title, grid([
          [tr("查询与读取", "Queries & reads"), number(host.calls), tr(`${host.sessions} 个会话 · ${host.turns} 轮`, `${host.sessions} sessions · ${host.turns} turns`)],
          [tr("宿主完成", "Completed"), count(host.completed, host.calls), tr(`异常 ${host.errors} · 取消 ${host.cancelled}`, `${host.errors} errors · ${host.cancelled} cancelled`)],
          [tr("中位耗时", "Median time"), number(host.median) + " ms", tr(`已完成且计时 ${host.timed} 次`, `${host.timed} timed completions`)],
          [bytes, number(host.bytes), tr(`有记录 ${host.measured} 次`, `${host.measured} measured`)]
        ]) + table([tool, calls, complete, error, bytes],
          active.map(r => [r.name, r.calls, r.completed, r.errors, r.bytes]), host.calls) +
          details(tr("耗时、未完成调用与样本覆盖", "Timing, incomplete calls and coverage"), timing +
            table([tool, tr("取消", "Cancelled"), tr("其他", "Other")], active.map(r => [r.name, r.cancelled, r.other]))) + note(coverage) +
          note(tr("仅识别两个已知 MCP 前缀下的九种工具，表中仅列有调用的工具。完成只表示宿主执行结束，其他含运行中。", "Two known MCP prefixes and nine tools. Only active tools shown. Completed calls can return misses. Other includes running calls.")));
        if (!host.turns) return html + section(tr("同轮用量", "Turn usage"), note(tr("缺少可关联轮次，无法统计。", "No linkable turns.")));
        const u = host.usage, m = host.models;
        const cost = u ? grid([
          [tr("关联轮次", "Matched turns"), count(u.matched, host.turns), tr(`已完成 ${u.completed} 轮`, `${u.completed} completed`)],
          [tr("模型请求", "Requests"), number(u.requests)],
          [tr("全轮工具调用", "All tool calls"), number(u.tools)],
          [tr("总 Token", "Total tokens"), number(u.tokens)],
          [tr("输入 Token", "Input tokens"), number(u.input)],
          [tr("其中缓存读取", "Cached input"), number(u.cached)],
          [tr("输出 Token", "Output tokens"), number(u.output)],
          [tr("轮次时长之和", "Sum of turn durations"), number(u.duration) + " ms", tr(`计时 ${u.timed} 轮，含并行重叠`, `${u.timed} timed, overlaps possible`)]
        ]) : note(tr("turn_usage 不兼容，整轮用量未知。", "Incompatible turn_usage. Turn usage unknown."));
        const model = m ? note(tr(`main_turn 独立核对 · ${count(m.matched, host.turns)} 轮，${number(m.requests)} 次请求，${number(m.tokens)} Token。`,
          `Separate main_turn check · ${count(m.matched, host.turns)} turns, ${number(m.requests)} requests, ${number(m.tokens)} tokens.`)) :
          note(tr("model_usage 不兼容，无法独立核对。", "Incompatible model_usage. Cross-check unavailable."));
        html += section(tr("同轮用量", "Whole-turn usage"), note(tr("按会话和轮次去重，包含同轮全部工作。不能据此计算插件消耗或节省量。缓存已计入输入，核对值不累加。", "Each session and turn pair counts once, including other work. No plugin cost or savings can be inferred. Input includes cache reads. Cross-checks are separate.")) + cost + model);
        return html + section(tr("同轮后续工具", "Subsequent tools"), note(tr(`有首次完成时间的轮次为 ${count(host.eligible, host.turns)}。只计此后启动的工具，各行轮次可重叠。后续阅读可能用于核实。`,
          `${count(host.eligible, host.turns)} turns have a first completion. Counts later starts only. Turns may overlap. Reads may verify results.`)) +
          (host.eligible ? table([tool, turns, calls, bytes, tr("体积样本", "Sized")], host.later.map(r => [r.name, r.turns, r.calls, r.bytes, r.measured])) : ""));
      }

      function familyPanel(host) {
        if (host.error) return "";
        const title = tr("主会话与子会话用量", "Main and child session usage");
        const f = host.families;
        if (!f) return section(title, note(tr("缺少可靠的父子关系或模型请求字段，无法汇总。", "Session links or request fields unavailable.")));
        function group(g, label) {
          if (!g.roots) return note(label + tr(" · 无可关联的请求", " · No linked requests"));
          const headings = [tr("范围", "Scope"), tr("请求", "Requests"), tr("缓存读", "Cache reads"),
            tr("未缓存输入", "Uncached input"), tr("输出", "Output"), tr("总 Token", "Total tokens"), tr("用量样本", "Measured")];
          function row(name, t) {
            return [name, t.requests, ...(t.measured ? [t.cached, t.uncached, t.output, t.tokens] : [null, null, null, null]), t.measured];
          }
          return '<strong>' + esc(label) + '</strong>' +
            note(tr(`${g.roots} 组 · ${g.children} 个子会话 · 主会话 ${g.turns} 轮 · 多轮 ${g.multiTurn} 组 · 主轮不全 ${g.unknownTurns} 组`,
              `${g.roots} groups · ${g.children} child sessions · ${g.turns} main turns · ${g.multiTurn} multi-turn · ${g.unknownTurns} with missing main turns`)) +
            table(headings, [row(tr("主会话", "Main"), g.main), row(tr("子会话", "Child"), g.child), row(tr("合计", "Total"), g.total)]);
        }
        return section(title,
          note(tr("按请求开始时间汇总所选时段内所有项目。按宿主父子关系分组，含后续轮次。多轮组可能有多个问题，不把子会话分配给某一轮。", "All projects by request start time. Host parent links group sessions across turns. A group can span questions. Children are never assigned to a guessed turn.")) +
          group(f.withIndex, tr("观察到索引调用", "Index activity observed")) +
          group(f.withoutIndex, tr("未观察到索引调用", "No observed index activity")) +
          note(tr(`按请求 ID 去重，重复 ${f.duplicates} 条，关联不明或冲突排除 ${f.excluded} 条。仅汇总用量字段齐全的请求，排除自动标题。并行时长不相加。组间差异不能视为插件节省。`,
            `Deduplicated by request ID. ${f.duplicates} duplicates, ${f.excluded} unresolved or conflicting. Tokens use complete samples only. Titles excluded. Parallel times are not added. Differences do not measure savings.`)));
      }

      function navigationPanel(r, host) {
        const nav = host.navigation;
        const symbol = r.tools.find(tool => tool.name === "read_symbol");
        const structure = r.tools.find(tool => tool.name === "get_file_structure");
        const sample = (n, total) => total ? count(n, total) : "—";
        const title = tr("源码核实路径", "Source verification paths");
        let body = grid([
          [tr("直接返回源码", "Source returned"), sample(symbol.results.source, symbol.calls), "read_symbol"],
          [tr("歧义后重试命中", "Retry returned source"), sample(nav?.retried, nav?.candidates), tr("按歧义调用", "Per ambiguity")],
          [tr("Read 完整覆盖实现", "Read covered body"), sample(nav?.covered, nav?.withBody), tr("有方法体候选", "With body candidates")],
          [tr("Read 部分重叠", "Partial overlap only"), sample(nav ? nav.overlapping - nav.covered : 0, nav?.withBody), tr("排除完整覆盖", "Excludes full coverage")]
        ]);
        body += note(tr("直接返回包含成功重试。按调用核对同轮随后读到的同一候选，重试和普通 Read 可重叠。一次 Read 可覆盖多处实现。覆盖仅表示行范围相符。", "Source includes successful retries. Later reads must match a candidate in the same turn. Paths can overlap. One Read can cover several candidates. Coverage proves only a line range match."));
        if (!r.enabled || !nav || !(nav.outlines || nav.candidates)) {
          return section(title, body + note(!r.enabled ? tr("已停止记录，暂停核对宿主工具位置。", "Recording stopped. Location checks paused.") :
            tr("样本不足。需要记录期间可关联的非空大纲或歧义候选，以及兼容的宿主工具记录。", "Insufficient samples. Requires linked outlines or candidates and compatible host tool records.")));
        }
        const a = nav.afterOutline;
        body += grid([
          [tr("结构后同文件 Read", "Same-file Read"), sample(nav.sameFile, nav.outlines), "get_file_structure"],
          [tr("首次 Read 限行", "First Read limited"), sample(nav.limited, nav.sameFile), tr("指定 limit", "Explicit limit")],
          [tr("结构后阅读字节", "Bytes after outline"), number(a.bytes), tr(`${a.calls} 次，计量 ${a.measured} 次`, `${a.calls} reads, ${a.measured} sized`)],
          [tr("覆盖实现的 Read", "Covering reads"), nav.withBody ? number(nav.coveringReads.calls) : "—",
            nav.coveringReads.bytes == null ? tr("字节未知", "Bytes unknown") : number(nav.coveringReads.bytes) + " B"]
        ]);
        body += note(tr(`本次开启后可核对歧义 ${count(nav.candidates, symbol.results.ambiguous)} 次，非空结构 ${count(nav.outlines, structure.hits)} 次。核实行号的 Read 有 ${nav.verifiedReads} 次，另有 ${nav.unreadable} 次位置不明。结构后字节按同轮同文件后续 Read 去重。`,
          `Since enabling, linked ambiguities ${count(nav.candidates, symbol.results.ambiguous)}, outlines ${count(nav.outlines, structure.hits)}. Verified Read ranges ${nav.verifiedReads}, unresolved ${nav.unreadable}. Same-file Read bytes after outlines count once per call.`));
        if (!nav.verifiedReads || !nav.withBody || !nav.outlines || nav.unreadable || nav.candidates < symbol.results.ambiguous || nav.outlines < structure.hits) {
          body += note(tr("部分路径样本不足或无法核对，未观察到覆盖不等于检索失败。", "Some paths have insufficient samples or missing evidence. Missing coverage does not establish failure."));
        }
        return section(title, body);
      }

      function usageButton(action, label, cls, attrs) {
        return '<button type="button" class="btn ' + (cls || "") + '" data-usage="' + action + '" ' +
          (state.fetching ? "disabled " : "") + (attrs || "") + '>' + esc(label) + '</button>';
      }

      function pluginControl(report) {
        const r = report.local, on = !!(r && r.enabled);
        const title = tr("插件统计", "Plugin statistics");
        if (report.localError) return section(title, note(tr("统计文件不可用，开关状态未知。请稍后刷新。", "Statistics unavailable. Setting unknown. Refresh to retry.")));
        let controls = usageButton("toggle", on ? tr("停止记录", "Stop recording") : tr("开启统计", "Enable"), on ? "" : "primary");
        if (r) controls += usageButton("clear", tr("清除统计", "Clear"), "danger");
        if (state.confirmClear) controls = usageButton("confirm", tr("确认清除", "Confirm clear"), "danger solid") + usageButton("cancel", t("cancel"));
        let body = note(tr("仅本机记录结果类别、计数、耗时、字节与匿名轮次标识，最多统计近 7 天。开启后刷新时只读核对工具位置和返回行号，不保存路径、查询或源码。清除只影响插件统计。", "Local categories, counts, timing, sizes and pseudonymous turns for up to 7 days. While enabled, refresh checks tool locations and returned line numbers. No paths, queries or source saved. Clear affects only plugin statistics."));
        if (state.confirmClear) body = '<div class="notice warn">' + tr("将清除所有日期的插件统计。开关、索引和宿主记录保持不变。", "Clear plugin statistics for all dates? Settings, indexes and host records will stay intact.") + '</div>';
        else if (r && r.first) body += note(tr("所选时段首条记录 · ", "First record in range · ") + fmtTime(r.first));
        else body += note(on ? tr("尚无记录。使用索引后点刷新查看。", "No records yet. Refresh after using the index.") :
          tr("开启后可查看工具命中、同轮恢复和采用率。", "Enable to see hits, recovery and adoption."));
        return section(title + " · " + (on ? tr("记录中", "On") : tr("已关闭", "Off")), body, '<div class="card-actions">' + controls + '</div>');
      }

      function resultsPanel(r, host) {
        const pct = tr("命中率", "Hit rate"), calls = tr("调用", "Calls"), empty = tr("空结果", "Empty"), pm = tr("路径未匹配", "Path miss");
        const tool = tr("工具", "Tool"), amb = tr("歧义", "Ambiguous"), cut = tr("截断", "Truncated");
        const tools = r.tools.filter(row => row.calls);
        let body = grid([
          [pct, ratio(r.hits, r.calls), count(r.hits, r.calls)],
          [tr("歧义恢复率", "Recovery"), ratio(r.recovered, r.ambiguous), count(r.recovered, r.ambiguous)],
          [tr("大纲后读成员", "Member read"), ratio(r.members, r.outlines), count(r.members, r.outlines)],
          [tr("服务端 P50", "Server P50"), number(r.median) + " ms", number(r.bytes) + " B"]
        ]);
        body += note(tr("命中率按非空匹配、源码或类型大纲占查询回调的比例计算。空引用也可能正确。恢复只计同轮后续读到所列候选或成员源码的轮次，分母仅含可跟踪轮次。路径未匹配（pathMiss）表示 search_text 的 paths 未匹配任何已索引文件，计入调用分母但不计入空结果列。", "Hits include matches, source or type outlines across query callbacks. Empty references may be correct. Recovery requires a later source read of a listed candidate or member in the same trackable turn. Path miss means search_text paths matched zero indexed files: counted in calls, listed separately from empty."));
        if (tools.length) {
          body += table([tool, calls, pct, empty, pm, amb], tools.map(row =>
            [row.name, row.calls, ratio(row.hits, row.calls), row.results.empty, row.results.pathMiss, row.results.ambiguous]), r.calls);
          body += note(tr(`截断 ${r.truncated} 次 · 索引未完成 (partial) ${r.partial} 次 · 扫描过期 (stale) ${r.stale} 次`,
            `Truncated ${r.truncated} · Partial index ${r.partial} · Stale scan ${r.stale}`));
          body += details(tr("结果分类、索引状态与输出体积", "Outcomes, index state and output size"),
            table([tool, cut, "partial", "stale"], tools.map(row => [row.name, row.truncated, row.partial, row.stale])) +
            table([tool, tr("匹配", "Match"), tr("源码", "Source"), tr("大纲", "Outline"), tr("仅部分匹配", "Partial only"),
              t("disabled"), tr("参数错误", "Invalid"), tr("异常", "Errors"), tr("未知", "Unknown")], tools.map(row => {
              const x = row.results;
              return [row.name, x.hit, x.source, x.outline, x.partialMatch, x.disabled, x.invalid, x.error, x.unknown];
            })) + table([tool, "P50 ms", "P95 ms", tr("返回字节", "Bytes")], tools.map(row => [row.name, row.median, row.p95, row.bytes])));
        }
        body += note(tr(`共 ${r.turns} 轮，${r.unlinked} 次无法关联。主会话 ${r.scopes.main} 次，子代理 ${r.scopes.subagent} 次，范围未知 ${r.scopes.unknown} 次。另有 ${r.probes} 次状态查询。`,
          `${r.turns} turns, ${r.unlinked} unlinked calls. Main ${r.scopes.main}, subagent ${r.scopes.subagent}, unknown scope ${r.scopes.unknown}. Plus ${r.probes} status checks.`));
        const fe = r.firstEmpty || { turns: 0, pathMissTurns: 0, retried: 0, laterHit: 0, abandoned: 0 };
        body += details(tr("首查空结果后的同轮行为", "Same-turn behavior after an empty first query"),
          grid([
            [tr("首查空结果", "First query empty"), number(fe.turns), tr(`含路径未匹配 ${fe.pathMissTurns} 轮`, `${fe.pathMissTurns} path-miss turns`)],
            [tr("同轮再查比例", "Re-queried"), ratio(fe.retried, fe.turns), count(fe.retried, fe.turns)],
            [tr("其中后续命中", "Later hit"), ratio(fe.laterHit, fe.turns), count(fe.laterHit, fe.turns)],
            [tr("未再查索引", "No further query"), ratio(fe.abandoned, fe.turns), count(fe.abandoned, fe.turns)]
          ]) +
          note(tr("以每轮首个可关联查询回调返回 empty 或 pathMiss 为起点，按回调完成顺序看同轮后续索引回调。并行调用也可能计入后续；未再查索引可能改用了普通搜索或 Read，不能单独视为回答失败。", "Starts from each turn's first linked query callback returning empty or pathMiss, ordered by callback completion within the turn. Parallel calls can count as later. Not querying again may mean falling back to Grep or Read, not answer failure.")));
        if (host.shared != null) body += note(tr(`其中 ${host.shared} 轮也出现在宿主记录中。`, `${host.shared} turns also appear in host records.`));
        return section(tr("工具实际返回", "Tool results"), body);
      }

      function adoptionPanel(r) {
        const a = r.applicable, h = r.hooks;
        const labels = {
          definition: tr("定义与结构", "Definition"), reference: tr("引用与调用", "References"),
          flow: tr("业务流程", "Workflow"), docs: tr("文档", "Docs"), other: tr("其他（排除）", "Other (excluded)")
        };
        const tableRows = r.questions.map(q => [labels[q.name], q.eligible, q.guided, q.attempted, q.dispatched, q.status, q.reminded]);
        return section(tr("适用问题与采用率", "Adoption by question"), grid([
          [tr("观测采用率", "Observed adoption"), ratio(a.used, a.eligible), count(a.used, a.eligible)],
          [tr("有效命中轮次", "Turns with hits"), count(a.hit, a.eligible)],
          [tr("引导轮次", "Guided turns"), number(a.guided)],
          [tr("提醒轮次", "Reminded turns"), number(a.reminded)]
        ]) + note(tr("按 Hook 规则识别问题。分母含项目已启用且可关联的全部适用轮次。采用需进入检索或读取回调，仅尝试、派发助手或查询状态不计。各列可重叠。", "Hook rules identify eligible turns with indexing on and both IDs present. Adoption requires a query or read callback. Attempts, dispatches and status alone do not count. Columns can overlap.")) +
          (r.unlinked || r.missingPrompts ? note(tr("部分事件缺少标识，采用率可能有偏差。", "Missing IDs can skew adoption.")) : "") +
          table([tr("类型", "Type"), tr("轮次", "Turns"), tr("采用", "Used"), tr("命中", "Hit"), tr("采用率", "Adoption")],
            r.questions.map(q => [labels[q.name], q.eligible, q.used, q.hit, q.name === "other" ? "—" : ratio(q.used, q.eligible)])) +
          details(tr("各类问题的引导与尝试轮次", "Guidance and attempts by turn"),
            table([tr("类型", "Type"), tr("轮次", "Turns"), tr("引导", "Guided"), tr("尝试", "Tried"), tr("派发", "Sent"), tr("状态", "Status"),
              tr("提醒", "Reminded")], tableRows)) +
          note(tr(`问题事件 ${h.prompt} 次，缺少标识 ${r.missingPrompts} 次，项目关闭 ${r.disabledPrompts} 次。${r.withoutPrompt} 个查询轮次未关联到已启用的问题。`,
            `${h.prompt} prompt events, ${r.missingPrompts} missing IDs, ${r.disabledPrompts} disabled. ${r.withoutPrompt} query turns lack an enabled prompt.`)) +
          details(tr("Hook 事件次数", "Hook events"), grid([
            [tr("会话引导", "Session guidance"), number(r.sessionGuides)], [tr("问题引导", "Prompt guidance"), number(r.promptGuides)],
            [tr("子代理引导", "Agent guidance"), number(h.agentGuide)], [tr("查询尝试", "Query attempts"), number(h.attempt)],
            [tr("状态尝试", "Status attempts"), number(h.statusAttempt)], [tr("专用助手派发", "Explorer dispatch"), number(h.dispatch)],
            [tr("连续搜索提醒", "Repeat reminders"), number(h.repeat)], [tr("大结果提醒", "Large results"), number(h.large)]
          ])));
      }

      function renderUsage() {
        const report = state.report;
        $("period").innerHTML = [1, 7, 30].map(days =>
          usageButton(String(days), tr("近 " + days + " 天", days + "d"), "", 'aria-pressed="' + (days === state.days) + '"')
        ).join("");
        $("as-of").textContent = state.fetching ? tr("读取中…", "Loading…") : report ? tr("截至 ", "As of ") + fmtTime(report.now) : "";
        $("refresh").disabled = state.fetching;
        if (!report) {
          $("usage").innerHTML = state.fetching ? "" : note(tr("读取失败，请刷新重试。", "Unable to load. Refresh to retry."));
          return;
        }
        const r = report.local;
        let html = pluginControl(report);
        if (r && r.first) html += navigationPanel(r, report.host) + resultsPanel(r, report.host) + adoptionPanel(r);
        html += hostPanel(report.host) + familyPanel(report.host);
        html += note(tr("— 表示缺少样本或数值未知。宿主与插件分别计量，各表不能相加。仅手动刷新此页。", "— indicates unknown values or missing samples. Sources are measured separately. Do not add tables together. Refresh manually."));
        $("usage").innerHTML = html;
      }

      async function loadUsage(action) {
        if (state.fetching) return;
        state.fetching = true;
        state.confirmClear = false;
        if (state.analytics) renderUsage();
        try {
          if (action) {
            const clear = action === "confirm";
            const res = await callTool(clear ? "clear_usage" : "set_usage_enabled", clear ? {} : { enabled: !state.report.local?.enabled });
            if (!res.ok) throw new Error();
            state.report = null;
            if (clear && state.analytics) setNotice("ok", tr("已清除插件统计。", "Plugin statistics cleared."));
          }
          const data = await callTool("usage_report", { days: state.days });
          if (!data.ok || !data.host) throw new Error();
          state.report = data;
        } catch (err) {
          state.report = null;
          if (state.analytics) setNotice("error", tr("无法读取或更新统计，请刷新重试。", "Unable to read or update statistics. Refresh to retry."));
        } finally {
          state.fetching = false;
          if (state.analytics) renderUsage();
        }
      }

      function usageClick(event) {
        const key = event.target.dataset.usage;
        if (!key || state.fetching) return;
        if (key === "clear" || key === "cancel") {
          state.confirmClear = key === "clear";
          renderUsage();
        } else if (key === "toggle" || key === "confirm") {
          loadUsage(key);
        } else if ([1, 7, 30].includes(Number(key))) {
          state.days = Number(key);
          state.report = null;
          loadUsage();
        }
      }

      function switchPage(analytics) {
        if (state.analytics === analytics) return;
        state.analytics = analytics;
        clearConfirm();
        if (pollTimer) clearTimeout(pollTimer);
        state.confirmClear = false;
        setNotice("", "");
        $("refresh").disabled = false;
        renderChrome();
        render();
        if (analytics) loadUsage();
        else loadProjects();
      }

      function render() {
        if (state.analytics) { renderUsage(); return; }
        var list = $("list");
        var projects = state.projects;
        renderSummary(projects);
        if (!state.loadedOnce) return;
        if (projects.length === 0) {
          list.innerHTML = "";
          $("empty").hidden = false;
          return;
        }
        $("empty").hidden = true;
        list.innerHTML = projects.map(renderCard).join("");
      }

      function hasRunningJob() {
        for (var i = 0; i < state.projects.length; i++) {
          var job = state.projects[i].job;
          if (job && job.status === "running") return true;
        }
        return false;
      }

      var pollTimer = null;
      function schedulePoll() {
        if (pollTimer) clearTimeout(pollTimer);
        if (state.analytics) return;
        pollTimer = setTimeout(function () {
          pollTimer = null;
          if (document.hidden) { schedulePoll(); return; }
          loadProjects();
        }, hasRunningJob() ? 700 : 2500);
      }

      async function loadProjects() {
        if (state.analytics || state.loading) return;
        state.loading = true;
        try {
          var data = await callTool("list_projects", {});
          if (data && data.ok === false) throw new Error(data.error || t("loadFailed"));
          state.projects = Array.isArray(data.projects) ? data.projects : [];
          state.dataDir = data.dataDir || state.dataDir;
          state.loadedOnce = true;
          state.errorShown = null;
          render();
        } catch (error) {
          if (!state.analytics && state.errorShown !== String(error && error.message || error)) {
            state.errorShown = String(error && error.message || error);
            setNotice("error", t("loadFailed") + ": " + (error && error.message ? error.message : String(error)));
          }
        } finally {
          state.loading = false;
          schedulePoll();
        }
      }

      function setBusy(key, on) {
        if (on) state.busy[key] = true;
        else delete state.busy[key];
        render();
      }

      function clearConfirm() {
        state.confirmKey = null;
        if (state.confirmTimer) { clearTimeout(state.confirmTimer); state.confirmTimer = null; }
      }

      async function runAction(action, key) {
        if (state.busy[key]) return;
        if (action === "delete") {
          clearConfirm();
          state.confirmKey = key;
          setNotice("warn", t("deleteHint"), true);
          state.confirmTimer = setTimeout(function () {
            if (state.confirmKey === key) {
              clearConfirm();
              if (state.notice && state.notice.kind === "warn") setNotice("", "");
              render();
            }
          }, 5000);
          render();
          return;
        }
        if (action === "cancel-delete") {
          clearConfirm();
          setNotice("", "");
          render();
          return;
        }
        if (action === "confirm-delete") {
          clearConfirm();
          setBusy(key, true);
          try {
            var deleted = await callTool("delete_project", { key: key });
            if (deleted && deleted.ok === false) throw new Error(deleted.error || t("deleteFailed"));
            setNotice("ok", deleted && deleted.pending ? t("deletePending") : t("deleteDone"), Boolean(deleted && deleted.pending));
          } catch (error) {
            setNotice("error", error && error.message ? error.message : String(error));
          } finally {
            setBusy(key, false);
            loadProjects();
          }
          return;
        }
        if (action === "update") {
          setBusy(key, true);
          try {
            var started = await callTool("update_project", { key: key });
            if (started && started.ok === false) throw new Error(started.error || t("loadFailed"));
            setNotice("ok", t("updateStarted"));
          } catch (error) {
            setNotice("error", error && error.message ? error.message : String(error));
          } finally {
            setBusy(key, false);
            loadProjects();
          }
          return;
        }
        if (action === "toggle") {
          var project = null;
          for (var i = 0; i < state.projects.length; i++) {
            if (state.projects[i].key === key) { project = state.projects[i]; break; }
          }
          if (!project) return;
          var next = !project.enabled;
          setBusy(key, true);
          try {
            var toggled = await callTool("set_project_enabled", { key: key, enabled: next });
            if (toggled && toggled.ok === false) throw new Error(toggled.error || t("loadFailed"));
            setNotice("ok", next ? t("enabledMsg") : t("disabledMsg"));
          } catch (error) {
            setNotice("error", error && error.message ? error.message : String(error));
          } finally {
            setBusy(key, false);
            loadProjects();
          }
        }
      }

      function onClick(event) {
        var target = event.target;
        while (target && target !== document.body && !(target.dataset && target.dataset.action)) {
          target = target.parentElement;
        }
        if (!target || !target.dataset || !target.dataset.action) return;
        var action = target.dataset.action;
        var key = target.dataset.key;
        if (!key && action !== "refresh") return;
        event.preventDefault();
        runAction(action, key);
      }

      function init() {
        applyHostContext();
        state.locale = localeIsZh((window.zcode && window.zcode.hostContext && window.zcode.hostContext.locale) ||
          navigator.language || "zh-CN") ? "zh" : "en";
        renderChrome();
        $("refresh").addEventListener("click", function () {
          if (state.analytics) loadUsage();
          else loadProjects();
        });
        $("projects-tab").addEventListener("click", function () { switchPage(false); });
        $("usage-tab").addEventListener("click", function () { switchPage(true); });
        $("period").addEventListener("click", usageClick);
        $("usage").addEventListener("click", usageClick);
        $("list").addEventListener("click", onClick);
        window.addEventListener("zcode:globals", applyHostContext);
        if (window.zcode && typeof window.zcode.onhostcontextchanged === "function") {
          try { window.zcode.onhostcontextchanged(applyHostContext); } catch (e) { /* ignore */ }
        }
        document.addEventListener("visibilitychange", function () {
          if (!document.hidden) loadProjects();
        });
        loadProjects();
      }

      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
      else init();
    })();
  </script>
</body>
</html>
