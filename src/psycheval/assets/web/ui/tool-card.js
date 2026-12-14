// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/session/tools.js").SessionToolItem} SessionToolItem
 * @typedef {import("./tool-blocks.js").ToolBlockLabels} ToolBlockLabels
 */
import { createChevronRightIcon } from "./icons.js";
import { createStateDot } from "./state-dot.js";
import { createRichToolBlock, isAllowedToolUri } from "./tool-blocks.js";

/**
 * @typedef {ToolBlockLabels} ToolCardLabels
 */

/**
 * @typedef {{ readonly element: HTMLDetailsElement; destroy(): void; update(item: SessionToolItem): void; }} MountedToolCard
 */

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {Document} doc
 * @param {K} tag
 * @param {string} [cls]
 * @param {string} [txt]
 * @returns {HTMLElementTagNameMap[K]}
 */
function el(
  doc,
  tag,
  cls,
  txt,
) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (txt !== undefined) n.textContent = txt;
  return n;
}

/**
 * @param {{ readonly doc?: Document; readonly item: SessionToolItem; readonly defaultOpen?: boolean; readonly labels?: ToolCardLabels; }} options
 * @returns {MountedToolCard}
 */
export function createToolCard(options) {
  const doc = options.doc ?? document;
  const details = el(doc, "details", "aui-tool");
  details.dataset["toolId"] = options.item.id;
  if (options.defaultOpen) details.open = true;

  const summary = el(doc, "summary", "aui-tool__summary");
  const dot = createStateDot({ doc, state: options.item.status });
  const titleEl = el(doc, "span", "aui-tool__title");
  const subjectElement = el(doc, "span", "aui-tool__subject");
  const meta = el(doc, "span", "aui-tool__meta");
  const addedCount = el(doc, "span", "aui-tool__delta-add");
  const removedCount = el(doc, "span", "aui-tool__delta-del");
  const badge = el(doc, "span", "aui-badge");
  const chevron = el(doc, "span", "aui-tool__chevron");
  chevron.append(createChevronRightIcon(doc, 12));

  meta.append(addedCount, removedCount, badge);
  summary.append(dot.element, titleEl, subjectElement, meta, chevron);

  const body = el(doc, "div", "aui-tool__body");
  /** @type {ReturnType<typeof createRichToolBlock> | undefined} */
  let rich;
  let latest = options.item;
  /** @type {SessionToolItem | undefined} */
  let rendered;
  const supplementary = el(doc, "div", "aui-tool__supplementary");
  const subcallHost = el(doc, "div", "aui-tool__subcalls");
  subcallHost.hidden = true;

  body.append(supplementary, subcallHost);
  details.append(summary, body);

  /** @type {Map<string, MountedToolCard>} */
  const subCards = new Map();

  /**
   * @param {SessionToolItem} item
   */
  const update = (item) => {
    const presentation = item.presentation;
    details.dataset["toolBlock"] = presentation.kind;
    dot.update(item.status);
    titleEl.textContent = item.title;
    const subject =
      presentation.kind === "diff" || presentation.kind === "read"
        ? presentation.path
        : presentation.kind === "terminal" && presentation.command
          ? presentation.command
          : presentation.kind === "search"
            ? presentation.query
            : presentation.kind === "web"
              ? presentation.queryOrUrl
              : (item.locations[0] ?? "");
    subjectElement.textContent =
      subject && subject !== item.title ? subject : "";
    subjectElement.hidden = !subjectElement.textContent;

    if (presentation.kind === "diff") {
      const a = presentation.addedLines ?? 0;
      const d = presentation.removedLines ?? 0;
      addedCount.textContent = a > 0 ? `+${a}` : "";
      removedCount.textContent = d > 0 ? `-${d}` : "";
      addedCount.hidden = a <= 0;
      removedCount.hidden = d <= 0;
    } else addedCount.hidden = removedCount.hidden = true;

    const rawSt = item.rawStatus ?? item.status;
    badge.textContent = options.labels?.statusLabel
      ? options.labels.statusLabel(rawSt)
      : rawSt;
    badge.dataset["status"] = item.status;

    latest = item;
    renderBody();
  };

  const renderBody = () => {
    if (!details.open || latest === rendered) return;
    const item = latest;
    if (!rich) {
      rich = createRichToolBlock({
        doc,
        item,
        ...(options.labels !== undefined ? { labels: options.labels } : {}),
      });
      body.prepend(rich.element);
    } else rich.update(item);
    rendered = item;

    supplementary.replaceChildren(
      ...item.supplementary.map((b) => {
        if (b.kind === "link" && isAllowedToolUri(b.uri, doc)) {
          const a = el(doc, "a", undefined, b.title);
          a.href = b.uri;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          return a;
        }
        return el(
          doc,
          b.kind === "location" ? "div" : "span",
          undefined,
          b.kind === "link"
            ? b.title === b.uri
              ? b.uri
              : `${b.title} (${b.uri})`
            : b.kind === "location"
              ? b.line !== undefined
                ? `${b.path}:${b.line}`
                : b.path
              : b.text,
        );
      }),
    );
    supplementary.hidden = !supplementary.childElementCount;

    const subs = item.subCalls ?? [];
    if (!subs.length) {
      subcallHost.hidden = true;
      for (const child of subCards.values()) child.destroy();
      subCards.clear();
    } else {
      subcallHost.hidden = false;
      /** @type {Set<string>} */
      const seen = new Set();
      for (const sub of subs) {
        seen.add(sub.id);
        let c = subCards.get(sub.id);
        if (!c) {
          c = createToolCard({
            doc,
            item: sub,
            ...(options.labels !== undefined ? { labels: options.labels } : {}),
          });
          subCards.set(sub.id, c);
          subcallHost.append(c.element);
        } else c.update(sub);
      }
      for (const [id, c] of [...subCards]) {
        if (!seen.has(id)) {
          c.destroy();
          subCards.delete(id);
        }
      }
    }
  };

  details.addEventListener("toggle", renderBody);
  update(options.item);
  return {
    element: details,
    update,
    destroy() {
      details.removeEventListener("toggle", renderBody);
      rich?.destroy();
      for (const child of subCards.values()) child.destroy();
      subCards.clear();
      details.remove();
    },
  };
}
