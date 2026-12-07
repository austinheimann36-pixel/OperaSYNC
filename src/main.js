import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { check as checkForSignedUpdate } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import "./style.css";

const APP_VERSION = "0.3.1";

const STORAGE_KEYS = {
  workspaces: "operasync.workspaces.v1",
  macros: "operasync.macros.v1",
  commandHistory: "operasync.commandHistory.v1",
  favorites: "operasync.commandFavorites.v1",
  updateReport: "operasync.lastUpdateReport.v1",
  updateHistory: "operasync.updateHistory.v1",
  pendingUpdate: "operasync.pendingUpdate.v1",
  remotePendingUpdate: "operasync.remotePendingUpdate.v1",
  lastLaunchedVersion: "operasync.lastLaunchedVersion.v1",
};

const isNative = Boolean(window.__TAURI_INTERNALS__);
const root = document.querySelector("#app");
let workspaces = readStore(STORAGE_KEYS.workspaces, []);
let macros = readStore(STORAGE_KEYS.macros, []);
let commandHistory = readStore(STORAGE_KEYS.commandHistory, []).slice(-100);
let commandFavorites = readStore(STORAGE_KEYS.favorites, []).filter((item) => typeof item === "string").slice(0, 30);
let lastUpdateReport = readStoredObject(STORAGE_KEYS.updateReport, null);
let updateHistory = readStore(STORAGE_KEYS.updateHistory, []).slice(0, 10);
let updateProgressTimer = null;
let updateProgressStageIndex = 0;
let activeDirectoryCategory = "System";
let historyIndex = commandHistory.length;
const debugRecording = { active: false, startedAt: null, entries: [] };
let pendingAction = null;
let pendingSignedUpdate = null;
let commandQueue = [];
let timerInterval = null;
let timerRemaining = 0;
let suggestions = [];
let selectedSuggestionIndex = 0;

root.innerHTML = `
  <div class="app-shell">
    <aside class="sidebar">
      <div class="brand-lockup">
        <div class="brand-mark"><span>O</span><i></i></div>
        <div><div class="brand-name">OPERA<span>SYNC</span></div><div class="brand-sub">COMMAND ENVIRONMENT</div></div>
      </div>

      <div class="core-status"><span class="pulse-dot"></span><span>SYNC CORE</span><b>ONLINE</b></div>

      <div class="side-label">OPERATIONS</div>
      <nav class="side-nav">
        <button class="nav-item active" data-view="command"><span class="nav-icon">▣</span><span>Command Deck</span><kbd>⌘ 1</kbd></button>
        <button class="nav-item" data-view="workspaces"><span class="nav-icon">▦</span><span>Workspaces</span><em id="workspace-count">0</em></button>
        <button class="nav-item" data-view="macros"><span class="nav-icon">⌘</span><span>Macros</span><em id="macro-count">0</em></button>
        <button class="nav-item" data-view="system"><span class="nav-icon">◈</span><span>System Monitor</span></button>
        <button class="nav-item" data-view="directory"><span class="nav-icon">⌘</span><span>Command Directory</span></button>
      </nav>

      <div class="side-label side-label-spaced">QUICK ACCESS</div>
      <div class="quick-links">
        <button data-view="directory"><span>?</span> Command directory</button>
        <button data-command="/record start"><span>●</span> Start debug recording</button>
        <button data-command="/history"><span>↶</span> Command history</button>
        <button data-command="/update"><span>↻</span> Check for updates</button>
        <button data-view="updates"><span>▧</span> Update report & history</button>
        <button data-command="/workspace list"><span>▤</span> Saved workspaces</button>
        <button data-command="/macro list"><span>⌁</span> Macro library</button>
      </div>

      <div class="sidebar-bottom">
        <div class="timer-widget" id="timer-widget"><div class="timer-orb">◷</div><div><span class="timer-title">FOCUS TIMER</span><strong id="timer-value">READY</strong></div><button id="timer-clear" title="Clear timer">×</button></div>
        <div class="profile-line"><div class="profile-avatar">OS</div><div><strong>LOCAL OPERATOR</strong><small>MAC WORKSTATION</small></div><span class="profile-led"></span></div>
      </div>
    </aside>

    <main class="main-area">
      <header class="topbar">
        <div class="breadcrumb"><span>OPERA//SYNC</span><i>/</i><strong id="crumb-current">COMMAND DECK</strong></div>
        <div class="topbar-right"><span class="local-chip"><i></i> LOCAL MACHINE</span><span class="version-chip">BUILD ${APP_VERSION}</span><button class="icon-button" id="help-button" title="Help">?</button></div>
      </header>

      <section class="view-panel active" id="view-command">
        <div class="hero-row">
          <div><div class="eyebrow"><span class="eyebrow-line"></span> YOUR MACHINE, REIMAGINED</div><h1>Command <span>Deck</span><sup>01</sup></h1><p class="hero-copy">One command can start an entire workflow. Build your own operating rhythm.</p></div>
          <div class="hero-sigil"><div class="sigil-ring ring-one"></div><div class="sigil-ring ring-two"></div><div class="sigil-core">O<span>S</span></div><div class="sigil-caption">LOCAL<br/>EXECUTION</div></div>
        </div>

        <div class="terminal-card">
          <div class="terminal-topline"><div class="window-dots"><i></i><i></i><i></i></div><div class="terminal-title">OPERASYNC TERMINAL <span>— zsh-inspired command layer</span></div><div class="terminal-session"><span class="pulse-dot"></span> SESSION ACTIVE</div></div>
          <div class="terminal-meta"><span>OPERATOR@LOCAL</span><span>~/OPERASYNC</span><span>UTF-8</span></div>
          <div class="terminal-output" id="terminal-output" aria-live="polite">
            <div class="log-entry log-system"><span class="log-mark">◆</span><div><strong>OPERA CORE INITIALIZED</strong><small>Welcome to OperaSYNC v${APP_VERSION}. Type <code>/help</code> to explore available commands.</small></div></div>
            <div class="log-entry log-hint"><span class="log-mark">↳</span><div><small>Try <code>/workspace create Studio</code> or <code>/system status</code> to get started.</small></div></div>
          </div>
          <div class="command-suggestions hidden" id="command-suggestions" role="listbox" aria-label="Command suggestions">
            <div class="suggestions-heading"><span>COMMAND SUGGESTIONS</span><span>↑ ↓ NAVIGATE · TAB SELECT · ☆ PIN</span></div>
            <div class="suggestions-list" id="suggestions-list"></div>
          </div>
          <div class="terminal-input-wrap"><span class="prompt-symbol">❯</span><input id="command-input" autocomplete="off" spellcheck="false" placeholder="Enter a command…  /help" aria-label="Enter OperaSYNC command" aria-controls="command-suggestions" aria-autocomplete="list"/><button id="run-command" class="run-button"><span>RUN</span><b>↵</b></button></div>
          <div class="terminal-footer"><span><i class="keyboard-dot"></i> ENTER TO EXECUTE</span><span>↑ ↓ COMMAND HISTORY</span><span id="terminal-mode">${isNative ? "NATIVE MODE" : "PREVIEW MODE"}</span></div>
        </div>

        <div class="section-heading favorites-heading"><div><span class="eyebrow">PINNED COMMANDS</span><h2>Favorites</h2></div><span class="section-note">/favorite add /command TO PIN</span></div>
        <div class="favorites-grid" id="favorites-grid"></div>
        <div class="section-heading"><div><span class="eyebrow">COMMAND SHORTCUTS</span><h2>Jump into action</h2></div><span class="section-note">SELECT TO LOAD COMMAND</span></div>
        <div class="shortcut-grid">
          <button class="shortcut-card" data-command="/system status"><span class="shortcut-icon cyan">◈</span><span><strong>System status</strong><small>Inspect your machine</small></span><b>↗</b></button>
          <button class="shortcut-card" data-command="/workspace list"><span class="shortcut-icon violet">▦</span><span><strong>Workspaces</strong><small>Switch your setup</small></span><b>↗</b></button>
          <button class="shortcut-card" data-command="/macro list"><span class="shortcut-icon amber">⌁</span><span><strong>Macro library</strong><small>Run repeatable flows</small></span><b>↗</b></button>
        </div>
        <div class="bottom-note"><span class="note-mark">✳</span><span><strong>SAFE BY DESIGN</strong> — OperaSYNC v${APP_VERSION} runs approved local actions only. It does not expose a free-form shell.</span><span class="note-right">BUILT FOR FLOW <b>◆</b></span></div>
      </section>

      <section class="view-panel" id="view-workspaces">
        <div class="page-heading"><div><div class="eyebrow"><span class="eyebrow-line"></span> YOUR ENVIRONMENTS</div><h1>Work<span>spaces</span><sup>02</sup></h1><p class="hero-copy">Save the apps and folders that belong together. Restore them with one command.</p></div><button class="primary-button" data-fill="/workspace create "><span>＋</span> NEW WORKSPACE</button></div>
        <div class="info-strip"><span class="strip-icon">▦</span><div><strong>WORKSPACE ENGINE</strong><small>Create one with <code>/workspace create Name</code>, then attach apps and a folder.</small></div><span class="strip-status">LOCAL STORAGE</span></div>
        <div class="card-grid" id="workspace-grid"></div>
      </section>

      <section class="view-panel" id="view-macros">
        <div class="page-heading"><div><div class="eyebrow"><span class="eyebrow-line"></span> REPEAT THE MAGIC</div><h1>Macro <span>Library</span><sup>03</sup></h1><p class="hero-copy">Turn several small commands into one repeatable routine.</p></div><button class="primary-button" id="new-macro-button"><span>＋</span> NEW MACRO</button></div>
        <div class="info-strip"><span class="strip-icon">⌁</span><div><strong>SEQUENCE ENGINE</strong><small>Build reusable command flows visually. Each app or folder launch still asks for confirmation.</small></div><span class="strip-status">CONFIRM BEFORE OPEN</span></div>
        <section class="macro-builder" aria-labelledby="macro-builder-title">
          <div class="builder-heading"><div><span class="eyebrow">VISUAL SEQUENCE DESIGNER</span><h2 id="macro-builder-title">Build a macro</h2><p>Choose a macro name, select an action, and add it as a step. No command syntax required.</p></div><span class="builder-badge">LOCAL AUTOMATION</span></div>
          <div class="builder-fields">
            <label class="builder-field">MACRO NAME<input id="macro-builder-name" list="macro-name-options" placeholder="e.g. Studio Startup" autocomplete="off"/><datalist id="macro-name-options"></datalist></label>
            <label class="builder-field">ACTION TYPE<select id="macro-builder-type"><option value="time">Show local time</option><option value="system">System status</option><option value="workspace-list">List workspaces</option><option value="workspace-load">Load a workspace</option><option value="open-app">Open an app</option><option value="open-folder">Open a folder</option></select></label>
            <div class="builder-field builder-parameters" id="macro-builder-parameters"></div>
            <button class="primary-button builder-add-button" id="macro-builder-add"><span>＋</span> ADD STEP</button>
          </div>
          <div class="builder-preview-wrap"><div class="builder-preview-head"><strong>SEQUENCE PREVIEW</strong><span id="macro-builder-step-count">0 STEPS</span></div><div class="builder-preview" id="macro-builder-preview"><div class="builder-empty">Name a macro and add your first step to begin.</div></div></div>
        </section>
        <div class="section-heading macro-library-heading"><div><span class="eyebrow">SAVED AUTOMATIONS</span><h2>Your macro library</h2></div><span class="section-note">EDIT · RUN · REVIEW</span></div>
        <div class="card-grid" id="macro-grid"></div>
      </section>

      <section class="view-panel" id="view-system">
        <div class="page-heading"><div><div class="eyebrow"><span class="eyebrow-line"></span> LIVE MACHINE OVERVIEW</div><h1>System <span>Monitor</span><sup>04</sup></h1><p class="hero-copy">A quick local snapshot of the machine running OperaSYNC.</p></div><button class="primary-button" id="refresh-system"><span>↻</span> REFRESH SNAPSHOT</button></div>
        <div id="system-cards" class="system-grid"><div class="empty-state wide"><span>◈</span><strong>Awaiting system snapshot</strong><small>Use <code>/system status</code> or refresh this panel.</small></div></div>
        <div class="info-strip muted-strip"><span class="strip-icon">⌑</span><div><strong>LOCAL-FIRST</strong><small>System details are requested from your own Mac and are not sent to a server.</small></div></div>
      </section>

      <section class="view-panel" id="view-directory">
        <div class="page-heading"><div><div class="eyebrow"><span class="eyebrow-line"></span> COMMAND REFERENCE</div><h1>Command <span>Directory</span><sup>05</sup></h1><p class="hero-copy">Browse OperaSYNC by category. Select any command to load it into the terminal.</p></div><span class="builder-badge">SLASH COMMANDS</span></div>
        <div class="directory-tabs" id="directory-tabs" role="tablist" aria-label="Command categories"></div>
        <div class="directory-grid" id="directory-grid"></div>
      </section>

      <section class="view-panel" id="view-updates">
        <div class="page-heading"><div><div class="eyebrow"><span class="eyebrow-line"></span> SOFTWARE MAINTENANCE</div><h1>Update <span>Report</span><sup>06</sup></h1><p class="hero-copy">A readable record of what OperaSYNC found, installed, backed up, or could not verify.</p></div><button class="secondary-button" data-view="command">← BACK TO COMMAND DECK</button></div>
        <div id="update-report-content" class="update-report-content"></div>
      </section>

      <section class="view-panel" id="view-installing">
        <div class="installation-view">
          <div class="installation-hero">
            <div class="install-emblem"><span class="install-emblem-core">OS</span><i></i><b></b></div>
            <span class="eyebrow"><span class="eyebrow-line"></span> OPERA UPDATE ENGINE</span>
            <h1>Applying <span>Update</span><sup>07</sup></h1>
            <p class="hero-copy" id="install-description">OperaSYNC is validating the package and preparing a restore point.</p>
          </div>
          <div class="install-progress-card">
            <div class="install-progress-top"><div><span class="install-mini-label">CURRENT OPERATION</span><strong id="install-stage-label">Preparing update…</strong></div><span class="install-live-chip"><i></i> ENGINE ACTIVE</span></div>
            <div class="install-progress-track" aria-hidden="true"><div class="install-progress-fill"></div><div class="install-progress-glint"></div></div>
            <div class="install-phase-grid">
              <div class="install-phase active" data-phase="validate"><span>01</span><strong>VALIDATE</strong><small>Check package</small></div>
              <div class="install-phase" data-phase="backup"><span>02</span><strong>BACK UP</strong><small>Save restore point</small></div>
              <div class="install-phase" data-phase="apply"><span>03</span><strong>INSTALL</strong><small>Apply files</small></div>
              <div class="install-phase" data-phase="restart"><span>04</span><strong>RECONNECT</strong><small>Reload the deck</small></div>
            </div>
            <div class="install-package-line"><span>PACKAGE</span><code id="install-package-name">Waiting for package</code></div>
            <p class="install-patience-note"><span class="install-pulse">◆</span> Keep OperaSYNC open while files are being applied. The development engine may briefly restart; your update state is saved so the report can open when the deck returns.</p>
          </div>
          <div class="install-history-hint"><span>⌁</span> The installation report will open automatically after the update is verified.</div>
        </div>
      </section>

      <footer class="app-footer"><span>OPERA//SYNC <b>●</b> COMMAND ENVIRONMENT</span><span>CRAFTED FOR THE LOCALLY CURIOUS</span><span>© 2026 OPERASYNC</span></footer>
    </main>
  </div>

  <div class="confirm-backdrop hidden" id="confirm-backdrop" role="presentation">
    <section class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <div class="confirm-icon">↗</div><div class="dialog-eyebrow">ACTION APPROVAL REQUIRED</div><h2 id="confirm-title">Open this item?</h2><p id="confirm-description">OperaSYNC is ready to request this action from macOS.</p><div class="confirm-target" id="confirm-target"></div><div class="dialog-actions"><button class="secondary-button" id="cancel-action">CANCEL</button><button class="primary-button" id="approve-action">CONFIRM ACTION <span>↗</span></button></div><small class="dialog-safety">No shell command is executed. This is a direct, allowlisted macOS open request.</small>
    </section>
  </div>
`;

