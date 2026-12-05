import { adminMode, esc, t } from "./shared.js";
import { serveApi } from "./http.js";
import { numericEditor, readNumericEditor, setNumericEditor } from "./numeric-filter.js";

export function createJobRuleEditor(panel, onSave) {
  const fields = { dataset: t("dataset", "Dataset"), agent: t("agent", "Agent"), model: t("model", "Model"), task: t("task", "Task"), result: t("result", "Result") };
  let identity, snapshot, sequence = 0, timer, saving = false, loading = false, signature;
  panel.className = "job-leaderboard-rule";
  const title = t("job_leaderboard_rule", "Leaderboard Trial filter");
  panel.innerHTML = `<summary>${esc(title)}</summary><div data-rule-body></div>`;
  const body = panel.lastElementChild;
  const endpoint = () => `/api/collections/jobs/${encodeURIComponent(identity)}/leaderboard-rule`;
  function draw() {
    const saved = snapshot.rule;
    const labels = Object.entries(fields).map(([field, label]) => {
      const selected = saved?.conditions[field] || [];
      const options = [...new Set([...snapshot.options[field], ...selected])].sort();
      const search = field === "task" ? `<input type="search" data-task-option-search aria-label="${esc(t("jobs_search_tasks", "Search Tasks"))}" placeholder="${esc(t("jobs_search_tasks", "Search Tasks"))}">` : "";
      return `<div>${search}<label>${esc(label)}<select multiple data-rule-field="${field}">${options.map(v => `<option value="${esc(v)}" ${selected.includes(v) ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></label></div>`;
    });
    body.innerHTML = `<select aria-label="${esc(title)}" data-mode><option value="include">${esc(t("job_rule_include", "Include matching Trials"))}</option><option value="exclude">${esc(t("job_rule_exclude", "Exclude matching Trials"))}</option></select><div class="job-rule-fields">${labels.join("")}<div>${esc(t("score", "Score"))}${numericEditor("", null, t("score", "Score"))}</div></div><output role="status"></output><div class="jobs-actions"><button type="button" class="action-button" data-cancel>${esc(t("cancel", "Cancel"))}</button>${adminMode() ? `<button type="button" class="action-button primary" data-save>${esc(t("save", "Save"))}</button><button type="button" class="action-button" data-remove>${esc(t("job_rule_remove", "Remove rule"))}</button>` : ""}</div>`;
    body.querySelector("[data-mode]").value = saved?.mode || "include";
    setNumericEditor(body.querySelector("[data-numeric-editor]"), saved?.conditions.score);
    showCount(snapshot);
    buttons(false);
  }
  function draft() {
    const conditions = {};
    for (const select of body.querySelectorAll("[data-rule-field]")) {
      const values = [...select.selectedOptions].map(o => o.value);
      if (values.length) conditions[select.dataset.ruleField] = values;
    }
    const score = readNumericEditor(body.querySelector("[data-numeric-editor]"));
    if (score === undefined) return undefined;
    if (score) conditions.score = score;
    return Object.keys(conditions).length ? { mode: body.querySelector("[data-mode]").value, conditions } : null;
  }
  function buttons(dirty) {
    const save = body.querySelector("[data-save]"), remove = body.querySelector("[data-remove]");
    for (const node of body.querySelectorAll("select, input")) node.disabled = saving;
    if (save) save.disabled = saving || !dirty || !draft();
    if (remove) remove.disabled = saving || !snapshot.rule;
    body.querySelector("[data-cancel]").disabled = saving || !dirty;
  }
  function showCount(data) { body.querySelector("output").textContent = `${t("job_rule_visible", "Visible Trials")} · ${data.visible} / ${data.total}`; }
  async function load() {
    if (loading) return;
    loading = true;
    const n = ++sequence;
    body.textContent = t("loading", "Loading…");
    try {
      const data = await serveApi(endpoint());
      if (n === sequence) { snapshot = data; draw(); }
    } catch (error) { if (n === sequence) body.textContent = error.message; }
    finally { if (n === sequence) loading = false; }
  }
  function preview(dirty = true) {
    if (!snapshot || saving) return;
    const n = ++sequence, rule = draft();
    clearTimeout(timer);
    buttons(dirty);
    const output = body.querySelector("output");
    output.textContent = rule === undefined ? t("numeric_invalid", "Enter valid bounds") : t("loading", "Loading…");
    if (rule === undefined) return;
    timer = setTimeout(async () => {
      try {
        const data = dirty
          ? await serveApi(endpoint() + "/preview", { method: "POST", body: { rule } })
          : await serveApi(endpoint());
        if (n !== sequence) return;
        if (!dirty) { snapshot = data; draw(); return; }
        showCount(data);
      } catch (error) { if (n === sequence) output.textContent = error.message; }
    }, 160);
  }
  panel.addEventListener("toggle", () => { if (panel.open && !snapshot && identity) void load(); });
  body.addEventListener("input", event => {
    if (event.target.matches("[data-task-option-search]")) {
      const query = event.target.value.trim().toLowerCase();
      for (const option of body.querySelector('[data-rule-field="task"]').options) {
        option.hidden = !option.selected && !option.value.toLowerCase().includes(query);
      }
    } else preview();
  });
  body.addEventListener("click", async event => {
    const button = event.target.closest("button");
    if (!button || !snapshot) return;
    const n = ++sequence;
    clearTimeout(timer);
    if (button.hasAttribute("data-cancel")) { draw(); return; }
    const rule = button.hasAttribute("data-remove") ? null : draft();
    if (rule === undefined) return;
    const path = endpoint();
    saving = true;
    buttons(true);
    try {
      const data = await serveApi(path, { method: "PUT", body: { rule, revision: snapshot.revision } });
      if (n === sequence) { snapshot = data; saving = false; draw(); }
      await onSave();
    } catch (error) {
      if (n !== sequence) return;
      if (error.status === 409) {
        try {
          const current = await serveApi(path);
          if (n !== sequence) return;
          snapshot = current;
          body.querySelector("[data-rule-conflict]")?.remove();
          const comparison = document.createElement("details");
          comparison.dataset.ruleConflict = ""; comparison.open = true;
          const heading = document.createElement("summary"); heading.textContent = t("saved_version", "Saved version");
          const value = document.createElement("pre");
          value.textContent = current.rule ? JSON.stringify(current.rule, null, 2) : t("job_rule_absent", "No rule");
          comparison.append(heading, value);
          body.querySelector("output").after(comparison);
        } catch { /* Keep the original revision for a later retry. */ }
      }
      if (n === sequence) { saving = false; buttons(true); body.querySelector("output").textContent = error.message; }
    }
  });
  return (job, open = false) => {
    const nextSignature = JSON.stringify([job.trial_count, job.updated_at_ms, job.state, job.leaderboard_filtered]);
    const next = job.run_id ? "managed:" + job.run_id : job.id;
    if (identity !== next) {
      ++sequence; clearTimeout(timer); identity = next; snapshot = null; saving = false; loading = false;
      panel.open = open; body.replaceChildren();
      if (open) void load();
    } else {
      if (open) panel.open = true;
      if (snapshot && panel.open && nextSignature !== signature && !saving) {
        preview(!body.querySelector("[data-cancel]").disabled);
      }
    }
    signature = nextSignature;
    if (open) panel.querySelector("summary").focus();
  };
}
