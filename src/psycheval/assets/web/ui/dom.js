// @ts-check
import { createNoticeTimer, writeClipboard } from "../vendor/pretty-aui/core/controls.js";
import { t } from "../modules/shared.js";

/** @type {WeakMap<Document, number>} */
const docIdCounters = new WeakMap();

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {Document} doc
 * @param {K} tag
 * @param {string} [className]
 * @param {string} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
export function createElement(doc, tag, className, text) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/**
 * @param {Document} doc
 * @param {string} prefix
 * @returns {string}
 */
export function nextDocId(doc, prefix) {
  const next = (docIdCounters.get(doc) ?? 0) + 1;
  docIdCounters.set(doc, next);
  return `${prefix}-${next}`;
}

/**
 * @param {{ readonly id?: string; readonly category?: string } | null | undefined} config
 * @returns {boolean}
 */
export function isModelConfig(config) {
  return Boolean(config && (config.category === "model" || config.id === "model"));
}

/**
 * @param {HTMLButtonElement} button
 * @param {() => string} getText
 * @param {Document} doc
 * @param {import("../vendor/pretty-aui/core/dom.js").DisposeBag} [bag]
 * @param {{ readonly stopPropagation?: boolean }} [options]
 */
export function bindCopyFeedback(button, getText, doc, bag, options = {}) {
  /** @type {import("../vendor/pretty-aui/core/controls.js").NoticeTimerHandle | null} */
  let timer = null;
  const clearTimer = () => {
    timer?.destroy();
    timer = null;
  };
  bag?.add(clearTimer);
  button.addEventListener("click", (event) => {
    if (options.stopPropagation) event.stopPropagation();
    void writeClipboard(getText(), doc).then((copied) => {
      if (!copied) return;
      button.textContent = t("acp_copied", "Copied");
      clearTimer();
      timer = createNoticeTimer({
        durationMs: 1400,
        onDismiss: () => {
          button.textContent = t("acp_copy", "Copy");
          timer = null;
        },
      });
    });
  });
}