const output = document.querySelector("#terminal-output");
const input = document.querySelector("#command-input");

function formatBytes(value) {
  const bytes = Math.max(0, Number(value) || 0);
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unit]}`;
}

function readStore(key, fallback) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "null");
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function readStoredObject(key, fallback) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "null");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function persistUpdateReport(report) {
  lastUpdateReport = { ...report, recordedAt: report.recordedAt || new Date().toISOString(), autoOpen: true };
  const historyEntry = {
    id: `${lastUpdateReport.recordedAt}-${lastUpdateReport.toVersion || "unknown"}-${lastUpdateReport.status || "unknown"}`,
    status: lastUpdateReport.status || "unknown",
    fromVersion: lastUpdateReport.fromVersion || "Unknown",
    toVersion: lastUpdateReport.toVersion || "Unknown",
    fileName: lastUpdateReport.fileName || "No package selected",
    recordedAt: lastUpdateReport.recordedAt,
    backupDirectory: lastUpdateReport.backupDirectory || "",
  };
  updateHistory = [historyEntry, ...updateHistory.filter((item) => item.id !== historyEntry.id)].slice(0, 10);
  try {
    localStorage.setItem(STORAGE_KEYS.updateReport, JSON.stringify(lastUpdateReport));
    localStorage.setItem(STORAGE_KEYS.updateHistory, JSON.stringify(updateHistory));
    localStorage.removeItem(STORAGE_KEYS.pendingUpdate);
  } catch (error) {
    console.warn("Could not persist the latest update report:", error);
  }
  stopUpdateProgress();
  renderUpdateReport(lastUpdateReport);
}

function makeReportElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = String(text);
  return element;
}

function renderUpdateReport(report) {
  const container = document.querySelector("#update-report-content");
  if (!container) return;
  container.replaceChildren();

  if (!report) {
    const empty = makeEmptyCard("↻", "No installation report yet", "Run /update to look for a local package. After an installation attempt, OperaSYNC will record the result here.");
    container.append(empty);
    return;
  }

  const status = report.status || "failed";
  const success = status === "success";
  const noUpdate = status === "no-update";
  const detected = status === "detected";
  const checkFailed = status === "check-failed";
  const restartRequired = status === "restart-required";
  const neutral = noUpdate || detected;
  const card = makeReportElement("article", `update-report-card ${success ? "report-success" : neutral ? "report-neutral" : "report-failure"}`);

  const banner = makeReportElement("div", "update-report-banner");
  const mark = makeReportElement("span", "update-report-mark", success ? "✓" : detected ? "◆" : noUpdate ? "↻" : restartRequired ? "↻" : "!");
  const bannerText = makeReportElement("div", "update-report-banner-copy");
  bannerText.append(
    makeReportElement("span", "eyebrow", success ? "INSTALLATION COMPLETE" : detected ? "NEW BUILD DETECTED" : noUpdate ? "NO UPDATE AVAILABLE" : restartRequired ? "NATIVE RESTART REQUIRED" : checkFailed ? "UPDATE CHECK FAILED" : "INSTALLATION FAILED"),
    makeReportElement("h2", "", success ? "OperaSYNC was updated." : detected ? `OperaSYNC v${report.toVersion || APP_VERSION} is running.` : noUpdate ? "You're already up to date." : restartRequired ? "The project files were applied." : checkFailed ? "The update check did not complete." : "The update was not confirmed.")
  );
  banner.append(mark, bannerText);
  const statusChip = makeReportElement("span", "update-status-chip", success ? "SUCCESS" : detected ? "BUILD ACTIVE" : noUpdate ? "NO UPDATE" : restartRequired ? "RESTART" : "ATTENTION");
  banner.append(statusChip);
  card.append(banner);

  const versionRow = makeReportElement("div", "update-version-row");
  const from = makeReportElement("div", "update-version-box");
  from.append(makeReportElement("small", "", "PREVIOUS VERSION"), makeReportElement("strong", "", report.fromVersion ? `v${report.fromVersion}` : "Unknown"));
  const arrow = makeReportElement("div", "update-version-arrow", "→");
  const to = makeReportElement("div", "update-version-box update-version-next");
  to.append(makeReportElement("small", "", "TARGET VERSION"), makeReportElement("strong", "", report.toVersion ? `v${report.toVersion}` : (success ? "Installed" : "Not available")));
  versionRow.append(from, arrow, to);
  card.append(versionRow);

  const metaGrid = makeReportElement("div", "update-report-meta");
  const metaItems = [
    ["PACKAGE", report.fileName || "No package selected"],
    ["ATTEMPT TIME", report.recordedAt ? new Date(report.recordedAt).toLocaleString() : "Unknown"],
    ["BACKUP LOCATION", report.backupDirectory || (success || restartRequired ? "See project .operasync-backups folder" : "See project .operasync-backups folder if created")],
  ];
  for (const [label, value] of metaItems) {
    const item = makeReportElement("div", "update-meta-item");
    item.append(makeReportElement("small", "", label), makeReportElement("strong", "", value));
    metaGrid.append(item);
  }
  card.append(metaGrid);

  if (report.notes) {
    const notes = makeReportElement("div", "update-notes");
    notes.append(makeReportElement("small", "", "RELEASE NOTES"), makeReportElement("p", "", report.notes));
    card.append(notes);
  }

  const filesSection = makeReportElement("section", "update-files-section");
  const filesHeading = makeReportElement("div", "update-files-heading");
  filesHeading.append(makeReportElement("h3", "", "PACKAGE FILES"), makeReportElement("span", "", `${Array.isArray(report.files) ? report.files.length : 0} DECLARED`));
  filesSection.append(filesHeading);

  const files = Array.isArray(report.files) ? report.files : [];
  if (!files.length) {
    filesSection.append(makeReportElement("p", "update-no-files", detected ? "The previous build did not preserve a per-file installation receipt before the development app reloaded. The new build is running, but exact file-by-file changes cannot be reconstructed." : "No package file list was available for this attempt."));
  } else {
    const list = makeReportElement("ul", "update-file-list");
    for (const file of files) {
      const item = makeReportElement("li", "update-file-item");
      const path = makeReportElement("code", "", typeof file === "string" ? file : (file.path || "Unknown file"));
      const fileState = success ? "APPLIED" : restartRequired ? "APPLIED · RESTART PENDING" : "NOT VERIFIED";
      item.append(makeReportElement("span", "update-file-icon", success ? "✓" : restartRequired ? "↻" : "·"), path, makeReportElement("span", `update-file-state ${success ? "" : "pending"}`, fileState));
      list.append(item);
    }
    filesSection.append(list);
  }
  card.append(filesSection);

  if (success) {
    card.append(makeReportElement("p", "update-report-footnote", "The installer reported that every file listed in this package was applied. Existing files were backed up before replacement. Keep the backup until you have confirmed the new build works."));
  } else if (detected) {
    card.append(makeReportElement("p", "update-report-caution", "This is a build-transition receipt, not a native installer receipt. OperaSYNC detected that it launched on a newer build than the previous recorded version. Detailed package file statuses were not available from the prior updater."));
  } else if (restartRequired) {
    card.append(makeReportElement("p", "update-report-caution", "The interface files now match the target version, but the native build still reports the older version. Stop the current development session with Control + C, then relaunch with npm run tauri dev. The report will re-check the version when OperaSYNC returns."));
  } else if (!noUpdate) {
    card.append(makeReportElement("p", "update-report-caution", "The installer did not confirm completion. The file list above shows what the package intended to update, not a verified list of changes. Review the error and backup folder before trying again."));
  }

  const detailText = report.error || report.installerMessage || "No additional installer details were returned.";
  const details = makeReportElement("details", "update-report-details");
  details.append(makeReportElement("summary", "", success ? "INSTALLER DETAILS" : "ERROR / RECOVERY DETAILS"), makeReportElement("pre", "", detailText));
  card.append(details);

  const actions = makeReportElement("div", "update-report-actions");
  const backButton = makeReportElement("button", "secondary-button", "← COMMAND DECK");
  backButton.type = "button";
  backButton.addEventListener("click", () => showView("command"));
  actions.append(backButton);
  if (report.backupDirectory && isNative) {
    const backupButton = makeReportElement("button", "secondary-button", "OPEN BACKUP FOLDER ↗");
    backupButton.type = "button";
    backupButton.addEventListener("click", async () => {
      try { await invoke("open_path", { path: report.backupDirectory }); }
      catch (error) { appendLog("error", `Could not open backup folder: ${String(error)}`); }
    });
    actions.append(backupButton);
  }
  if (!success && !noUpdate && !restartRequired) {
    const retryButton = makeReportElement("button", "primary-button", "RETRY UPDATE ↻");
    retryButton.type = "button";
    retryButton.addEventListener("click", () => runInputCommand("/update"));
    actions.append(retryButton);
  }
  card.append(actions);
  container.append(card);

  const historySection = makeReportElement("section", "update-history-section");
  const historyHeading = makeReportElement("div", "update-history-heading");
  historyHeading.append(makeReportElement("span", "eyebrow", "LOCAL MAINTENANCE LOG"), makeReportElement("h2", "", "Update History"));
  historySection.append(historyHeading);
  if (!updateHistory.length) {
    historySection.append(makeReportElement("p", "update-no-files", "No previous update attempts have been saved yet."));
  } else {
    const historyList = makeReportElement("div", "update-history-list");
    for (const entry of updateHistory.slice(0, 8)) {
      const row = makeReportElement("div", "update-history-item");
      const marker = makeReportElement("span", `update-history-marker ${entry.status === "success" ? "success" : ""}`, entry.status === "success" ? "✓" : "↻");
      const copy = makeReportElement("div", "update-history-copy");
      copy.append(makeReportElement("strong", "", `${entry.fromVersion || "?"} → ${entry.toVersion || "?"}`), makeReportElement("small", "", `${entry.fileName || "Update attempt"} · ${entry.recordedAt ? new Date(entry.recordedAt).toLocaleString() : "Date unavailable"}`));
      row.append(marker, copy, makeReportElement("span", "update-history-state", String(entry.status || "UNKNOWN").toUpperCase()));
      historyList.append(row);
    }
    historySection.append(historyList);
  }
  container.append(historySection);
}

function renderInstallProgress(pending, stageText = "Preparing the update…") {
  const packageName = document.querySelector("#install-package-name");
  const stageLabel = document.querySelector("#install-stage-label");
  const description = document.querySelector("#install-description");
  if (packageName) packageName.textContent = pending?.fileName || "OperaSYNC update package";
  if (stageLabel) stageLabel.textContent = stageText;
  if (description) description.textContent = pending?.reconnecting
    ? "The updated command deck is reconnecting to its local installer and verifying the installed version."
    : "OperaSYNC is checking the package, saving a restore point, and applying approved project files.";
  const phases = ["validate", "backup", "apply", "restart"];
  const stageIndex = Math.max(0, phases.indexOf(pending?.phase || "validate"));
  document.querySelectorAll(".install-phase").forEach((element, index) => {
    element.classList.toggle("complete", index < stageIndex);
    element.classList.toggle("active", index === stageIndex);
  });
}

function waitForPaint() {
  // Two animation frames give WebKit a chance to paint the loader before native file operations begin.
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

function delay(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function startUpdateProgress(pending, reconnecting = false) {
  stopUpdateProgress();
  const next = { ...pending, status: "installing", startedAt: pending.startedAt || new Date().toISOString(), reconnecting };
  try { localStorage.setItem(STORAGE_KEYS.pendingUpdate, JSON.stringify(next)); } catch (error) { console.warn("Could not save pending update state:", error); }
  showView("installing");
  const phase = reconnecting ? "restart" : "validate";
  updateProgressStageIndex = reconnecting ? 3 : 0;
  renderInstallProgress({ ...next, phase }, reconnecting
    ? "Reconnecting to the updated command deck…"
    : "Preparing the verified package for installation…");
}

function stopUpdateProgress() {
  if (updateProgressTimer) window.clearInterval(updateProgressTimer);
  updateProgressTimer = null;
}

function compareVersions(left, right) {
  const a = String(left || "0.0.0").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const b = String(right || "0.0.0").split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < 3; i += 1) { if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0); }
  return 0;
}

async function recoverPendingUpdate() {
  const remotePending = readStoredObject(STORAGE_KEYS.remotePendingUpdate, null);
  if (remotePending?.status === "installing") {
    const reachedTarget = compareVersions(APP_VERSION, remotePending.toVersion || "0.0.0") >= 0;
    try { localStorage.removeItem(STORAGE_KEYS.remotePendingUpdate); } catch { /* report remains visible in memory */ }
    persistUpdateReport({
      status: reachedTarget ? "success" : "failed",
      fromVersion: remotePending.fromVersion || "Unknown",
      toVersion: remotePending.toVersion || "Unknown",
      fileName: remotePending.fileName || "Official signed release",
      files: [],
      notes: remotePending.notes || "Official OperaSYNC release installed through the signed updater.",
      backupDirectory: "Managed by the signed Tauri updater",
      installerMessage: reachedTarget
        ? "The application reopened at the target version after the signed update was verified and installed."
        : `The application reopened at v${APP_VERSION}, but the expected release was v${remotePending.toVersion}. The signed updater did not confirm the requested target. Check the release report and try again.`,
      source: "official-signed-release",
    });
    showView("updates");
    return;
  }
  if (lastUpdateReport && updateHistory.length === 0) {
    const previousEntry = {
      id: `${lastUpdateReport.recordedAt || "previous"}-${lastUpdateReport.toVersion || "unknown"}-${lastUpdateReport.status || "unknown"}`,
      status: lastUpdateReport.status || "unknown",
      fromVersion: lastUpdateReport.fromVersion || "Unknown",
      toVersion: lastUpdateReport.toVersion || "Unknown",
      fileName: lastUpdateReport.fileName || "Previous update attempt",
      recordedAt: lastUpdateReport.recordedAt || new Date().toISOString(),
      backupDirectory: lastUpdateReport.backupDirectory || "",
    };
    updateHistory = [previousEntry];
    try { localStorage.setItem(STORAGE_KEYS.updateHistory, JSON.stringify(updateHistory)); } catch { /* the existing report remains available */ }
  }
  let pending = readStoredObject(STORAGE_KEYS.pendingUpdate, null);
  if (pending?.status === "installing") {
    startUpdateProgress({ ...pending, reconnecting: true }, true);
    // A development rebuild can relaunch the webview almost immediately after replacing a watched file.
    // Let the reconnect animation render visibly before checking whether the target build is active.
    await waitForPaint();
    await delay(1250);
    if (!isNative) return;
    // Keep the loader visible until the native package scanner no longer sees this target as an update.
    for (let attempt = 0; attempt < 18; attempt += 1) {
      try {
        const latest = await invoke("find_local_update");
        if (!latest || compareVersions(latest.version, pending.toVersion) > 0) {
          persistUpdateReport({
            status: "success",
            fromVersion: pending.fromVersion || "Unknown",
            toVersion: pending.toVersion || APP_VERSION,
            fileName: pending.fileName,
            files: pending.files || [],
            notes: pending.notes || "",
            backupDirectory: `~/Downloads/OperaSYNC/.operasync-backups`,
            installerMessage: "OperaSYNC restarted into the target interface and the native updater no longer reports this package as pending. The update was recovered after the development app reloaded.",
          });
          showView("updates");
          return;
        }
      } catch (error) {
        // Keep trying briefly while Cargo/Vite rebuilds the development app.
      }
      await new Promise((resolve) => window.setTimeout(resolve, 900));
    }
    const currentMatchesTarget = APP_VERSION === pending.toVersion;
    persistUpdateReport({
      status: currentMatchesTarget ? "restart-required" : "failed",
      fromVersion: pending.fromVersion || "Unknown",
      toVersion: pending.toVersion || "Unknown",
      fileName: pending.fileName || "Unknown package",
      files: pending.files || [],
      notes: pending.notes || "",
      backupDirectory: `~/Downloads/OperaSYNC/.operasync-backups`,
      error: currentMatchesTarget
        ? "The front-end files match the target build, but the native updater still reports the package as pending. Restart the development session with Control + C, then run npm run tauri dev."
        : `OperaSYNC restarted with build ${APP_VERSION}, not the requested target ${pending.toVersion}. The update could not be verified. Review the backup folder before retrying.`,
    });
    showView("updates");
    return;
  }

  // v0.2.1 stored a report after invoking the installer, but did not remember which view was open.
  // Open that existing report once on upgrade so the previous installation result is not lost in the UI.
  if (lastUpdateReport && lastUpdateReport.autoOpen !== false) {
    showView("updates");
  }
}

function detectBuildTransition() {
  const pendingUpdate = readStoredObject(STORAGE_KEYS.pendingUpdate, null);
  if (pendingUpdate?.status === "installing") {
    try { localStorage.setItem(STORAGE_KEYS.lastLaunchedVersion, APP_VERSION); } catch { /* the pending update remains the source of truth */ }
    return;
  }
  if (lastUpdateReport && updateHistory.length === 0) {
    updateHistory = [{
      id: `${lastUpdateReport.recordedAt || "previous"}-${lastUpdateReport.toVersion || "unknown"}-${lastUpdateReport.status || "unknown"}`,
      status: lastUpdateReport.status || "unknown",
      fromVersion: lastUpdateReport.fromVersion || "Unknown",
      toVersion: lastUpdateReport.toVersion || "Unknown",
      fileName: lastUpdateReport.fileName || "Previous update attempt",
      recordedAt: lastUpdateReport.recordedAt || new Date().toISOString(),
      backupDirectory: lastUpdateReport.backupDirectory || "",
    }];
    try { localStorage.setItem(STORAGE_KEYS.updateHistory, JSON.stringify(updateHistory)); } catch { /* keep going with in-memory history */ }
  }
  let previousVersion = null;
  try { previousVersion = localStorage.getItem(STORAGE_KEYS.lastLaunchedVersion); } catch { /* continue with the update report fallback */ }
  // Do not invent a previous build when the app has no launch-version record.
  // A standalone updater receipt is the authoritative source for external installs.
  if (!previousVersion) {
    try { localStorage.setItem(STORAGE_KEYS.lastLaunchedVersion, APP_VERSION); } catch { /* best-effort */ }
    return;
  }
  try { localStorage.setItem(STORAGE_KEYS.lastLaunchedVersion, APP_VERSION); } catch { /* version detection is best-effort */ }
  if (compareVersions(APP_VERSION, previousVersion) <= 0) return;
  if (lastUpdateReport?.toVersion === APP_VERSION && lastUpdateReport?.status === "success") return;
  persistUpdateReport({
    status: "detected",
    fromVersion: previousVersion,
    toVersion: APP_VERSION,
    fileName: "Build transition detected",
    files: [],
    notes: "A newer OperaSYNC build was detected at launch.",
    backupDirectory: "",
    installerMessage: "The application launched with a newer build than the last recorded launch. This is a fallback build-transition notice, not a package installation receipt. A separate updater receipt takes precedence when available.",
  });
}

function persist() {
  localStorage.setItem(STORAGE_KEYS.workspaces, JSON.stringify(workspaces));
  localStorage.setItem(STORAGE_KEYS.macros, JSON.stringify(macros));
  localStorage.setItem(STORAGE_KEYS.favorites, JSON.stringify(commandFavorites));
  updateCounts();
  renderWorkspaceCards();
  renderMacroCards();
  renderFavorites();
  renderMacroBuilderPreview();
  renderMacroNameOptions();
  renderMacroBuilderFields();
}

function updateCounts() {
  document.querySelector("#workspace-count").textContent = String(workspaces.length);
  document.querySelector("#macro-count").textContent = String(macros.length);
}

function appendLog(kind, message, detail = "") {
  if (debugRecording.active) {
    debugRecording.entries.push({ at: new Date().toISOString(), kind, message: String(message), detail: String(detail || "") });
    // Keep a single debug capture bounded even during a long-running session.
    if (debugRecording.entries.length > 5000) debugRecording.entries.shift();
  }

  const entry = document.createElement("div");
  entry.className = `log-entry log-${kind}`;
  const mark = document.createElement("span");
  mark.className = "log-mark";
  mark.textContent = kind === "error" ? "!" : kind === "user" ? "❯" : kind === "success" ? "✓" : "◆";
  const body = document.createElement("div");
  const line = document.createElement(kind === "user" ? "strong" : "span");
  line.textContent = message;
  body.append(line);
  if (detail) {
    const small = document.createElement("small");
    small.textContent = detail;
    body.append(small);
  }
  entry.append(mark, body);
  output.append(entry);
  output.scrollTop = output.scrollHeight;
}

function tokenize(commandLine) {
  const tokens = [];
  let current = "";
  let quote = null;
  let escaped = false;
  for (const character of commandLine.trim()) {
    if (escaped) {
      current += character;
      escaped = false;
    } else if (character === "\\") {
      escaped = true;
    } else if (quote) {
      if (character === quote) quote = null;
      else current += character;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (/\s/.test(character)) {
      if (current.length) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += character;
    }
  }
  if (escaped) current += "\\";
  if (current.length) tokens.push(current);
  return tokens;
}

function quoteToken(token) {
  return /\s/.test(token) ? `"${token.replaceAll('"', '\\"')}"` : token;
}

function findWorkspace(name) {
  return workspaces.find((workspace) => workspace.name.toLowerCase() === name.toLowerCase());
}

function findMacro(name) {
  return macros.find((macro) => macro.name.toLowerCase() === name.toLowerCase());
}

function showView(viewName) {
  document.querySelectorAll(".view-panel").forEach((panel) => panel.classList.toggle("active", panel.id === `view-${viewName}`));
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === viewName));
  const labels = { command: "COMMAND DECK", workspaces: "WORKSPACES", macros: "MACRO LIBRARY", system: "SYSTEM MONITOR", directory: "COMMAND DIRECTORY", updates: "UPDATE REPORT", installing: "INSTALLING UPDATE" };
  document.querySelector("#crumb-current").textContent = labels[viewName] || "COMMAND DECK";
  if (viewName !== "updates" && viewName !== "installing" && lastUpdateReport?.autoOpen) {
    lastUpdateReport = { ...lastUpdateReport, autoOpen: false };
    try { localStorage.setItem(STORAGE_KEYS.updateReport, JSON.stringify(lastUpdateReport)); } catch { /* local report can still be viewed this session */ }
  }
}

function renderWorkspaceCards() {
  const container = document.querySelector("#workspace-grid");
  container.replaceChildren();
  if (!workspaces.length) {
    container.append(makeEmptyCard("▦", "No workspaces yet", "Create a named setup, then add its apps and a folder."));
    return;
  }
  for (const workspace of workspaces) {
    const card = document.createElement("article");
    card.className = "data-card";
    const top = document.createElement("div");
    top.className = "data-card-top";
    top.innerHTML = `<span class="data-icon">▦</span><span class="data-tag">WORKSPACE</span>`;
    const title = document.createElement("h3");
    title.textContent = workspace.name;
    const details = document.createElement("p");
    details.textContent = `${workspace.apps.length} app${workspace.apps.length === 1 ? "" : "s"} · ${workspace.folder ? "folder assigned" : "no folder assigned"}`;
    const path = document.createElement("code");
    path.textContent = workspace.folder || "Folder not set";
    const actions = document.createElement("div");
    actions.className = "card-actions";
    const load = makeButton("LOAD WORKSPACE", "small-primary", () => runInputCommand(`/workspace load ${quoteToken(workspace.name)}`));
    const configure = makeButton("CONFIGURE", "small-secondary", () => fillInput(`/workspace add-app ${quoteToken(workspace.name)} `));
    actions.append(load, configure);
    card.append(top, title, details, path, actions);
    container.append(card);
  }
}

function renderFavorites() {
  const container = document.querySelector("#favorites-grid");
  if (!container) return;
  container.replaceChildren();
  if (!commandFavorites.length) {
    const empty = document.createElement("div");
    empty.className = "favorites-empty";
    empty.textContent = "No pinned commands yet. Type /favorite add /system status to pin your first command.";
    container.append(empty);
    return;
  }
  for (const command of commandFavorites) {
    const card = document.createElement("article");
    card.className = "favorite-card";
    const run = document.createElement("button");
    run.className = "favorite-run";
    run.type = "button";
    const glyph = document.createElement("span");
    glyph.className = "favorite-glyph";
    glyph.textContent = "★";
    const code = document.createElement("code");
    code.textContent = command;
    const arrow = document.createElement("b");
    arrow.textContent = "↗";
    run.append(glyph, code, arrow);
    run.addEventListener("click", () => runInputCommand(command));
    const remove = makeButton("×", "favorite-remove", () => {
      commandFavorites = commandFavorites.filter((item) => item !== command);
      persist();
      appendLog("success", `Unpinned favorite: ${command}`);
    });
    remove.title = "Remove favorite";
    card.append(run, remove);
    container.append(card);
  }
}

function renderMacroCards() {
  const container = document.querySelector("#macro-grid");
  container.replaceChildren();
  if (!macros.length) {
    container.append(makeEmptyCard("⌁", "No macros saved", "Create a macro and add a few approved OperaSYNC commands."));
    return;
  }
  for (const macro of macros) {
    const card = document.createElement("article");
    card.className = "data-card macro-card";
    const top = document.createElement("div");
    top.className = "data-card-top";
    top.innerHTML = `<span class="data-icon macro-icon">⌁</span><span class="data-tag">SEQUENCE</span>`;
    const title = document.createElement("h3");
    title.textContent = macro.name;
    const details = document.createElement("p");
    details.textContent = `${macro.commands.length} step${macro.commands.length === 1 ? "" : "s"} · local macro`;
    const preview = document.createElement("code");
    preview.textContent = macro.commands[0] || "No steps added yet";
    const actions = document.createElement("div");
    actions.className = "card-actions";
    actions.append(
      makeButton("RUN MACRO", "small-primary", () => runInputCommand(`/macro run ${quoteToken(macro.name)}`)),
      makeButton("EDIT VISUALLY", "small-secondary", () => {
        document.querySelector("#macro-builder-name").value = macro.name;
        renderMacroBuilderPreview();
        showView("macros");
      }),
    );
    card.append(top, title, details, preview, actions);
    container.append(card);
  }
}

const COMMAND_CATEGORIES = {
  System: [
    { title: "System snapshot", command: "/system status", detail: "Inspect macOS version, architecture, CPU threads, memory, and startup volume." },
    { title: "Local time", command: "/time", detail: "Display your Mac's current local date and time." },
    { title: "Clear terminal", command: "/clear", detail: "Clear visible terminal output without deleting saved data." },
  ],
  Files: [
    { title: "Open application", command: "/open app \"App Name\"", detail: "Ask macOS to launch an application by name. Confirmation is required." },
    { title: "Open folder", command: "/open folder \"~/Path\"", detail: "Open an existing folder inside your home directory. Confirmation is required." },
  ],
  Automation: [
    { title: "Create macro", command: "/macro create ", detail: "Create a reusable sequence in your local macro library." },
    { title: "Run macro", command: "/macro run ", detail: "Run a saved sequence. App and folder steps ask for confirmation." },
    { title: "Start focus timer", command: "/timer 25m", detail: "Start a focus timer. Durations such as 45s, 25m, and 1h20m are supported." },
    { title: "List favorites", command: "/favorite list", detail: "Show the commands you have pinned to the command deck." },
  ],
  Projects: [
    { title: "Create workspace", command: "/workspace create ", detail: "Create a named group of applications and a folder." },
    { title: "Add workspace app", command: "/workspace add-app ", detail: "Attach an application to an existing workspace." },
    { title: "Load workspace", command: "/workspace load ", detail: "Open the apps and folder saved in a workspace." },
    { title: "List workspaces", command: "/workspace list", detail: "Browse your saved project environments." },
  ],
  Debugging: [
    { title: "Start debug recording", command: "/record start", detail: "Capture OperaSYNC commands and responses in a shareable debug log." },
    { title: "Check recording", command: "/record status", detail: "Inspect the current debug recording state." },
    { title: "Show command history", command: "/history", detail: "Review recent commands from this OperaSYNC profile." },
    { title: "Check local updates", command: "/update check", detail: "Find a newer trusted development package in Downloads without installing it." },
  ],
};

function renderDirectory() {
  const tabs = document.querySelector("#directory-tabs");
  const grid = document.querySelector("#directory-grid");
  if (!tabs || !grid) return;
  tabs.replaceChildren();
  for (const category of Object.keys(COMMAND_CATEGORIES)) {
    const tab = makeButton(category.toUpperCase(), `directory-tab${activeDirectoryCategory === category ? " active" : ""}`, () => {
      activeDirectoryCategory = category;
      renderDirectory();
    });
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", activeDirectoryCategory === category ? "true" : "false");
    tabs.append(tab);
  }
  grid.replaceChildren();
  for (const item of COMMAND_CATEGORIES[activeDirectoryCategory] || []) {
    const card = document.createElement("article");
    card.className = "directory-card";
    const title = document.createElement("h3");
    title.textContent = item.title;
    const command = document.createElement("code");
    command.textContent = item.command;
    const detail = document.createElement("p");
    detail.textContent = item.detail;
    const actions = document.createElement("div");
    actions.className = "directory-actions";
    const loadButton = makeButton("LOAD COMMAND", "small-primary", () => fillInput(item.command));
    const favoriteButton = makeButton(commandFavorites.includes(item.command) ? "★ PINNED" : "☆ PIN", "small-secondary", () => toggleFavorite(item.command));
    favoriteButton.disabled = !commandFavorites.includes(item.command) && !isFavoriteCommandAllowed(item.command);
    favoriteButton.title = favoriteButton.disabled ? "Complete the command before pinning" : "Toggle command favorite";
    actions.append(loadButton, favoriteButton);
    card.append(title, command, detail, actions);
    grid.append(card);
  }
}

function isFavoriteCommandAllowed(command) {
  const value = command.trim();
  if (!value.startsWith("/")) return false;
  if (/App Name|~\/Path/i.test(value)) return false;
  const rules = [
    /^\/(?:help|about|time|clear|history)$/i,
    /^\/system\s+status$/i,
    /^\/open\s+(?:app|folder|path)\s+.+$/i,
    /^\/workspace\s+list$/i,
    /^\/workspace\s+load\s+.+$/i,
    /^\/macro\s+list$/i,
    /^\/macro\s+(?:run|show)\s+.+$/i,
    /^\/timer\s+\S+$/i,
    /^\/record\s+(?:start|status|stop)$/i,
    /^\/update\s+check$/i,
  ];
  return rules.some((rule) => rule.test(value));
}

function toggleFavorite(command) {
  if (!isFavoriteCommandAllowed(command)) {
    appendLog("error", "This command cannot be pinned. Favorites support approved OperaSYNC commands only.");
    return;
  }
  if (commandFavorites.includes(command)) {
    commandFavorites = commandFavorites.filter((item) => item !== command);
    appendLog("success", `Removed favorite: ${command}`);
  } else {
    if (commandFavorites.length >= 30) {
      appendLog("error", "Favorite limit reached (30). Remove a pin before adding another.");
      return;
    }
    commandFavorites.push(command);
    appendLog("success", `Pinned favorite: ${command}`);
  }
  localStorage.setItem(STORAGE_KEYS.favorites, JSON.stringify(commandFavorites));
  renderFavorites();
  renderDirectory();
}

function renderMacroNameOptions() {
  const list = document.querySelector("#macro-name-options");
  if (!list) return;
  list.replaceChildren();
  for (const macro of macros) {
    const option = document.createElement("option");
    option.value = macro.name;
    list.append(option);
  }
}

function renderMacroBuilderFields() {
  const container = document.querySelector("#macro-builder-parameters");
  if (!container) return;
  container.replaceChildren();
  const type = document.querySelector("#macro-builder-type").value;
  const label = document.createElement("label");
  label.className = "builder-field";
  let control;
  if (type === "workspace-load") {
    label.append(document.createTextNode("WORKSPACE TO LOAD"));
    control = document.createElement("select");
    control.id = "macro-builder-workspace";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = workspaces.length ? "Choose a saved workspace" : "Create a workspace first";
    control.append(placeholder);
    for (const workspace of workspaces) {
      const option = document.createElement("option");
      option.value = workspace.name;
      option.textContent = workspace.name;
      control.append(option);
    }
  } else if (type === "open-app" || type === "open-folder") {
    const app = type === "open-app";
    label.append(document.createTextNode(app ? "APPLICATION NAME" : "FOLDER PATH"));
    control = document.createElement("input");
    control.id = app ? "macro-builder-app" : "macro-builder-folder";
    control.placeholder = app ? "e.g. DaVinci Resolve" : "e.g. ~/Documents";
  } else {
    label.append(document.createTextNode("STEP DETAILS"));
    control = document.createElement("div");
    control.className = "builder-static-note";
    control.textContent = type === "system" ? "Reads a local system snapshot." : type === "workspace-list" ? "Lists all saved workspaces." : "Displays the current local time.";
  }
  label.append(control);
  container.append(label);
}

function renderMacroBuilderPreview() {
  const container = document.querySelector("#macro-builder-preview");
  const count = document.querySelector("#macro-builder-step-count");
  const nameInput = document.querySelector("#macro-builder-name");
  if (!container || !count || !nameInput) return;
  const macro = findMacro(nameInput.value.trim());
  const commands = macro?.commands || [];
  count.textContent = `${commands.length} STEP${commands.length === 1 ? "" : "S"}`;
  container.replaceChildren();
  if (!commands.length) {
    const empty = document.createElement("div");
    empty.className = "builder-empty";
    empty.textContent = nameInput.value.trim() ? "This macro is ready for its first step." : "Name a macro and add your first step to begin.";
    container.append(empty);
    return;
  }
  commands.forEach((command, index) => {
    const row = document.createElement("div");
    row.className = "builder-step";
    const number = document.createElement("span");
    number.className = "builder-step-number";
    number.textContent = String(index + 1).padStart(2, "0");
    const code = document.createElement("code");
    code.textContent = command;
    const controls = document.createElement("div");
    controls.className = "builder-step-controls";
    controls.append(
      makeButton("↑", "step-control", () => moveMacroStep(macro.name, index, -1)),
      makeButton("↓", "step-control", () => moveMacroStep(macro.name, index, 1)),
      makeButton("×", "step-control remove", () => removeMacroStep(macro.name, index)),
    );
    row.append(number, code, controls);
    container.append(row);
  });
}

function moveMacroStep(macroName, index, direction) {
  const macro = findMacro(macroName);
  const next = index + direction;
  if (!macro || next < 0 || next >= macro.commands.length) return;
  [macro.commands[index], macro.commands[next]] = [macro.commands[next], macro.commands[index]];
  persist();
  document.querySelector("#macro-builder-name").value = macro.name;
}

function removeMacroStep(macroName, index) {
  const macro = findMacro(macroName);
  if (!macro) return;
  macro.commands.splice(index, 1);
  persist();
  document.querySelector("#macro-builder-name").value = macro.name;
  appendLog("success", `Removed step ${index + 1} from macro “${macro.name}”.`);
}

function addMacroStepFromBuilder() {
  const name = document.querySelector("#macro-builder-name").value.trim();
  const type = document.querySelector("#macro-builder-type").value;
  if (!name) {
    appendLog("error", "Enter a macro name before adding a step.");
    document.querySelector("#macro-builder-name").focus();
    return;
  }
  let command;
  if (type === "time") command = "/time";
  if (type === "system") command = "/system status";
  if (type === "workspace-list") command = "/workspace list";
  if (type === "workspace-load") {
    const workspace = document.querySelector("#macro-builder-workspace")?.value;
    if (!workspace) return appendLog("error", "Choose an existing workspace for this step.");
    command = `/workspace load ${quoteToken(workspace)}`;
  }
  if (type === "open-app") {
    const app = document.querySelector("#macro-builder-app")?.value.trim();
    if (!app) return appendLog("error", "Enter an application name for this step.");
    command = `/open app ${quoteToken(app)}`;
  }
  if (type === "open-folder") {
    const folder = document.querySelector("#macro-builder-folder")?.value.trim();
    if (!folder) return appendLog("error", "Enter a folder path for this step.");
    command = `/open folder ${quoteToken(folder)}`;
  }
  if (!command) return;
  let macro = findMacro(name);
  if (!macro) {
    macro = { name, commands: [] };
    macros.push(macro);
  }
  if (macro.commands.length >= 50) return appendLog("error", "Macro step limit reached (50). Remove a step before adding another.");
  macro.commands.push(command);
  persist();
  document.querySelector("#macro-builder-name").value = macro.name;
  renderMacroBuilderFields();
  renderMacroBuilderPreview();
  appendLog("success", `Added step ${macro.commands.length} to “${macro.name}”.`, command);
}

function makeButton(label, className, callback) {
  const button = document.createElement("button");
  button.className = className;
  button.textContent = label;
  button.addEventListener("click", callback);
  return button;
}

function makeEmptyCard(icon, title, detail) {
  const card = document.createElement("div");
  card.className = "empty-state";
  const glyph = document.createElement("span");
  glyph.textContent = icon;
  const heading = document.createElement("strong");
  heading.textContent = title;
  const copy = document.createElement("small");
  copy.textContent = detail;
  card.append(glyph, heading, copy);
  return card;
}

function fillInput(value) {
  showView("command");
  input.value = value;
  input.focus();
  input.setSelectionRange(value.length, value.length);
  updateSuggestions();
}

const COMMAND_SUGGESTIONS = [
  ["/help", "Show every available command"],
  ["/about", "Show OperaSYNC version and capabilities"],
  ["/system status", "Inspect your Mac · System"],
  ["/open app ", "Request an app launch · Files"],
  ["/open folder ", "Open a folder in your home directory · Files"],
  ["/workspace create ", "Create a workspace · Projects"],
  ["/workspace list", "List saved workspaces · Projects"],
  ["/workspace load ", "Load a saved workspace · Projects"],
  ["/workspace add-app ", "Add an app to a workspace · Projects"],
  ["/workspace set-folder ", "Set a workspace folder · Projects"],
  ["/macro create ", "Create a reusable macro · Automation"],
  ["/macro list", "List saved macros · Automation"],
  ["/macro add ", "Add a command to a macro · Automation"],
  ["/macro run ", "Run a saved macro · Automation"],
  ["/macro show ", "Inspect a macro · Automation"],
  ["/history", "Show recent commands · Debugging"],
  ["/record start", "Start a debug recording · Debugging"],
  ["/record status", "Check the debug recorder · Debugging"],
  ["/record stop", "Save and stop the debug recording · Debugging"],
  ["/update", "Find and install the newest local update · Debugging"],
  ["/update check", "Check for a newer package · Debugging"],
  ["/timer 25m", "Start a 25-minute focus timer · Automation"],
  ["/time", "Show local date and time · System"],
  ["/favorite list", "Show pinned commands · Automation"],
  ["/favorite clear", "Remove all pinned commands · Automation"],
  ["/clear", "Clear the terminal output · System"],
];

const suggestionsPanel = document.querySelector("#command-suggestions");
const suggestionsList = document.querySelector("#suggestions-list");

function addSuggestion(list, command, description, query) {
  if (!command || !command.toLowerCase().startsWith(query.toLowerCase()) || command.toLowerCase() === query.toLowerCase()) return;
  if (list.some((item) => item.command.toLowerCase() === command.toLowerCase())) return;
  list.push({ command, description, favorite: commandFavorites.includes(command) });
}

function matchRemainder(raw, prefix) {
  if (!raw.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  return raw.slice(prefix.length);
}

function getCommandSuggestions(value) {
  const raw = value.trimStart();
  const query = raw.toLowerCase();
  if (!query.startsWith("/")) return [];
  const candidates = [];
  const workspaceCommands = [
    ["/workspace load ", "Load saved workspace"],
    ["/workspace delete ", "Remove workspace from OperaSYNC"],
    ["/workspace add-app ", "Choose a workspace before adding an app"],
    ["/workspace set-folder ", "Choose a workspace before setting its folder"],
  ];
  for (const [prefix, description] of workspaceCommands) {
    const remainder = matchRemainder(raw, prefix);
    if (remainder === null) continue;
    const typedName = remainder.trim().replace(/^['\"]|['\"]$/g, "");
    if (/\s$/.test(remainder) && workspaces.some((item) => item.name.toLowerCase() === typedName.toLowerCase())) continue;
    for (const workspace of workspaces) {
      if (!workspace.name.toLowerCase().startsWith(typedName.toLowerCase())) continue;
      const command = `${prefix}${quoteToken(workspace.name)}`;
      if (command.toLowerCase() !== query && !candidates.some((item) => item.command.toLowerCase() === command.toLowerCase())) {
        candidates.push({ command, description: `${description}: ${workspace.name}`, favorite: commandFavorites.includes(command) });
      }
    }
  }
  const macroCommands = [
    ["/macro run ", "Run saved macro"], ["/macro show ", "Inspect saved macro"],
    ["/macro delete ", "Remove saved macro"], ["/macro add ", "Choose a macro before adding a step"],
  ];
  for (const [prefix, description] of macroCommands) {
    const remainder = matchRemainder(raw, prefix);
    if (remainder === null) continue;
    const typedName = remainder.trim().replace(/^['\"]|['\"]$/g, "");
    if (/\s$/.test(remainder) && macros.some((item) => item.name.toLowerCase() === typedName.toLowerCase())) continue;
    for (const macro of macros) {
      if (!macro.name.toLowerCase().startsWith(typedName.toLowerCase())) continue;
      const command = `${prefix}${quoteToken(macro.name)}`;
      if (command.toLowerCase() !== query && !candidates.some((item) => item.command.toLowerCase() === command.toLowerCase())) {
        candidates.push({ command, description: `${description}: ${macro.name}`, favorite: commandFavorites.includes(command) });
      }
    }
  }

  const addAppMatch = raw.match(/^\/workspace\s+add-app\s+(?:"([^"]*)"|'([^']*)'|(\S+))?(?:\s+(.*))?$/i);
  if (addAppMatch) {
    const workspaceName = addAppMatch[1] ?? addAppMatch[2] ?? addAppMatch[3] ?? "";
    const typedApp = addAppMatch[4] ?? "";
    const workspace = workspaceName && findWorkspace(workspaceName);
    if (workspace) {
      const typed = typedApp.trim().replace(/^['\"]|['\"]$/g, "");
      for (const appName of ["DaVinci Resolve", "Final Cut Pro", "Visual Studio Code", "Safari", "Finder", "Terminal"]) {
        if (!appName.toLowerCase().startsWith(typed.toLowerCase())) continue;
        const command = `/workspace add-app ${quoteToken(workspace.name)} ${quoteToken(appName)}`;
        if (command.toLowerCase() !== query && !candidates.some((item) => item.command.toLowerCase() === command.toLowerCase())) candidates.push({ command, description: `Add ${appName} to ${workspace.name}`, favorite: commandFavorites.includes(command) });
      }
    }
  }
  const setFolderMatch = raw.match(/^\/workspace\s+set-folder\s+(?:"([^"]*)"|'([^']*)'|(\S+))?(?:\s+(.*))?$/i);
  if (setFolderMatch) {
    const workspaceName = setFolderMatch[1] ?? setFolderMatch[2] ?? setFolderMatch[3] ?? "";
    const typedPath = setFolderMatch[4] ?? "";
    const workspace = workspaceName && findWorkspace(workspaceName);
    if (workspace) {
      const typed = typedPath.trim().replace(/^['\"]|['\"]$/g, "");
      for (const folder of ["~/Desktop", "~/Documents", "~/Downloads", "~/Projects"]) {
        if (!folder.toLowerCase().startsWith(typed.toLowerCase())) continue;
        const command = `/workspace set-folder ${quoteToken(workspace.name)} ${quoteToken(folder)}`;
        if (command.toLowerCase() !== query && !candidates.some((item) => item.command.toLowerCase() === command.toLowerCase())) candidates.push({ command, description: `Set ${workspace.name} folder to ${folder}`, favorite: commandFavorites.includes(command) });
      }
    }
  }
  const macroAddMatch = raw.match(/^\/macro\s+add\s+(?:"([^"]*)"|'([^']*)'|(\S+))?(?:\s+(.*))?$/i);
  if (macroAddMatch) {
    const macroName = macroAddMatch[1] ?? macroAddMatch[2] ?? macroAddMatch[3] ?? "";
    const typedStep = macroAddMatch[4] ?? "";
    const macro = macroName && findMacro(macroName);
    if (macro) {
      const typed = typedStep.trim().toLowerCase();
      const steps = ["/time", "/system status", "/workspace list", ...workspaces.map((item) => `/workspace load ${quoteToken(item.name)}`), "/open app \"App Name\"", "/open folder \"~/Path\""];
      for (const step of steps) {
        if (typed && !step.toLowerCase().startsWith(typed)) continue;
        const command = `/macro add ${quoteToken(macro.name)} ${step}`;
        if (command.toLowerCase() !== query && !candidates.some((item) => item.command.toLowerCase() === command.toLowerCase())) candidates.push({ command, description: `Add step to ${macro.name}`, favorite: false });
      }
    }
  }
  const folderRemainder = matchRemainder(raw, "/open folder ");
  if (folderRemainder !== null) {
    const typed = folderRemainder.trim().replace(/^['\"]|['\"]$/g, "");
    for (const folder of ["~/Desktop", "~/Documents", "~/Downloads", "~/Movies", "~/Pictures", "~/Projects"]) {
      if (!folder.toLowerCase().startsWith(typed.toLowerCase())) continue;
      const command = `/open folder ${quoteToken(folder)}`;
      if (command.toLowerCase() !== query && !candidates.some((item) => item.command.toLowerCase() === command.toLowerCase())) candidates.push({ command, description: "Example home-folder path · checked when opened", favorite: commandFavorites.includes(command) });
    }
  }
  const appRemainder = matchRemainder(raw, "/open app ");
  if (appRemainder !== null) {
    const typed = appRemainder.trim().replace(/^['\"]|['\"]$/g, "");
    for (const appName of ["DaVinci Resolve", "Final Cut Pro", "Safari", "Finder", "Terminal", "Visual Studio Code"]) {
      if (!appName.toLowerCase().startsWith(typed.toLowerCase())) continue;
      const command = `/open app ${quoteToken(appName)}`;
      if (command.toLowerCase() !== query && !candidates.some((item) => item.command.toLowerCase() === command.toLowerCase())) candidates.push({ command, description: "App name suggestion · check that it is installed", favorite: commandFavorites.includes(command) });
    }
  }
  // Favorites are prioritized so common actions are close to the cursor.
  for (const favorite of commandFavorites) addSuggestion(candidates, favorite, "★ Pinned command", query);
  for (const [command, description] of COMMAND_SUGGESTIONS) addSuggestion(candidates, command, description, query);
  return candidates.slice(0, 8);
}

function hideSuggestions() {
  suggestions = [];
  selectedSuggestionIndex = 0;
  suggestionsPanel.classList.add("hidden");
  suggestionsList.replaceChildren();
  input.removeAttribute("aria-activedescendant");
}

function updateSuggestions() {
  suggestions = getCommandSuggestions(input.value);
  selectedSuggestionIndex = 0;
  suggestionsList.replaceChildren();
  if (!suggestions.length) {
    suggestionsPanel.classList.add("hidden");
    input.removeAttribute("aria-activedescendant");
    return;
  }
  suggestions.forEach((suggestion, index) => {
    const row = document.createElement("div");
    row.className = "suggestion-row";
    const option = document.createElement("button");
    option.type = "button";
    option.className = "suggestion-option";
    option.id = `command-suggestion-${index}`;
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", index === 0 ? "true" : "false");
    const command = document.createElement("code");
    command.textContent = suggestion.command;
    const description = document.createElement("span");
    description.textContent = suggestion.description;
    option.append(command, description);
    option.addEventListener("mouseenter", () => selectSuggestion(index));
    option.addEventListener("click", () => acceptSuggestion(index));
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = `suggestion-pin${suggestion.favorite ? " active" : ""}`;
    pin.textContent = suggestion.favorite ? "★" : "☆";
    pin.title = suggestion.favorite ? "Unpin command" : "Pin command";
    pin.setAttribute("aria-label", pin.title);
    pin.disabled = !suggestion.favorite && !isFavoriteCommandAllowed(suggestion.command);
    if (pin.disabled) pin.title = "Complete this command before pinning";
    pin.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleFavorite(suggestion.command);
      updateSuggestions();
      input.focus();
    });
    row.append(option, pin);
    suggestionsList.append(row);
  });
  suggestionsPanel.classList.remove("hidden");
  input.setAttribute("aria-activedescendant", "command-suggestion-0");
  renderSelectedSuggestion();
}

function selectSuggestion(index) {
  if (!suggestions.length) return;
  selectedSuggestionIndex = (index + suggestions.length) % suggestions.length;
  renderSelectedSuggestion();
}

function renderSelectedSuggestion() {
  suggestionsList.querySelectorAll(".suggestion-option").forEach((button, index) => {
    const selected = index === selectedSuggestionIndex;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-selected", selected ? "true" : "false");
  });
  input.setAttribute("aria-activedescendant", `command-suggestion-${selectedSuggestionIndex}`);
}

function acceptSuggestion(index = selectedSuggestionIndex) {
  const suggestion = suggestions[index];
  if (!suggestion) return;
  input.value = suggestion.command;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  updateSuggestions();
}

function runInputCommand(command) {
  fillInput(command);
  if (!command.endsWith(" ")) executeCommand(command);
}

function setPending(action) {
  pendingAction = action;
  const backdrop = document.querySelector("#confirm-backdrop");
  document.querySelector("#confirm-title").textContent = action.title;
  document.querySelector("#confirm-description").textContent = action.description;
  document.querySelector("#confirm-target").textContent = action.target;
  const isAnyUpdate = action.type === "update" || action.type === "signed-update";
  document.querySelector(".dialog-eyebrow").textContent = isAnyUpdate ? "SOFTWARE UPDATE APPROVAL" : "ACTION APPROVAL REQUIRED";
  document.querySelector(".dialog-safety").textContent = action.type === "signed-update"
    ? "This release is fetched over HTTPS and must pass OperaSYNC's embedded cryptographic signature check before installation. Only the publisher holding the private release key can create an accepted update."
    : action.type === "update"
      ? "Only allowlisted development project files are installed. Existing files are backed up first. This local developer package is not a signed production release."
      : "No shell command is executed. This is a direct, allowlisted macOS open request.";
  backdrop.classList.remove("hidden");
  document.querySelector("#approve-action").focus();
}

function closePending() {
  document.querySelector("#confirm-backdrop").classList.add("hidden");
  if (pendingAction?.type === "signed-update") pendingSignedUpdate = null;
  pendingAction = null;
}

async function approvePending() {
  if (!pendingAction) return;
  const action = pendingAction;
  const approveButton = document.querySelector("#approve-action");
  approveButton.disabled = true;
  approveButton.textContent = "SENDING REQUEST…";
  try {
    if (!isNative) throw new Error("This action needs the native OperaSYNC desktop app. You are currently viewing preview mode.");

    if (action.type === "signed-update") {
      const update = pendingSignedUpdate;
      if (!update) throw new Error("The verified update session expired. Run /update again to check the release feed.");
      pendingSignedUpdate = null;
      closePending();
      appendLog("system", "Starting the independent OperaSYNC updater…", "Your animated OS loader will remain open while the signed package downloads and installs.");

      let progressPath = "";
      let downloadedBytes = 0;
      let totalBytes = null;
      let queuedProgress = Promise.resolve();
      const queueProgress = (payload) => {
        if (!progressPath) return;
        queuedProgress = queuedProgress.then(() => invoke("write_remote_update_progress", payload)).catch((error) => {
          console.warn("Could not update the native progress window:", error);
        });
      };

      try {
        progressPath = await invoke("launch_remote_update_monitor");
        queueProgress({
          status: "starting",
          phase: "Connecting to OperaSYNC…",
          detail: "Opening the official signed release channel.",
          percent: 3,
          downloadedBytes: 0,
          totalBytes: null,
          error: null,
        });

        localStorage.setItem(STORAGE_KEYS.remotePendingUpdate, JSON.stringify({
          status: "installing",
          fromVersion: APP_VERSION,
          toVersion: action.version,
          fileName: `OperaSYNC v${action.version} · signed release`,
          notes: action.notes || "",
          startedAt: new Date().toISOString(),
        }));

        await update.downloadAndInstall((event) => {
          if (event.event === "Started") {
            totalBytes = Number(event.data?.contentLength) || null;
            downloadedBytes = 0;
            queueProgress({
              status: "downloading",
              phase: "Downloading official update…",
              detail: totalBytes ? `Receiving signed package · ${formatBytes(totalBytes)} total.` : "Receiving the signed OperaSYNC package.",
              percent: 6,
              downloadedBytes,
              totalBytes,
              error: null,
            });
          } else if (event.event === "Progress") {
            downloadedBytes += Number(event.data?.chunkLength) || 0;
            const percent = totalBytes && totalBytes > 0
              ? Math.min(88, 6 + (downloadedBytes / totalBytes) * 82)
              : null;
            queueProgress({
              status: "downloading",
              phase: "Downloading official update…",
              detail: totalBytes ? `${formatBytes(downloadedBytes)} of ${formatBytes(totalBytes)} received.` : `${formatBytes(downloadedBytes)} received.`,
              percent,
              downloadedBytes,
              totalBytes,
              error: null,
            });
          } else if (event.event === "Finished") {
            queueProgress({
              status: "verifying",
              phase: "Verifying signed package…",
              detail: "Download complete. Tauri is checking the release signature before installation.",
              percent: 91,
              downloadedBytes,
              totalBytes,
              error: null,
            });
          }
        });

        await queuedProgress;
        queueProgress({
          status: "relaunching",
          phase: "Reopening OperaSYNC…",
          detail: "The signed update was installed. Waiting for the new Command Deck to launch.",
          percent: 97,
          downloadedBytes,
          totalBytes,
          error: null,
        });
        await queuedProgress;
        appendLog("success", `Signed OperaSYNC v${action.version} installed. Reopening the Command Deck…`);
        await relaunch();
        return;
      } catch (error) {
        const message = String(error?.message || error);
        try {
          await invoke("write_remote_update_progress", {
            status: "failed",
            phase: "Update needs attention",
            detail: message.slice(0, 680),
            percent: null,
            downloadedBytes,
            totalBytes,
            error: message.slice(0, 1800),
          });
        } catch { /* the independent updater may not have started */ }
        try { localStorage.removeItem(STORAGE_KEYS.remotePendingUpdate); } catch { /* best effort */ }
        persistUpdateReport({
          status: "failed",
          fromVersion: APP_VERSION,
          toVersion: action.version,
          fileName: `OperaSYNC v${action.version} · signed release`,
          files: [],
          notes: action.notes || "",
          error: message,
          backupDirectory: "The signed updater manages application bundle replacement.",
          source: "official-signed-release",
          installerMessage: "The official updater did not complete. The separate loader window displays the failure and remains available for review.",
        });
        showView("updates");
        appendLog("error", `Signed update failed: ${message}`);
        return;
      }
    }

    if (action.type === "update") {
      closePending();
      approveButton.disabled = true;
      approveButton.textContent = "PREPARING UPDATER WINDOW…";
      appendLog("system", "Preparing the independent OperaSYNC updater…", "The Command Deck will close only after the separate updater window is visible.");
      const launcherMessage = await invoke("launch_external_updater", { fileName: action.fileName });
      appendLog("success", launcherMessage);
      await delay(250);
      await getCurrentWindow().close();
      return;
    }

    let message;
    if (action.type === "app") message = await invoke("open_app", { appName: action.value });
    else message = await invoke("open_path", { path: action.value });
    appendLog("success", message);
    closePending();
    if (typeof action.after === "function") await action.after();
    else if (commandQueue.length) await runNextQueuedCommand();
  } catch (error) {
    const errorMessage = String(error);
    if (action.type === "update") {
      closePending();
      persistUpdateReport({
        status: "failed",
        fromVersion: action.fromVersion || APP_VERSION,
        toVersion: action.version || "Unknown",
        fileName: action.fileName,
        files: action.files || [],
        notes: action.notes || "",
        error: errorMessage,
        backupDirectory: `~/Downloads/OperaSYNC/.operasync-backups`,
      });
      showView("updates");
      appendLog("error", `Update failed: ${errorMessage}`);
    } else {
      appendLog("error", errorMessage);
      closePending();
    }
    commandQueue = [];
  } finally {
    approveButton.disabled = false;
    approveButton.innerHTML = 'CONFIRM ACTION <span>↗</span>';
  }
}

async function runNextQueuedCommand() {
  if (!commandQueue.length) {
    appendLog("success", "Sequence complete.", "All requested steps have been processed.");
    return;
  }
  const next = commandQueue.shift();
  appendLog("system", `SEQUENCE STEP ${next.index}/${next.total}`, next.command);
  const result = await evaluateCommand(next.command);
  if (result.action) {
    result.action.after = runNextQueuedCommand;
    setPending(result.action);
    return;
  }
  if (result.queue) {
    appendLog("system", result.text);
    const merged = [...result.queue, ...commandQueue.map((item) => item.command)];
    commandQueue = merged.map((command, index) => ({ command, index: index + 1, total: merged.length }));
    await runNextQueuedCommand();
    return;
  }
  appendLog(result.error ? "error" : "system", result.text);
  if (result.error) {
    commandQueue = [];
    appendLog("error", "Sequence stopped because a step could not be completed.");
    return;
  }
  await runNextQueuedCommand();
}

function queueCommands(commands) {
  commandQueue = commands.map((command, index) => ({ command, index: index + 1, total: commands.length }));
  if (!commandQueue.length) {
    appendLog("error", "This sequence has no steps yet.");
    return;
  }
  runNextQueuedCommand();
}

async function evaluateCommand(commandLine) {
  const tokens = tokenize(commandLine);
  if (!tokens.length) return { text: "No command entered.", error: true };
  const [rootCommand, subCommand, ...args] = tokens;
  const command = rootCommand.toLowerCase();

  if (!command.startsWith("/")) return { text: "Commands begin with /. Type /help to see the command directory.", error: true };

  if (command === "/help") {
    return { text: `COMMAND DIRECTORY · v${APP_VERSION}\nSYSTEM: /system status · /time · /clear\nFILES: /open app \"App Name\" · /open folder \"~/Path\"\nPROJECTS: /workspace create · /workspace add-app · /workspace set-folder · /workspace load · /workspace list · /workspace delete\nAUTOMATION: /macro create · /macro add · /macro run · /macro show · /macro list · /timer 25m · /favorite add · /favorite remove · /favorite list · /favorite clear\nDEBUGGING: /record start · /record status · /record stop · /history · /history clear · /update · /update check\nDIRECTORY: Select Command Directory in the sidebar to browse categories.\nAutocomplete: use ↑/↓ to navigate, Tab to fill, Enter to run, and ☆ to pin a suggestion.` };
  }

  if (command === "/history") {
    const action = subCommand?.toLowerCase();
    if (action === "clear") {
      commandHistory = [];
      historyIndex = 0;
      localStorage.setItem(STORAGE_KEYS.commandHistory, JSON.stringify(commandHistory));
      return { text: "Command history cleared from this OperaSYNC profile." };
    }
    if (action && action !== "list") return { text: "Usage: /history or /history clear", error: true };
    const recent = commandHistory.slice(-20);
    if (!recent.length) return { text: "No saved commands yet. Enter a command and it will appear here." };
    const firstNumber = commandHistory.length - recent.length + 1;
    return { text: "RECENT COMMAND HISTORY\n" + recent.map((item, index) => `${firstNumber + index}. ${item}`).join("\n") };
  }

  if (command === "/favorite") {
    const action = (subCommand || "list").toLowerCase();
    if (action === "list") return { text: commandFavorites.length ? "PINNED COMMANDS\n" + commandFavorites.map((item, index) => `${index + 1}. ${item}`).join("\n") : "No favorites yet. Pin one with /favorite add /system status." };
    if (action === "clear") {
      commandFavorites = [];
      localStorage.setItem(STORAGE_KEYS.favorites, JSON.stringify(commandFavorites));
      renderFavorites();
      renderDirectory();
      return { text: "All pinned commands removed." };
    }
    const match = commandLine.trim().match(/^\/favorite\s+(add|remove)\s+(.+)$/i);
    if (!match) return { text: "Usage: /favorite list, /favorite add /command, /favorite remove /command, or /favorite clear.", error: true };
    const operation = match[1].toLowerCase();
    const favoriteCommand = match[2].trim();
    if (!isFavoriteCommandAllowed(favoriteCommand)) return { text: "That command cannot be pinned. Favorites support approved OperaSYNC commands only; arbitrary shell commands are never accepted.", error: true };
    if (operation === "add") {
      if (commandFavorites.includes(favoriteCommand)) return { text: "That command is already pinned." };
      if (commandFavorites.length >= 30) return { text: "Favorite limit reached (30). Remove a pin before adding another.", error: true };
      commandFavorites.push(favoriteCommand);
      localStorage.setItem(STORAGE_KEYS.favorites, JSON.stringify(commandFavorites));
      renderFavorites();
      renderDirectory();
      return { text: `Pinned favorite: ${favoriteCommand}` };
    }
    commandFavorites = commandFavorites.filter((item) => item !== favoriteCommand);
    localStorage.setItem(STORAGE_KEYS.favorites, JSON.stringify(commandFavorites));
    renderFavorites();
    renderDirectory();
    return { text: `Removed favorite: ${favoriteCommand}` };
  }

  if (command === "/record") {
    const action = (subCommand || "start").toLowerCase();
    if (action === "start") {
      if (debugRecording.active) return { text: "Debug recording is already active. Use /record status or /record stop.", error: true };
      debugRecording.active = true;
      debugRecording.startedAt = new Date().toISOString();
      debugRecording.entries = [];
      return { text: "DEBUG RECORDING STARTED. OperaSYNC terminal commands and responses will be captured until /record stop. This does not record other Mac apps or your general Terminal." };
    }
    if (action === "status") {
      return { text: debugRecording.active
        ? `DEBUG RECORDING ACTIVE\nStarted: ${debugRecording.startedAt}\nCaptured events: ${debugRecording.entries.length}\nDestination on stop: Documents/OperaSYNC/Debug/`
        : "No debug recording is active. Start one with /record or /record start." };
    }
    if (action === "stop") {
      if (!debugRecording.active) return { text: "No debug recording is active. Start one with /record start.", error: true };
      const stoppedAt = new Date().toISOString();
      const entries = [...debugRecording.entries, { at: stoppedAt, kind: "system", message: "Recording stopped by operator.", detail: "Debug capture finalized." }];
      const contents = formatDebugLog(entries, debugRecording.startedAt, stoppedAt);
      const fileName = `OperaSYNC-debug-${stoppedAt.replace(/[:.]/g, "-")}.txt`;
      try {
        let savedLocation;
        if (isNative) {
          savedLocation = await invoke("save_debug_log", { contents, fileName });
        } else {
          downloadDebugLog(contents, fileName);
          savedLocation = `Downloaded ${fileName}`;
        }
        debugRecording.active = false;
        debugRecording.startedAt = null;
        debugRecording.entries = [];
        return { text: `DEBUG RECORDING SAVED\n${savedLocation}\n\nThe file contains only OperaSYNC terminal activity. Review it for app names or personal file paths before sharing it.` };
      } catch (error) {
        return { text: `Could not save the debug recording: ${String(error)}\nRecording is still active; try /record stop again.`, error: true };
      }
    }
    return { text: "Usage: /record start, /record status, or /record stop.", error: true };
  }

  if (command === "/update") {
    const action = (subCommand || "install").toLowerCase();
    if (action === "help") {
      return { text: "OPERASYNC UPDATER\n/update — check the official signed release feed in packaged builds, or local ZIP packages in development\n/update check — check without installing\n/update history — open update report/history\n/update install — check and request installation\n\nPackaged installs use HTTPS and mandatory Tauri signature verification. Your app includes only the publisher public key; the release private key remains with the publisher. The independent OS loader window stays open while download, verification, installation, and relaunch happen. Development builds continue to use the local ZIP updater." };
    }
    if (action === "history") { showView("updates"); return { text: "Opened the update report and local maintenance history." }; }
    if (!["install", "check"].includes(action)) return { text: "Usage: /update, /update check, /update history, or /update help", error: true };
    if (!isNative) return { text: "Package updates are available from the native OperaSYNC desktop app, not preview mode.", error: true };

    // Packaged friends' builds use the public HTTPS release feed and mandatory
    // Tauri signature verification. Development builds keep using the local ZIP flow.
    if (import.meta.env.PROD) {
      try {
        if (action === "check") appendLog("system", "Checking the official OperaSYNC release channel…");
        const update = await checkForSignedUpdate();
        if (!update) {
          if (action === "install") {
            const message = `NO UPDATE AVAILABLE\nCurrent version: v${APP_VERSION}\nThe official OperaSYNC release channel has no newer signed build.`;
            persistUpdateReport({ status: "no-update", fromVersion: APP_VERSION, toVersion: APP_VERSION, fileName: "Official release channel", files: [], installerMessage: message, source: "official-signed-release" });
            showView("updates");
          }
          return { text: `OPERASYNC IS UP TO DATE\nCurrent version: v${APP_VERSION}\nChecked the official HTTPS release channel and found no newer signed release.` };
        }
        const notes = update.body || "No release notes supplied.";
        const details = `OFFICIAL UPDATE FOUND\nCurrent version: v${APP_VERSION}\nAvailable version: v${update.version}\nPublished: ${update.date || "Date not supplied"}\nSource: Official OperaSYNC release feed\n\n${notes}`;
        if (action === "check") return { text: `${details}\n\nRun /update to review and install this signed release.` };
        pendingSignedUpdate = update;
        return {
          action: {
            type: "signed-update",
            fromVersion: APP_VERSION,
            version: update.version,
            notes,
            title: `Install official OperaSYNC v${update.version}?`,
            description: "A newer release was found on the public OperaSYNC server. The app will verify the package against the trusted publisher key embedded in this build before installation.",
            target: `OFFICIAL RELEASE · v${update.version}\n\n${notes}\n\nPublisher signature: required\nTransport: HTTPS\nPublisher permissions: not available to client installs`,
          },
        };
      } catch (error) {
        const errorMessage = String(error?.message || error);
        if (action === "install") {
          persistUpdateReport({ status: "check-failed", fromVersion: APP_VERSION, toVersion: "Not determined", fileName: "Official release channel", files: [], error: errorMessage, source: "official-signed-release" });
          showView("updates");
        }
        return { text: `OFFICIAL UPDATE CHECK FAILED\n${errorMessage}\n\nNo package was installed. Check your internet connection and the publisher configuration.`, error: true };
      }
    }

    try {
      const update = await invoke("find_local_update");
      if (!update) {
        const noUpdateText = `NO UPDATE FOUND\nCurrent version: v${APP_VERSION}\nChecked: ~/Downloads/OperaSYNC-v*.zip\nPlace a newer OperaSYNC update package ZIP in Downloads, then run /update again.`;
        if (action === "install") {
          persistUpdateReport({ status: "no-update", fromVersion: APP_VERSION, toVersion: "No newer version found", fileName: "", files: [], installerMessage: noUpdateText });
          showView("updates");
        }
        return { text: noUpdateText };
      }
      const details = `NEW VERSION FOUND\nCurrent version: v${APP_VERSION}\nAvailable version: v${update.version}\nPackage: ${update.fileName}\nFiles: ${update.files.join(", ")}\nNotes: ${update.notes || "No release notes supplied."}`;
      if (action === "check") return { text: `${details}\n\nRun /update to review and install this package.` };
      return {
        action: {
          type: "update",
          fromVersion: APP_VERSION,
          version: update.version,
          fileName: update.fileName,
          files: update.files,
          notes: update.notes || "",
          title: `Install OperaSYNC v${update.version}?`,
          description: "A newer local update package was found in Downloads. OperaSYNC will back up the files it replaces and only install allowlisted project paths. This development updater does not verify a publisher signature, so install only a package you directly trust.",
          target: `${update.fileName}\n\n${update.notes || "No release notes supplied."}\n\nFiles: ${update.files.join(", ")}`,
        },
      };
    } catch (error) {
      const errorMessage = String(error);
      if (action === "install") {
        persistUpdateReport({ status: "check-failed", fromVersion: APP_VERSION, toVersion: "Not determined", fileName: "", files: [], error: errorMessage });
        showView("updates");
      }
      return { text: `UPDATE CHECK FAILED\n${errorMessage}`, error: true };
    }
  }

  if (command === "/clear") {
    output.replaceChildren();
    return { text: "Terminal cleared. Welcome back to the command deck." };
  }

  if (command === "/about") return { text: `OPERA//SYNC v${APP_VERSION} — a local-first command deck. This release supports approved app/folder launches, system snapshots, saved workspaces, macros, a focus timer, and signed release updates.` };

  if (command === "/time") return { text: new Date().toLocaleString(undefined, { dateStyle: "full", timeStyle: "medium" }) };

  if (command === "/system" && subCommand?.toLowerCase() === "status") {
    if (!isNative) return { text: "System snapshots are available in the native desktop build. Preview mode keeps computer access disabled." };
    try {
      const snapshot = await invoke("system_status");
      renderSystemSnapshot(snapshot);
      showView("system");
      return { text: `SYSTEM SNAPSHOT READY\nOS: ${snapshot.operatingSystem} ${snapshot.macosVersion}\nArchitecture: ${snapshot.architecture}\nCPU threads: ${snapshot.cpuThreads}\nInstalled memory: ${snapshot.memoryGb}\nStartup volume: ${snapshot.diskSummary}` };
    } catch (error) {
      return { text: String(error), error: true };
    }
  }

  if (command === "/open" && subCommand?.toLowerCase() === "app") {
    const appName = args.join(" ").trim();
    if (!appName) return { text: 'Usage: /open app "App Name"', error: true };
    return { action: { type: "app", value: appName, title: "Launch an application?", description: "OperaSYNC will ask macOS to open the application you named.", target: appName } };
  }

  if (command === "/open" && ["folder", "path"].includes(subCommand?.toLowerCase())) {
    const path = args.join(" ").trim();
    if (!path) return { text: 'Usage: /open folder "~/Path/To/Folder"', error: true };
    return { action: { type: "path", value: path, title: "Open this location?", description: "OperaSYNC will ask macOS to open this existing location. v0.1 only allows paths inside your home folder.", target: path } };
  }

  if (command === "/project" && subCommand?.toLowerCase() === "launch") {
    const name = args.join(" ").trim();
    const workspace = findWorkspace(name);
    if (!workspace) return { text: `No workspace named “${name}” exists yet. Create it with /workspace create ${quoteToken(name)}.`, error: true };
    return loadWorkspace(workspace);
  }

  if (command === "/workspace") {
    const action = subCommand?.toLowerCase();
    const name = args[0];
    if (action === "list") {
      if (!workspaces.length) return { text: "No saved workspaces. Create one with /workspace create Name." };
      return { text: "SAVED WORKSPACES\n" + workspaces.map((item, index) => `${index + 1}. ${item.name} · ${item.apps.length} apps · ${item.folder || "no folder"}`).join("\n") };
    }
    if (action === "create") {
      const workspaceName = args.join(" ").trim();
      if (!workspaceName) return { text: "Usage: /workspace create Name", error: true };
      if (findWorkspace(workspaceName)) return { text: `A workspace named “${workspaceName}” already exists.`, error: true };
      workspaces.push({ name: workspaceName, apps: [], folder: "" });
      persist();
      showView("workspaces");
      return { text: `Workspace “${workspaceName}” created. Add an app with /workspace add-app ${quoteToken(workspaceName)} \"App Name\" or set a folder.` };
    }
    if (action === "add-app") {
      const workspaceName = name;
      const appName = args.slice(1).join(" ").trim();
      const workspace = workspaceName && findWorkspace(workspaceName);
      if (!workspace || !appName) return { text: 'Usage: /workspace add-app Name "App Name"', error: true };
      if (!workspace.apps.some((app) => app.toLowerCase() === appName.toLowerCase())) workspace.apps.push(appName);
      persist();
      return { text: `Added “${appName}” to workspace “${workspace.name}”.` };
    }
    if (action === "set-folder") {
      const workspaceName = name;
      const path = args.slice(1).join(" ").trim();
      const workspace = workspaceName && findWorkspace(workspaceName);
      if (!workspace || !path) return { text: 'Usage: /workspace set-folder Name "~/Path"', error: true };
      workspace.folder = path;
      persist();
      return { text: `Folder saved for “${workspace.name}”: ${path}. The path is checked when you load the workspace.` };
    }
    if (action === "load") {
      const workspaceName = args.join(" ").trim();
      const workspace = findWorkspace(workspaceName);
      if (!workspace) return { text: `Workspace “${workspaceName}” was not found.`, error: true };
      return loadWorkspace(workspace);
    }
    if (action === "delete") {
      const workspaceName = args.join(" ").trim();
      const index = workspaces.findIndex((item) => item.name.toLowerCase() === workspaceName.toLowerCase());
      if (index < 0) return { text: `Workspace “${workspaceName}” was not found.`, error: true };
      workspaces.splice(index, 1);
      persist();
      return { text: `Workspace “${workspaceName}” removed from OperaSYNC. No files or folders were deleted.` };
    }
    return { text: "Workspace commands: create, add-app, set-folder, load, list, delete.", error: true };
  }

  if (command === "/macro") {
    const action = subCommand?.toLowerCase();
    const name = args[0];
    if (action === "list") {
      if (!macros.length) return { text: "No macros saved. Create one with /macro create Name." };
      return { text: "MACRO LIBRARY\n" + macros.map((item, index) => `${index + 1}. ${item.name} · ${item.commands.length} steps`).join("\n") };
    }
    if (action === "create") {
      const macroName = args.join(" ").trim();
      if (!macroName) return { text: "Usage: /macro create Name", error: true };
      if (findMacro(macroName)) return { text: `A macro named “${macroName}” already exists.`, error: true };
      macros.push({ name: macroName, commands: [] });
      persist();
      showView("macros");
      return { text: `Macro “${macroName}” created. Add a step with /macro add ${quoteToken(macroName)} /time.` };
    }
    if (action === "add") {
      const macroName = name;
      const macro = macroName && findMacro(macroName);
      const commandToAdd = args.slice(1).map(quoteToken).join(" ").trim();
      if (!macro || !commandToAdd) return { text: "Usage: /macro add Name /command", error: true };
      const allowed = ["/open app ", "/open folder ", "/open path ", "/system status", "/time", "/workspace list", "/workspace load "];
      if (!allowed.some((prefix) => commandToAdd.toLowerCase().startsWith(prefix))) {
        return { text: "That step is not available in v0.1 macros. Allowed steps include app/folder opens, system status, time, and workspace operations.", error: true };
      }
      macro.commands.push(commandToAdd);
      persist();
      return { text: `Added step ${macro.commands.length} to “${macro.name}”: ${commandToAdd}` };
    }
    if (action === "show") {
      const macroName = args.join(" ").trim();
      const macro = findMacro(macroName);
      if (!macro) return { text: `Macro “${macroName}” was not found.`, error: true };
      return { text: `MACRO: ${macro.name}\n` + (macro.commands.length ? macro.commands.map((item, index) => `${index + 1}. ${item}`).join("\n") : "No steps added yet.") };
    }
    if (action === "run") {
      const macroName = args.join(" ").trim();
      const macro = findMacro(macroName);
      if (!macro) return { text: `Macro “${macroName}” was not found.`, error: true };
      if (!macro.commands.length) return { text: `Macro “${macroName}” has no steps yet.`, error: true };
      return { queue: macro.commands.slice(), text: `Preparing macro “${macro.name}” with ${macro.commands.length} steps. Any app or folder launches will ask for confirmation.` };
    }
    if (action === "delete") {
      const macroName = args.join(" ").trim();
      const index = macros.findIndex((item) => item.name.toLowerCase() === macroName.toLowerCase());
      if (index < 0) return { text: `Macro “${macroName}” was not found.`, error: true };
      macros.splice(index, 1);
      persist();
      return { text: `Macro “${macroName}” removed. No computer files were affected.` };
    }
    return { text: "Macro commands: create, add, run, show, list, delete.", error: true };
  }

  if (command === "/timer") {
    const duration = parseDuration(subCommand || "");
    if (!duration) return { text: "Usage: /timer 25m (also supports 45s, 1h, 1h20m).", error: true };
    startTimer(duration);
    return { text: `Focus timer started for ${formatDuration(duration)}.` };
  }

  return { text: `Unknown command: ${rootCommand}. Type /help to see what OperaSYNC understands.`, error: true };
}

