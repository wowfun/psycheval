import { validNumeric } from "../app/numeric-condition.js";
import { esc, t } from "./shared.js";

const symbols = { eq: "=", ne: "!=", lt: "<", lte: "<=", gt: ">", gte: ">=" };
const operators = new Map(Object.entries(symbols).map(([op, symbol]) => [symbol, op]));
const decimal = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`;
const single = new RegExp(String.raw`^x\s*(!=|<=|>=|=|<|>)\s*(${decimal}|null)$`, "i");
const interval = new RegExp(String.raw`^(${decimal})\s*(<=?)\s*x\s*(<=?)\s*(${decimal})$`, "i");

function shiftedDecimal(value, power) {
  const [digits, exponent = "0"] = String(value).toLowerCase().split("e");
  return `${digits}e${Number(exponent) + power}`;
}

function displayBound(value, power) {
  const shifted = shiftedDecimal(value, -power);
  const number = Number(shifted);
  // Preserve tiny and very large stored bounds when the display unit shifts the exponent.
  return Number.isFinite(number) && Number(shiftedDecimal(number, power)) === value ? String(number) : shifted;
}

export function parseNumericExpression(text, power = 0) {
  const source = text.trim();
  if (!source) return null;
  const number = token => {
    const scaled = Number(shiftedDecimal(token, power));
    return scaled === 0 && /[1-9]/.test(token.split(/e/i)[0]) ? NaN : scaled;
  };
  const range = interval.exec(source);
  if (range) {
    const [, low, left, right, high] = range;
    const bounds = (left === "<" ? "(" : "[") + (right === "<" ? ")" : "]");
    const condition = { op: "between", value: number(low), max: number(high), ...(bounds === "[]" ? {} : { bounds }) };
    return validNumeric(condition) ? condition : undefined;
  }
  const comparison = single.exec(source);
  if (!comparison) return undefined;
  const [, symbol, operand] = comparison;
  if (operand.toLowerCase() === "null") {
    if (symbol === "=") return { op: "missing" };
    if (symbol === "!=") return { op: "present" };
    return undefined;
  }
  const value = number(operand);
  return Number.isFinite(value) ? { op: operators.get(symbol), value } : undefined;
}

export function formatNumericExpression(condition, power = 0) {
  if (!condition) return "";
  if (condition.op === "missing") return "x=null";
  if (condition.op === "present") return "x!=null";
  const value = displayBound(condition.value, power);
  if (condition.op === "between") {
    const bounds = condition.bounds ?? "[]";
    return `${value}${bounds[0] === "[" ? "<=" : "<"}x${bounds[1] === "]" ? "<=" : "<"}${displayBound(condition.max, power)}`;
  }
  return `x${symbols[condition.op]}${value}`;
}

export function numericEditor(id, columnLabel, unit = "", metrics = null) {
  const selector = metrics ? `<label>${esc(t("summary_metric", "Metric"))}<select data-numeric-metric><option value="">—</option>${metrics.map(m => `<option value="${esc(m.key)}" data-unit="${esc(m.unit || "")}">${esc(m.label)}</option>`).join("")}</select></label>` : "";
  const label = t("numeric_expression", "Filter expression");
  return `<div class="numeric-filter" data-numeric-editor data-unit="${esc(unit)}">${selector}
    <label><span>${esc(label)} <span id="${esc(id)}-unit" data-unit-label></span></span>
      <input type="text" data-numeric-expression aria-label="${esc([columnLabel, label].filter(Boolean).join(" · "))}" aria-describedby="${esc(id)}-hint" autocomplete="off" spellcheck="false" autocapitalize="off"></label>
    <small id="${esc(id)}-hint" class="numeric-hint">x&gt;9.3 · 0.5&lt;x&lt;=1 · x=null · x!=null</small>
    <small id="${esc(id)}-error" data-numeric-error hidden>${esc(t("numeric_invalid", "Enter a comparison or an ordered interval."))}</small></div>`;
}

export function numericDisplayUnit(unit) {
  if (unit === "ratio") return { label: "%", power: -2 };
  if (unit === "ms") return { label: "s", power: 3 };
  return { label: unit || "", power: 0 };
}

function syncNumericUnit(node, metric) {
  const { label, power } = numericDisplayUnit(metric ? metric.selectedOptions[0]?.dataset.unit : node.dataset.unit);
  node.querySelector("[data-unit-label]").textContent = label ? `(${label})` : "";
  return power;
}

export function readNumericEditor(node) {
  const metric = node.querySelector("[data-numeric-metric]");
  const input = node.querySelector("[data-numeric-expression]");
  const power = syncNumericUnit(node, metric);
  if (metric) input.disabled = !metric.value;
  const condition = metric && !metric.value ? null : parseNumericExpression(input.value, power);
  const error = node.querySelector("[data-numeric-error]");
  input.setCustomValidity(condition === undefined ? error.textContent : "");
  const showError = condition === undefined && input.hasAttribute("data-validated");
  input.setAttribute("aria-invalid", String(showError));
  error.hidden = !showError;
  const descriptions = [node.querySelector("[data-unit-label]").id, node.querySelector(".numeric-hint").id];
  if (showError) descriptions.push(error.id);
  input.setAttribute("aria-describedby", descriptions.join(" "));
  return metric && condition ? { metric: metric.value, condition } : condition;
}

export function setNumericEditor(node, condition) {
  const metric = node.querySelector("[data-numeric-metric]");
  if (metric) { metric.value = condition?.metric || ""; condition = condition?.condition; }
  const input = node.querySelector("[data-numeric-expression]");
  input.value = formatNumericExpression(condition, syncNumericUnit(node, metric));
  input.removeAttribute("data-validated");
  input.onblur = input.oninvalid = () => { input.setAttribute("data-validated", ""); readNumericEditor(node); };
  readNumericEditor(node);
}
