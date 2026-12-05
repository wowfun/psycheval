import { validNumeric } from "../app/numeric-condition.js";
import { esc, t } from "./shared.js";

function shiftDecimal(value, power) {
  const [digits, exponent = "0"] = String(value).split(/e/i);
  return Number(`${digits}e${Number(exponent) + power}`);
}

export function numericEditor(unit = "", metrics = null, columnLabel = "") {
  const label = unit === "ratio" ? "%" : unit === "ms" ? "s" : unit;
  const scale = unit === "ratio" ? 0.01 : unit === "ms" ? 1000 : 1;
  const options = [["", t("all", "All")], ["eq", "="], ["lt", "<"], ["lte", "≤"], ["gt", ">"], ["gte", "≥"],
    ["between", t("numeric_between", "Closed interval")], ["missing", t("numeric_missing", "Missing")]];
  const input = (key, title) => `<label hidden>${esc(title)} <span data-unit-label>${esc(label)}</span><input type="number" step="any" data-numeric-${key}></label>`;
  const selector = metrics ? `<label>${esc(t("summary_metric", "Metric"))}<select data-numeric-metric><option value="">—</option>${metrics.map(m => `<option value="${esc(m.key)}" data-unit="${esc(m.unit || "")}">${esc(m.label)}</option>`).join("")}</select></label>` : "";
  return `<div class="numeric-filter" data-numeric-editor data-scale="${scale}">${selector}<select aria-label="${esc([columnLabel, t("filter", "Filter")].filter(Boolean).join(" · "))}" data-numeric-op>${options.map(([id, text]) => `<option value="${id}">${esc(text)}</option>`).join("")}</select>${input("value", t("numeric_value", "Value"))}${input("max", t("numeric_max", "Upper bound"))}</div>`;
}

export function readNumericEditor(node) {
  const metric = node.querySelector("[data-numeric-metric]");
  const operator = node.querySelector("[data-numeric-op]");
  const op = operator.value;
  if (metric) {
    const unit = metric.selectedOptions[0]?.dataset.unit || "";
    for (const label of node.querySelectorAll("[data-unit-label]")) label.textContent = unit === "ratio" ? "%" : unit === "ms" ? "s" : unit;
    node.dataset.scale = unit === "ratio" ? "0.01" : unit === "ms" ? "1000" : "1";
    operator.disabled = !metric.value;
  }
  const scoped = condition => metric ? { metric: metric.value, condition } : condition;
  for (const input of node.querySelectorAll("input")) {
    input.parentElement.hidden = !op || op === "missing" || (input.hasAttribute("data-numeric-max") && op !== "between");
  }
  if (!op || metric && !metric.value) return null;
  if (op === "missing") return scoped({ op });
  const raw = key => node.querySelector(`[data-numeric-${key}]`).value;
  const number = key => raw(key) === "" ? NaN : shiftDecimal(raw(key), Math.log10(Number(node.dataset.scale)));
  const condition = { op, value: number("value"), ...(op === "between" ? { max: number("max") } : {}) };
  return validNumeric(condition) ? scoped(condition) : undefined;
}

export function setNumericEditor(node, condition) {
  const metric = node.querySelector("[data-numeric-metric]");
  if (metric) { metric.value = condition?.metric || ""; condition = condition?.condition; }
  node.querySelector("[data-numeric-op]").value = condition?.op || "";
  readNumericEditor(node);
  for (const key of ["value", "max"]) node.querySelector(`[data-numeric-${key}]`).value =
    Number.isFinite(condition?.[key]) ? String(shiftDecimal(condition[key], -Math.log10(Number(node.dataset.scale)))) : "";
  readNumericEditor(node);
}