function loadWorkspace(workspace) {
  const commands = workspace.apps.map((app) => `/open app ${quoteToken(app)}`);
  if (workspace.folder) commands.push(`/open folder ${quoteToken(workspace.folder)}`);
  if (!commands.length) return { text: `Workspace “${workspace.name}” is empty. Add an app or folder before loading it.`, error: true };
  return { queue: commands, text: `Preparing workspace “${workspace.name}” with ${commands.length} item${commands.length === 1 ? "" : "s"}. Each launch will ask for confirmation.` };
}

async function executeCommand(commandLine) {
  const cleaned = commandLine.trim();
  if (!cleaned) return;
  appendLog("user", cleaned);
  input.value = "";
  hideSuggestions();
  commandHistory.push(cleaned);
  if (commandHistory.length > 100) commandHistory = commandHistory.slice(-100);
  historyIndex = commandHistory.length;
  localStorage.setItem(STORAGE_KEYS.commandHistory, JSON.stringify(commandHistory));
  const result = await evaluateCommand(cleaned);
  if (result.action) {
    setPending(result.action);
    return;
  }
  if (result.queue) {
    appendLog("success", result.text);
    queueCommands(result.queue);
    return;
  }
  if (result.text) appendLog(result.error ? "error" : "system", result.text);
}

