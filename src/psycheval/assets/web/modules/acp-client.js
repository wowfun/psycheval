// @ts-check

import { createAcpController, createWebSocketConnector } from "../vendor/pretty-aui/acp.js";
import { measureScrollbarCompensation } from "../vendor/pretty-aui/core/scrollbar.js";
import { isModelConfig } from "../ui/dom.js";
import { mountSessionPanel } from "../ui/session-panel.js";
import { mountSessionOrganizer } from "./acp-organizer.js";
import { mountPromptMenu } from "./acp-prompt-menu.js";
import {
  refreshWorkspace,
  snapshotWorkspace,
  subscribeWorkspaceInvalidation,
} from "../app/workspace-runtime.js";
import { chooseReferences } from "./acp-references.js";
import { serveApi } from "./http.js";
import { RENDER_OPTIONS, adminMode, listValue, t } from "./shared.js";

const MAX_MODEL_PREFERENCE_LENGTH = 16 * 1024;
const MAX_PLACEHOLDER_NOTICE_CHARS = 16 * 1024;

const acpState = {
  initialized: false,
  unsubscribeInvalidation: null,
  scrollbarObserver: null,
  agents: [],
  cwd: "",
  agentId: "",
  mounted: null,
  connectingSession: null,
  maxMessageBytes: undefined,
  prompts: [],
  opener: null,
  connecting: false,
};

function drawer() {
  return /** @type {HTMLElement | null} */ (
    document.querySelector("[data-acp-drawer]")
  );
}

function startScrollbarCompensation() {
  stopScrollbarCompensation();
  const workspace = /** @type {HTMLElement} */ (document.querySelector(".workspace"));
  if (workspace) acpState.scrollbarObserver = measureScrollbarCompensation({
    scrollContainer: workspace, target: document.documentElement, property: "--acp-scrollbar-compensation",
  });
}

function stopScrollbarCompensation() {
  acpState.scrollbarObserver?.destroy();
  acpState.scrollbarObserver = null;
}

function storageKey() {
  return `peval:${RENDER_OPTIONS?.workspace_id || "default"}:acp-client`;
}

async function initializeAcp() {
  if (acpState.initialized || !adminMode() || !drawer()) return;
  acpState.initialized = true;
  const saved = restoreUiState();
  bindControls();
  window.addEventListener("peval:workspace-context", () => {
    acpState.mounted?.actions.syncReference();
  });
  document.querySelectorAll("[data-acp-open]").forEach(button => {
    /** @type {HTMLButtonElement} */ (button).disabled = false;
  });
  acpState.unsubscribeInvalidation = subscribeWorkspaceInvalidation(changes => {
    if (changes.has("assistant-config")) void refreshAcpConfiguration();
    else if (changes.has("prompt-assets")) void refreshPromptCatalog();
  });
  try {
    await loadCatalogs();
    if (saved.open && acpState.agents.length) {
      openAcpDrawer(document.querySelector("[data-acp-open]"));
    }
    if (saved.auto_connect && acpState.agentId) await connectAcpAgent();
  } catch (error) {
    showNotice(errorMessage(error), true);
  }
}

async function loadCatalogs() {
  const [agentPayload, promptPayload] = await Promise.all([
    serveApi("/api/acp/agents"),
    serveApi("/api/prompts"),
  ]);
  applyAgentCatalog(agentPayload);
  applyPromptCatalog(promptPayload);
  renderControls();
}

function applyAgentCatalog(agentPayload) {
  acpState.maxMessageBytes = agentPayload?.max_message_bytes;
  acpState.cwd = typeof agentPayload?.cwd === "string" ? agentPayload.cwd : "";
  acpState.agents = listValue(agentPayload?.agents);
  if (!acpState.agents.some(agent => agent.id === acpState.agentId)) {
    acpState.agentId = acpState.agents[0]?.id || "";
  }
  const select = /** @type {HTMLSelectElement} */ (document.querySelector("[data-acp-agent]"));
  if (select) {
    const entries = acpState.agents.length ? acpState.agents : [{id: "", title: t("acp_no_agents", "No agents configured")}];
    select.replaceChildren(...entries.map(({id, title}) => {
      const option = document.createElement("option");
      option.value = id;
      option.textContent = title;
      return option;
    }));
    select.value = acpState.agentId;
  }
}

function applyPromptCatalog(promptPayload) {
  acpState.prompts = listValue(promptPayload);
  acpState.mounted?.actions.refresh();
}

