// @ts-check

import { disposeMainDetail } from "../modules/main-detail.js";

import { ensureEcharts } from "../app/echarts.js";
import { RENDER_OPTIONS, render, state } from "../modules/runtime.js";
import {
  loadCatalogPage,
  loadServeWorkspace,
  selectServeDetail,
  startCatalogStatusObservation,
  stopCatalogStatusObservation,
} from "../modules/serve-catalog.js";
import { closeWorkspaceReportReader, openWorkspaceReportRef, refreshWorkspaceReports } from "../modules/workspace-reports.js";
import { captureHomeLocation, restoreHomeLocation } from "../modules/home-location.js";
import { invalidateDetailSidebarTask } from "../modules/detail-sidebar.js";
import { clearLeaderboardRenderCache } from "../modules/leaderboard-table.js";
import { clearSummaryRenderCache } from "../modules/leaderboard-summary.js";
import { clearTrajectoryOverviewCache } from "../modules/trajectory-trace.js";
import { setServeStatus } from "../modules/serve-effects.js";
import { notesDraftChanged } from "../modules/analysis-notes.js";
import { disposeLeaderboardRadar } from "../modules/summary-radar.js";

const EMPTY_REPORT = Object.freeze({
  schema_version: 19,
  includes: ["core"],
  trajectory: [],
  trajectory_meta: [],
  annotations: { notes: [], analysis: [], report_notes: [] },
});

/** @param {import("../app/workspace-app.js").PageLoaderContext} context */
function createHomePage(context) {
  let initialized = false;
  let pendingLocation = null;
  return {
    captureLocation: captureHomeLocation,
    restoreLocation(location, signal) {
      pendingLocation = location;
      restoreHomeLocation(location);
    },
    async activate(changes, _hash, signal) {
      startCatalogStatusObservation();
      if (pendingLocation) {
        const location = pendingLocation;
        pendingLocation = null;
        await ensureEcharts().catch(() => {}); // Chart readers provide their own fallback.
        if (signal.aborted) return;
        render(EMPTY_REPORT);
        const results = await Promise.all([loadCatalogPage({}, { force: true, signal, skipDetail: Boolean(location.object.source || location.object.report) }), refreshWorkspaceReports({ signal })]);
        if (signal.aborted) return;
        if (results.some(result => result === null)) throw new Error("Workspace data is stale");
        initialized = true;
        if (state.homeLocationTarget.source !== location.object.source || state.homeLocationTarget.report !== location.object.report) return;
        try {
          if (location.object.source) await selectServeDetail(location.object.source, {
            openSidebar: true, trajectoryId: location.object.trajectory, stepId: location.object.step,
            tab: location.object.tab, signal, throwOnError: true,
          });
          else if (location.object.report) await openWorkspaceReportRef(location.object.report, { signal });
        } catch (error) {
          if (!signal.aborted) setServeStatus(error.message || String(error), true);
        }
        return;
      }
      if (!initialized) {
        await ensureEcharts().catch(() => {}); // Chart readers provide their own fallback.
        if (signal.aborted) return;
        render(EMPTY_REPORT);
        await loadServeWorkspace({ signal });
        if (signal.aborted) return;
        initialized = true;
        return;
      }
      const requests = [];
      if (changes.has("catalog")) {
        state.serveReportCache = {};
      }
      if (changes.has("catalog") || changes.has("dataset-registry")) {
        requests.push(loadCatalogPage({}, { force: true, preserveInteractive: true, signal }));
      }
      if (changes.has("reports")) requests.push(refreshWorkspaceReports({ signal }));
      if (changes.has("tasks")) {
        state.serveReportCache = {};
      }
      const results = await Promise.all(requests);
      if (signal.aborted) return;
      if (results.some(result => result === null)) throw new Error("Workspace data is stale");
      if (changes.has("tasks")) {
        invalidateDetailSidebarTask();
      }
      if (changes.has("reports") && state.homeLocationTarget.report && !state.reportReader.openRef) {
        try { await openWorkspaceReportRef(state.homeLocationTarget.report, { locationKind: "replace", signal }); }
        catch (error) {
          if (error.status === 404) closeWorkspaceReportReader({ restoreFocus: false, locationKind: "replace" });
          else throw error;
        }
      }
    },
    snapshot() {
      const index = state.view?.trajectory_meta?.findIndex(meta => meta?.trial_key === state.selectedTrial) ?? -1;
      const trajectoryId = state.selectedTrajectory?.trialKey === state.selectedTrial
        ? state.selectedTrajectory.trajectoryId
        : state.view?.trajectory?.[index]?.trajectory_id;
      return {
        context: {
          page: "home",
          report_ref: state.reportReader.openRef || null,
          trajectory_id: trajectoryId || null,
          source_key: state.selectedSourceKey || null,
          trial_key: state.selectedTrial || null,
          step_id: state.selectedStep?.stepId || null,
        },
        dirty: notesDraftChanged(),
      };
    },
    destroy() {
      disposeMainDetail(context?.root);
      stopCatalogStatusObservation();
      disposeLeaderboardRadar();
      clearLeaderboardRenderCache();
      clearSummaryRenderCache();
      clearTrajectoryOverviewCache();
    },
  };
}

export { createHomePage };