function formatDebugLog(entries, startedAt, stoppedAt) {
  const lines = [
    "OPERA//SYNC DEBUG RECORD",
    "Application: OperaSYNC",
    `Version: ${APP_VERSION}`,
    `Recording started: ${startedAt}`,
    `Recording stopped: ${stoppedAt}`,
    `Captured events: ${entries.length}`,
    "",
    "PRIVACY NOTE: This file contains only OperaSYNC terminal events captured while /record was active. It may include command arguments, application names, workspace names, and local file paths. Review before sharing.",
    "",
    "==================== TERMINAL EVENTS ====================",
    "",
  ];
  for (const item of entries) {
    lines.push(`[${item.at}] [${String(item.kind).toUpperCase()}] ${item.message}`);
    if (item.detail) lines.push(`  ${item.detail.replace(/\n/g, "\n  ")}`);
    lines.push("");
  }
  return lines.join("\n");
}

function downloadDebugLog(contents, fileName) {
  const blob = new Blob([contents], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

function renderSystemSnapshot(snapshot) {
  const container = document.querySelector("#system-cards");
  container.replaceChildren();
  const metrics = [
    ["OPERATING SYSTEM", `${snapshot.operatingSystem} ${snapshot.macosVersion}`, "◈"],
    ["PROCESSOR ARCH", snapshot.architecture, "⌘"],
    ["CPU THREADS", snapshot.cpuThreads, "⌁"],
    ["INSTALLED MEMORY", snapshot.memoryGb, "▤"],
    ["STARTUP VOLUME", snapshot.diskSummary, "▦"],
  ];
  for (const [label, value, icon] of metrics) {
    const card = document.createElement("article");
    card.className = "system-metric";
    const glyph = document.createElement("span");
    glyph.className = "metric-icon";
    glyph.textContent = icon;
    const title = document.createElement("small");
    title.textContent = label;
    const content = document.createElement("strong");
    content.textContent = value;
    card.append(glyph, title, content);
    container.append(card);
  }
}

function parseDuration(value) {
  const match = value.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i);
  if (!match || !match[0]) return 0;
  const seconds = Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
  return seconds > 0 && seconds <= 86_400 ? seconds : 0;
}

function formatDuration(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours ? `${hours}h` : "", minutes ? `${minutes}m` : "", seconds ? `${seconds}s` : ""].filter(Boolean).join(" ") || "0s";
}