async function refreshPromptCatalog() {
  if (!acpState.initialized) return;
  try {
    applyPromptCatalog(await serveApi("/api/prompts"));
  } catch (error) {
    showNotice(errorMessage(error), true);
  }
}

async function refreshAcpConfiguration() {
  if (!acpState.initialized) return;
  await disconnectAcpAgent({ persist: false });
  try {
    await loadCatalogs();
    persistUiState({ auto_connect: false });
  } catch (error) {
    showNotice(errorMessage(error), true);
  }
}

function bindControls() {
  document.querySelectorAll("[data-acp-open]").forEach(button => {
    button.addEventListener("click", () => openAcpDrawer(button));
  });
  document.querySelectorAll("[data-acp-close]").forEach(button => {
    button.addEventListener("click", () => closeAcpDrawer());
  });
  const configure = /** @type {HTMLAnchorElement | null} */ (document.querySelector("[data-acp-configure]"));
  configure?.addEventListener("click", event => {
    if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey
      && window.matchMedia("(max-width: 900px)").matches) {
      closeAcpDrawer({ restoreFocus: false });
    }
  });
  document.querySelector("[data-acp-backdrop]")?.addEventListener("click", () => {
    closeAcpDrawer();
  });
  document.querySelector("[data-acp-agent]")?.addEventListener("change", event => {
    const target = /** @type {HTMLSelectElement} */ (event.target);
    acpState.agentId = String(target.value || "");
    persistUiState({ agent_id: acpState.agentId, auto_connect: false });
    renderControls();
  });
  document.querySelector("[data-acp-connect]")?.addEventListener("click", () => {
    if (acpState.mounted?.phase === "error") void reconnectAcpAgent();
    else if (acpState.mounted) void disconnectAcpAgent();
    else void connectAcpAgent();
  });
  const preventFileNavigation = event => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  };
  document.addEventListener("dragover", preventFileNavigation);
  document.addEventListener("drop", preventFileNavigation);

}

function openAcpDrawer(opener = null) {
  const panel = drawer();
  if (!panel || !adminMode()) return false;
  acpState.opener = opener || document.activeElement;
  panel.hidden = false;
  const backdrop = /** @type {HTMLElement | null} */ (
    document.querySelector("[data-acp-backdrop]")
  );
  if (backdrop) backdrop.hidden = false;
  document.body.classList.add("acp-drawer-open");
  startScrollbarCompensation();
  document.querySelector("[data-acp-open]")?.setAttribute("aria-expanded", "true");
  persistUiState({ open: true });
  if (acpState.mounted) acpState.mounted.panel.focusComposer();
  else /** @type {HTMLElement | null} */ (document.querySelector("[data-acp-connect]"))?.focus();
  return true;
}

function closeAcpDrawer(options = {}) {
  const panel = drawer();
  if (!panel || panel.hidden) return false;
  panel.hidden = true;
  const backdrop = /** @type {HTMLElement | null} */ (
    document.querySelector("[data-acp-backdrop]")
  );
  if (backdrop) backdrop.hidden = true;
  document.body.classList.remove("acp-drawer-open");
  stopScrollbarCompensation();
  document.querySelector("[data-acp-open]")?.setAttribute("aria-expanded", "false");
  persistUiState({ open: false });
  if (options.restoreFocus !== false) acpState.opener?.focus?.();
  acpState.opener = null;
  return true;
}

