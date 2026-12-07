import { initAboutModal } from "./components/about-modal.js";
import { initActionManager } from "./components/actions-manager.js";
import { initAutomationManager } from "./components/automation-manager.js";
import { initHeaderMenu } from "./components/header-menu.js";
import { createSessionManager } from "./components/session-manager.js";
import { createTransferManager } from "./components/transfer-manager.js";
import { buildSshCommand, renderServerList as renderServerCards } from "./components/server-list.js";

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const tauriWindow = window.__TAURI__.window || null;
const SearchAddonCtor =
  typeof window.SearchAddon?.SearchAddon === "function"
    ? window.SearchAddon.SearchAddon
    : null;

const DEFAULT_TERMINAL_SETTINGS = {
  fontSize: 14,
  scrollback: 5000,
};

let servers = [];
let connectionLog = [];
let pendingHostKey = null;
let queuedHostKeys = [];
let pendingDeleteTarget = null;
let pendingDisconnectResolve = null;
let pendingCloseAppResolve = null;
let terminalTransparent = true;
let serverFilterTerm = "";
let snippetFilterTerm = "";
let terminalSettings = loadTerminalSettings();
let closeRequestInProgress = false;
let actionManager = null;
let sessionManager = null;
let transferManager = null;

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function loadTerminalSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem("terminal-settings") || "{}");
    return {
      fontSize: Number(saved.fontSize) || DEFAULT_TERMINAL_SETTINGS.fontSize,
      scrollback: Number(saved.scrollback) || DEFAULT_TERMINAL_SETTINGS.scrollback,
    };
  } catch {
    return { ...DEFAULT_TERMINAL_SETTINGS };
  }
}

function persistTerminalSettings() {
  localStorage.setItem("terminal-settings", JSON.stringify(terminalSettings));
}

function getActiveSession() {
  return sessionManager?.getActiveSession() || null;
}

function hasActiveConnections() {
  return sessionManager?.hasActiveConnections() || false;
}

function formatLastConnected(timestamp) {
  if (!timestamp) return "Never connected";
  const date = new Date(timestamp * 1000);
  return `Last: ${date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })}`;
}

function showToast(message, type = "info") {
  const stack = document.getElementById("toast-stack");
  if (!stack) return;

  const toast = document.createElement("div");
  const tone = {
    info: "bg-gray-900/90 text-white",
    success: "bg-green-600/95 text-white",
    warning: "bg-amber-500/95 text-white",
    error: "bg-red-600/95 text-white",
  }[type] || "bg-gray-900/90 text-white";

  toast.className = `pointer-events-auto rounded-lg px-4 py-3 shadow-lg text-sm ${tone}`;
  toast.textContent = message;
  stack.appendChild(toast);

  setTimeout(() => {
    toast.remove();
  }, 3200);
}

// Drag-and-drop upload. Tauri reports real filesystem paths on desktop; the
// webview handles the event because a browser-level `drop` listener never sees
// paths from the OS.
async function initFileDropTarget() {
  const webview = window.__TAURI__?.webview;
  const container = document.getElementById("terminal-container");
  if (!webview || typeof webview.getCurrentWebview !== "function" || !container) {
    return;
  }

  const setActive = (active) => container.classList.toggle("drop-target-active", active);

  try {
    await webview.getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === "enter" || payload.type === "over") {
        setActive(true);
        return;
      }
      if (payload.type === "leave") {
        setActive(false);
        return;
      }
      if (payload.type === "drop") {
        setActive(false);
        if (Array.isArray(payload.paths) && payload.paths.length > 0) {
          transferManager?.uploadPaths(payload.paths);
        }
      }
    });
  } catch (error) {
    console.error("Drag-and-drop upload unavailable:", error);
  }
}

function showAlert(title, message, type = "error") {
  const alertModal = document.getElementById("alert-modal");
  const alertTitle = document.getElementById("alert-title");
  const alertMessage = document.getElementById("alert-message");
  const alertIcon = document.getElementById("alert-icon");
  const alertIconSvg = document.getElementById("alert-icon-svg");

  alertTitle.textContent = title;
  alertMessage.textContent = message;

  alertIcon.className = `flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center ${type}`;
  alertIconSvg.innerHTML = getIconForType(type);

  alertModal.classList.remove("hidden");
  requestAnimationFrame(() => document.getElementById("alert-ok-btn")?.focus());

  document.getElementById("alert-ok-btn").onclick = () => {
    alertModal.classList.add("hidden");
  };

  alertModal.onclick = (event) => {
    if (event.target === alertModal) {
      alertModal.classList.add("hidden");
    }
  };
}

function getIconForType(type) {
  switch (type) {
    case "error":
      return '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />';
    case "warning":
      return '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />';
    case "success":
      return '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />';
    default:
      return '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />';
  }
}

async function confirmDeleteTarget() {
  if (!pendingDeleteTarget) return;
  const { kind, id, onConfirm } = pendingDeleteTarget;
  closeDeleteModal();
  try {
    if (typeof onConfirm === "function") {
      await onConfirm(id);
    } else if (kind === "server") {
      await invoke("delete_server", { id });
      loadServers();
    } else if (kind === "snippet") {
      await invoke("delete_snippet", { id });
      loadSnippets();
    }
  } catch (error) {
    console.error(`Failed to delete ${kind}:`, error);
    showAlert("Delete Failed", `Failed to delete ${kind}: ${error}`);
  }
}

function isDarkTheme() {
  return document.documentElement.classList.contains("dark");
}

// The terminal keeps its own dark surface in every theme so remote output
// stays readable; "glass" only drops that surface in dark mode.
function applyTerminalSurface(isDark = isDarkTheme()) {
  document.body.classList.toggle("terminal-transparent", terminalTransparent && isDark);
}

function initTheme() {
  const savedTheme = localStorage.getItem("theme");
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const isDark = savedTheme ? savedTheme === "dark" : prefersDark;
  document.documentElement.classList.toggle("dark", isDark);
  // Glass terminal is the default when in dark mode
  applyTerminalSurface(isDark);
  syncThemeToggle(isDark);
  syncTerminalBackgroundToggle(isDark);
}

function syncThemeToggle(isDark = document.documentElement.classList.contains("dark")) {
  const toggle = document.getElementById("theme-toggle");
  if (!toggle) return;
  toggle.setAttribute("aria-label", isDark ? "Switch to light theme" : "Switch to dark theme");
  toggle.setAttribute("title", isDark ? "Switch to light theme" : "Switch to dark theme");
}

function syncTerminalBackgroundToggle(isDark = isDarkTheme()) {
  const isGlass = terminalTransparent && isDark;
  const label = document.getElementById("header-terminal-bg-label");
  if (label) {
    label.textContent = isGlass ? "Glass" : "Solid";
  }
  const toggle = document.getElementById("terminal-bg-toggle");
  if (toggle) {
    toggle.setAttribute("aria-checked", String(isGlass));
    toggle.setAttribute("aria-disabled", String(!isDark));
    toggle.title = isDark
      ? "Toggle terminal background"
      : "Glass background is available in dark mode";
  }
  const subtitle = document.getElementById("header-terminal-bg-subtitle");
  if (subtitle) {
    subtitle.textContent = isDark
      ? "Switch between solid and glass"
      : "Glass is available in dark mode";
  }
}

