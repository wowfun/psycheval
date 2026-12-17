// @ts-check
/**
 * @typedef {| "idle" | "active" | "running" | "starting" | "in_progress" | "preparing" | "completed" | "success" | "requires_action" | "warn" | "cancelling" | "stopped" | "failed" | "error" | "auto_denied" | "done"} SemanticDotState
 */

/**
 * @param {string} state
 * @returns {boolean}
 */
function isOngoingDotState(state) {
  return (
    state === "active" ||
    state === "running" ||
    state === "starting" ||
    state === "in_progress" ||
    state === "preparing"
  );
}

/**
 * @typedef {{ readonly doc?: Document; readonly state?: SemanticDotState | string; readonly pulse?: boolean; readonly ariaLabel?: string; }} CreateStateDotOptions
 */

/**
 * @typedef {{ readonly element: HTMLSpanElement; update(state: SemanticDotState | string, pulse?: boolean): void; }} MountedStateDot
 */

const ONGOING_PERIOD_MS = 3_000;

/**
 * @param {CreateStateDotOptions} [options]
 * @returns {MountedStateDot}
 */
export function createStateDot(
  options = {},
) {
  const doc = options.doc ?? document;
  const dot = doc.createElement("span");
  dot.className = "aui-state-dot";

  let spinnerMounted = false;
  /**
   * @returns {void}
   */
  const ensureSpinnerSubtree = () => {
    if (spinnerMounted) return;
    spinnerMounted = true;

    const track = doc.createElement("span");
    track.className = "aui-state-dot__track";
    const rotor = doc.createElement("span");
    rotor.className = "aui-state-dot__rotor";

    const clipLeft = doc.createElement("span");
    clipLeft.className = "aui-state-dot__clip";
    clipLeft.dataset["side"] = "left";
    const arcLeft = doc.createElement("span");
    arcLeft.className = "aui-state-dot__arc";
    clipLeft.appendChild(arcLeft);

    const clipRight = doc.createElement("span");
    clipRight.className = "aui-state-dot__clip";
    clipRight.dataset["side"] = "right";
    const arcRight = doc.createElement("span");
    arcRight.className = "aui-state-dot__arc";
    clipRight.appendChild(arcRight);

    rotor.append(clipLeft, clipRight);
    dot.append(track, rotor);
  };

  if (options.ariaLabel) {
    dot.setAttribute("role", "img");
    dot.setAttribute("aria-label", options.ariaLabel);
  } else {
    dot.setAttribute("aria-hidden", "true");
  }

  let wasOngoing = false;
  /** @type {string | undefined} */
  let lastState;
  /** @type {boolean | undefined} */
  let lastPulse;

  /**
   * @param {SemanticDotState | string} state
   * @param {boolean} [pulse]
   * @returns {void}
   */
  const update = (state, pulse) => {
    const ongoing = isOngoingDotState(state);
    const shouldPulse = Boolean(pulse && !ongoing);
    if (state === lastState && shouldPulse === lastPulse) {
      return;
    }
    if (state !== lastState) {
      lastState = state;
      dot.dataset["state"] = state;
    }
    if (ongoing) {
      ensureSpinnerSubtree();
      if (!wasOngoing) {
        dot.dataset["ongoing"] = "true";
        dot.style.setProperty(
          "--aui-state-dot-phase",
          `-${Date.now() % ONGOING_PERIOD_MS}ms`,
        );
      }
    } else if (wasOngoing) {
      delete dot.dataset["ongoing"];
    }
    wasOngoing = ongoing;
    if (shouldPulse !== lastPulse) {
      lastPulse = shouldPulse;
      dot.dataset["pulse"] = shouldPulse ? "true" : "false";
    }
  };

  update(options.state ?? "idle", options.pulse);
  return { element: dot, update };
}
