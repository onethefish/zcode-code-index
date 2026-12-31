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

    <section class="summary" id="summary"></section>

    <div id="notice" class="notice" hidden></div>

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
            if (state.loadedOnce) render();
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
        $("subtitle").textContent = t("subtitle");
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

      function render() {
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
        pollTimer = setTimeout(function () {
          pollTimer = null;
          if (document.hidden) { schedulePoll(); return; }
          loadProjects();
        }, hasRunningJob() ? 700 : 2500);
      }

      async function loadProjects() {
        if (state.loading) return;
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
          if (state.errorShown !== String(error && error.message || error)) {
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
          if (!state.loading) loadProjects();
        });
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