function renderHostKeyPrompt(prompt) {
  pendingHostKey = prompt;
  document.getElementById("host-key-host").textContent = `${prompt.host}:${prompt.port}`;
  document.getElementById("host-key-type").textContent = prompt.key_type;
  document.getElementById("host-key-fingerprint").textContent = prompt.fingerprint;
  document.getElementById("host-key-modal").classList.remove("hidden");
  requestAnimationFrame(() => document.getElementById("host-key-reject")?.focus());
}

function openHostKeyModal(prompt) {
  if (pendingHostKey) {
    queuedHostKeys.push(prompt);
    return;
  }
  renderHostKeyPrompt(prompt);
}

function openDeleteModal({ kind, id, label, onConfirm = null }) {
  const modal = document.getElementById("delete-confirm-modal");
  const title = document.getElementById("delete-confirm-title");
  const message = document.getElementById("delete-confirm-message");
  if (title) {
    title.textContent = kind === "snippet"
      ? "Delete snippet?"
      : kind === "action"
        ? "Delete action?"
        : "Delete host?";
  }
  if (message) {
    message.textContent = `Delete ${label}? This action cannot be undone.`;
  }
  pendingDeleteTarget = { kind, id, onConfirm };
  modal?.classList.remove("hidden");
  requestAnimationFrame(() => document.getElementById("delete-cancel-btn")?.focus());
}

function closeHostKeyModal() {
  document.getElementById("host-key-modal").classList.add("hidden");
}

function drainHostKeyQueue() {
  if (pendingHostKey || queuedHostKeys.length === 0) return;
  const nextPrompt = queuedHostKeys.shift();
  renderHostKeyPrompt(nextPrompt);
}

function toggleTheme() {
  const isDark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("theme", isDark ? "dark" : "light");
  applyTerminalSurface(isDark);
  syncThemeToggle(isDark);
  syncTerminalBackgroundToggle(isDark);
  sessionManager?.refreshTerminalTheme();
}

function toggleTerminalBackground() {
  const isDark = isDarkTheme();
  if (!isDark) {
    showToast("Glass background is available in dark mode", "info");
    return;
  }
  terminalTransparent = !terminalTransparent;
  applyTerminalSurface(isDark);
  syncTerminalBackgroundToggle(isDark);
  sessionManager?.refreshTerminalTheme();
}

// The xterm default ANSI palette is tuned for a dark background: yellow, cyan,
// and "white" text all wash out on a light one. These values keep every ANSI
// color readable on the white light-mode terminal.
const LIGHT_TERMINAL_COLORS = {
  black: "#3d4152",
  red: "#c02b3c",
  green: "#2f7d32",
  yellow: "#9a6b00",
  blue: "#1e66f5",
  magenta: "#a33b91",
  cyan: "#0b6f77",
  white: "#54576b",
  brightBlack: "#7c7f93",
  brightRed: "#d63b49",
  brightGreen: "#3a9b3f",
  brightYellow: "#b07d05",
  brightBlue: "#3a78e8",
  brightMagenta: "#c052a8",
  brightCyan: "#0f8b94",
  brightWhite: "#1c1f26",
};

function getTerminalTheme() {
  const isDark = isDarkTheme();
  if (isDark) {
    return {
      background: terminalTransparent ? "transparent" : "#0f111a",
      foreground: "#cdd6f4",
      cursor: "#f5c2e7",
      selection: "rgba(148, 163, 184, 0.35)",
    };
  }
  return {
    background: "#ffffff",
    foreground: "#1c1f26",
    cursor: "#1e66f5",
    selection: "rgba(114, 135, 253, 0.25)",
    ...LIGHT_TERMINAL_COLORS,
  };
}

function initTerminal() {
  sessionManager?.init();
}

function applyTerminalSettings() {
  persistTerminalSettings();
  sessionManager?.applyTerminalSettings();
}

async function loadServers() {
  try {
    servers = await invoke("get_servers");
    renderServerList();
    renderSnippetList();
    syncSnippetServerSelect();
    actionManager?.renderActions();
    actionManager?.refreshServerOptionsIfOpen();
  } catch (error) {
    console.error("Failed to load servers:", error);
    const listEl = document.getElementById("server-list");
    if (listEl) {
      listEl.innerHTML = `<div class="text-center text-gray-500 dark:text-gray-400 mt-10 text-sm">Failed to load servers.</div>`;
    }
    showAlert("Load Failed", `Failed to load servers: ${error}`);
  }
}

function renderServerList() {
  const listEl = document.getElementById("server-list");
  const filterWrap = document.getElementById("server-filter-wrap");
  if (!listEl || !sessionManager) return;

  renderServerCards({
    listEl,
    filterWrap,
    servers,
    filterTerm: serverFilterTerm,
    getHostSummary: (serverId) => sessionManager.getHostSummary(serverId),
    formatLastConnected,
    onPrimaryAction: (serverId) => connectToServer(serverId),
    onFocusServer: (serverId) => sessionManager.focusMostRecentSessionForServer(serverId),
    onCopySsh: copySshCommand,
    onEdit: openEditModal,
    onDelete: deleteServer,
  });
}

async function connectToServer(id) {
  await sessionManager?.connectToServer(id);
}

async function disconnectFromServer(serverId = null, { requireConfirm = false } = {}) {
  await sessionManager?.disconnectSession(serverId, { requireConfirm });
}

function logConnectionEvent(message, detail = "", type = "info") {
  const timestamp = new Date().toLocaleTimeString();
  const entry = { timestamp, message, detail, type };
  connectionLog.push(entry);
  if (connectionLog.length > 50) {
    connectionLog.shift();
  }
  const listEl = document.getElementById("connection-log-list");
  if (listEl) {
    listEl.innerHTML = connectionLog
      .slice()
      .reverse()
      .map((item) => {
        const color = item.type === "error" ? "text-red-500" : item.type === "warning" ? "text-yellow-500" : "text-green-500";
        const detailText = item.detail ? ` — ${escapeHtml(item.detail)}` : "";
        return `<li class=\"flex justify-between text-xs py-0.5 border-b border-gray-100 dark:border-gray-700\"><span class=\"text-gray-500 dark:text-gray-400\">${escapeHtml(item.timestamp)}</span><span class=\"ml-2 ${color}\">${escapeHtml(item.message)}${detailText}</span></li>`;
      })
      .join("");
  }
}

function openModal() {
  const modal = document.getElementById("server-modal");
  modal.classList.remove("hidden");
  document.getElementById("modal-title").textContent = "Add Server";
  document.getElementById("server-form").reset();
  document.getElementById("server-id").value = "";
  const nicknameInput = document.getElementById("server-nickname");
  if (nicknameInput) {
    nicknameInput.value = "";
  }
  document.getElementById("auth-type").value = "password";
  document.getElementById("password-field").classList.remove("hidden");
  document.getElementById("key-field").classList.add("hidden");
  document.getElementById("server-password").placeholder = "";
  document.getElementById("server-key").placeholder = "";
  const timeoutInput = document.getElementById("server-timeout");
  if (timeoutInput) {
    timeoutInput.value = "30";
  }
  requestAnimationFrame(() => document.getElementById("server-nickname")?.focus());
}

function closeModal() {
  document.getElementById("server-modal").classList.add("hidden");
  const keyFileInput = document.getElementById("server-key-file");
  if (keyFileInput) {
    keyFileInput.value = "";
  }
}