function startTimer(seconds) {
  if (timerInterval) clearInterval(timerInterval);
  timerRemaining = seconds;
  updateTimerDisplay();
  timerInterval = setInterval(() => {
    timerRemaining -= 1;
    updateTimerDisplay();
    if (timerRemaining <= 0) {
      clearInterval(timerInterval);
      timerInterval = null;
      appendLog("success", "FOCUS TIMER COMPLETE", "Your timer has reached zero.");
      document.querySelector("#timer-widget").classList.add("timer-done");
    }
  }, 1000);
}

function updateTimerDisplay() {
  const hours = Math.floor(timerRemaining / 3600);
  const minutes = Math.floor((timerRemaining % 3600) / 60);
  const seconds = timerRemaining % 60;
  const value = hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}` : `${minutes}:${String(seconds).padStart(2, "0")}`;
  document.querySelector("#timer-value").textContent = value;
  document.querySelector("#timer-widget").classList.toggle("timer-running", timerRemaining > 0);
}

function clearTimer() {
  if (timerInterval) clearInterval(timerInterval);
  timerInterval = null;
  timerRemaining = 0;
  document.querySelector("#timer-value").textContent = "READY";
  document.querySelector("#timer-widget").classList.remove("timer-running", "timer-done");
}

async function recoverExternalUpdateReport() {
  if (!isNative) return;
  try {
    const contents = await invoke("consume_update_result");
    if (!contents) return;
    const report = typeof contents === "string" ? JSON.parse(contents) : contents;
    persistUpdateReport(report);
    showView("updates");
    if (report.status === "success") {
      appendLog("success", `OperaSYNC v${report.toVersion} was installed and relaunched successfully.`);
    } else {
      appendLog("error", `OperaSYNC update to v${report.toVersion || "unknown"} needs attention.`);
    }
  } catch (error) {
    console.warn("Could not recover the external updater result:", error);
  }
}

// Navigation and quick command bindings.
document.querySelectorAll("[data-view]").forEach((button) => button.addEventListener("click", () => showView(button.dataset.view)));
document.querySelectorAll("[data-command]").forEach((button) => button.addEventListener("click", () => runInputCommand(button.dataset.command)));
document.querySelectorAll("[data-fill]").forEach((button) => button.addEventListener("click", () => fillInput(button.dataset.fill)));
document.querySelector("#run-command").addEventListener("click", () => executeCommand(input.value));
input.addEventListener("input", updateSuggestions);
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    executeCommand(input.value);
    return;
  }
  if (event.key === "Tab" && suggestions.length) {
    event.preventDefault();
    acceptSuggestion();
    return;
  }
  if (event.key === "Escape" && suggestions.length) {
    event.preventDefault();
    hideSuggestions();
    return;
  }
  if (event.key === "ArrowUp" && suggestions.length) {
    event.preventDefault();
    selectSuggestion(selectedSuggestionIndex - 1);
    return;
  }
  if (event.key === "ArrowDown" && suggestions.length) {
    event.preventDefault();
    selectSuggestion(selectedSuggestionIndex + 1);
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    historyIndex = Math.max(0, historyIndex - 1);
    input.value = commandHistory[historyIndex] || "";
    updateSuggestions();
  }
  if (event.key === "ArrowDown") {
    event.preventDefault();
    historyIndex = Math.min(commandHistory.length, historyIndex + 1);
    input.value = commandHistory[historyIndex] || "";
    updateSuggestions();
  }
});
document.querySelector("#help-button").addEventListener("click", () => runInputCommand("/help"));
document.querySelector("#approve-action").addEventListener("click", approvePending);
document.querySelector("#cancel-action").addEventListener("click", () => {
  closePending();
  commandQueue = [];
  appendLog("system", "Action cancelled. No change was made.");
});
document.querySelector("#refresh-system").addEventListener("click", () => runInputCommand("/system status"));
document.querySelector("#timer-clear").addEventListener("click", clearTimer);
document.querySelector("#macro-builder-type").addEventListener("change", renderMacroBuilderFields);
document.querySelector("#macro-builder-name").addEventListener("input", renderMacroBuilderPreview);
document.querySelector("#macro-builder-add").addEventListener("click", addMacroStepFromBuilder);
document.querySelector("#new-macro-button").addEventListener("click", () => {
  showView("macros");
  document.querySelector("#macro-builder-name").focus();
});

document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "1") {
    event.preventDefault();
    showView("command");
    input.focus();
  }
  if (event.key === "Escape" && pendingAction) {
    closePending();
    commandQueue = [];
    appendLog("system", "Action cancelled. No change was made.");
  }
});

updateCounts();
renderWorkspaceCards();
renderMacroCards();
renderFavorites();
renderDirectory();
renderMacroNameOptions();
renderMacroBuilderFields();
renderMacroBuilderPreview();
detectBuildTransition();
renderUpdateReport(lastUpdateReport);
input.focus();
recoverExternalUpdateReport().then(() => recoverPendingUpdate()).catch((error) => console.warn("Could not recover update state:", error));
