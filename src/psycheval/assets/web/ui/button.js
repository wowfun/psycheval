// @ts-check
import { writeClipboard } from "../vendor/pretty-aui/core/controls.js";

/**
 * @typedef {"default" | "primary" | "danger" | "ghost"} ButtonVariant
 */

/**
 * @typedef {{ readonly doc?: Document; readonly label: string; readonly variant?: ButtonVariant; readonly disabled?: boolean; readonly onClick?: (event: MouseEvent) => void; }} CreateButtonOptions
 */

/**
 * @param {CreateButtonOptions} options
 * @returns {HTMLButtonElement}
 */
export function createButton(options) {
  const doc = options.doc ?? document;
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className =
    options.variant === "primary"
      ? "aui-btn aui-btn--primary"
      : options.variant === "danger"
        ? "aui-btn aui-btn--danger"
        : options.variant === "ghost"
          ? "aui-btn aui-btn--ghost"
          : "aui-btn";
  btn.textContent = options.label;
  if (options.disabled) btn.disabled = true;
  if (options.onClick) btn.addEventListener("click", options.onClick);
  return btn;
}

/**
 * @param {HTMLButtonElement} button
 * @param {() => string} getText
 * @param {boolean} [stopPropagation]
 * @param {{ readonly copy?: string; readonly copied?: string }} [labels]
 * @param {(copied: boolean) => void} [render]
 * @returns {() => void}
 */
export function bindCopyFeedback(
  button,
  getText,
  stopPropagation = false,
  labels,
  render,
) {
  const copyLabel = labels?.copy ?? button.textContent ?? "Copy";
  const copiedLabel = labels?.copied ?? "Copied";
  const applyState =
    render ??
    ((/** @type {boolean} */ copied) => {
      button.textContent = copied ? copiedLabel : copyLabel;
    });
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let disposed = false;
  /**
   * @param {MouseEvent} event
   */
  const onClick = (event) => {
    if (stopPropagation) event.stopPropagation();
    void writeClipboard(getText(), button.ownerDocument ?? document).then(
      (copied) => {
        if (disposed || !copied) return;
        applyState(true);
        clearTimeout(timer);
        timer = setTimeout(() => {
          applyState(false);
        }, 1400);
      },
    );
  };
  button.addEventListener("click", onClick);
  return () => {
    disposed = true;
    clearTimeout(timer);
    button.removeEventListener("click", onClick);
  };
}