function openEditModal(id) {
  const server = servers.find((s) => s.id === id);
  if (!server) return;

  document.getElementById("server-modal").classList.remove("hidden");
  document.getElementById("modal-title").textContent = "Edit Server";
  document.getElementById("server-id").value = server.id;
  const nicknameInput = document.getElementById("server-nickname");
  if (nicknameInput) {
    nicknameInput.value = server.nickname || "";
  }
  document.getElementById("server-host").value = server.host;
  document.getElementById("server-port").value = server.port;
  document.getElementById("server-user").value = server.user;
  const timeoutInput = document.getElementById("server-timeout");
  if (timeoutInput) {
    timeoutInput.value = String(server.timeout_seconds || 30);
  }

  if (server.auth.type === "Password") {
    document.getElementById("auth-type").value = "password";
    document.getElementById("password-field").classList.remove("hidden");
    document.getElementById("key-field").classList.add("hidden");
    document.getElementById("server-password").value = server.auth.password || "";
    document.getElementById("server-password").placeholder = "";
  } else if (server.auth.type === "SecretRef") {
    const isPassword = !server.auth.kind || server.auth.kind === "Password";
    if (isPassword) {
      document.getElementById("auth-type").value = "password";
      document.getElementById("password-field").classList.remove("hidden");
      document.getElementById("key-field").classList.add("hidden");
      document.getElementById("server-password").value = "";
      document.getElementById("server-password").placeholder = "Stored in keychain. Enter to replace.";
    } else {
      document.getElementById("auth-type").value = "key";
      document.getElementById("password-field").classList.add("hidden");
      document.getElementById("key-field").classList.remove("hidden");
      document.getElementById("server-key").value = "";
      document.getElementById("server-key").placeholder = "Stored in keychain. Paste new key to replace.";
    }
  } else {
    document.getElementById("auth-type").value = "key";
    document.getElementById("password-field").classList.add("hidden");
    document.getElementById("key-field").classList.remove("hidden");
    document.getElementById("server-key").value = server.auth.private_key || "";
    document.getElementById("server-key").placeholder = "";
  }
  requestAnimationFrame(() => document.getElementById("server-nickname")?.focus());
}

async function saveServer(e) {
  e.preventDefault();

  const id = document.getElementById("server-id").value || crypto.randomUUID();
  const nicknameInput = document.getElementById("server-nickname");
  const nickname = nicknameInput ? nicknameInput.value.trim() : "";
  const host = document.getElementById("server-host").value;
  const port = parseInt(document.getElementById("server-port").value);
  const user = document.getElementById("server-user").value;
  const timeoutInput = document.getElementById("server-timeout");
  const timeoutValue = timeoutInput ? timeoutInput.value : "30";
  const timeout_seconds = Math.max(5, parseInt(timeoutValue, 10) || 30);
  const authType = document.getElementById("auth-type").value;
  const existing = servers.find((s) => s.id === id);

  let auth;
  if (authType === "password") {
    const passwordValue = document.getElementById("server-password").value;
    const existingSecretId = existing && existing.auth && existing.auth.type === "SecretRef" && (existing.auth.kind === "Password" || !existing.auth.kind)
      ? existing.auth.secret_id
      : null;

    if (passwordValue) {
      // Tauri maps Rust `secret_id` to the IPC key `secretId`. Sending
      // snake_case here silently fell back to "generate a new id", orphaning the
      // previous keychain entry on every password/key edit.
      const secret_id = await invoke("upsert_secret", {
        secretId: existingSecretId ?? null,
        secret: passwordValue,
        kind: "Password",
      });
      auth = { type: "SecretRef", secret_id, kind: "Password" };
    } else if (existingSecretId) {
      auth = { type: "SecretRef", secret_id: existingSecretId, kind: "Password" };
    } else if (existing && existing.auth && existing.auth.type === "Password" && existing.auth.password) {
      // Legacy plaintext fallback: require user to re-enter
      showAlert("Password Required", "Please enter a password to store in the keychain.", "warning");
      return;
    } else {
      showAlert("Password Required", "Please enter a password.", "warning");
      return;
    }
  } else {
    const keyValue = document.getElementById("server-key").value;
    const existingSecretId = existing && existing.auth && existing.auth.type === "SecretRef" && existing.auth.kind === "PrivateKey"
      ? existing.auth.secret_id
      : null;

    if (keyValue) {
      // Tauri maps Rust `secret_id` to the IPC key `secretId`. Sending
      // snake_case here silently fell back to "generate a new id", orphaning the
      // previous keychain entry on every password/key edit.
      const secret_id = await invoke("upsert_secret", {
        secretId: existingSecretId ?? null,
        secret: keyValue,
        kind: "PrivateKey",
      });
      auth = { type: "SecretRef", secret_id, kind: "PrivateKey" };
    } else if (existingSecretId) {
      auth = { type: "SecretRef", secret_id: existingSecretId, kind: "PrivateKey" };
    } else if (existing && existing.auth && existing.auth.type === "Key" && existing.auth.private_key) {
      showAlert("Private Key Required", "Please paste your private key to store in the keychain.", "warning");
      return;
    } else {
      showAlert("Private Key Required", "Please paste your private key.", "warning");
      return;
    }
  }

  const server = {
    id,
    nickname: nickname.length > 0 ? nickname : null,
    host,
    port,
    user,
    timeout_seconds,
    last_connected_at: existing?.last_connected_at || null,
    auth,
  };

  try {
    if (document.getElementById("server-id").value) {
      await invoke("update_server", { id, server });
    } else {
      await invoke("add_server", { server });
    }
    closeModal();
    loadServers();
  } catch (error) {
    console.error("Failed to save server:", error);
    showAlert("Save Failed", `Failed to save server: ${error}`);
  }
}

async function deleteServer(id) {
  const server = servers.find((item) => item.id === id);
  const label = server
    ? server.nickname && server.nickname.trim().length > 0
      ? server.nickname
      : `${server.user}@${server.host}`
    : "this host";
  openDeleteModal({ kind: "server", id, label });
}

// Kept for the `duplicate_server` command still registered in src-tauri. The
// card button that used to call it now copies the SSH command instead, so this
// is intentionally unreachable from the UI until duplicate gets its own entry
// point.
async function duplicateServer(id) {
  try {
    await invoke("duplicate_server", { id });
    await loadServers();
    showToast("Server duplicated.", "success");
  } catch (error) {
    console.error("Failed to duplicate server:", error);
    showAlert("Duplicate Failed", `Failed to duplicate server: ${error}`);
  }
}

// Copies text with no Tauri plugin: the async Clipboard API first, then the
// legacy execCommand path for webviews that refuse it (WKWebView can). Returns
// true only when the text actually reached the clipboard.
async function writeClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    console.error("Clipboard API rejected the write, trying execCommand:", error);
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.readOnly = true;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);

  try {
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    return document.execCommand("copy");
  } catch (error) {
    console.error("Failed to copy SSH command:", error);
    return false;
  } finally {
    textarea.remove();
  }
}

// Copies a plain `ssh [user@]host [-p port]` line. Credentials are never part
// of the string; `buildSshCommand` only ever reads user/host/port.
async function copySshCommand(serverOrId) {
  const server = typeof serverOrId === "string"
    ? servers.find((item) => item.id === serverOrId)
    : serverOrId;
  if (!server) {
    console.error("Copy requested for an unknown server:", serverOrId);
    showToast("Could not copy: server not found", "error");
    return;
  }

  const command = buildSshCommand(server);
  if (await writeClipboard(command)) {
    showToast(`Copied: ${command}`, "success");
    return;
  }
  showAlert("Copy Failed", `Could not copy "${command}" to the clipboard.`);
}