async function connectAcpAgent(options = {}) {
  if (
    acpState.connecting ||
    acpState.mounted ||
    !selectedAgent() ||
    !acpState.cwd
  ) {
    return false;
  }
  const host = /** @type {HTMLElement} */ (document.querySelector("[data-acp-chat]"));
  if (!host) return false;
  const agentId = acpState.agentId;
  const savedSessionId = options.fresh ? "" : savedSession(agentId);
  clearPlaceholderError();
  acpState.connecting = true;
  renderControls();

  const controller = createAcpController({
    connector: createWebSocketConnector(websocketUrl(agentId), {maxMessageBytes: acpState.maxMessageBytes}),
    protocol: "auto",
    limits: {maxAttachmentsPerDraft: 4},
    defaultSession: {cwd: acpState.cwd},
    newSessionMode: "plan",
    get modelPreference() { return savedModel(agentId); },
    allowAuthentication: false,
    clientInfo: {name: "psycheval", title: "Psycheval", version: "0.1.0"},
  });
  let activeKey = null;
  let phase = "connecting";
  const reported = new WeakSet();
  /** @type {{ controller: typeof controller; unsubscribe: () => void }} */
  const pending = { controller, unsubscribe: () => {} };
  acpState.connectingSession = pending;
  const isCurrent = () =>
    acpState.connectingSession === pending || acpState.mounted?.controller === controller;
  pending.unsubscribe = controller.store.onLifecycle(event => {
    if (!isCurrent()) return;
    if (event.type === "session_selected") {
      activeKey = event.sessionKey;
      if (acpState.mounted?.controller === controller) {
        acpState.mounted.activeKey = event.sessionKey;
        acpState.mounted.actions.cancelSelection();
      }
      const row = controller.store.getSessionSummaries().find(row => row.sessionKey === event.sessionKey);
      saveSession(agentId, row?.remoteSessionId);
    } else if (event.type === "phase_changed" && phase !== event.connectionPhase) {
      phase = event.connectionPhase;
      if (acpState.mounted?.controller === controller) {
        acpState.mounted.phase = phase;
      }
      renderControls();
    } else if (event.type === "turn_settled") {
      void refreshWorkspace("catalog").catch(error => console.error("peval: workspace refresh after ACP turn failed", error));
    } else if (event.type === "error") {
      if (showNotice(errorMessage(event.error), true, event.sessionKey)) reported.add(event.error);
    }
  });
  renderControls();
  try {
    await controller.connect();
    if (acpState.connectingSession !== pending) return false;
    const initialKey = savedSessionId ? await controller.openSession(savedSessionId) : await controller.newSession();
    if (acpState.connectingSession !== pending) return false;
    activeKey ??= initialKey;
    const attempt = (operation, key = activeKey) => {
      return operation.catch(error => {
        if (!isCurrent() || reported.has(error)) return;
        showNotice(errorMessage(error), true, key);
      });
    };
    const panel = mountSessionPanel({
      container: host,
      store: controller.store,
      theme: "light",
      allowImages: controller.promptCapabilities.image,
      onSend: key => controller.send(key),
      onNewSession: () => attempt(controller.newSession().then(key => organizer.rememberCreation(key))),
      onInterrupt: key => attempt(controller.interrupt(key), key),
      onResetSession: key => {
        if (window.confirm(t("acp_confirm_reset", "Start a fresh session? This discards the current local transcript and draft."))) {
          attempt(controller.resetSession(key).then(nextKey => organizer.rememberCreation(nextKey)), key);
        }
      },
      onReconnect: () => { void reconnectAcpAgent(); },
      onSetConfigOption: (key, id, value) => {
        const option = controller.store.getSessionSnapshot(key)?.configOptions.find(item => item.id === id);
        return attempt(controller.setConfigOption(key, id, value).then(() => {
          if (isCurrent() && isModelConfig(option ?? { id })) {
            const accepted = controller.store.getSessionSnapshot(key)?.configOptions.find(item => item.id === id);
            if (accepted) saveModel(agentId, accepted.currentValue);
          }
        }), key);
      },
    });
    const organizer = mountSessionOrganizer(host, panel.topbar, controller, agentId, acpState.cwd, () => activeKey);
    if (!savedSessionId) organizer.rememberCreation(initialKey);
    const actions = mountPromptMenu(
      host,
      panel.actionsHost,
      controller.store,
      () => activeKey,
      { hasReference: () => Boolean(currentReference()), loadReference: loadWorkbenchReference, getPromptGroups },
      message => showNotice(message, true),
    );
    acpState.connectingSession = null;
    acpState.mounted = {
      controller,
      panel,
      actions,
      organizer,
      unsubscribe: pending.unsubscribe,
      phase,
      activeKey,
      reported,
    };
    acpState.connecting = false;
    persistUiState({ auto_connect: true });
    showNotice(t("acp_connected", "Local agent connected"));
    renderControls();
    if (!drawer()?.hidden) panel.focusComposer();
    return true;
  } catch (error) {
    if (acpState.connectingSession !== pending) {
      return false;
    }
    acpState.connectingSession = null;
    acpState.connecting = false;
    pending.unsubscribe();
    await controller.destroy();
    if (
      savedSessionId &&
      error?.code === "SESSION_REJECTED" &&
      error?.phase === "session/open"
    ) {
      forgetSavedSession(agentId);
      return connectAcpAgent({ fresh: true });
    }
    persistUiState({ auto_connect: false });
    showNotice(errorMessage(error), true);
    renderControls();
    return false;
  }
}

