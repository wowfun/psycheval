import { VIEW_GROUPS } from "../app/workspace-view-contract.js";
import { esc, modelDisplayName, t } from "./shared.js";

export function fieldLabel(field) {
  return t(field, field[0].toUpperCase() + field.slice(1));
}

export function groupingLabel(fields) {
  return fields.length ? fields.map(fieldLabel).join(" → ") : t("summary_overall", "Overall");
}

export function componentLabel(field, value) {
  if (value == null && field === "agent") return t("trial_identity_missing", "Not provided");
  if (value == null) return "—";
  return field === "model" ? modelDisplayName(value) : value;
}

export function groupLabel(fields, group) {
  return fields.length ? group.values.map((value, index) => componentLabel(fields[index], value)).join(" · ") : groupingLabel([]);
}

export function renderGroupingControl(fields) {
  return `<details class="column-control summary-dimension-control">
    <summary class="action-button">${esc(t("summary_group_by", "Group by"))} · ${esc(groupingLabel(fields))}</summary>
    <div class="column-control-panel"><ol class="column-control-list"></ol>
    <p role="alert" data-dim-error></p>
    <div class="column-control-foot"><button type="button" data-dim-clear>${esc(t("summary_overall", "Overall"))}</button>
    <button type="button" class="action-button primary" data-dim-apply>${esc(t("apply", "Apply"))}</button></div></div></details>`;
}

export function bindGroupingControl(target, fields, apply) {
  const details = target.querySelector(".summary-dimension-control");
  if (!details) return;
  let draft = [...fields];
  const list = details.querySelector("ol");
  const error = details.querySelector("[data-dim-error]");
  function draw() {
    error.textContent = "";
    const options = [...draft, ...Array.from(VIEW_GROUPS).filter(key => !draft.includes(key))];
    list.innerHTML = options.map(key => {
      const index = draft.indexOf(key);
      const label = esc(fieldLabel(key));
      const moves = index < 0 ? "" : [-1, 1].map(step => {
        const action = step < 0 ? t("move_earlier", "Move earlier") : t("move_later", "Move later");
        return `<button type="button" data-move="${step}" aria-label="${esc(action)} · ${label}" ${index + step < 0 || index + step >= draft.length ? "disabled" : ""}>${step < 0 ? "↑" : "↓"}</button>`;
      }).join("");
      return `<li class="column-control-row" data-dimension="${key}"><label><input type="checkbox" ${index >= 0 ? "checked" : ""}>${label}</label><span class="column-control-moves">${moves}</span></li>`;
    }).join("");
  }
  details.addEventListener("toggle", () => { draft = [...fields]; draw(); });
  details.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); details.open = false; details.querySelector("summary").focus(); }
  });
  list.addEventListener("change", event => {
    const key = event.target.closest("[data-dimension]").dataset.dimension;
    draft = event.target.checked ? [...draft, key] : draft.filter(item => item !== key);
    draw();
    list.querySelector(`[data-dimension="${key}"] input`).focus();
  });
  list.addEventListener("click", event => {
    const button = event.target.closest("[data-move]");
    if (!button) return;
    const key = button.closest("[data-dimension]").dataset.dimension;
    const index = draft.indexOf(key);
    const next = index + Number(button.dataset.move);
    [draft[index], draft[next]] = [draft[next], draft[index]];
    draw();
    const row = list.querySelector(`[data-dimension="${key}"]`);
    (row.querySelector(`[data-move="${button.dataset.move}"]:enabled`) || row.querySelector("input")).focus();
  });
  details.querySelector("[data-dim-clear]").addEventListener("click", () => { draft = []; draw(); });
  details.querySelector("[data-dim-apply]").addEventListener("click", async () => {
    try {
      await apply([...draft]);
    } catch (failure) {
      error.textContent = failure.message;
      return;
    }
    details.open = false;
    target.querySelector(".summary-dimension-control summary")?.focus({ preventScroll: true });
  });
  draw();
}