let snippets = [];

async function loadSnippets() {
  try {
    snippets = await invoke("get_snippets");
    renderSnippetList();
  } catch (error) {
    console.error("Failed to load snippets:", error);
    const listEl = document.getElementById("snippet-list");
    if (listEl) {
      listEl.innerHTML = `<div class="text-center text-gray-500 dark:text-gray-400 mt-10 text-sm">Failed to load snippets.</div>`;
    }
    showAlert("Load Failed", `Failed to load snippets: ${error}`);
  }
}

function renderSnippetList() {
  const listEl = document.getElementById("snippet-list");
  const filterWrap = document.getElementById("snippet-filter-wrap");
  listEl.innerHTML = "";

  if (filterWrap) {
    filterWrap.classList.toggle("hidden", snippets.length < 6);
  }

  if (snippets.length === 0) {
    listEl.innerHTML = `<div class="text-center text-gray-500 dark:text-gray-400 mt-10 text-sm">No snippets added yet.</div>`;
    return;
  }

  const normalizedTerm = snippetFilterTerm.trim().toLowerCase();
  const filteredSnippets = snippets.filter((snippet) => {
    if (!normalizedTerm) return true;
    const haystack = `${snippet.name} ${snippet.command} ${snippet.description || ""} ${getSnippetServerLabel(snippet.server_id)}`.toLowerCase();
    return haystack.includes(normalizedTerm);
  });

  if (filteredSnippets.length === 0) {
    listEl.innerHTML = `<div class="text-center text-gray-500 dark:text-gray-400 mt-10 text-sm">No matches for "${escapeHtml(snippetFilterTerm)}".</div>`;
    return;
  }

  filteredSnippets.forEach((snippet) => {
    const div = document.createElement("div");
    div.className = "snippet-item workspace-card bg-white dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700/80 rounded-lg px-3 py-2.5 shadow-sm group relative";
    div.dataset.id = snippet.id;
    div.setAttribute("role", "listitem");
    
    const firstPart = snippet.command.split('&&')[0].trim();
    const displayCommand = firstPart.length > 28 ? firstPart.substring(0, 28) + '...' : firstPart;
    const hasMore = snippet.command.includes('&&') || snippet.command.length > 28;
    const safeSnippetId = escapeHtml(snippet.id);
    const safeSnippetName = escapeHtml(snippet.name);
    const safeDisplayCommand = escapeHtml(displayCommand);
    const safeSnippetCommand = escapeHtml(snippet.command);
    const safeSnippetServer = escapeHtml(getSnippetServerLabel(snippet.server_id));
    const runLabel = snippet.server_id
      ? `Run ${snippet.name} on ${getSnippetServerLabel(snippet.server_id)}`
      : `Run ${snippet.name} in the active terminal`;
    
    div.innerHTML = `
      <div class="snippet-card-main card-main">
        <div class="snippet-mark" aria-hidden="true"></div>
        <div class="snippet-card-copy">
          <div class="server-card-name truncate" title="${safeSnippetName}">${safeSnippetName}</div>
          <div class="server-card-subtitle truncate" title="${safeSnippetServer}">${safeSnippetServer}</div>
          <div class="snippet-command-preview truncate" title="${safeSnippetCommand}">${safeDisplayCommand}${hasMore ? ' <span class="snippet-command-more">+more</span>' : ''}</div>
        </div>
      </div>
      <div class="card-toolbar snippet-toolbar">
        <div class="server-actions card-actions" role="group" aria-label="Manage ${safeSnippetName}">
          <button class="server-action-btn snippet-edit-btn" data-id="${safeSnippetId}" title="Edit">
          <svg class="server-action-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"></path></svg>
        </button>
          <button class="server-action-btn delete snippet-delete-btn" data-id="${safeSnippetId}" title="Delete">
          <svg class="server-action-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg>
        </button>
        </div>
        <button class="ghost-btn ghost-btn-primary card-primary-action snippet-run-btn" data-id="${safeSnippetId}" aria-label="${escapeHtml(runLabel)}">
        <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
          Run
      </button>
      </div>
      <div class="snippet-tooltip hidden absolute left-0 right-0 bottom-full mb-2 z-50 bg-gray-900 dark:bg-gray-700 text-white text-xs font-mono p-3 rounded-lg shadow-lg whitespace-pre-wrap break-all max-h-48 overflow-y-auto" role="tooltip">${safeSnippetCommand}</div>
    `;
    
    const tooltip = div.querySelector('.snippet-tooltip');
    const textContent = div.querySelector('.snippet-card-copy');
    const actionBtns = div.querySelector('.server-actions');
    const runBtn = div.querySelector('.snippet-run-btn');
    div.querySelector(".snippet-edit-btn")?.setAttribute("aria-label", `Edit ${snippet.name}`);
    div.querySelector(".snippet-delete-btn")?.setAttribute("aria-label", `Delete ${snippet.name}`);
    runBtn?.setAttribute("aria-label", runLabel);
    
    div.addEventListener('mouseleave', () => {
      tooltip.classList.add('hidden');
    });
    
    textContent?.addEventListener('mouseenter', () => {
      tooltip.classList.remove('hidden');
    });
    
    [actionBtns, runBtn].forEach(btn => {
      btn?.addEventListener('mouseenter', () => {
        tooltip.classList.add('hidden');
      });
    });
    
    listEl.appendChild(div);
  });
}

function getSnippetServerLabel(serverId) {
  if (!serverId) return "Global · runs in active session";
  const server = servers.find((item) => item.id === serverId);
  if (!server) return "Missing server · reassign before running";
  const nickname = server.nickname?.trim();
  return nickname || `${server.user}@${server.host}:${server.port}`;
}

function buildSnippetServerOptions(selectedServerId) {
  const options = ['<option value="">No server · runs in active session</option>'];
  for (const server of servers) {
    const nickname = server.nickname?.trim();
    const label = nickname
      ? `${nickname} (${server.user}@${server.host})`
      : `${server.user}@${server.host}:${server.port}`;
    const selected = server.id === selectedServerId ? " selected" : "";
    options.push(`<option value="${escapeHtml(server.id)}"${selected}>${escapeHtml(label)}</option>`);
  }
  return options.join("");
}

function syncSnippetServerSelect() {
  const snippetServer = document.getElementById("snippet-server");
  if (!snippetServer || document.getElementById("snippet-modal")?.classList.contains("hidden")) return;
  const currentValue = snippetServer.value;
  snippetServer.innerHTML = buildSnippetServerOptions(currentValue);
}

async function sendSnippetToSession(session, snippet) {
  session.term.writeln(`\r\n\x1b[1;33mRunning snippet: ${snippet.name}\x1b[0m\r\n`);
  const snippetCard = document.querySelector(`.snippet-item[data-id="${snippet.id}"]`);
  snippetCard?.classList.add("status-connected");
  showToast(`Running snippet: ${snippet.name}`, "info");
  try {
    await invoke("send_input", { shellId: session.shellId, input: snippet.command + "\n" });
  } finally {
    setTimeout(() => {
      snippetCard?.classList.remove("status-connected");
    }, 1200);
  }
}

