import { atomicFill } from "./table-fill.js";
import { setDisplayTimezone } from "./date-time.js";
import { beginFeedback, pageFeedback, savedContentPreview } from "./action-feedback.js";
import { watchOperation } from "./operation-feedback.js";
import { adminMode, esc, fmtDate, t } from "./shared.js";
import { applyDataTableControls, bindDataTableControls, renderDataTable, selectionColumn } from "./data-tables.js";
import { closeModalSurface, openModalSurface } from "./modal-surfaces.js";
import { applyDefaultDbToForm, formPayload, selectedAdapterValue, setAdapterChoice, syncAdapterDefaultDbControls, updateAdapterDefaults } from "./form-controls.js";
import { serveApi, serveEtag } from "./http.js";
import { encodeWorkspaceLocation } from "../app/workspace-location.js";
import { refreshWorkspace } from "../app/workspace-runtime.js";
import { renderJudgeProfiles } from "./judge-profiles.js";

const harborConfigState = {
  snapshot: null,
  acpSelection: new Set(),
  busy: false,
};
const activeConfigurationOperations = new Set();
let configurationMutationBusy = false;
const promptConfigState = {
  prompts: [],
  selectedId: "",
  renderedId: "",
  dirty: false,
};
const sessionSelections = new WeakMap();
let timezoneDirty = false;
let downloadPolicyDraft = null;
let downloadPolicyRevision = null;
let downloadPolicyBase = null;

function samePolicy(left, right) {
  return left && right && ["guest", "annotator", "admin"].every(role => left[role] === right[role]);
}

function configurationDirty() {
  return Boolean(promptConfigState.dirty || downloadPolicyDraft
    || timezoneDirty && timezoneDraft() !== (harborConfigState.snapshot?.timezone ?? null));
}

function renderDownloadPolicy() {
  const form = document.querySelector("[data-file-download-policy]");
  if (!form) return;
  const saved = harborConfigState.snapshot?.file_downloads;
  if (samePolicy(downloadPolicyDraft, saved)) downloadPolicyDraft = null;
  if (samePolicy(downloadPolicyBase, saved)) downloadPolicyRevision = serveEtag(harborConfigState.snapshot);
  const policy = downloadPolicyDraft || saved;
  let changed = false;
  for (const input of form.querySelectorAll('input[type="checkbox"]')) {
    input.disabled = harborConfigState.busy || !saved;
    input.checked = Boolean(policy?.[input.name]);
    if (saved && input.checked !== saved[input.name]) changed = true;
  }
  form.querySelector("button").disabled = harborConfigState.busy || !changed;
}

function bindDownloadPolicy(root) {
  const form = root.querySelector("[data-file-download-policy]");
  if (!form) return;
  form.addEventListener("change", () => {
    if (!downloadPolicyDraft) downloadPolicyBase = harborConfigState.snapshot?.file_downloads;
    downloadPolicyDraft = Object.fromEntries([...form.querySelectorAll("input")].map(input => [input.name, input.checked]));
    renderDownloadPolicy();
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (harborConfigState.busy || !downloadPolicyDraft) return;
    const feedback = beginFeedback("[data-download-policy-status]", { page: "config", key: "config:download-policy" });
    setConfigurationBusy(true);
    feedback.pending(t("saving", "Saving"));
    try {
      harborConfigState.snapshot = await serveApi("/api/config", {
        method: "PATCH", body: { file_downloads: downloadPolicyDraft }, ifMatch: downloadPolicyRevision,
      });
      downloadPolicyDraft = null;
      feedback.set(t("download_policy_saved", "Download permissions saved"));
    } catch (error) {
      if (await refreshConfigurationAfterConflict(error)) downloadPolicyBase = harborConfigState.snapshot.file_downloads;
      feedback.error(error);
    } finally {
      setConfigurationBusy(false);
    }
  });
}

function timezoneDraft() {
  return document.querySelector("[data-timezone-mode]")?.value === "local"
    ? null : (document.querySelector("[data-timezone-name]")?.value || "").trim();
}
function syncTimezoneControls() {
  const form = document.querySelector("[data-timezone-form]");
  if (!form) return;
  const local = form.querySelector("[data-timezone-mode]").value === "local";
  form.querySelector("[data-timezone-name-label]").hidden = local;
  const name = form.querySelector("[data-timezone-name]");
  name.required = !local;
  name.disabled = local || harborConfigState.busy;
  form.querySelector("[data-timezone-save]").disabled = harborConfigState.busy
    || !harborConfigState.snapshot || timezoneDraft() === (harborConfigState.snapshot.timezone ?? null);
}
function renderTimezoneConfiguration() {
  const form = document.querySelector("[data-timezone-form]");
  const snapshot = harborConfigState.snapshot;
  if (!form || !snapshot) return;
  if (!timezoneDirty) {
    form.querySelector("[data-timezone-mode]").value = snapshot.timezone ? "specific" : "local";
    form.querySelector("[data-timezone-name]").value = snapshot.timezone || snapshot.effective_timezone || "UTC";
  }
  form.querySelector("[data-timezone-effective]").textContent = `${t("timezone_effective", "Effective timezone")}: ${snapshot.effective_timezone || "-"}`;
  // This document adopts a new display timezone only after its own successful save.
  syncTimezoneControls();
}
function bindTimezoneConfiguration(root) {
  const form = root.querySelector("[data-timezone-form]");
  if (!form) return;
  const zones = new Set(["UTC", ...(Intl.supportedValuesOf?.("timeZone") || [])]);
  form.querySelector("datalist").innerHTML = [...zones].map(zone => `<option value="${esc(zone)}"></option>`).join("");
  form.addEventListener("input", () => { timezoneDirty = true; syncTimezoneControls(); });
  form.addEventListener("change", () => { timezoneDirty = true; syncTimezoneControls(); });
  form.addEventListener("submit", saveTimezone);
}
async function saveTimezone(event) {
  event.preventDefault();
  if (harborConfigState.busy || !adminMode()) return;
  const timezone = timezoneDraft();
  const feedback = beginFeedback("[data-timezone-status]", { page: "config", key: "config:timezone" });
  if (timezone !== null) {
    try { new Intl.DateTimeFormat("en", { timeZone: timezone }); }
    catch { feedback.set(t("timezone_invalid", "Choose a valid IANA timezone."), true); return; }
  }
  setConfigurationBusy(true);
  feedback.pending(t("saving", "Saving"));
  try {
    const payload = await serveApi("/api/config", {
      method: "PATCH", body: { timezone }, ifMatch: true, etagKey: "/api/config",
    });
    harborConfigState.snapshot = payload;
    setDisplayTimezone(payload.effective_timezone);
    timezoneDirty = false;
    renderTimezoneConfiguration();
    feedback.set(t("timezone_saved", "Display timezone saved"));
  } catch (error) {
    await refreshConfigurationAfterConflict(error);
    renderTimezoneConfiguration();
    feedback.error(error);
  } finally {
    setConfigurationBusy(false);
    syncTimezoneControls();
  }
}