async function reconnectAcpAgent() {
  const mounted = acpState.mounted;
  if (!mounted || acpState.connecting) return false;
  acpState.connecting = true;
  renderControls();
  try { await mounted.controller.reconnect(); return true; }
  catch (error) {
    if (acpState.mounted === mounted && !mounted.reported.has(error)) showNotice(errorMessage(error), true);
    return false;
  } finally {
    if (acpState.mounted === mounted) {
      acpState.connecting = false;
      renderControls();
    }
  }
}

async function disconnectAcpAgent(options = {}) {
  const mounted = acpState.mounted;
  const pending = acpState.connectingSession;
  acpState.mounted = null;
  acpState.connectingSession = null;
  acpState.connecting = false;
  if (pending) {
    pending.unsubscribe();
    await pending.controller.destroy();
  }
  if (mounted) await releaseMounted(mounted);
  if (options.persist !== false) persistUiState({ auto_connect: false });
  clearPlaceholderError();
  renderControls();
  return Boolean(mounted || pending);
}

async function releaseMounted(mounted) {
  mounted.unsubscribe();
  mounted.actions.destroy();
  mounted.organizer.destroy();
  mounted.panel.destroy();
  await mounted.controller.destroy();
}

/** @returns {{kind:"source", source_key:string, trajectory_id?:string, step_id?:string} | {kind:"dataset_task", dataset_id:string, task:string} | {kind:"report", report_ref:string} | null} */
function currentReference() {
  const context = snapshotWorkspace().context || {};
  if ((context.page === "home" || context.page === "reports") && context.report_ref) {
    return { kind: "report", report_ref: context.report_ref };
  }
  if (context.page === "home" && context.source_key) {
    return { kind: "source", source_key: context.source_key,
      ...(context.trajectory_id ? { trajectory_id: context.trajectory_id } : {}),
      ...(context.step_id && context.trajectory_id ? { step_id: context.step_id } : {}),
    };
  }
  if (context.page === "datasets" && context.dataset_id && context.task) {
    return { kind: "dataset_task", dataset_id: context.dataset_id, task: context.task };
  }
  return null;
}

async function loadWorkbenchReference({ signal }) {
  const reference = currentReference();
  if (!reference) return;
  const referenceKey = JSON.stringify(reference);
  const stillSelected = () => !signal.aborted && JSON.stringify(currentReference()) === referenceKey;
  const payload = await serveApi("/api/acp/reference-candidates", { method: "POST", body: { reference }, signal });
  if (!stillSelected()) return;
  const text = await chooseReferences(listValue(payload?.items), signal);
  return stillSelected() ? text : undefined;
}

function getPromptGroups() {
  const languages = document.documentElement.lang.toLowerCase().startsWith("zh") ? ["zh", "en"] : ["en", "zh"];
  return languages.map(language => ({
    id: `prompts:${language}`,
    label: language === "zh" ? "中文" : "English",
    children: acpState.prompts
      .filter(prompt => String(prompt.id).endsWith("-zh-cn") === (language === "zh"))
      .map(prompt => ({
        id: `prompt:${prompt.id}`,
        label: prompt.title,
        description: prompt.content,
        run: () => String(prompt.content || ""),
      })),
  }));
}