async function executeSnippet(snippet) {
  try {
    // A scoped snippet always targets its own server: reuse its live session
    // when available, otherwise connect first and then run the command there.
    if (snippet.server_id) {
      const server = servers.find((item) => item.id === snippet.server_id);
      if (!server) {
        showAlert(
          "Server Missing",
          `"${snippet.name}" is assigned to a server that no longer exists. Edit the snippet to choose another server.`,
          "warning",
        );
        openSnippetEditModal(snippet.id);
        return;
      }
      const session = await sessionManager?.ensureConnectedSessionForServer(server.id);
      if (!session || !session.shellId || !session.term) {
        // The failed connect already reported its own reason (session limit, or
        // a connection error). Say that the snippet did not run anyway: a
        // connection alert on its own reads as "the terminal failed", not
        // "your snippet was skipped", and a still-connecting session used to
        // return here with no feedback at all.
        showToast(`Snippet not run: no session for ${getSnippetServerLabel(server.id)}`, "warning");
        return;
      }
      await sendSnippetToSession(session, snippet);
      return;
    }

    // Legacy/global snippets keep the old behavior: run in the active session.
    const session = getActiveSession();
    if (!session || !session.shellId || !session.term) {
      showAlert("No Active Session", "Please connect to a server before running a snippet.", "warning");
      return;
    }
    await sendSnippetToSession(session, snippet);
  } catch (error) {
    console.error("Failed to run snippet:", error);
    showAlert("Snippet Error", `${snippet.name} failed: ${error}`);
  }
}

function openSnippetModal() {
  document.getElementById("snippet-modal").classList.remove("hidden");
  document.getElementById("snippet-modal-title").textContent = "Add Snippet";
  document.getElementById("snippet-form").reset();
  document.getElementById("snippet-id").value = "";
  document.getElementById("snippet-server").innerHTML = buildSnippetServerOptions("");
  requestAnimationFrame(() => document.getElementById("snippet-name")?.focus());
}

function closeSnippetModal() {
  document.getElementById("snippet-modal").classList.add("hidden");
}

function openTerminalSettingsModal() {
  const fontSizeInput = document.getElementById("terminal-font-size");
  const scrollbackInput = document.getElementById("terminal-scrollback");
  const modal = document.getElementById("terminal-settings-modal");
  if (!fontSizeInput || !scrollbackInput || !modal) return;
  fontSizeInput.value = String(terminalSettings.fontSize);
  scrollbackInput.value = String(terminalSettings.scrollback);
  modal.classList.remove("hidden");
  requestAnimationFrame(() => fontSizeInput.focus());
}

function closeTerminalSettingsModal() {
  document.getElementById("terminal-settings-modal")?.classList.add("hidden");
}

function openTerminalSearch() {
  if (!SearchAddonCtor) {
    showAlert("Search Unavailable", "Terminal search addon did not load. The rest of the app will continue working.", "warning");
    return;
  }
  const searchBar = document.getElementById("terminal-search-bar");
  const input = document.getElementById("terminal-search-input");
  if (!searchBar || !input) return;
  searchBar.classList.remove("hidden");
  input.focus();
  input.select();
}

function closeTerminalSearch() {
  document.getElementById("terminal-search-bar")?.classList.add("hidden");
}

function searchTerminal(direction = "next") {
  const query = document.getElementById("terminal-search-input")?.value || "";
  const session = getActiveSession();
  if (!query || !session?.searchAddon) return;
  if (direction === "previous") {
    session.searchAddon.findPrevious(query, { incremental: true });
  } else {
    session.searchAddon.findNext(query, { incremental: true });
  }
}

function closeDeleteModal() {
  const modal = document.getElementById("delete-confirm-modal");
  if (modal) {
    modal.classList.add("hidden");
  }
  pendingDeleteTarget = null;
}

function closeDisconnectConfirmModal() {
  const modal = document.getElementById("disconnect-confirm-modal");
  if (modal) {
    modal.classList.add("hidden");
  }
}

function closeAppConfirmModal() {
  document.getElementById("close-app-modal")?.classList.add("hidden");
}

function resolveCloseAppConfirm(result) {
  const resolve = pendingCloseAppResolve;
  pendingCloseAppResolve = null;
  closeAppConfirmModal();
  if (resolve) {
    resolve(result);
  }
}

function confirmCloseApp() {
  document.getElementById("close-app-modal")?.classList.remove("hidden");
  requestAnimationFrame(() => document.getElementById("close-app-cancel")?.focus());
  return new Promise((resolve) => {
    pendingCloseAppResolve = resolve;
  });
}

function resolveDisconnectConfirm(result) {
  const resolve = pendingDisconnectResolve;
  pendingDisconnectResolve = null;
  closeDisconnectConfirmModal();
  if (resolve) {
    resolve(result);
  }
}

function confirmDisconnect(label) {
  const modal = document.getElementById("disconnect-confirm-modal");
  const message = document.getElementById("disconnect-confirm-message");
  if (message) {
    message.textContent = `Disconnect from ${label}?`;
  }
  if (modal) {
    modal.classList.remove("hidden");
  }
  requestAnimationFrame(() => document.getElementById("disconnect-cancel-btn")?.focus());
  return new Promise((resolve) => {
    pendingDisconnectResolve = resolve;
  });
}

function openSnippetEditModal(id) {
  const snippet = snippets.find((s) => s.id === id);
  if (!snippet) return;

  document.getElementById("snippet-modal").classList.remove("hidden");
  document.getElementById("snippet-modal-title").textContent = "Edit Snippet";
  document.getElementById("snippet-id").value = snippet.id;
  document.getElementById("snippet-name").value = snippet.name;
  document.getElementById("snippet-command").value = snippet.command;
  document.getElementById("snippet-description").value = snippet.description || "";
  document.getElementById("snippet-server").innerHTML = buildSnippetServerOptions(snippet.server_id || "");
  requestAnimationFrame(() => document.getElementById("snippet-name")?.focus());
}

async function saveSnippet(e) {
  e.preventDefault();

  const id = document.getElementById("snippet-id").value || crypto.randomUUID();
  const name = document.getElementById("snippet-name").value.trim();
  const command = document.getElementById("snippet-command").value;
  const description = document.getElementById("snippet-description").value.trim();
  const serverId = document.getElementById("snippet-server")?.value || "";

  const snippet = {
    id,
    name,
    command,
    description: description || null,
    server_id: serverId || null,
  };

  if (!name) {
    showAlert("Missing Name", "Give the snippet a short name.", "warning");
    return;
  }
  if (!command.trim()) {
    showAlert("Missing Command", "Enter the command this snippet should run.", "warning");
    return;
  }
  if (serverId && !servers.some((server) => server.id === serverId)) {
    showAlert("Missing Server", "The selected server no longer exists. Choose another server.", "warning");
    syncSnippetServerSelect();
    return;
  }

  try {
    if (document.getElementById("snippet-id").value) {
      await invoke("update_snippet", { id, snippet });
    } else {
      await invoke("add_snippet", { snippet });
    }
    closeSnippetModal();
    loadSnippets();
  } catch (error) {
    console.error("Failed to save snippet:", error);
    showAlert("Save Failed", `Failed to save snippet: ${error}`);
  }
}

async function deleteSnippet(id) {
  const snippet = snippets.find((item) => item.id === id);
  openDeleteModal({
    kind: "snippet",
    id,
    label: snippet?.name || "this snippet",
  });
}

