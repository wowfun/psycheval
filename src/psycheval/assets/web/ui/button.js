// @ts-check
import { writeClipboard } from "../vendor/pretty-aui/core/controls.js";

/**
 * @param {string} text
 * @param {Document} doc
 * @returns {boolean}
 */
function legacyDomCopy(text, doc) {
  if (!doc.body) return false;
  const previousFocus =
    doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
  const textarea = doc.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.setAttribute("aria-hidden", "true");
  textarea.style.setProperty("position", "fixed");
  textarea.style.setProperty("inset-block-start", "0");
  textarea.style.setProperty("inset-inline-start", "-9999px");
  textarea.style.setProperty("opacity", "0");
  textarea.style.setProperty("pointer-events", "none");
  doc.body.appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return Boolean(doc.execCommand?.("copy"));
  } catch {
    return false;
  } finally {
    textarea.remove();
    try {
      previousFocus?.focus({ preventScroll: true });
    } catch {
      // Ignore focus restoration failures on detached nodes.
    }
  }
}

/**
 * @param {string} text
 * @param {Document} [doc]
 * @returns {Promise<boolean>}
 */
export async function copyTextWithFallback(
  text,
  doc = document,
) {
  if (await writeClipboard(text, doc)) return true;
  return legacyDomCopy(text, doc);
}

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
    void copyTextWithFallback(getText(), button.ownerDocument ?? document).then(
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
