// @ts-check

import { disposeMainDetail } from "../modules/main-detail.js";

import {
  canRestoreDatasetsLocation,
  captureDatasetsLocation,
  initializeHarborWorkbench,
  isHarborDirty,
  refreshHarborInventory,
  resumeTaskSidebar,
  suspendTaskSidebar,
  resumeTaskInventory,
  pauseTaskInventory,
  workbenchState,
} from "../modules/harbor-workbench.js";

/** @param {import("../app/workspace-app.js").PageLoaderContext} context */
function createDatasetsPage(context) {
  let initialized = false;
  let pendingLocation = null;
  return {
    captureLocation: captureDatasetsLocation,
    canRestoreLocation: canRestoreDatasetsLocation,
    restoreLocation(location) {
      pauseTaskInventory();
      pendingLocation = location;
    },
    async activate(changes, _hash, signal) {
      const restored = pendingLocation;
      pendingLocation = null;
      const skipTaskReload = isHarborDirty() || !workbenchState.detailTarget?.task;
      const needsDetail = !skipTaskReload && !workbenchState.taskDetail;
      if (!initialized || restored || needsDetail || changes.size) {
        const options = { signal, skipTaskReload, restore: restored };
        const loaded = initialized
          ? await refreshHarborInventory({ ...options, skipGuard: true, preserveTaskDetail: true })
          : await initializeHarborWorkbench(options);
        if (signal?.aborted) return;
        if (loaded === null) throw new Error("Dataset inventory is stale");
        initialized = true;
      }
      resumeTaskSidebar();
      resumeTaskInventory();
    },
    snapshot() {
      return {
        context: {
          page: "datasets",
          dataset_id: workbenchState.datasetId || null,
          task: workbenchState.taskName || null,
          file: null,
        },
        dirty: isHarborDirty(),
      };
    },
    deactivate() { pauseTaskInventory(); suspendTaskSidebar(); },
    destroy() { pauseTaskInventory(); disposeMainDetail(context?.root); },
  };
}

export { createDatasetsPage };
