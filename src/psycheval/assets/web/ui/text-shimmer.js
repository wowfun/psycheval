// @ts-check
/**
 * @typedef {{ readonly doc?: Document; readonly text: string; readonly active?: boolean; readonly className?: string; }} CreateTextShimmerOptions
 */

/**
 * @typedef {{ readonly element: HTMLSpanElement; setText(text: string): void; setActive(active: boolean): void; }} MountedTextShimmer
 */

/**
 * @param {CreateTextShimmerOptions} options
 * @returns {MountedTextShimmer}
 */
export function createTextShimmer(
  options,
) {
  const doc = options.doc ?? document;
  const span = doc.createElement("span");
  span.className = options.className
    ? `aui-shimmer ${options.className}`
    : "aui-shimmer";
  span.textContent = options.text;
  span.dataset["active"] = options.active !== false ? "true" : "false";

  return {
    element: span,
    /**
     * @param {string} text
     */
    setText(text) {
      if (span.textContent !== text) span.textContent = text;
    },
    /**
     * @param {boolean} active
     */
    setActive(active) {
      span.dataset["active"] = active ? "true" : "false";
    },
  };
}
