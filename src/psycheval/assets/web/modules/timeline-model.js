import { hasMetricValue, lower, stepMeta, t, state } from "./runtime.js";
import { positiveMetric } from "./analysis-metrics.js";
import { effectiveAgent, modelDisplayName } from "./shared.js";
import { toolFailed, toolMetaFor } from "./steps.js";
import { timingSource, timestampFallbackAllowed } from "./timing-source.js";

const TIMELINE_INPUT_STAGE_THRESHOLD_MS = 50;
const TIMELINE_ESTIMATED_MODEL_CALL_CAP_MS = 600000;

function singleTimelineTrace(trajectory, meta) {
  const steps = trajectory?.steps || [];
  const stepMetas = meta?.steps || [];
  const origin = timelineOriginMs(meta, stepMetas);
  const modelStage = timelineModelStageLabel(trajectory, meta);
  const stages = [];
  const markers = [];
  let fallbackCursor = origin;
  let previousTimestamp = origin;
  steps.forEach((step, index) => {
    const stepId = step?.step_id ?? index + 1;
    const sm = stepMeta(meta, stepId);
    const stepDuration = timelineDurationMs(sm?.duration_ms);
    const stepStart = timelineStepStartMs(meta, sm, fallbackCursor);
    const stepEnd = timelineEndMs(stepStart, stepDuration);
    const source = lower(step?.source);
    if (source === "user" || source === "system") {
      if (positiveMetric(stepDuration) && Number(stepDuration) > TIMELINE_INPUT_STAGE_THRESHOLD_MS) {
        timelinePushStage(stages, {
          kind: "input",
          stage: source === "system" ? t("timeline_stage_system_processing", "System context processing") : t("timeline_stage_input_processing", "Input processing"),
          status: step?.source || "input",
          category: "io",
          wallStart: stepStart,
          wallEnd: stepEnd,
          duration: stepDuration,
          origin,
          trialKey: meta?.trial_key,
          stepId,
          ref: timelineStepRef(stepId),
        });
      } else {
        timelinePushMarker(markers, {
          name: source === "system" ? t("timeline_marker_system_context", "System context") : t("timeline_marker_user_input", "User input"),
          category: "io",
          wallStart: stepStart,
          origin,
          trialKey: meta?.trial_key,
          stepId,
          ref: timelineStepRef(stepId),
        });
      }
    } else if (source === "agent" || source === "assistant") {
      const hasExactModelDuration = hasMetricValue(stepDuration) && Number(stepDuration) >= 0;
      const timing = timingSource(sm?.duration_source);
      const modelDurationIsBoundaryEstimate = timelineModelDurationIsEstimate(sm);
      const modelEstimate = hasExactModelDuration || !timelineAllowsTimestampEstimates(meta)
        ? {}
        : timelineEstimatedModelCall(sm, step, stepStart, previousTimestamp);
      const modelDuration = hasExactModelDuration ? stepDuration : modelEstimate.duration_ms;
      timelinePushStage(stages, {
        kind: "agent",
        stage: modelStage,
        timingHint: timing.hint,
        status: step?.source || "agent",
        category: "agent",
        wallStart: hasExactModelDuration ? stepStart : modelEstimate.wall_start_ms,
        wallEnd: hasExactModelDuration ? stepEnd : modelEstimate.wall_end_ms,
        duration: modelDuration,
        estimated: timing.observed || modelDurationIsBoundaryEstimate || (!hasExactModelDuration && modelEstimate.estimated),
        origin,
        trialKey: meta?.trial_key,
        stepId,
        ref: timelineStepRef(stepId),
      });
    } else if (positiveMetric(stepDuration)) {
      timelinePushStage(stages, {
        kind: "step",
        stage: t("timeline_stage_input_processing", "Input processing"),
        status: step?.source || "step",
        category: "tool",
        wallStart: stepStart,
        wallEnd: stepEnd,
        duration: stepDuration,
        origin,
        trialKey: meta?.trial_key,
        stepId,
        ref: timelineStepRef(stepId),
      });
    }
    (step?.tool_calls || []).forEach((tool, toolIndex) => {
      const toolMeta = toolMetaFor(sm, tool.tool_call_id);
      const toolDuration = timelineDurationMs(toolMeta?.execution_duration_ms);
      const toolStart = hasMetricValue(toolMeta?.timestamp_ms) ? Number(toolMeta.timestamp_ms) : stepStart;
      const toolEnd = timelineEndMs(toolStart, toolDuration);
      const category = timelineToolCategory(tool, toolMeta);
      const timing = timingSource(toolMeta?.execution_duration_source);
      timelinePushStage(stages, {
        kind: "tool",
        stage: `${t("timeline_stage_tool_call", "Tool call")}: ${timelineToolLabel(tool, toolMeta)}`,
        timingHint: timing.hint,
        estimated: timing.observed || timing.estimated,
        status: toolMeta?.status || toolMeta?.title || "tool",
        category,
        wallStart: toolStart,
        wallEnd: toolEnd,
        duration: toolDuration,
        origin,
        trialKey: meta?.trial_key,
        stepId,
        toolCallId: tool.tool_call_id,
        ref: timelineToolRef(stepId, tool, toolIndex),
      });
    });
    fallbackCursor = Math.max(fallbackCursor, stepEnd ?? stepStart ?? fallbackCursor);
    if (hasMetricValue(stepStart)) previousTimestamp = Number(stepStart);
  });
  const orderedStagesRaw = stages.sort(timelineStageSort);
  const orderedMarkersRaw = markers.sort(timelineStageSort);
  timelineAssignStepNumbers([...orderedStagesRaw, ...orderedMarkersRaw].sort(timelineStageSort));
  const orderedStages = orderedStagesRaw.map((stage, index) => ({
    ...stage,
    sequence_index: index + 1,
    category_meta: timelineCategoryMeta(stage.category),
  }));
  const scale = timelineDisplayScale(orderedStages);
  const model = {
    active_total_ms: orderedStages.length ? orderedStages.reduce((sum, stage) => sum + stage.duration_ms, 0) : null,
    display_total_ms: scale.total_ms,
  };
  const displayStages = orderedStages.map(stage => ({
    ...stage,
    active_total_ms: model.active_total_ms,
    display_start_ms: scale.offset(stage.start_offset_ms),
    display_end_ms: scale.offset(stage.end_offset_ms),
  }));
  const displayMarkers = orderedMarkersRaw.map((marker, index) => ({
    ...marker,
    sequence_index: index + 1,
    category_meta: timelineCategoryMeta(marker.category),
    active_total_ms: model.active_total_ms,
    display_offset_ms: scale.offset(marker.start_offset_ms),
  }));
  const expected = steps.filter(step => ["agent", "assistant"].includes(lower(step?.source))).length + steps.reduce((count, step) => count + (step?.tool_calls || []).length, 0);
  return { stages: displayStages, markers: displayMarkers, model, partial: stages.filter(stage => stage.kind === "agent" || stage.kind === "tool").length < expected };
}

