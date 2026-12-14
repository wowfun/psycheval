import { $, esc, hasMetricValue, lower, renderComparisonPanels, sourceAliasFor, sourceDisplayFor, sourceIdentityFor, state, t } from "./runtime.js";
import { timingSource } from "./timing-source.js";
import { agentNameFor, bindDataTableSelection } from "./data-tables.js";
import { renderRowSelection, leaderboardSelectionColumn } from "./leaderboard-table.js";
import { bindServeSourceStateControls } from "./source-state-controls.js";
import { catalogStepOutline, leaderboardRows, selectServeDetail } from "./serve-catalog.js";
import { maxPositiveMetric, timeTitle, timingRatio, trajectoryDurationHeatClass } from "./analysis-metrics.js";
import { createDeferredRenderRegion } from "./deferred-render.js";
import { valuePreview } from "./steps.js";

const OVERVIEW_BLOCKING_SELECTOR = "[data-table-cell-editor], details[open], [popover]:popover-open";
let renderedOverview = null;
const deferredOverview = createDeferredRenderRegion({
  root: () => $("leaderboard") || $("trajectory-overview"),
  selector: OVERVIEW_BLOCKING_SELECTOR,
  onFlush: () => renderTrajectoryOverview(leaderboardRows(), { allowDefer: true, ifChanged: true }),
});

function clearTrajectoryOverviewCache() {
  renderedOverview = null;
  deferredOverview.clear();
}