function setAcpAgentFormStatus(message = "", error = false) {
  const feedback = beginFeedback("[data-acp-agent-form-status]", { key: "config:agent-form" });
  if (message) feedback.set(message, error);
  else feedback.clear();
}
async function initializeConfiguration() {
  if (!adminMode()) return false;
  bindConfigurationActions();
  await refreshHarborConfig();
  return true;
}
async function refreshHarborConfig() {
  const activeCell = document.activeElement?.matches?.("[data-table-column-key]")
    ? {
        tableId: document.activeElement.closest?.("[data-table-id]")?.dataset?.tableId,
        rowKey: document.activeElement.closest?.("[data-table-row-key]")?.dataset?.tableRowKey,
        columnKey: document.activeElement.dataset.tableColumnKey,
      }
    : null;
  setConfigurationBusy(true);
  const feedback = pageFeedback("[data-config-page-status]");
  feedback.pending(t("loading", "Loading"));
  try {
    const [configPayload, promptPayload] = await Promise.all([
      serveApi("/api/config"),
      serveApi("/api/prompts"),
    ]);
    harborConfigState.snapshot = configPayload;
    updateAdapterDefaults(configPayload?.adapter_defaults);
    promptConfigState.prompts = Array.isArray(promptPayload) ? promptPayload : [];
    if (!promptConfigState.prompts.some(prompt => prompt.id === promptConfigState.selectedId)) {
      promptConfigState.selectedId = promptConfigState.prompts[0]?.id || "";
      promptConfigState.dirty = false;
      promptConfigState.renderedId = "";
    }
    const knownAgents = new Set((harborConfigState.snapshot?.acp_agents || []).map(agent => agent.id));
    Array.from(harborConfigState.acpSelection).forEach(id => {
      if (!knownAgents.has(id)) harborConfigState.acpSelection.delete(id);
    });
    renderHarborConfiguration();
    if (activeCell?.tableId && activeCell.rowKey && activeCell.columnKey) {
      const cells = Array.from(document.querySelectorAll("[data-table-column-key]"));
      cells.find(cell => (
        cell.dataset.tableColumnKey === activeCell.columnKey
        && cell.closest?.("[data-table-id]")?.dataset?.tableId === activeCell.tableId
        && cell.closest?.("[data-table-row-key]")?.dataset?.tableRowKey === activeCell.rowKey
      ))?.focus?.();
    }
    setConfigurationBusy(false);
    feedback.clear();
    return true;
  } catch (error) {
    setConfigurationBusy(false);
    feedback.error(error);
    return false;
  }
}
async function refreshConfigurationAfterConflict(error, resource = "config") {
  if (error?.status !== 412) return;
  // Refresh revisions without replacing a mounted editor or its draft.
  try {
    const payload = await serveApi(`/api/${resource}`);
    if (resource === "prompts") promptConfigState.prompts = Array.isArray(payload) ? payload : [];
    else {
      harborConfigState.snapshot = payload;
      updateAdapterDefaults(payload?.adapter_defaults);
      error.savedContent = savedContentPreview("config", JSON.stringify(payload, null, 2));
      error.onEditorCancel = renderHarborConfiguration;
    }
    return true;
  } catch (refreshError) {
    error.message += ` (${t("feedback_conflict_refresh_failed", "Could not load the current saved version")}: ${refreshError.message})`;
    return false;
  }
}
async function showPromptConflict(error, prompt, feedback) {
  const refreshed = await refreshConfigurationAfterConflict(error, "prompts");
  const current = refreshed && promptConfigState.prompts.find(item => item.id === prompt.id);
  feedback.error(error, {
    details: current ? [savedContentPreview(current.filename, current.content)] : [],
  });
}
function acpAgentColumns() {
  const snapshot = harborConfigState.snapshot;
  const fill = field => async changes => {
    const args = field === "args" ? parseAcpArgs(changes[0].value) : null;
    const values = new Map(changes.map(({ row, value }) => [row.id, args ?? value]));
    const result = await atomicFill(changes.length, () => mutateAcpAgents({ action: "fill", field, values, snapshot }));
    if (result.error) return result;
    if (field === "id") {
      for (const [id, value] of values) if (harborConfigState.acpSelection.delete(id)) harborConfigState.acpSelection.add(value);
    }
    return result;
  };
  return [
    selectionColumn({
      key: "__acp_agent_select",
      selectionKey: agent => agent.id,
      selectionSet: () => harborConfigState.acpSelection,
      rowAriaLabel: id => `${t("select_row", "Select row")}: ${id}`,
    }),
    { key: "id", label: t("acp_agent", "Agent"), valueType: "identity", sortable: true, value: agent => agent.id, edit: { unique: true, occupied: () => snapshot.acp_agents.map(a => a.id), commitFill: fill("id"), value: agent => agent.id, commit: (agent, value) => updateAcpAgent(agent, { agent_id: value }) } },
    { key: "title", label: t("name", "Name"), valueType: "text", value: agent => agent.title, edit: { commitFill: fill("title"), value: agent => agent.title, commit: (agent, value) => updateAcpAgent(agent, { title: value }) } },
    { key: "command", label: t("serve_acp_command", "Executable"), valueType: "path", value: agent => agent.command, edit: { commitFill: fill("command"), value: agent => agent.command, commit: (agent, value) => updateAcpAgent(agent, { command: value }) } },
    { key: "args", label: t("serve_acp_args", "Arguments (JSON)"), valueType: "text", value: agent => JSON.stringify(agent.args || []), edit: { commitFill: fill("args"), value: agent => JSON.stringify(agent.args || []), commit: (agent, value) => updateAcpAgent(agent, { args: parseAcpArgs(value) }) } },
    { key: "status", label: t("status", "Status"), valueType: "status", value: agent => agent.connected ? t("serve_acp_connected", "Connected") : t("serve_acp_idle", "Not connected"), html: agent => `<span class="acp-config-status${agent.connected ? " connected" : ""}">${esc(agent.connected ? t("serve_acp_connected", "Connected") : t("serve_acp_idle", "Not connected"))}</span>` },
  ];
}
async function choosePathSourceFiles(button) {
  if (!adminMode()) return;
  const form = button?.closest?.("[data-source-add-form]");
  const field = form?.querySelector?.("[name=\"path\"]");
  if (!field) return;
  const feedback = beginFeedback(form, { page: "config", key: "config:path-picker" });
  try {
    const payload = await serveApi("/api/path-selections", {
      method: "POST",
      body: { multiple: form.dataset.sourceKind !== "trial" }
    });
    const paths = Array.isArray(payload?.paths) ? payload.paths.map(path => String(path || "").trim()).filter(Boolean) : [];
    if (!paths.length) return;
    field.value = paths.join("\n");
    clearSessionPicker(form);
    feedback.set(t("serve_path_picker_selected", "Path selection updated"));
  } catch (error) {
    const message = error.message || String(error);
    feedback.set(message, true);
  }
}
function renderHarborConfiguration() {
  renderJudgeProfiles({ configuration: harborConfigState.snapshot?.judge, async save(judge) {
    try {
      harborConfigState.snapshot = await serveApi("/api/config", { method: "PATCH", body: { judge }, ifMatch: true, etagKey: "/api/config" });
      renderHarborConfiguration();
    } catch (error) { await refreshConfigurationAfterConflict(error); throw error; }
  } });
  renderTimezoneConfiguration();
  renderAcpAgentConfiguration();
  renderPromptConfiguration();
  syncConfigurationBusy();
}
function renderAcpAgentConfiguration() {
  const root = document.querySelector("[data-acp-agent-config]");
  if (!root) return;
  const agents = harborConfigState.snapshot?.acp_agents || [];
  const columns = acpAgentColumns();
  const rows = applyDataTableControls("acp-agent-registry", agents, columns);
  root.innerHTML = renderDataTable({
    tableId: "acp-agent-registry",
    columns,
    rows,
    rowKey: agent => agent.id,
    emptyText: t("serve_acp_empty", "No ACP agents configured"),
  });
  bindDataTableControls(root, {
    tableId: "acp-agent-registry",
    columns,
    rows,
    rowKey: agent => agent.id,
    onChange: renderAcpAgentConfiguration,
    onSelectionChange: renderAcpAgentConfiguration,
  });
  const count = document.querySelector("[data-acp-agent-count]");
  if (count) count.textContent = `${agents.length}`;
  const remove = document.querySelector("[data-acp-remove-agents]");
  if (remove) {
    remove.disabled = harborConfigState.acpSelection.size < 1;
    remove.textContent = harborConfigState.acpSelection.size
      ? `${t("serve_remove_selected_agents", "Remove selected")} (${harborConfigState.acpSelection.size})`
      : t("serve_remove_selected_agents", "Remove selected");
  }
}
function selectedPromptAsset() {
  return promptConfigState.prompts.find(prompt => prompt.id === promptConfigState.selectedId) || null;
}
function renderPromptConfiguration() {
  const list = document.querySelector("[data-prompt-config-list]");
  const editor = document.querySelector("[data-prompt-content]");
  if (!list || !editor) return;
  list.innerHTML = promptConfigState.prompts.map(prompt => `
    <button type="button" class="${prompt.id === promptConfigState.selectedId ? "active" : ""}" data-prompt-select="${esc(prompt.id)}" aria-pressed="${prompt.id === promptConfigState.selectedId ? "true" : "false"}">
      <strong>${esc(prompt.title)}</strong><code>${esc(prompt.filename)}</code>
    </button>`).join("");
  const prompt = selectedPromptAsset();
  if (promptConfigState.renderedId !== prompt?.id || !promptConfigState.dirty) {
    editor.value = prompt?.content || "";
    promptConfigState.renderedId = prompt?.id || "";
  }
  editor.disabled = !prompt;
  const filename = document.querySelector("[data-prompt-filename]");
  if (filename) filename.textContent = prompt ? `prompts/${prompt.filename}` : "—";
  const origin = document.querySelector("[data-prompt-origin]");
  if (origin) origin.textContent = prompt?.customized
    ? t("serve_prompt_override", "Workspace override")
    : t("serve_prompt_default", "Repository default");
  const count = document.querySelector("[data-prompt-asset-count]");
  if (count) count.textContent = `${promptConfigState.prompts.length}`;
  const save = document.querySelector("[data-prompt-save]");
  if (save) save.disabled = !prompt || !promptConfigState.dirty || !String(editor.value || "").trim();
  const reset = document.querySelector("[data-prompt-reset]");
  if (reset) reset.disabled = !prompt?.customized;
}
function setConfigurationBusy(busy) {
  configurationMutationBusy = Boolean(busy);
  syncConfigurationBusyState();
}
function syncConfigurationBusyState() {
  harborConfigState.busy = configurationMutationBusy || activeConfigurationOperations.size > 0;
  syncConfigurationBusy();
}
function syncConfigurationBusy() {
  const root = document.querySelector("[data-config-page]");
  if (!root) return;
  root.setAttribute("aria-busy", harborConfigState.busy ? "true" : "false");
  root.querySelectorAll("button,input,select,textarea").forEach(control => {
    if (control.closest("[data-table-cell-editor]") && !harborConfigState.busy) return;
    if (harborConfigState.busy) {
      if (!Object.prototype.hasOwnProperty.call(control.dataset, "configPreviousDisabled")) {
        control.dataset.configPreviousDisabled = control.disabled ? "true" : "false";
      }
      control.disabled = true;
    } else if (Object.prototype.hasOwnProperty.call(control.dataset, "configPreviousDisabled")) {
      control.disabled = control.dataset.configPreviousDisabled === "true";
      delete control.dataset.configPreviousDisabled;
    }
  });
  syncTimezoneControls();
  renderDownloadPolicy();
}
function bindConfigurationActions() {
  const root = document.querySelector("[data-config-page]");
  if (!root || root.dataset.configBound === "true") return;
  root.dataset.configBound = "true";
  bindDownloadPolicy(root);
  bindTimezoneConfiguration(root);
  bindConfigurationSourceControls(root);
  root.querySelector("[data-acp-agent-form-open]")?.addEventListener("click", openAcpAgentForm);
  root.querySelector("[data-acp-agent-form]")?.addEventListener("submit", addAcpAgent);
  root.querySelector("[data-acp-agent-form-cancel]")?.addEventListener("click", () => closeAcpAgentForm());
  const acpAgentPanel = root.querySelector("[data-acp-agent-form-panel]");
  acpAgentPanel?.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    closeAcpAgentForm();
  });
  root.querySelector("[data-acp-remove-agents]")?.addEventListener("click", removeSelectedAcpAgents);
  root.querySelector("[data-prompt-config-list]")?.addEventListener("click", selectPromptAsset);
  root.querySelector("[data-prompt-content]")?.addEventListener("input", () => {
    promptConfigState.dirty = true;
    renderPromptConfiguration();
  });
  root.querySelector("[data-prompt-save]")?.addEventListener("click", savePromptAsset);
  root.querySelector("[data-prompt-reset]")?.addEventListener("click", resetPromptAsset);
  root.removeAttribute("inert");
}
function bindConfigurationSourceControls(root) {
  root.querySelectorAll("[data-source-add-form]").forEach(form => {
    form.addEventListener("submit", event => {
      event.preventDefault();
      void submitServeSourceForm(form);
    });
    const adapter = form.querySelector('[name="adapter"]');
    const db = form.querySelector('[name="db"]');
    adapter?.addEventListener("change", () => {
      applyDefaultDbToForm(form, { force: true });
      syncAdapterDefaultDbControls(form);
      clearSessionPicker(form);
    });
    db?.addEventListener("input", () => { syncAdapterDefaultDbControls(form); clearSessionPicker(form); });
    form.querySelector('[name="path"]')?.addEventListener("input", () => clearSessionPicker(form));
    form.querySelector("[data-adapter-default-db-save]")?.addEventListener("click", () => {
      void saveAdapterDefaultDb(form, db?.value || "");
    });
    form.querySelector("[data-adapter-default-db-clear]")?.addEventListener("click", () => {
      void saveAdapterDefaultDb(form, "");
    });
    syncAdapterDefaultDbControls(form);
  });
  root.querySelectorAll("[data-path-picker]").forEach(button => {
    button.addEventListener("click", event => {
      event.preventDefault();
      void choosePathSourceFiles(button);
    });
  });
  root.querySelectorAll("[data-session-inspect]").forEach(button => {
    button.addEventListener("click", event => {
      event.preventDefault();
      void inspectSourceSessions(button.closest("[data-source-add-form]"));
    });
  });
  root.querySelectorAll("[data-session-picker]").forEach(picker => {
    picker.addEventListener("click", event => {
      const button = event.target?.closest?.("[data-session-add-selected]");
      if (!button) return;
      event.preventDefault();
      void addSelectedSessions(button.closest("[data-source-add-form]"));
    });
  });
}
async function saveAdapterDefaultDb(form, path) {
  const adapter = selectedAdapterValue(form);
  if (!adapter) return false;
  const feedback = beginFeedback(form, { page: "config", key: `config:default:${adapter}` });
  try {
    await serveApi("/api/config");
    const payload = await serveApi("/api/config", {
      method: "PATCH",
      body: { adapter_defaults: { [adapter]: String(path || "").trim() || null } },
      ifMatch: true,
      etagKey: "/api/config",
    });
    harborConfigState.snapshot = payload;
    updateAdapterDefaults(payload?.adapter_defaults);
    document.querySelectorAll('select[name="adapter"] option').forEach(option => {
      const value = payload?.adapter_defaults?.[option.value] || "";
      if (value) option.setAttribute("data-default-db", value);
      else option.removeAttribute("data-default-db");
    });
    document.querySelectorAll('[data-source-add-form][data-source-kind="db"]').forEach(candidate => {
      if (selectedAdapterValue(candidate) === adapter) applyDefaultDbToForm(candidate, { force: true });
      syncAdapterDefaultDbControls(candidate);
    });
    feedback.set(path
      ? t("serve_adapter_default_db_saved", "Adapter default DB saved")
      : t("serve_adapter_default_db_cleared", "Adapter default DB cleared"));
    return true;
  } catch (error) {
    feedback.set(error.message || String(error), true);
    syncAdapterDefaultDbControls(form);
    return false;
  }
}
function openAcpAgentForm(event) {
  if (!adminMode()) return false;
  const panel = document.querySelector("[data-acp-agent-form-panel]");
  const form = panel?.querySelector("[data-acp-agent-form]");
  form?.reset?.();
  setAcpAgentFormStatus();
  return openModalSurface(panel, {
    opener: event?.currentTarget,
    bodyClass: "acp-agent-form-open",
    focusTarget: panel?.querySelector('[name="agent_id"]'),
    onRequestClose: closeAcpAgentForm,
  });
}
function closeAcpAgentForm(options = {}) {
  return closeModalSurface(
    document.querySelector("[data-acp-agent-form-panel]"),
    options,
  );
}
function parseAcpArgs(value) {
  let parsed;
  try {
    parsed = JSON.parse(String(value || ""));
  } catch {
    throw new Error(t("serve_acp_args_invalid", "Arguments must be a JSON array of strings"));
  }
  if (!Array.isArray(parsed) || !parsed.every(item => typeof item === "string")) {
    throw new Error(t("serve_acp_args_invalid", "Arguments must be a JSON array of strings"));
  }
  return parsed;
}
async function mutateAcpAgents(body) {
  setConfigurationBusy(true);
  try {
    let agents = ((body.snapshot || harborConfigState.snapshot)?.acp_agents || []).map(agent => ({
      id: agent.id,
      title: agent.title,
      command: agent.command,
      args: agent.args || [],
    }));
    if (body.action === "fill") {
      for (const agent of agents) if (body.values.has(agent.id)) agent[body.field] = body.values.get(agent.id);
    } else if (body.action === "delete") {
      const removed = new Set(body.agent_ids || []);
      agents = agents.filter(agent => !removed.has(agent.id));
    } else {
      const next = { id: body.agent_id, title: body.title, command: body.command, args: body.args || [] };
      const originalId = body.original_id || body.agent_id;
      const index = agents.findIndex(agent => agent.id === originalId);
      if (index >= 0) agents[index] = next;
      else agents.push(next);
    }
    harborConfigState.snapshot = await serveApi("/api/config", {
      method: "PATCH",
      body: { acp_agents: agents },
      ifMatch: body.snapshot ? serveEtag(body.snapshot) : true,
      etagKey: "/api/config",
    });
    setConfigurationBusy(false);
    return harborConfigState.snapshot;
  } catch (error) {
    setConfigurationBusy(false);
    await refreshConfigurationAfterConflict(error);
    throw error;
  }
}
async function addAcpAgent(event) {
  event.preventDefault();
  if (!adminMode()) return;
  const feedback = beginFeedback("[data-acp-agent-form-status]", { key: "config:agent-form" });
  const fields = formPayload(event.currentTarget);
  const agentId = String(fields.agent_id || "").trim();
  const title = String(fields.title || "").trim();
  const command = String(fields.command || "").trim();
  if (!agentId || !title || !command) {
    feedback.set(t("required", "Required"), true);
    return;
  }
  try {
    feedback.pending();
    await mutateAcpAgents({ action: "upsert", agent_id: agentId, title, command, args: parseAcpArgs(fields.args) });
    renderAcpAgentConfiguration();
    feedback.clear();
    closeAcpAgentForm();
  } catch (error) {
    feedback.set(error.message || String(error), true);
  }
}
async function updateAcpAgent(agent, changes) {
  const next = {
    agent_id: String(changes.agent_id ?? agent.id).trim(),
    title: String(changes.title ?? agent.title).trim(),
    command: String(changes.command ?? agent.command).trim(),
    args: Array.isArray(changes.args) ? changes.args : (agent.args || []),
  };
  if (!next.agent_id || !next.title || !next.command) throw new Error(t("required", "Required"));
  try {
    await mutateAcpAgents({ action: "upsert", original_id: agent.id, ...next });
    if (next.agent_id !== agent.id && harborConfigState.acpSelection.delete(agent.id)) harborConfigState.acpSelection.add(next.agent_id);
    renderAcpAgentConfiguration();
    return { rowKey: next.agent_id };
  } catch (error) {
    throw error;
  }
}
async function removeSelectedAcpAgents() {
  const agentIds = Array.from(harborConfigState.acpSelection);
  if (!agentIds.length || !window.confirm(t("serve_acp_remove_confirm", "Remove selected ACP agents? Connected processes will be stopped."))) return;
  const feedback = beginFeedback('[aria-labelledby="acp-agents-title"]', { page: "config" });
  try {
    feedback.pending();
    await mutateAcpAgents({ action: "delete", agent_ids: agentIds });
    harborConfigState.acpSelection.clear();
    renderAcpAgentConfiguration();
    feedback.set();
  } catch (error) {
    feedback.set(error.message || String(error), true);
  }
}
function selectPromptAsset(event) {
  const button = event.target.closest?.("[data-prompt-select]");
  if (!button) return;
  const nextId = String(button.dataset.promptSelect || "");
  if (!nextId || nextId === promptConfigState.selectedId) return;
  if (promptConfigState.dirty && !window.confirm(t("serve_prompt_discard_confirm", "Discard unsaved prompt changes?"))) return;
  promptConfigState.selectedId = nextId;
  promptConfigState.dirty = false;
  promptConfigState.renderedId = "";
  renderPromptConfiguration();
}
function replacePromptAsset(prompt) {
  const index = promptConfigState.prompts.findIndex(item => item.id === prompt.id);
  if (index >= 0) promptConfigState.prompts[index] = prompt;
}
async function savePromptAsset() {
  const prompt = selectedPromptAsset();
  const content = document.querySelector("[data-prompt-content]")?.value || "";
  if (!prompt || !String(content).trim()) return;
  const feedback = beginFeedback('[aria-labelledby="prompt-assets-title"]', { page: "config", key: `config:prompt:${prompt.id}` });
  try {
    setConfigurationBusy(true);
    feedback.pending();
    const payload = await serveApi(`/api/prompts/${encodeURIComponent(prompt.id)}`, {
      method: "PUT",
      body: { content },
      ifMatch: prompt.revision,
    });
    replacePromptAsset(payload);
    promptConfigState.dirty = false;
    setConfigurationBusy(false);
    renderPromptConfiguration();
    feedback.set();
  } catch (error) {
    setConfigurationBusy(false);
    await showPromptConflict(error, prompt, feedback);
  }
}
async function resetPromptAsset() {
  const prompt = selectedPromptAsset();
  if (!prompt?.customized || !window.confirm(t("serve_prompt_reset_confirm", "Remove this workspace override and restore the repository default?"))) return;
  const feedback = beginFeedback('[aria-labelledby="prompt-assets-title"]', { page: "config", key: `config:prompt:${prompt.id}` });
  try {
    setConfigurationBusy(true);
    const payload = await serveApi(`/api/prompts/${encodeURIComponent(prompt.id)}/override`, {
      method: "DELETE",
      ifMatch: prompt.revision,
    });
    replacePromptAsset(payload);
    promptConfigState.dirty = false;
    setConfigurationBusy(false);
    renderPromptConfiguration();
    feedback.set();
  } catch (error) {
    setConfigurationBusy(false);
    await showPromptConflict(error, prompt, feedback);
  }
}
async function pollConfigurationOperation(operationId, sourceForm = null, feedback = null, committed = false) {
  if (!operationId) return;
  feedback ||= beginFeedback(sourceForm || '[aria-labelledby="trajectory-ingestion-title"]', {
    key: `config:operation:${operationId}`, page: "config",
  });
  const currentDraft = () => sourceForm ? JSON.stringify([...sourceForm.querySelectorAll("[name]")].map(field => [field.name, field.value])) : null;
  const submittedValues = currentDraft();
  await watchOperation(operationId, {
    feedback, committed,
    showProgress: sourceForm?.dataset.sourceKind !== "trial",
    onProgress(operation) {
      if (operation.kind !== "trial-import" || !operation.item_progress) return;
      const { phase, completed, total } = operation.item_progress;
      feedback.pending(phase === "reading" ? `${t("trial_import_reading", "Reading records")} · ${completed}`
        : `${t("trial_import_saving", "Saving Trials")} · ${completed}/${total}`);
    },
    onBusy(busy) {
      if (busy) activeConfigurationOperations.add(operationId);
      else activeConfigurationOperations.delete(operationId);
      syncConfigurationBusyState();
    },
    async onComplete(operation) {
      if (operation.kind === "source-discovery" || operation.kind === "trial-import") await refreshWorkspace("catalog");
      if (committed && !await refreshHarborConfig()) throw new Error(t("feedback_refresh_failed", "Saved, but workspace refresh failed"));
      if (sourceForm) {
        renderSourceImportResults(sourceForm, operation);
        const counts = operation.successes?.[0]?.counts;
        if (counts && (counts.failed || counts.conflict)) return;
        const results = sourceImportResults(operation);
        const failures = results.filter(result => result.status === "error");
        const draftUnchanged = currentDraft() === submittedValues;
        if (draftUnchanged && operation.state !== "failed" && !failures.length && !(operation.failures || []).length) {
          sourceForm.reset();
          clearSessionPicker(sourceForm);
        } else if (draftUnchanged && sourceForm.dataset.sourceKind === "path" && failures.length) {
          sourceForm.querySelector('[name="path"]').value = failures.map(result => result.input || result.path || result.item?.path || "").filter(Boolean).join("\n");
        }
        const failedIds = new Set(failures.map(result => result.item?.session_id || result.session_id).filter(Boolean));
        if (failedIds.size) {
          sessionSelections.set(sourceForm, failedIds);
          const picker = sourceForm.querySelector("[data-session-picker]");
          picker?.querySelectorAll('[data-table-row-select]').forEach(input => { input.checked = failedIds.has(input.dataset.tableRowSelect); });
          if (picker) updateSessionSelectedCount(picker, sourceForm);
        }
        if (sourceForm.dataset.sourceKind === "db") syncAdapterDefaultDbControls(sourceForm);
      }
    },
  });
}
async function submitServeSourceForm(form) {
  if (!adminMode()) return;
  if (form?.dataset?.sourceKind === "db") applyDefaultDbToForm(form);
  const body = formPayload(form);
  const kind = form.dataset.sourceKind;
  if (!kind) return;
  const sourceValue = String(body[kind === "trial" ? "path" : kind] || "").trim();
  if (!sourceValue) return;
  const feedback = beginFeedback(form, { page: "config" });
  try {
    setConfigurationBusy(true);
    feedback.pending();
    renderSourceImportResults(form, {});
    const path = kind === "trial" ? "/api/trial-import-operations" : "/api/source-import-operations";
    const payload = await serveApi(path, { method: "POST", body });
    setConfigurationBusy(false);
    if (payload?.id) pollConfigurationOperation(payload.id, form, feedback);
    renderSourceImportResults(form, payload);

  } catch (error) {
    setConfigurationBusy(false);
    feedback.error(error);
  }
}
function sourceImportResults(payload) {
  let results = Array.isArray(payload?.import_results)
    ? payload.import_results
    : Array.isArray(payload?.result?.import_results)
    ? payload.result.import_results
    : [];
  if (!results.length && ["source-import", "trial-import"].includes(payload?.kind)) {
    results = [
      ...(Array.isArray(payload?.successes) ? payload.successes : []),
      ...(Array.isArray(payload?.failures) ? payload.failures : []),
    ].sort((left, right) => Number(left?.index || 0) - Number(right?.index || 0));
  }
  return results;
}
function renderSourceImportResults(form, payload) {
  const target = form.querySelector("[data-source-import-results]");
  if (!target) return;
  if (payload.kind === "trial-import" && payload.successes?.length) {
    const { counts, diagnostics, diagnostics_omitted, job_name } = payload.successes[0];
    const href = encodeWorkspaceLocation("home", { state: { query: { jobs: [job_name] } } });
    const summary = Object.entries(counts).map(([key, count]) => `${esc(t("trial_import_" + key, key))} ${count}`).join(" · ");
    target.hidden = false;
    target.innerHTML = `<strong>${esc(job_name)}</strong>${counts.added || counts.skipped ? `<a data-workspace-route="home" href="${esc(href)}">${esc(t("trial_import_open", "Open batch"))}</a>` : ""}
      <p class="copy">${summary}</p>${diagnostics_omitted ? `<p>${esc(t("trial_import_omitted", "Additional diagnostics omitted"))} · ${diagnostics_omitted}</p>` : ""}${diagnostics.length ? `<ol class="source-import-results">${diagnostics.map(item =>
        `<li>${item.position == null ? "" : `<code>#${item.position} ${esc(item.id ?? "")}</code>`}<span class="${item.kind === "warning" ? "copy" : "danger"}">${esc(item.message)}</span></li>`).join("")}</ol>` : ""}`;
    return;
  }
  const results = sourceImportResults(payload);
  target.hidden = !results.length;
  target.innerHTML = results.length ? `<strong>${esc(t("serve_import_results", "Import results"))}</strong><ol class="source-import-results">${results.map(result => {
    const item = result.item || {};
    const input = result.input || result.path || (typeof item === "string" ? item : item.path) || item.db || item.session_id || "";
    const failed = result.status === "error";
    return `<li><code>${esc(input)}</code><span class="${failed ? "danger" : "copy"}">${esc(failed ? result.error || t("serve_import_failed", "Import failed") : t("serve_imported", "Imported"))}</span></li>`;
  }).join("")}</ol>` : "";
}
async function inspectSourceSessions(form) {
  if (!adminMode()) return;
  if (!form) return;
  applyDefaultDbToForm(form);
  const body = formPayload(form);
  const kind = form.dataset.sourceKind === "db" ? "db" : "path";
  const path = String(body[kind] || "").trim();
  if (!path) return;
  clearSessionPicker(form);
  const requestId = form.dataset.sessionInspection;
  const picker = form.querySelector("[data-session-picker]");
  const feedback = beginFeedback(form, { page: "config", key: `config:inspect:${form.dataset.sourceKind}` });
  try {
    feedback.pending(t("serve_inspect_sessions", "Inspect sessions"));
    const payload = await serveApi("/api/session-inspections", {
      method: "POST",
      body: {
        [kind]: path,
        adapter: selectedAdapterValue(form)
      }
    });
    if (form.dataset.sessionInspection !== requestId) return;
    if (payload?.adapter) setAdapterChoice(form, payload.adapter);
    syncAdapterDefaultDbControls(form);
    renderSessionPicker(form, payload);
    feedback.set(t("serve_latest_snapshots", "Latest snapshots"));
  } catch (error) {
    if (form.dataset.sessionInspection !== requestId) return;
    feedback.set(error.message || String(error), true);
  }
}
function clearSessionPicker(form) {
  form.dataset.sessionInspection = String(Number(form.dataset.sessionInspection || 0) + 1);
  sessionSelections.delete(form);
  delete form.dataset.inspectedPath;
  delete form.dataset.inspectedAdapter;
  delete form.dataset.sessionSelectionRequired;
  const picker = form.querySelector("[data-session-picker]");
  if (picker) { picker.hidden = true; picker.innerHTML = ""; }
}
function renderSessionPicker(form, payload, selection = new Set()) {
  const picker = form.querySelector("[data-session-picker]");
  if (!picker) return;
  const sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];
  sessionSelections.set(form, selection);
  form.dataset.inspectedPath = payload?.db || payload?.path || "";
  form.dataset.inspectedAdapter = payload?.adapter || "";
  form.dataset.sessionSelectionRequired = String(payload?.selection_required !== false);
  picker.hidden = false;
  const warnings = Array.isArray(payload?.warnings) ? payload.warnings : [];
  const diagnostics = warnings.length ? `<ul class="copy danger" data-session-diagnostics>${warnings.map(warning => `<li>${esc(warning)}</li>`).join("")}</ul>` : "";
  if (!sessions.length) {
    picker.innerHTML = `<div class="db-picker-head"><strong>${esc(t("serve_sessions", "Sessions"))}</strong><span>${esc(t("serve_no_sessions", "No sessions found"))}</span></div>${diagnostics}`;
    return;
  }
  const adapterLabel = payload?.inferred ? t("serve_adapter_inferred", "Adapter inferred") : t("serve_adapter_selected", "Adapter selected");
  const columns = [
    selectionColumn({
      key: "__db_session_select",
      selectionKey: session => String(session?.session_id || ""),
      selectionSet: () => selection,
      rowAriaLabel: id => `${t("select_row", "Select row")}: ${id}`,
    }),
    { key: "index", label: "#", valueType: "number", numeric: true, value: session => session?.index ?? "-" },
    { key: "session_id", label: t("session", "Session"), valueType: "identity", value: session => session?.session_id || "-", html: session => `<code>${esc(session?.session_id || "-")}</code>` },
    { key: "updated_at_ms", label: t("serve_session_updated", "Updated"), valueType: "datetime", value: session => session?.updated_at_ms, format: fmtDate },
    { key: "name", label: t("serve_session_name", "Name"), valueType: "text", value: session => session?.name || "-" },
  ];
  const visible = applyDataTableControls("db-sessions", sessions, columns);
  picker.innerHTML = `
    <div class="db-picker-head">
      <div><strong>${esc(t("serve_sessions", "Sessions"))}</strong><span>${esc(adapterLabel)}: ${esc(payload?.adapter || "-")}</span></div>
      <div class="db-picker-actions">
        <span data-session-selected-count>0 ${esc(t("serve_selected_count", "selected"))}</span>
        <button class="action-button primary" type="button" data-session-add-selected disabled>${esc(t("serve_add_selected", "Add selected"))}</button>
      </div>
    </div>
    ${diagnostics}
    <div class="db-session-table-wrap">${renderDataTable({
      tableId: "db-sessions",
      columns,
      rows: visible,
      rowKey: session => session?.session_id || "",
      tableClass: "db-session-table",
    })}</div>
  `;
  bindDataTableControls(picker, {
    tableId: "db-sessions", columns, rows: visible,
    onChange: () => renderSessionPicker(form, payload, selection),
    onSelectionChange: () => updateSessionSelectedCount(picker, form),
  });
  updateSessionSelectedCount(picker, form);
}
function selectedSessionIds(form) {
  return Array.from(sessionSelections.get(form) || []);
}
function updateSessionSelectedCount(picker, form = picker?.closest?.("[data-source-add-form]")) {
  const count = sessionSelections.get(form)?.size || 0;
  const target = picker.querySelector("[data-session-selected-count]");
  if (target) target.textContent = `${count} ${t("serve_selected_count", "selected")}`;
  const addButton = picker.querySelector("[data-session-add-selected]");
  if (addButton) addButton.disabled = count < 1;
}
async function addSelectedSessions(form) {
  if (!adminMode()) return;
  if (!form) return;
  const feedback = beginFeedback(form, { page: "config" });
  const sessionIds = selectedSessionIds(form);
  if (!sessionIds.length) {
    feedback.set(t("serve_select_sessions", "Select sessions"), true);
    return;
  }
  const body = formPayload(form);
  try {
    setConfigurationBusy(true);
    feedback.pending();
    renderSourceImportResults(form, {});
    const payload = await serveApi("/api/source-import-operations", {
      method: "POST",
      body: {
        [form.dataset.sourceKind === "db" ? "db" : "path"]: form.dataset.inspectedPath,
        adapter: form.dataset.inspectedAdapter || selectedAdapterValue(form),
        ...(form.dataset.sessionSelectionRequired === "false" ? {} : { session_ids: sessionIds }),
        alias: body.alias
      }
    });
    setConfigurationBusy(false);
    if (payload?.id) pollConfigurationOperation(payload.id, form, feedback);
  } catch (error) {
    setConfigurationBusy(false);
    feedback.error(error);
  }
}
export {
  configurationDirty,
  addSelectedSessions,
  choosePathSourceFiles,
  initializeConfiguration,
  inspectSourceSessions,
  pollConfigurationOperation,
  renderSessionPicker,
  selectedSessionIds,
  submitServeSourceForm,
  updateSessionSelectedCount,
  harborConfigState,
  promptConfigState,
  refreshHarborConfig,
  setConfigurationBusy,
};