function websocketUrl(agentId) {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${window.location.host}/api/acp/agents/${encodeURIComponent(agentId)}/ws`;
}

function renderControls() {
  const select = /** @type {HTMLSelectElement | null} */ (
    document.querySelector("[data-acp-agent]")
  );
  if (select) {
    select.disabled = !acpState.agents.length || acpState.connecting || Boolean(acpState.mounted);
  }
  const connect = /** @type {HTMLButtonElement | null} */ (
    document.querySelector("[data-acp-connect]")
  );
  if (connect) {
    connect.textContent = acpState.mounted?.phase === "error"
      ? t("acp_reconnect", "Reconnect")
      : acpState.mounted
      ? t("acp_disconnect", "Disconnect")
      : t("acp_connect", "Connect");
    connect.disabled = !selectedAgent() || acpState.connecting || acpState.mounted?.phase === "reconnecting";
    connect.hidden = !acpState.agents.length;
  }
  const configure = /** @type {HTMLElement | null} */ (
    document.querySelector("[data-acp-configure]")
  );
  if (configure) configure.hidden = Boolean(acpState.agents.length);
  const placeholder = /** @type {HTMLElement | null} */ (
    document.querySelector("[data-acp-placeholder]")
  );
  if (placeholder) placeholder.hidden = Boolean(acpState.mounted);
}

function selectedAgent() {
  return acpState.agents.find(agent => agent.id === acpState.agentId) || null;
}

function showNotice(message, error = false, sessionKey = acpState.mounted?.activeKey) {
  const text = String(message || "");
  if (!text) return false;
  const controller = acpState.mounted?.controller;
  if (controller && sessionKey) {
    try {
      controller.store.addNotice(sessionKey, { text, tone: error ? "error" : "info" });
    } catch (cause) {
      if (cause?.code === "SESSION_NOT_FOUND") return false;
      throw cause;
    }
    return true;
  }
  if (!error) return false;
  const placeholder = /** @type {HTMLElement | null} */ (
    document.querySelector("[data-acp-placeholder]")
  );
  if (!placeholder) return false;
  placeholder.textContent =
    text.length <= MAX_PLACEHOLDER_NOTICE_CHARS
      ? text
      : `${text.slice(0, MAX_PLACEHOLDER_NOTICE_CHARS - 1)}…`;
  placeholder.classList.add("danger");
  placeholder.setAttribute("role", "alert");
  placeholder.hidden = false;
  return true;
}

function clearPlaceholderError() {
  const placeholder = /** @type {HTMLElement | null} */ (
    document.querySelector("[data-acp-placeholder]")
  );
  if (!placeholder) return;
  placeholder.textContent = t(
    "acp_empty",
    "Connect an agent and open a session to begin.",
  );
  placeholder.classList.remove("danger");
  placeholder.removeAttribute("role");
}

function errorMessage(error) {
  if (error?.code === "AUTH_REQUIRED") return t("acp_auth_required", "Authentication required");
  if (error?.code === "INITIALIZE_REJECTED") {
    return t("acp_connection_failed", "Could not initialize the connection to the Agent.");
  }
  return error?.message || String(error || t("error", "Error"));
}

function readSavedUi(throwOnError = false) {
  try {
    const value = JSON.parse(window.localStorage.getItem(storageKey()) || "{}");
    return value && typeof value === "object" ? value : {};
  } catch (error) {
    if (throwOnError) throw error;
    return {};
  }
}

function restoreUiState() {
  const saved = readSavedUi();
  acpState.agentId = typeof saved.agent_id === "string" ? saved.agent_id : "";
  return saved;
}

function persistUiState(extra, throwOnError = false) {
  try {
    const saved = readSavedUi();
    window.localStorage.setItem(
      storageKey(),
      JSON.stringify({
        ...saved,
        agent_id: acpState.agentId,
        ...extra,
      }),
    );
  } catch (error) {
    if (throwOnError) throw error;
    // Workspace-local UI preference persistence is best effort.
  }
}

function savedSession(agentId) {
  const sessions = readSavedUi().sessions;
  return sessions && typeof sessions[agentId] === "string" ? sessions[agentId] : "";
}

function saveSession(agentId, sessionId) {
  const saved = readSavedUi();
  if (saved.sessions?.[agentId] === sessionId) return;
  const sessions = { ...(saved.sessions || {}) };
  if (sessionId) sessions[agentId] = sessionId;
  else delete sessions[agentId];
  persistUiState({ sessions });
}

function forgetSavedSession(agentId) {
  saveSession(agentId, undefined);
}

function savedModel(agentId) {
  const models = readSavedUi().models;
  if (
    !models ||
    typeof models !== "object" ||
    Array.isArray(models) ||
    !Object.hasOwn(models, agentId)
  ) {
    return undefined;
  }
  return validModelPreference(models[agentId]) ? models[agentId] : undefined;
}

function saveModel(agentId, value) {
  if (!validModelPreference(value)) return;
  const saved = readSavedUi(true);
  const existing =
    saved.models && typeof saved.models === "object" && !Array.isArray(saved.models)
      ? saved.models
      : {};
  if (existing[agentId] !== value) persistUiState({ models: { ...existing, [agentId]: value } }, true);
}

function validModelPreference(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_MODEL_PREFERENCE_LENGTH
  );
}

export {
  acpState,
  closeAcpDrawer,
  connectAcpAgent,
  currentReference,
  disconnectAcpAgent,
  getPromptGroups,
  initializeAcp,
  loadWorkbenchReference,
  openAcpDrawer,
};