async function exportData() {
  try {
    const data = await invoke("export_data");
    const blob = new Blob([data], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ssh-thing-export-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    const exportStats = JSON.parse(data);
    showAlert(
      "Export Complete",
      `Exported:\n- ${exportStats.snippets.length} snippets\n- ${exportStats.actions.length} actions\n\nFile saved to your browser's downloads folder.`
    );
  } catch (error) {
    console.error("Failed to export:", error);
    showAlert("Export Failed", `Failed to export data: ${error}`);
  }
}

async function importData() {
  try {
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = ".json";
    fileInput.onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) {
        showAlert("Import Cancelled", "No file selected");
        return;
      }
      try {
        const text = await file.text();
        const result = await invoke("import_data", { data: text });
        showAlert(
          "Import Complete",
          `Snippets: ${result.snippets_imported} imported, ${result.snippets_skipped} skipped\nActions: ${result.actions_imported} imported, ${result.actions_skipped} skipped`
        );
        await loadSnippets();
        actionManager?.loadActions();
      } catch (err) {
        console.error("Failed to import:", err);
        showAlert("Import Failed", `Failed to import data: ${err}`);
      }
    };
    fileInput.click();
  } catch (error) {
    console.error("Failed to open file picker:", error);
    showAlert("Import Failed", `Failed to open file picker: ${error}`);
  }
}

function initTabs() {
    const tabs = [
      { key: "servers", button: document.getElementById("tab-servers"), view: document.getElementById("view-servers") },
      { key: "snippets", button: document.getElementById("tab-snippets"), view: document.getElementById("view-snippets") },
      { key: "actions", button: document.getElementById("tab-actions"), view: document.getElementById("view-actions") },
    ].filter((tab) => tab.button && tab.view);

    if (tabs.length === 0) return;

    function setActiveTab(activeKey) {
      tabs.forEach(({ key, button, view }) => {
        const isActive = key === activeKey;
        button.classList.toggle("active", isActive);
        button.classList.toggle("inactive", !isActive);
        button.setAttribute("aria-selected", String(isActive));
        button.tabIndex = isActive ? 0 : -1;
        view.classList.toggle("hidden", !isActive);
        view.setAttribute("aria-hidden", String(!isActive));
      });
    }

    tabs.forEach(({ key, button }) => {
      button.classList.add("tab-btn");
      button.addEventListener("click", () => setActiveTab(key));
      button.addEventListener("keydown", (event) => {
        const currentIndex = tabs.findIndex((tab) => tab.key === key);
        const nextIndex = event.key === "ArrowRight"
          ? (currentIndex + 1) % tabs.length
          : event.key === "ArrowLeft"
            ? (currentIndex - 1 + tabs.length) % tabs.length
            : event.key === "Home"
              ? 0
              : event.key === "End"
                ? tabs.length - 1
                : null;
        if (nextIndex === null) return;
        event.preventDefault();
        const nextTab = tabs[nextIndex];
        setActiveTab(nextTab.key);
        nextTab.button.focus();
      });
    });

    setActiveTab("servers");
}

function toggleFocusMode() {
    const isFocus = !document.body.classList.contains('focus-mode-active');
    document.body.classList.toggle('focus-mode-active');
    document.getElementById("focus-btn")?.setAttribute("aria-pressed", String(isFocus));
    document.getElementById("exit-focus-btn")?.setAttribute("aria-pressed", String(isFocus));
    document.getElementById("header-focus-btn")?.setAttribute("aria-pressed", String(isFocus));
    document.getElementById("focus-toggle-btn")?.setAttribute("aria-checked", String(isFocus));
    // Close slide-over panel when toggling focus mode
    closeSlideOverPanel();
    setTimeout(() => {
        const active = getActiveSession();
        if (active?.id) {
          sessionManager?.setActiveSession(active.id);
        }
        active?.term?.scrollToBottom?.();
        active?.term?.focus?.();
    }, 300);
}

// ---- Slide-over panel for focus mode ----
let slideOverOpen = false;
let slideOverActiveTab = 'servers';

function openSlideOverPanel() {
    if (slideOverOpen) return;
    slideOverOpen = true;
    document.body.classList.add('slide-over-open');
    const panel = document.getElementById('slide-over-panel');
    const backdrop = document.getElementById('slide-over-backdrop');
    panel.classList.remove('hidden');
    backdrop.classList.remove('hidden');
    document.getElementById("focus-panel-btn")?.setAttribute("aria-expanded", "true");
    // Force reflow before applying transform
    requestAnimationFrame(() => {
        panel.classList.add('open');
    });
    refreshSlideOverContent();
    requestAnimationFrame(() => document.getElementById("slide-over-close")?.focus());
}

function closeSlideOverPanel() {
    if (!slideOverOpen) return;
    slideOverOpen = false;
    document.body.classList.remove('slide-over-open');
    const panel = document.getElementById('slide-over-panel');
    const backdrop = document.getElementById('slide-over-backdrop');
    panel.classList.remove('open');
    document.getElementById("focus-panel-btn")?.setAttribute("aria-expanded", "false");
    // Wait for transition before hiding
    setTimeout(() => {
        panel.classList.add('hidden');
        backdrop.classList.add('hidden');
    }, 200);
}

function refreshSlideOverContent() {
    // Re-render slide-over lists using the same render functions as the sidebar
    const slideServerList = document.getElementById('slide-server-list');
    if (slideServerList) {
        renderServerCards({
            listEl: slideServerList,
            filterWrap: null,
            servers,
            filterTerm: "",
            getHostSummary: (serverId) => sessionManager.getHostSummary(serverId),
            formatLastConnected,
            onPrimaryAction: (serverId) => {
                connectToServer(serverId);
                closeSlideOverPanel();
            },
            onFocusServer: (serverId) => {
                sessionManager.focusMostRecentSessionForServer(serverId);
                closeSlideOverPanel();
            },
            onCopySsh: async (serverId) => {
                try {
                    await copySshCommand(serverId);
                } finally {
                    closeSlideOverPanel();
                }
            },
            onEdit: (serverId) => {
                openEditModal(serverId);
                closeSlideOverPanel();
            },
            onDelete: (serverId) => {
                deleteServer(serverId);
                closeSlideOverPanel();
            },
        });
    }
    // Snippets and actions are rendered by their managers; for now just clone
    const snippetList = document.getElementById('snippet-list');
    const slideSnippetList = document.getElementById('slide-snippet-list');
    if (snippetList && slideSnippetList) {
        slideSnippetList.innerHTML = snippetList.innerHTML;
        // Re-bind snippet run buttons
        slideSnippetList.querySelectorAll('.snippet-run-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = btn.dataset.id;
                const snippet = snippets.find((s) => s.id === id);
                if (snippet) {
                    executeSnippet(snippet);
                    closeSlideOverPanel();
                }
            });
        });
    }
    const actionList = document.getElementById('action-list');
    const slideActionList = document.getElementById('slide-action-list');
    if (actionList && slideActionList) {
        slideActionList.innerHTML = actionList.innerHTML;
    }
}

function setSlideOverTab(tabKey) {
    slideOverActiveTab = tabKey;
    ['servers', 'snippets', 'actions'].forEach(key => {
        const view = document.getElementById(`slide-view-${key}`);
        const tabBtn = document.getElementById(`slide-tab-${key}`);
        if (view) {
            view.classList.toggle('hidden', key !== tabKey);
            view.setAttribute("aria-hidden", String(key !== tabKey));
        }
        if (tabBtn) {
            tabBtn.classList.toggle('active', key === tabKey);
            tabBtn.classList.toggle('inactive', key !== tabKey);
            tabBtn.setAttribute("aria-selected", String(key === tabKey));
            tabBtn.tabIndex = key === tabKey ? 0 : -1;
        }
    });
}