function timelineTrace(trajectory, meta, scope = state.catalogQuery?.metric_scope) {
  if (scope === "root" || !trajectory?.subagent_trajectories?.length) return singleTimelineTrace(trajectory, meta);
  const members = [];
  const visit = (body, sidecar) => {
    members.push({ body, sidecar });
    (body.subagent_trajectories || []).forEach(child => visit(child, sidecar?.subagent_meta?.[child.trajectory_id] || {}));
  };
  visit(trajectory, meta);
  const origin = timelineOriginMs(meta, meta?.steps);
  const stages = [], markers = [];
  let partial = false;
  for (const [lane, { body, sidecar }] of members.entries()) {
    const trace = singleTimelineTrace(body, { ...sidecar, trial_key: meta?.trial_key });
    partial ||= trace.partial;
    if (body !== trajectory && !["event_observed", "utc_epoch_milliseconds"].includes(sidecar.timestamp_semantics)) { partial = true; continue; }
    for (const stage of trace.stages) {
      const start = hasMetricValue(stage.wall_start_ms) ? Number(stage.wall_start_ms) - origin : null;
      if (start === null || start < 0) { partial = true; continue; }
      stages.push({ ...stage, stage: `${effectiveAgent(sidecar, body).name || body.trajectory_id} · ${String(body.session_id || body.trajectory_id).slice(0, 8)} · ${stage.stage}`,
        trajectory_id: body.trajectory_id, lane, ref: `${body.trajectory_id}:${stage.ref}`,
        start_offset_ms: start, end_offset_ms: start + stage.duration_ms });
    }
    markers.push(...trace.markers.map(marker => ({...marker, trajectory_id:body.trajectory_id,
      start_offset_ms:Number(marker.wall_start_ms)-origin})).filter(marker => marker.start_offset_ms >= 0));
  }
  const ordered = stages.sort(timelineStageSort);
  const scale = timelineDisplayScale(ordered);
  const model = {active_total_ms:ordered.length ? ordered.reduce((sum,s) => sum+s.duration_ms,0) : null, display_total_ms:scale.total_ms};
  const lanes = members.map(() => []);
  for (const stage of ordered) lanes[stage.lane].push(stage);
  const grouped = lanes.flat();
  return {stages:grouped.map((stage,index) => ({...stage,sequence_index:index+1, active_total_ms:model.active_total_ms,
    display_start_ms:scale.offset(stage.start_offset_ms),display_end_ms:scale.offset(stage.end_offset_ms)})),markers:markers.map((marker,index) => ({...marker,sequence_index:index+1,display_offset_ms:scale.offset(marker.start_offset_ms)})),model,partial};
}

