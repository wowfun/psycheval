// @ts-check
/**
 * @typedef {| "idle" | "active" | "running" | "in_progress" | "preparing" | "completed" | "success" | "requires_action" | "warn" | "cancelling" | "stopped" | "failed" | "error" | "auto_denied" | "done"} SemanticDotState
 */

/**
 * @typedef {{ readonly doc?: Document; readonly state?: SemanticDotState | string; readonly pulse?: boolean; readonly ariaLabel?: string; }} CreateStateDotOptions
 */

/**
 * @typedef {{ readonly element: HTMLSpanElement; update(state: SemanticDotState | string, pulse?: boolean): void; }} MountedStateDot
 */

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
  if (options.ariaLabel) {
    dot.setAttribute("role", "img");
    dot.setAttribute("aria-label", options.ariaLabel);
  } else {
    dot.setAttribute("aria-hidden", "true");
  }

  /**
   * @param {SemanticDotState | string} state
   * @param {boolean} [pulse]
   * @returns {void}
   */
  const update = (state, pulse) => {
    dot.dataset["state"] = state;
    const shouldPulse =
      pulse ??
      (state === "active" ||
        state === "running" ||
        state === "in_progress" ||
        state === "preparing");
    dot.dataset["pulse"] = shouldPulse ? "true" : "false";
  };

  update(options.state ?? "idle", options.pulse);
  return { element: dot, update };
}
