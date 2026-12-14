// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/core/native-dialog.js").DialogBehaviorHandle} DialogBehaviorHandle
 * @typedef {import("../vendor/pretty-aui/core/native-dialog.js").NativeDialogBehaviorOptions} NativeDialogBehaviorOptions
 */
import { bindNativeDialog } from "../vendor/pretty-aui/core/native-dialog.js";

/**
 * @typedef {{ readonly close?: string; }} DialogLabels
 */

/**
 * @typedef {Omit< NativeDialogBehaviorOptions, "dialog" | "contentHost" > & { readonly doc?: Document; readonly title?: string; readonly ariaLabel?: string; readonly labels?: DialogLabels; readonly className?: string; }} CreateDialogOptions
 */

/**
 * @typedef {{ readonly element: HTMLDialogElement; readonly body: HTMLElement; readonly behavior: DialogBehaviorHandle; destroy(): void; }} MountedDialog
 */

let nextDialogTitleId = 1;

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {Document} doc
 * @param {K} tag
 * @param {string} [className]
 * @param {string} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
function createElement(
  doc,
  tag,
  className,
  text,
) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/**
 * @param {HTMLDialogElement} dialog
 * @param {Omit<NativeDialogBehaviorOptions, "dialog"> & { readonly ariaLabel?: string; }} [options]
 * @returns {DialogBehaviorHandle}
 */
export function mountDialog(
  dialog,
  options = {},
) {
  const { ariaLabel, ...rest } = options;
  dialog.classList.add("aui-root", "aui-dialog");
  if (ariaLabel) {
    dialog.setAttribute("aria-label", ariaLabel);
  } else if (
    !dialog.hasAttribute("aria-label") &&
    !dialog.hasAttribute("aria-labelledby")
  ) {
    const heading = /** @type {HTMLElement | null} */ (dialog.querySelector(
      ".aui-dialog__title,h1,h2,h3",
    ));
    if (heading) {
      dialog.setAttribute(
        "aria-labelledby",
        (heading.id ||= `aui-dialog-title-${nextDialogTitleId++}`),
      );
    }
  }
  return bindNativeDialog({ ...rest, dialog });
}

/**
 * @param {CreateDialogOptions} [options]
 * @returns {MountedDialog}
 */
export function createDialog(options = {}) {
  const {
    doc = document,
    title,
    labels,
    className,
    closeButtons: explicitCloseButtons = [],
    ...rest
  } = options;

  const dialog = createElement(doc, "dialog", className);
  const closeButtons = [...explicitCloseButtons];
  if (title) {
    const header = createElement(doc, "header", "aui-dialog__header");
    const closeButton = createElement(
      doc,
      "button",
      "aui-btn",
      labels?.close ?? "Close",
    );
    closeButton.type = "button";
    closeButtons.push(closeButton);
    header.append(
      createElement(doc, "h2", "aui-dialog__title", title),
      closeButton,
    );
    dialog.append(header);
  }
  const body = createElement(doc, "div", "aui-dialog__body");
  dialog.append(body);
  doc.body.append(dialog);
  const behavior = mountDialog(dialog, {
    ...rest,
    contentHost: body,
    closeButtons,
  });
  return {
    element: dialog,
    body,
    behavior,
    destroy() {
      behavior.destroy();
      dialog.remove();
    },
  };
}
