import { esc, fmtMs, fmtNum, hasMetricValue, listValue, lower, stepMeta, t } from "./runtime.js";
import { stepPreviewText } from "./trajectory-trace.js";
import { metricExtra, stepTimingStats, timeGradientClass, timeGradientStyle, timeTitle, timingRatio } from "./analysis-metrics.js";
import { bindCopyButton } from "./clipboard.js";
import { renderMarkdown } from "./markdown.js";
import { timingSource } from "./timing-source.js";
import { rowToolSuccessRate } from "./data-tables.js";

function renderStepsHeader(trajectory, options = {}) {
  const count = (trajectory?.steps || []).length;
  const headingId = options.headingId ? ` id="${esc(options.headingId)}"` : "";
  return `<div class="steps-head"><h3${headingId}>${esc(t("steps", "Steps"))} (${count})</h3><button class="action-button" type="button" data-step-action="toggle" ${count ? "" : "disabled"}>${esc(t("expand_all", "Expand all"))}</button></div>`;
}
function valuePreview(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}
function renderStep(step, meta, timingStats, options = {}) {
  const sm = stepMeta(meta, step.step_id);
  const preview = stepPreviewText(step) || "(No Message)";
  return `<details class="step" data-step="${esc(step.step_id)}"${options.open ? " open" : ""}><summary><div class="step-row"><span class="step-id">#${esc(step.step_id)}</span><span class="role ${esc(step.source)}">${esc(step.source)}</span><span class="preview">${esc(preview)}</span></div><div class="rail">${renderStepRail(step, sm, timingStats)}</div></summary></details>`;
}
function createStepBody(step, meta, timingStats, childIds) {
  const body = document.createElement("div");
  body.className = "step-body";
  for (const [title, value, cls] of [
    ["Reasoning", step.reasoning_content, "reasoning-block"],
    [step.source === "system" ? "System Prompt" : "Message", step.message, "message-block"],
  ]) {
    const content = valuePreview(value);
    if (content.trim()) body.append(createBlock(title, cls, content, { markdown: typeof value === "string" }));
  }
  const entries = [];
  for (const tool of step.tool_calls || []) {
    const toolMeta = toolMetaFor(meta, tool.tool_call_id);
    entries.push({
      timestamp: blockTimestamp(toolMeta?.timestamp_ms),
      order: entries.length,
      block: createToolCallBlock(tool, toolMeta, timingStats),
    });
  }
  for (const observation of step.observation?.results || []) {
    const observationMeta = observationMetaFor(meta, observation.source_call_id);
    entries.push({
      timestamp: blockTimestamp(observationMeta?.timestamp_ms),
      order: entries.length,
      block: createObservationBlock(observation, observationMeta, childIds),
    });
  }
  for (const entry of entries.sort(compareStepActivityBlocks)) body.append(entry.block);
  if (!body.childElementCount) body.innerHTML = '<p class="copy">No visible content.</p>';
  return body;
}
function createToolCallBlock(tool, toolMeta, timingStats) {
  const ratio = timingRatio(toolMeta?.execution_duration_ms, timingStats?.maxToolExecutionMs);
  return createBlock("Tool Calls", "tool-block", valuePreview(tool.arguments || {}), {
    metadata: `<p>${renderToolNameChip(tool, toolMeta, "", ratio)} <span class="muted">ID: ${esc(tool.tool_call_id || "-")}${toolMeta?.status ? ` / ${esc(toolMeta.status)}` : ""}${renderToolTiming(toolMeta)}</span></p>`,
  });
}
function createObservationBlock(observation, observationMeta, childIds = new Set()) {
  return createBlock("Observations", "observation-block", valuePreview(observation.content), {
    headingClass: observationMeta?.tool_error ? "danger" : "",
    metadata: `<p class="muted">Result for: ${esc(observation.source_call_id || "-")}${observationMeta?.status ? ` / ${esc(observationMeta.status)}` : ""}</p>`,
    children: (observation.subagent_trajectory_ref || []).filter(ref => childIds.has(ref.trajectory_id)).map(ref => `<button class="action-button" type="button" data-trajectory-id="${esc(ref.trajectory_id)}">${esc(t("view_subagent", "View subagent"))}</button>`).join(""),
  });
}
function compareStepActivityBlocks(a, b) {
  if (a.timestamp !== null && b.timestamp !== null && a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
  if (a.timestamp !== null && b.timestamp === null) return -1;
  if (a.timestamp === null && b.timestamp !== null) return 1;
  return a.order - b.order;
}
function blockTimestamp(value) {
  return hasMetricValue(value) ? Number(value) : null;
}
function blockHeader(title, content, headingClass = "") {
  const canCopy = Boolean(content.trim());
  const copyLabel = canCopy ? t("copy_block_content", "Copy block content") : t("no_block_content_to_copy", "No block content to copy");
  return `<div class="block-head"><h4 class="${esc(headingClass)}">${esc(title)}</h4><button class="block-copy" type="button" data-block-copy title="${esc(copyLabel)}" aria-label="${esc(`${copyLabel}: ${title}`)}" aria-live="polite"${canCopy ? "" : " disabled"}>${esc(t("copy", "Copy"))}</button></div>`;
}
function createBlock(title, cls, content, { markdown = false, metadata = "", children = "", headingClass = "" } = {}) {
  const card = document.createElement("div");
  card.className = `block ${cls}`;
  const body = markdown
    ? `<div class="note-body">${renderMarkdown(content, { preserveLines: true, headingLevel: 5 })}</div>`
    : `<pre>${esc(content)}</pre>`;
  card.innerHTML = blockHeader(title, content, headingClass) + metadata + body + children;
  bindCopyButton(card.querySelector("[data-block-copy]"), () => content, title);
  return card;
}
function fmtRailTokens(value) {
  if (!hasMetricValue(value)) return "-";
  const number = Number(value);
  return Math.abs(number) >= 1000 ? `${(number / 1000).toFixed(1)}k` : fmtNum(number);
}
function toolExecutionText(toolMeta) {
  const timing = timingSource(toolMeta?.execution_duration_source);
  return hasMetricValue(toolMeta?.execution_duration_ms) ? `${timing.observed || timing.estimated ? "≈" : ""}${fmtMs(toolMeta.execution_duration_ms)}` : "";
}
function toolFailed(toolMeta) {
  const status = lower(toolMeta?.status);
  return status === "error" || status === "failed";
}
function renderToolNameChip(tool, toolMeta, extraClass = "", timingFill = null) {
  const name = tool.function_name || toolMeta?.title || "tool";
  const exec = toolExecutionText(toolMeta);
  const timing = timingSource(toolMeta?.execution_duration_source);
  const titleText = exec ? `${timeTitle(timing.label || "tool exec", toolMeta?.execution_duration_ms, timingFill, "slowest tool")}${timing.hint ? `; ${timing.hint}` : ""}` : "";
  const title = titleText ? ` title="${esc(titleText)}"` : "";
  const execHtml = exec ? ` <span class="tool-exec-inline">${esc(exec)}</span>` : "";
  const classes = ["chip", "tool-name-chip", extraClass, toolFailed(toolMeta) ? "tool-error-chip" : "", timeGradientClass(timingFill)].filter(Boolean).join(" ");
  return `<span class="${esc(classes)}"${timeGradientStyle(timingFill)}${title}>${esc(name)}${execHtml}</span>`;
}
function renderToolTiming(toolMeta) {
  const parts = [];
  if (hasMetricValue(toolMeta?.generation_duration_ms)) parts.push(`generation ${fmtMs(toolMeta.generation_duration_ms)}`);
  return parts.length ? ` / ${parts.map(esc).join(" / ")}` : "";
}
function stepToolChips(step, meta, timingStats) {
  const chips = [];
  (step.tool_calls || []).forEach(tool => {
    const toolMeta = toolMetaFor(meta, tool.tool_call_id);
    const name = String(tool.function_name || toolMeta?.title || "").trim();
    const ratio = timingRatio(toolMeta?.execution_duration_ms, timingStats?.maxToolExecutionMs);
    if (name) chips.push(renderToolNameChip(tool, toolMeta, "rail-chip-tool-list", ratio));
  });
  return chips;
}
function renderStepRail(step, meta, timingStats) {
  const summaryItems = [];
  const toolCalls = (step.tool_calls || []).length;
  const observations = (step.observation?.results || []).length;
  const toolErrors = toolErrorCount(meta);
  if (toolCalls || toolErrors) summaryItems.push(`<span class="rail-chip rail-chip-tools">${esc(toolCallRatio(toolCalls, toolErrors))} tools</span>`);
  else if (observations) summaryItems.push(`<span class="rail-chip rail-chip-tools">${esc(observations)} observations</span>`);
  const tokenInfo = stepTokenInfo(step);
  if (tokenInfo) {
    const classes = ["rail-chip", "rail-chip-tokens", tokenInfo.estimated ? "rail-chip-estimated" : ""].filter(Boolean).join(" ");
    const prefix = tokenInfo.estimated ? "≈" : "";
    const title = tokenInfo.estimated ? `estimated tokens (${tokenInfo.method}; from visible step text): ${fmtNum(tokenInfo.tokens)}` : `${fmtNum(tokenInfo.tokens)} tokens`;
    summaryItems.push(`<span class="${esc(classes)}" title="${esc(title)}">${esc(`${prefix}${fmtRailTokens(tokenInfo.tokens)} tok`)}</span>`);
  }
  const stepRatio = timingRatio(meta?.duration_ms, timingStats?.maxStepDurationMs);
  const timing = timingSource(meta?.duration_source);
  const stepTimeTitle = `${timeTitle(timing.label || "step span", meta?.duration_ms, stepRatio, "slowest step")}${timing.hint ? `; ${timing.hint}` : ""}`;
  const elapsedRatio = timingRatio(meta?.elapsed_ms, timingStats?.elapsedMaxMs);
  const stepClasses = ["rail-chip", "rail-chip-step-time", timeGradientClass(stepRatio)].filter(Boolean).join(" ");
  const elapsedClasses = ["rail-chip", "rail-chip-elapsed-time", timeGradientClass(elapsedRatio)].filter(Boolean).join(" ");
  const time = `<div class="rail-time"><span class="${esc(stepClasses)}"${timeGradientStyle(stepRatio)} title="${esc(stepTimeTitle)}">${esc(timing.label || "step")} ${(timing.observed || timing.estimated) && hasMetricValue(meta?.duration_ms) ? "≈" : ""}${esc(fmtMs(meta?.duration_ms))}</span><span class="${esc(elapsedClasses)}"${timeGradientStyle(elapsedRatio)} title="${esc(timeTitle("elapsed", meta?.elapsed_ms, elapsedRatio, "trajectory"))}">elapsed ${esc(fmtMs(meta?.elapsed_ms))}</span></div>`;
  const summary = `<div class="rail-summary">${summaryItems.join("")}${time}</div>`;
  const toolChips = stepToolChips(step, meta, timingStats);
  return `${summary}${toolChips.length ? `<div class="rail-tool-row">${toolChips.join("")}</div>` : ""}`;
}
function toolCallRatio(total, errors) {
  return rowToolSuccessRate({ total_tool_calls: total, total_tool_errors: errors }) === null
    ? "-" : `${total - errors}/${total}`;
}
function toolErrorCount(meta) {
  return listValue(meta?.tool_calls).filter(tool => lower(tool?.status) === "error").length;
}
function toolMetaFor(meta, toolCallId) { return (meta?.tool_calls || []).find(item => item.tool_call_id === toolCallId) || null; }
function observationMetaFor(meta, sourceCallId) { return (meta?.observations || []).find(item => item.source_call_id === sourceCallId) || null; }
function stepTokenInfo(step) {
  const exact = stepTokenTotal(step);
  if (exact !== null && exact !== undefined) return { tokens: exact, estimated: false, method: "exact" };
  return null;
}
function stepTokenTotal(step) {
  const metrics = step.metrics || {};
  const values = [metrics.prompt_tokens, metrics.completion_tokens].filter(hasMetricValue).map(Number);
  if (values.length) return values.reduce((sum, value) => sum + value, 0);
  const direct = metricExtra(metrics).usage?.total_tokens;
  return hasMetricValue(direct) ? Number(direct) : null;
}
function mountSteps(root, trajectory, meta, { selectedStepId, onSelect } = {}) {
  const steps = listValue(trajectory?.steps);
  const childIds = new Set((trajectory?.subagent_trajectories || []).map(child => child.trajectory_id));
  const timingStats = stepTimingStats(meta);
  const list = root.querySelector("[data-detail-sidebar-step-list]");
  list.insertAdjacentHTML("beforeend", steps.map(step =>
    renderStep(step, meta, timingStats, { open: String(step.step_id) === selectedStepId })
  ).join(""));
  const rows = [...list.querySelectorAll(".step")];
  const button = root.querySelector("[data-step-action='toggle']");
  function refresh() {
    const allOpen = rows.length > 0 && rows.every(row => row.open);
    button.textContent = allOpen ? t("collapse_all", "Collapse all") : t("expand_all", "Expand all");
    button.setAttribute("aria-pressed", String(allOpen));
  }
  rows.forEach((row, index) => {
    const step = steps[index];
    function showBody() {
      if (!row.open) return;
      row.append(createStepBody(step, stepMeta(meta, step.step_id), timingStats, childIds));
      row.removeEventListener("toggle", showBody);
    }
    row.addEventListener("toggle", showBody);
    row.addEventListener("toggle", refresh);
    row.querySelector("summary").addEventListener("click", event => {
      if (!event.target.closest("button,a,input,select")) onSelect?.(row.open ? null : String(step.step_id));
    });
    showBody();
  });
  button.addEventListener("click", () => {
    const shouldOpen = !rows.every(row => row.open);
    rows.forEach(row => { row.open = shouldOpen; });
    refresh();
  });
  refresh();
}
export {
  createObservationBlock,
  mountSteps,
  blockTimestamp,
  compareStepActivityBlocks,
  fmtRailTokens,
  observationMetaFor,
  renderStep,
  renderStepRail,
  renderStepsHeader,
  renderToolNameChip,
  renderToolTiming,
  stepTokenInfo,
  stepTokenTotal,
  stepToolChips,
  toolCallRatio,
  toolErrorCount,
  toolExecutionText,
  toolFailed,
  toolMetaFor,
  valuePreview,
};
