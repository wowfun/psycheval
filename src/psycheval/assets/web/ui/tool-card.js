// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/core/dom.js").DisposeBag} DisposeBag
 * @typedef {import("../vendor/pretty-aui/session/tools.js").SessionToolItem} SessionToolItem
 */
import { formatMessage, t } from "../modules/shared.js";
import { bindCopyFeedback, createElement } from "./dom.js";

/**
 * @typedef {{ readonly element: HTMLDetailsElement; update(item: SessionToolItem): void; }} MountedToolCard
 */

/**
 * @param {string} uri
 * @param {Document} doc
 * @returns {boolean}
 */
function isAllowedToolUri(uri, doc) {
  try {
    return /^(https?:|mailto:)$/.test(new URL(uri, doc.baseURI).protocol);
  } catch {
    return false;
  }
}

/**
 * @param {{ readonly doc?: Document; readonly item: SessionToolItem; readonly defaultOpen?: boolean; readonly bag?: DisposeBag; }} options
 * @returns {MountedToolCard}
 */
export function createToolCard(options) {
  const doc = options.doc ?? document;
  const details = createElement(doc, "details", "aui-tool");
  details.dataset["toolId"] = options.item.id;
  if (options.defaultOpen) details.open = true;

  const summary = createElement(doc, "summary", "aui-tool__summary");
  const titleSpan = createElement(doc, "span");
  const badge = createElement(doc, "span", "aui-badge");
  summary.append(titleSpan, badge);

  const body = createElement(doc, "div", "aui-tool__body");
  const copyButton = createElement(doc, "button", "aui-btn", t("acp_copy", "Copy"));
  copyButton.type = "button";

  const outputHost = createElement(doc, "div");
  const supplementaryHost = createElement(doc, "div");
  let copyText = "";
  let latest = options.item;
  let expanded = false;
  const renderOutput = () => {
    outputHost.replaceChildren();
    if (!details.open) return;
    const p = latest.presentation;
    const pre = createElement(doc, "pre", "acp-tool-output");
    if (p.kind === "terminal" && p.command) outputHost.append(createElement(doc, "code", undefined, p.command));
    if (p.kind === "read") outputHost.append(createElement(doc, "span", undefined, p.path));
    if (latest.inputText) outputHost.append(createElement(doc, "pre", undefined, latest.inputText));
    let lines;
    if (p.kind === "diff") {
      outputHost.append(createElement(doc, "span", undefined, p.path));
      lines = [
        ...(p.oldText ? p.oldText.split("\n").map(text => `− ${text}`) : []),
        ...(p.newText ? p.newText.split("\n").map(text => `+ ${text}`) : []),
      ];
    } else if (p.kind === "read") lines = latest.outputText.split("\n");
    if (lines) {
      const keep = p.kind === "diff" ? 7 : 8;
      const omitted = lines.length - keep;
      const visible = !expanded && omitted > 0 ? [...lines.slice(0, keep - 4), ...lines.slice(-4)] : lines;
      pre.textContent = visible.join("\n");
      outputHost.append(pre);
      if (omitted > 0) {
        const toggle = createElement(
          doc,
          "button",
          "aui-btn",
          expanded
            ? t("acp_tool_collapse_lines", "Show less")
            : formatMessage("acp_tool_expand_lines", "... more {count} lines", { count: omitted }),
        );
        toggle.type = "button";
        toggle.setAttribute("aria-expanded", String(expanded));
        toggle.onclick = () => {
          expanded = !expanded;
          renderOutput();
          outputHost.querySelector("button")?.focus();
        };
        outputHost.append(toggle);
      }
    } else {
      pre.textContent = latest.outputText;
      outputHost.append(pre);
    }
  };
  details.addEventListener("toggle", renderOutput);
  bindCopyFeedback(copyButton, () => copyText, doc, options.bag, { stopPropagation: true });
  body.append(copyButton, outputHost, supplementaryHost);
  details.append(summary, body);

  /**
   * @param {SessionToolItem} item
   */
  const update = (item) => {
    latest = item;
    details.dataset.toolBlock = item.presentation.kind;
    titleSpan.textContent =
      item.locations.length > 0
        ? `${item.title} (${item.locations[0]})`
        : item.title;
    badge.dataset.status = item.status;
    badge.textContent = t(`acp_status_${item.status}`, item.status);
    copyText = item.copyText;
    copyButton.hidden = !copyText;
    if (details.open) renderOutput();
    supplementaryHost.replaceChildren();
    for (const block of item.supplementary) {
      if (block.kind === "link") {
        if (isAllowedToolUri(block.uri, doc)) {
          const anchor = createElement(doc, "a", undefined, block.title);
          anchor.href = block.uri;
          anchor.target = "_blank";
          anchor.rel = "noopener noreferrer";
          supplementaryHost.append(anchor);
        } else {
          supplementaryHost.append(
            createElement(
              doc,
              "span",
              undefined,
              block.title === block.uri
                ? block.uri
                : `${block.title} (${block.uri})`,
            ),
          );
        }
      } else {
        supplementaryHost.append(
          createElement(
            doc,
            block.kind === "location" ? "div" : "p",
            undefined,
            block.kind === "location"
              ? block.line !== undefined
                ? `${block.path}:${block.line}`
                : block.path
              : block.text,
          ),
        );
      }
    }
  };
  update(options.item);
  return { element: details, update };
}