function moveSlideOverTab(event) {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    const keys = ['servers', 'snippets', 'actions'];
    const currentIndex = keys.indexOf(slideOverActiveTab);
    const nextIndex = event.key === 'ArrowRight'
        ? (currentIndex + 1) % keys.length
        : event.key === 'ArrowLeft'
            ? (currentIndex - 1 + keys.length) % keys.length
            : event.key === 'Home'
                ? 0
                : keys.length - 1;
    event.preventDefault();
    const nextKey = keys[nextIndex];
    setSlideOverTab(nextKey);
    document.getElementById(`slide-tab-${nextKey}`)?.focus();
}

function disableInputCorrections() {
  const fields = document.querySelectorAll("input, textarea");
  fields.forEach((field) => {
    field.setAttribute("autocorrect", "off");
    field.setAttribute("autocapitalize", "off");
    field.setAttribute("spellcheck", "false");
  });
}

async function setupWindowCloseGuard() {
  const currentWindow = tauriWindow?.getCurrentWindow?.();
  if (!currentWindow?.onCloseRequested) return;

  await currentWindow.onCloseRequested(async (event) => {
    if (!hasActiveConnections()) {
      return;
    }

    if (closeRequestInProgress) {
      event.preventDefault();
      return;
    }

    closeRequestInProgress = true;
    const confirmed = await confirmCloseApp();
    closeRequestInProgress = false;

    if (!confirmed) {
      event.preventDefault();
    }
  });
}

async function updateWindowState() {
  const win = tauriWindow?.getCurrentWindow?.();
  if (!win) return;
  try {
    const [maximized, fullscreen] = await Promise.all([
      win.isMaximized(),
      win.isFullscreen(),
    ]);
    document.body.classList.toggle('window-maximized', maximized);
    document.body.classList.toggle('window-fullscreen', fullscreen);
  } catch (e) {
    console.error('Window state check failed:', e);
  }
}

function initWindowState() {
  updateWindowState();
  setInterval(updateWindowState, 500);
  const win = tauriWindow?.getCurrentWindow?.();
  win?.onResized?.(() => updateWindowState());
}