function renderTrajectoryOverview(rows = leaderboardRows(), { allowDefer = false, ifChanged = false } = {}) {
  const target = $("trajectory-overview");
  if (!target) {
    clearTrajectoryOverviewCache();
    return;
  }
  if (allowDefer && deferredOverview.defer()) return;
  deferredOverview.clear();
  const sources = state.catalogQuery.flattened ? [...new Map(rows.map(row => [row.source_key, row])).values()] : rows;
  const body = sources.length
    ? sources.map(row => renderTrajectoryOverviewRow(row)).join("")
    : `<div class="trajectory-empty">${esc(t("no_matching_rows", "No matching rows"))}</div>`;
  const nextHtml = `
    <div class="panel-head"><h2 id="trajectory-overview-title">${esc(t("trajectory_overview", "Trajectory Overview"))}</h2></div>
    <div class="trajectory-overview-list">${body}</div>
  `;
  if (ifChanged && renderedOverview?.node === target.firstElementChild && renderedOverview.html === nextHtml) return;
  target.innerHTML = nextHtml;
  bindTrajectoryControls(target, rows);
  renderedOverview = { node: target.firstElementChild, html: nextHtml };
}
function renderTrajectoryOverviewRow(row) {
  const catalogSourceKey = row.source_key;
  const steps = catalogStepOutline(row.step_outline);
  const selected = catalogSourceKey === state.selectedSourceKey;
  const session = sourceDisplayFor(row);
  const agent = agentNameFor(row);
  const secondary = sourceAliasFor(row) ? `${sourceIdentityFor(row)} / ${agent}` : agent;
  const timingModel = trajectoryOverviewTimingModel(steps);
  const classes = ["trajectory-row", "trajectory-row-selectable", selected ? "selected-row" : ""].filter(Boolean).join(" ");
  return `<div class="${esc(classes)}" data-source-key="${esc(catalogSourceKey)}" title="${esc(row.trial_key)}" tabindex="0"><div class="trajectory-select">${renderRowSelection(row)}</div><div class="trajectory-label"><strong>${esc(session)}</strong><span>${esc(secondary)}</span></div><div class="trajectory-track">${steps.map((step, index) => renderTrajectoryNode(step, index, catalogSourceKey, timingModel)).join("")}</div></div>`;
}
function trajectoryOverviewTimingModel(steps = []) {
  return { maxStepDurationMs: maxPositiveMetric(steps.map(item => item.duration_ms)) };
}
function overviewStepMeta(meta, stepId) {
  return (meta?.steps || []).find(item => String(item.step_id) === String(stepId)) || {};
}
function renderTrajectoryNode(step, index, sourceKey, timingModel) {
  const rawStepId = step?.step_id ?? index + 1;
  const stepId = String(rawStepId);
  const selected = state.selectedSourceKey === sourceKey && String(state.selectedStep?.stepId) === stepId;
  const stepDuration = step?.duration_ms;
  const ratio = timingRatio(stepDuration, timingModel?.maxStepDurationMs);
  const classes = ["trajectory-node", selected ? "selected-node" : "", trajectoryDurationHeatClass(ratio)].filter(Boolean).join(" ");
  const label = stepTitle(step, index, stepDuration, ratio);
  return `<button class="${esc(classes)}" type="button" data-source-key="${esc(sourceKey)}" data-step-id="${esc(stepId)}" title="${esc(label)}" aria-label="${esc(label)}"><span class="trajectory-node-letter">${esc(roleLetter(step?.source))}</span></button>`;
}
function roleLetter(source) {
  const role = lower(source);
  if (role === "system") return "S";
  if (role === "user") return "U";
  if (role === "agent") return "A";
  return "?";
}
function stepTitle(step, index, stepDuration = null, durationRatio = null) {
  const id = step?.step_id ?? index + 1;
  const role = step?.source || "unknown";
  const preview = stepPreviewText(step);
  const timing = timingSource(step?.duration_source);
  const duration = hasMetricValue(stepDuration) ? `${timing.observed || timing.estimated ? "≈" : ""}${timeTitle(timing.label || "step", stepDuration, durationRatio, "slowest step")}${timing.hint ? `; ${timing.hint}` : ""}` : "";
  const head = duration ? `#${id} ${role}; ${duration}` : `#${id} ${role}`;
  return preview ? `${head}: ${preview}` : head;
}
function bindTrajectoryControls(target, rows = leaderboardRows()) {
  bindServeSourceStateControls(target);
  bindDataTableSelection(target, {
    columns: [leaderboardSelectionColumn(rows)],
    rows,
    onChange: () => renderComparisonPanels(),
  });
  target.querySelectorAll("[data-step-id]").forEach(node => {
    node.addEventListener("click", event => {
      event.stopPropagation();
      selectServeDetail(node.dataset.sourceKey, {
        stepId: node.dataset.stepId,
        openSidebar: true,
        opener: node,
        openerSelector: `[data-source-key="${cssAttributeValue(node.dataset.sourceKey)}"][data-step-id="${cssAttributeValue(node.dataset.stepId)}"]`,
      });
    });
  });
  target.querySelectorAll(".trajectory-row[data-source-key]").forEach(row => {
    const open = event => {
      if (event.target !== row && event.target?.closest?.("input,button,a,select,textarea,label,[contenteditable='true']")) return;
      event.stopPropagation();
      selectServeDetail(row.dataset.sourceKey, {
        openSidebar: true,
        opener: row,
        openerSelector: `.trajectory-row[data-source-key="${cssAttributeValue(row.dataset.sourceKey)}"]`,
      });
    };
    row.addEventListener("click", open);
    row.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      open(event);
    });
  });
}
function firstToolName(step) {
  const tool = (step?.tool_calls || [])[0];
  return tool?.function_name || "";
}
function cssAttributeValue(value) {
  return String(value ?? "").replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}
function shortText(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > 80 ? `${text.slice(0, 80)}...` : text;
}
function stepPreviewText(step) {
  if (!step) return "";
  return shortText(valuePreview(step?.message).trim() || valuePreview(step?.reasoning_content).trim());
}
export {
  bindTrajectoryControls,
  clearTrajectoryOverviewCache,
  firstToolName,
  overviewStepMeta,
  renderTrajectoryNode,
  renderTrajectoryOverview,
  renderTrajectoryOverviewRow,
  roleLetter,
  shortText,
  stepPreviewText,
  stepTitle,
  trajectoryOverviewTimingModel,
};