function timelineAssignStepNumbers(items) {
  const counts = {};
  items.forEach((item, index) => {
    const step = item?.step_id ?? index + 1;
    const key = String(step);
    counts[key] = (counts[key] || 0) + 1;
    item.number = `${key}.${counts[key]}`;
    item.number_sort = index + 1;
  });
}
function timelineAllowsTimestampEstimates(meta) {
  return timestampFallbackAllowed(meta?.timestamp_semantics);
}
function timelineModelDurationIsEstimate(stepMeta) {
  return Boolean(timingSource(stepMeta?.duration_source).estimated);
}
function timelineDisplayScale(orderedStages) {
  const intervals = [];
  for (const stage of orderedStages) {
    const start = stage.start_offset_ms;
    const end = stage.end_offset_ms;
    if (end <= start) continue;
    const previous = intervals.at(-1);
    if (previous && start <= previous.end) {
      previous.end = Math.max(previous.end, end);
    } else {
      intervals.push({ start, end, display_start: 0 });
    }
  }
  let total = 0;
  intervals.forEach(interval => {
    interval.display_start = total;
    total += interval.end - interval.start;
  });
  return {
    total_ms: total,
    offset(time) {
      // Find the last interval starting at or before this time, then clamp gaps.
      let low = 0;
      let high = intervals.length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (intervals[middle].start <= time) low = middle + 1;
        else high = middle;
      }
      const interval = intervals[low - 1];
      return interval ? interval.display_start + Math.min(time, interval.end) - interval.start : 0;
    },
  };
}
function timelinePushStage(stages, args) {
  const stage = timelineStage(args);
  if (!timelineStageHasMeasuredDuration(stage) || !hasMetricValue(stage.start_offset_ms)) return;
  stages.push(stage);
}
function timelineStageHasMeasuredDuration(stage) {
  if (!stage || !hasMetricValue(stage.duration_ms)) return false;
  return Number(stage.duration_ms) >= 0;
}
function timelinePushMarker(markers, args) {
  const marker = timelineMarker(args);
  if (!marker || !hasMetricValue(marker.start_offset_ms)) return;
  markers.push(marker);
}
function timelineStage({ kind, stage, status, category, wallStart, wallEnd, duration, estimated, timingHint, origin, trialKey, stepId, toolCallId, ref }) {
  const startOffset = hasMetricValue(wallStart) && hasMetricValue(origin) ? Math.max(0, Number(wallStart) - Number(origin)) : null;
  const endOffset = hasMetricValue(wallEnd) && hasMetricValue(origin) ? Math.max(startOffset || 0, Number(wallEnd) - Number(origin)) : startOffset;
  return {
    kind,
    stage,
    status,
    category,
    trial_key: trialKey,
    step_id: stepId,
    tool_call_id: toolCallId,
    wall_start_ms: wallStart,
    wall_end_ms: wallEnd,
    start_offset_ms: startOffset,
    end_offset_ms: endOffset,
    duration_ms: duration,
    estimated: Boolean(estimated),
    timing_hint: timingHint || "",
    ref,
  };
}
function timelineModelStageLabel(trajectory, meta = null) {
  const model = modelDisplayName(effectiveAgent(meta, trajectory).model_name);
  return model ? `Model: ${model}` : t("timeline_stage_model", "Model");
}
function timelineEstimatedModelCall(stepMeta, step, stepStart, previousTimestamp) {
  if (!hasMetricValue(stepStart)) return {};
  const start = Number(stepStart);
  const toolStarts = (step?.tool_calls || [])
    .map(tool => toolMetaFor(stepMeta, tool.tool_call_id)?.timestamp_ms)
    .filter(hasMetricValue)
    .map(Number)
    .filter(value => value > start);
  if (toolStarts.length) {
    const end = Math.min(...toolStarts);
    const duration = timelineEstimatedDurationMs(start, end);
    if (positiveMetric(duration)) {
      return {
        wall_start_ms: start,
        wall_end_ms: end,
        duration_ms: duration,
        estimated: true,
      };
    }
  }
  const previous = hasMetricValue(previousTimestamp) ? Number(previousTimestamp) : null;
  if (previous !== null && previous < start) {
    const duration = timelineEstimatedDurationMs(previous, start);
    if (positiveMetric(duration)) {
      return {
        wall_start_ms: previous,
        wall_end_ms: start,
        duration_ms: duration,
        estimated: true,
      };
    }
  }
  return {};
}
function timelineEstimatedDurationMs(start, end) {
  if (!hasMetricValue(start) || !hasMetricValue(end)) return null;
  const duration = Number(end) - Number(start);
  return duration > 0 && duration <= TIMELINE_ESTIMATED_MODEL_CALL_CAP_MS ? duration : null;
}
function timelineMarker({ name, category, wallStart, origin, trialKey, stepId, ref }) {
  if (!hasMetricValue(wallStart)) return null;
  const startOffset = hasMetricValue(origin) ? Math.max(0, Number(wallStart) - Number(origin)) : null;
  return {
    kind: "marker",
    name,
    category,
    trial_key: trialKey,
    step_id: stepId,
    wall_start_ms: wallStart,
    start_offset_ms: startOffset,
    ref,
  };
}
function timelineOriginMs(meta, stepMetas) {
  if (hasMetricValue(meta?.started_at_ms)) return Number(meta.started_at_ms);
  const timestamps = (stepMetas || []).map(step => step?.timestamp_ms).filter(hasMetricValue).map(Number);
  return timestamps.length ? Math.min(...timestamps) : 0;
}
function timelineStepStartMs(meta, sm, fallback) {
  if (hasMetricValue(sm?.timestamp_ms)) return Number(sm.timestamp_ms);
  if (hasMetricValue(meta?.started_at_ms) && hasMetricValue(sm?.elapsed_ms)) return Number(meta.started_at_ms) + Number(sm.elapsed_ms);
  return hasMetricValue(fallback) ? Number(fallback) : null;
}
function timelineEndMs(start, duration) {
  if (!hasMetricValue(start)) return null;
  return Number(start) + (hasMetricValue(duration) ? Number(duration) : 0);
}
function timelineToolLabel(tool, toolMeta) {
  return String(tool?.function_name || toolMeta?.title || tool?.tool_call_id || "tool");
}
function timelineStepRef(stepId) {
  return `step ${stepId}`;
}
function timelineToolRef(stepId, tool, toolIndex) {
  return `step ${stepId} / ${tool?.tool_call_id || `tool ${toolIndex + 1}`}`;
}
function timelineDurationMs(value) {
  return hasMetricValue(value) ? Math.max(0, Number(value)) : null;
}
function timelineToolCategory(tool, toolMeta) {
  if (toolFailed(toolMeta)) return "error";
  const text = lower(`${tool?.function_name || ""} ${toolMeta?.title || ""}`);
  if (/(search|http|web|fetch|browser|mcp|curl|wget|request)/.test(text)) return "network";
  if (/(shell|terminal|exec|python|query|task|bash|sh|cmd|command|subprocess)/.test(text)) return "external";
  if (/(file|read|write|glob|grep|list|open|cat|sed|rg|ls|path|fs)/.test(text)) return "io";
  return "tool";
}
function timelineCategoryMeta(key) {
  const items = {
    io: { key: "io", label: t("timeline_category_io", "I/O"), color: "#3b82f6" },
    agent: { key: "agent", label: t("timeline_category_agent", "Agent"), color: "#7c3aed" },
    network: { key: "network", label: t("timeline_category_network", "Network"), color: "#f59e0b" },
    external: { key: "external", label: t("timeline_category_external", "External"), color: "#64748b" },
    tool: { key: "tool", label: t("timeline_category_tool", "Tool"), color: "#0891b2" },
    error: { key: "error", label: t("timeline_category_error", "Error"), color: "#dc2626" },
  };
  return items[key] || items.tool;
}
function timelineStageSort(left, right) {
  return Number(left.start_offset_ms || 0) - Number(right.start_offset_ms || 0)
    || Number(right.duration_ms || 0) - Number(left.duration_ms || 0)
    || String(left.stage || "").localeCompare(String(right.stage || ""));
}
export {
  timelineAllowsTimestampEstimates,
  timelineAssignStepNumbers,
  timelineCategoryMeta,
  timelineDurationMs,
  timelineEndMs,
  timelineEstimatedDurationMs,
  timelineEstimatedModelCall,
  timelineMarker,
  timelineModelDurationIsEstimate,
  timelineModelStageLabel,
  timelineOriginMs,
  timelinePushMarker,
  timelinePushStage,
  timelineStage,
  timelineStageHasMeasuredDuration,
  timelineStageSort,
  timelineStepRef,
  timelineStepStartMs,
  timelineToolCategory,
  timelineToolLabel,
  timelineToolRef,
  timelineTrace,
};