window.addEventListener("DOMContentLoaded", () => {
  try {
    initTheme();
    initTabs();
    initHeaderMenu();
    actionManager = initActionManager({
      invoke,
      listen,
      getServers: () => servers,
      showToast,
      showAlert,
      requestDelete: openDeleteModal,
    });
    sessionManager = createSessionManager({
      invoke,
      getServers: () => servers,
      getTerminalSettings: () => terminalSettings,
      getTerminalTheme,
      showAlert,
      showToast,
      logConnectionEvent,
      confirmDisconnect,
      onRefreshServers: loadServers,
      onSessionsChanged: renderServerList,
    });
    initAboutModal().catch((error) => console.error("About modal init failed:", error));
    initAutomationManager({ invoke, showToast, showAlert });
    transferManager = createTransferManager({
      invoke,
      showToast,
      showAlert,
      getActiveSession: () => sessionManager?.getActiveSession() || null,
    });
    transferManager.init();
    disableInputCorrections();
    setupWindowCloseGuard();
    initWindowState();
    if (!SearchAddonCtor) {
      document.getElementById("terminal-search-btn")?.classList.add("hidden");
    }
    
    document.getElementById("theme-toggle")?.addEventListener("click", toggleTheme);
    document.getElementById("terminal-settings-btn")?.addEventListener("click", openTerminalSettingsModal);
    document.getElementById("terminal-settings-cancel")?.addEventListener("click", closeTerminalSettingsModal);
    document.getElementById("terminal-settings-form")?.addEventListener("submit", (event) => {
      event.preventDefault();
      const fontSizeInput = document.getElementById("terminal-font-size");
      const scrollbackInput = document.getElementById("terminal-scrollback");
      if (!fontSizeInput || !scrollbackInput) return;
      terminalSettings.fontSize = parseInt(fontSizeInput.value, 10);
      terminalSettings.scrollback = parseInt(scrollbackInput.value, 10);
      applyTerminalSettings();
      closeTerminalSettingsModal();
      showToast("Terminal settings updated.", "success");
    });
    document.getElementById("terminal-search-btn")?.addEventListener("click", openTerminalSearch);
    document.getElementById("terminal-search-close")?.addEventListener("click", closeTerminalSearch);
    document.getElementById("terminal-search-next")?.addEventListener("click", () => searchTerminal("next"));
    document.getElementById("terminal-search-prev")?.addEventListener("click", () => searchTerminal("previous"));
    document.getElementById("terminal-search-input")?.addEventListener("input", () => searchTerminal("next"));
    
    document.getElementById("focus-btn")?.addEventListener("click", toggleFocusMode);
    document.getElementById("exit-focus-btn")?.addEventListener("click", toggleFocusMode);
    document.getElementById("focus-toggle-btn")?.addEventListener("click", toggleFocusMode);
    document.getElementById("header-focus-btn")?.addEventListener("click", toggleFocusMode);
    document.getElementById("focus-panel-btn")?.addEventListener("click", openSlideOverPanel);
    document.getElementById("slide-over-close")?.addEventListener("click", closeSlideOverPanel);
    document.getElementById("slide-over-backdrop")?.addEventListener("click", closeSlideOverPanel);
    document.getElementById("slide-tab-servers")?.addEventListener("click", () => setSlideOverTab('servers'));
    document.getElementById("slide-tab-snippets")?.addEventListener("click", () => setSlideOverTab('snippets'));
    document.getElementById("slide-tab-actions")?.addEventListener("click", () => setSlideOverTab('actions'));
    document.getElementById("slide-tab-servers")?.addEventListener("keydown", moveSlideOverTab);
    document.getElementById("slide-tab-snippets")?.addEventListener("keydown", moveSlideOverTab);
    document.getElementById("slide-tab-actions")?.addEventListener("keydown", moveSlideOverTab);
    document.getElementById("terminal-bg-toggle")?.addEventListener("click", toggleTerminalBackground);
    document.getElementById("reconnect-btn")?.addEventListener("click", () => {
      sessionManager?.reconnectActiveSession();
    });
    document.getElementById("server-key-browse-btn")?.addEventListener("click", () => {
      document.getElementById("server-key-file")?.click();
    });
    document.getElementById("server-key-file")?.addEventListener("change", async (event) => {
      const [file] = event.target.files || [];
      if (!file) return;
      const content = await file.text();
      const keyInput = document.getElementById("server-key");
      if (keyInput) {
        keyInput.value = content;
      }
      showToast(`Loaded key file: ${file.name}`, "success");
    });
    document.getElementById("close-app-cancel")?.addEventListener("click", () => resolveCloseAppConfirm(false));
    document.getElementById("close-app-confirm")?.addEventListener("click", () => resolveCloseAppConfirm(true));

    const serverFilterInput = document.getElementById("server-filter");
    if (serverFilterInput) {
      serverFilterInput.addEventListener("input", (event) => {
        serverFilterTerm = event.target.value || "";
        renderServerList();
      });
    }

    const snippetFilterInput = document.getElementById("snippet-filter");
    if (snippetFilterInput) {
      snippetFilterInput.addEventListener("input", (event) => {
        snippetFilterTerm = event.target.value || "";
        renderSnippetList();
      });
    }

    document.getElementById("clear-log-btn")?.addEventListener("click", () => {
        connectionLog = [];
        const listEl = document.getElementById("connection-log-list");
        if (listEl) listEl.innerHTML = "";
    });

    initTerminal();
    applyTerminalSettings();
    // Initialize slide-over panel default tab
    setSlideOverTab('servers');
    
    document.getElementById("add-server-btn")?.addEventListener("click", openModal);
    
    document.getElementById("cancel-btn")?.addEventListener("click", closeModal);
    document.getElementById("server-form")?.addEventListener("submit", saveServer);
    document.getElementById("disconnect-btn")?.addEventListener("click", () => disconnectFromServer(null, { requireConfirm: true }));
    document.getElementById("delete-cancel-btn")?.addEventListener("click", closeDeleteModal);
    document.getElementById("delete-confirm-btn")?.addEventListener("click", confirmDeleteTarget);
    document.getElementById("disconnect-cancel-btn")?.addEventListener("click", () => resolveDisconnectConfirm(false));
    document.getElementById("disconnect-confirm-btn")?.addEventListener("click", () => resolveDisconnectConfirm(true));
    const disconnectModal = document.getElementById("disconnect-confirm-modal");
    if (disconnectModal) {
      disconnectModal.addEventListener("click", (event) => {
        if (event.target === disconnectModal) {
          resolveDisconnectConfirm(false);
        }
      });
    }
    const deleteModal = document.getElementById("delete-confirm-modal");
    if (deleteModal) {
      deleteModal.addEventListener("click", (event) => {
        if (event.target === deleteModal) {
          closeDeleteModal();
        }
      });
    }
    const terminalSettingsModal = document.getElementById("terminal-settings-modal");
    if (terminalSettingsModal) {
      terminalSettingsModal.addEventListener("click", (event) => {
        if (event.target === terminalSettingsModal) {
          closeTerminalSettingsModal();
        }
      });
    }
    const closeAppModal = document.getElementById("close-app-modal");
    if (closeAppModal) {
      closeAppModal.addEventListener("click", (event) => {
        if (event.target === closeAppModal) {
          resolveCloseAppConfirm(false);
        }
      });
    }
    document.getElementById("add-snippet-btn")?.addEventListener("click", openSnippetModal);
    document.getElementById("export-data-btn")?.addEventListener("click", exportData);
    document.getElementById("import-data-btn")?.addEventListener("click", importData);
    document.getElementById("snippet-cancel-btn")?.addEventListener("click", closeSnippetModal);
    document.getElementById("snippet-form")?.addEventListener("submit", saveSnippet);
    document.getElementById("snippet-list")?.addEventListener("click", (e) => {
    const target = e.target;
    const button = target.closest("button");
    if (button) {
      const id = button.dataset.id;
      if (!id) return;
      if (button.classList.contains("snippet-run-btn")) {
        const snippet = snippets.find((s) => s.id === id);
        if (snippet) executeSnippet(snippet);
        return;
      }
      if (button.classList.contains("snippet-edit-btn")) {
        openSnippetEditModal(id);
        return;
      }
      if (button.classList.contains("snippet-delete-btn")) {
        deleteSnippet(id);
      }
      return;
    }

    const item = target.closest(".snippet-item"); // Changed from li to .snippet-item
    if (!item) return;
    const id = item.querySelector(".snippet-run-btn")?.dataset.id; // Look for run button data id
    if (!id) return;
    const snippet = snippets.find((s) => s.id === id);
    if (snippet) executeSnippet(snippet);
  });
    document.getElementById("auth-type")?.addEventListener("change", (e) => {
    if (e.target.value === "password") {
      document.getElementById("password-field").classList.remove("hidden");
      document.getElementById("key-field").classList.add("hidden");
    } else {
      document.getElementById("password-field").classList.add("hidden");
      document.getElementById("key-field").classList.remove("hidden");
    }
  });
  
  // Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey) {
      if (e.key >= "1" && e.key <= "9") {
        e.preventDefault();
        const sessionIndex = parseInt(e.key) - 1;
        const tabSessions = sessionManager?.getKeyboardSessions() || [];
        if (tabSessions[sessionIndex]) {
          sessionManager?.setActiveSession(tabSessions[sessionIndex].id);
        }
      }
      else if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        openModal();
      }
      else if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        openTerminalSearch();
      }
      else if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        terminalSettings.fontSize = Math.min(24, terminalSettings.fontSize + 1);
        applyTerminalSettings();
      }
      else if (e.key === "-") {
        e.preventDefault();
        terminalSettings.fontSize = Math.max(10, terminalSettings.fontSize - 1);
        applyTerminalSettings();
      }
      else if (e.key === "w") {
        e.preventDefault();
        const activeSession = getActiveSession();
        if (activeSession && activeSession.server) {
          disconnectFromServer(null, { requireConfirm: true });
        }
      }
      else if (e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        toggleFocusMode();
      }
      else if (e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (slideOverOpen) {
          closeSlideOverPanel();
        } else {
          openSlideOverPanel();
        }
      }
    }
    if (e.key === "Escape") {
      closeTerminalSearch();
      closeSlideOverPanel();
    }
    if (e.key === "Escape") {
      closeTerminalSearch();
    }
  });
  
    loadServers();
    loadSnippets();
    actionManager.loadActions();

    listen("connection-state", (event) => {
      sessionManager?.handleConnectionEvent(event.payload);
    });

    listen("host-key-prompt", (event) => {
    openHostKeyModal(event.payload);
    logConnectionEvent("Host key prompt", `${event.payload.host}:${event.payload.port}`, "warning");
  });

    listen("host-key-mismatch", (event) => {
    const payload = event.payload;
    const message = `Host key mismatch for ${payload.host}:${payload.port}`;
    showAlert("Host Key Mismatch", `${message}. Stored fingerprint: ${payload.stored_fingerprint}`);
    logConnectionEvent("Host key mismatch", `${payload.host}:${payload.port}`, "error");
  });

    listen("terminal-output", (event) => {
      sessionManager?.handleTerminalOutput(event.payload);
    });

    listen("transfer-progress", (event) => {
      transferManager?.handleProgress(event.payload);
    });

    initFileDropTarget();

    listen("toggle-focus-mode", () => {
      toggleFocusMode();
    });

    document.getElementById("host-key-trust")?.addEventListener("click", async () => {
    if (!pendingHostKey) return;
    try {
      await invoke("trust_host_key", {
        id: pendingHostKey.id,
      });
      logConnectionEvent("Host key trusted", `${pendingHostKey.host}:${pendingHostKey.port}`, "success");
    } catch (error) {
      console.error("Failed to trust host key:", error);
      showAlert("Trust Failed", error);
    } finally {
      pendingHostKey = null;
      closeHostKeyModal();
      drainHostKeyQueue();
    }
  });

    document.getElementById("host-key-reject")?.addEventListener("click", async () => {
    if (!pendingHostKey) return;
    try {
      await invoke("reject_host_key", {
        id: pendingHostKey.id,
      });
      logConnectionEvent("Host key rejected", `${pendingHostKey.host}:${pendingHostKey.port}`, "warning");
      showAlert("Host Key Rejected", "Connection aborted by user.", "warning");
    } catch (error) {
      console.error("Failed to reject host key:", error);
      showAlert("Reject Failed", error);
    } finally {
      pendingHostKey = null;
      closeHostKeyModal();
      drainHostKeyQueue();
    }
    });
  } catch (error) {
    console.error("Startup error:", error);
    showAlert("Startup Error", String(error));
    loadServers();
    loadSnippets();
  }
});
