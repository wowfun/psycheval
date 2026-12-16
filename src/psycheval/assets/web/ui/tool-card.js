// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/session/tools.js").SessionToolItem} SessionToolItem
 * @typedef {import("../vendor/pretty-aui/session/tools.js").ToolPresentation} ToolPresentation
 * @typedef {import("./icons.js").IconName} IconName
 * @typedef {import("./tool-blocks.js").ToolBlockLabels} ToolBlockLabels
 */
import { isToolStatusActive } from "../vendor/pretty-aui/session/tools.js";
import { createIcon } from "./icons.js";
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
 * @param {ToolPresentation} presentation
 * @param {string} [toolKind]
 * @returns {IconName}
 */
function resolveToolIconName(
  presentation,
  toolKind,
) {
  if (toolKind === "agent") {
    return "agent";
  }
  if (
    presentation.kind === "terminal" ||
    toolKind === "execute" ||
    toolKind === "terminal" ||
    toolKind === "bash"
  ) {
    return "terminal";
  }
  if (
    presentation.kind === "diff" ||
    toolKind === "edit" ||
    toolKind === "write" ||
    toolKind === "patch"
  ) {
    return "diff";
  }
  if (presentation.kind === "read" || toolKind === "read") {
    return "file";
  }
  if (presentation.kind === "search" || toolKind === "search") {
    return "search";
  }
  if (
    presentation.kind === "web" ||
    toolKind === "web" ||
    toolKind === "fetch"
  ) {
    return "globe";
  }
  if (presentation.kind === "question" || toolKind === "question") {
    return "prompt";
  }
  return "sliders";
}

/**
 * @param {string} [text]
 * @returns {string}
 */
function firstNonEmptyLine(text) {
  if (!text) return "";
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

/**
 * @param {SessionToolItem} sub
 * @returns {string}
 */
function summarizeSubCall(sub) {
  const p = sub.presentation;
  const target =
    p.kind === "diff" || p.kind === "read"
      ? p.path
      : p.kind === "terminal"
        ? firstNonEmptyLine(p.command ?? sub.inputText)
        : p.kind === "search"
          ? p.query
          : p.kind === "web"
            ? p.queryOrUrl
            : (sub.locations[0] ?? "");
  if (target && sub.title && target !== sub.title) {
    return `${sub.title}: ${target}`;
  }
  return target || sub.title;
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
  const leading = el(doc, "span", "aui-tool__leading");
  const iconSlot = el(doc, "span", "aui-tool__icon");
  const hoverChevron = createIcon({
    doc,
    name: "chevron-down",
    size: 12,
    className: "aui-tool__chevron-glyph",
  });
  leading.append(iconSlot, hoverChevron);

  const titleEl = el(doc, "span", "aui-tool__title");
  const subjectElement = el(doc, "span", "aui-tool__subject");
  const meta = el(doc, "span", "aui-tool__meta");
  const addedCount = el(doc, "span", "aui-tool__delta-add");
  const removedCount = el(doc, "span", "aui-tool__delta-del");
  const badge = el(doc, "span", "aui-badge");

  meta.append(addedCount, removedCount, badge);
  summary.append(leading, titleEl, subjectElement, meta);

  const body = el(doc, "div", "aui-tool__body");
  /** @type {ReturnType<typeof createRichToolBlock> | undefined} */
  let rich;
  let latest = options.item;
  /** @type {SessionToolItem | undefined} */
  let rendered;
  /** @type {IconName | undefined} */
  let currentIconName;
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
    const running = isToolStatusActive(item.status);
    details.dataset["toolBlock"] = presentation.kind;
    if (item.toolKind) details.dataset["toolKind"] = item.toolKind;
    else delete details.dataset["toolKind"];
    details.dataset["status"] = item.status;
    details.dataset["running"] = String(running);

    const nextIcon = resolveToolIconName(presentation, item.toolKind);
    if (nextIcon !== currentIconName) {
      currentIconName = nextIcon;
      iconSlot.replaceChildren(createIcon({ doc, name: nextIcon, size: 14 }));
    }

    let rowTitle = item.title;
    let subject = "";
    if (presentation.kind === "terminal") {
      const cmdPreview = firstNonEmptyLine(
        presentation.command ?? item.inputText,
      );
      if (
        !item.title ||
        item.title === presentation.command ||
        (presentation.command !== undefined &&
          item.title.length >= 256 &&
          presentation.command.startsWith(item.title)) ||
        item.title === "tool" ||
        item.title === "commandExecution"
      ) {
        rowTitle = options.labels?.terminalTitle ?? "Bash";
        subject = cmdPreview;
      } else {
        subject = cmdPreview && cmdPreview !== item.title ? cmdPreview : "";
      }
    } else if (presentation.kind === "diff" || presentation.kind === "read") {
      subject = presentation.path;
    } else if (presentation.kind === "search") {
      subject = presentation.glob
        ? `${presentation.query} (${presentation.glob})`
        : presentation.query;
    } else if (presentation.kind === "web") {
      subject = presentation.queryOrUrl;
    } else if (item.toolKind === "agent") {
      const subs = item.subCalls ?? [];
      /** @type {SessionToolItem | undefined} */
      let activeSub;
      for (let i = subs.length - 1; i >= 0; i -= 1) {
        if (isToolStatusActive(/** @type {SessionToolItem} */ (subs[i]).status)) {
          activeSub = subs[i];
          break;
        }
      }
      const focusSub = activeSub ?? subs.at(-1);
      if (focusSub) {
        subject = summarizeSubCall(focusSub);
      } else {
        const outLine = firstNonEmptyLine(item.outputText);
        subject =
          item.locations[0] ??
          (!outLine.startsWith("The subagent is working in the background")
            ? outLine
            : "");
      }
    } else {
      subject =
        item.locations[0] ??
        (item.status === "failed" ? firstNonEmptyLine(item.outputText) : "");
    }

    titleEl.textContent = rowTitle;
    subjectElement.textContent = subject && subject !== rowTitle ? subject : "";
    subjectElement.hidden = !subjectElement.textContent;

    const settledWithError =
      item.status === "failed" ||
      item.status === "stopped" ||
      item.status === "auto_denied";
    if (presentation.kind === "diff" && !settledWithError) {
      const a = presentation.addedLines ?? 0;
      const d = presentation.removedLines ?? 0;
      addedCount.textContent = a > 0 ? `+${a}` : "";
      removedCount.textContent = d > 0 ? `-${d}` : "";
      addedCount.hidden = a <= 0;
      removedCount.hidden = d <= 0;
    } else {
      addedCount.hidden = true;
      removedCount.hidden = true;
    }

    let badgeText = "";
    let badgeTone = item.status;
    if (presentation.kind === "terminal" && !presentation.background) {
      if (presentation.signal) {
        badgeText = presentation.signal;
        badgeTone = "failed";
      } else if (
        presentation.exitCode !== undefined &&
        presentation.exitCode !== null &&
        presentation.exitCode !== 0
      ) {
        badgeText = `exit ${presentation.exitCode}`;
        badgeTone = "failed";
      } else if (settledWithError) {
        const rawSt = item.rawStatus ?? item.status;
        badgeText = options.labels?.statusLabel
          ? options.labels.statusLabel(rawSt)
          : rawSt;
      }
    } else if (settledWithError) {
      const rawSt = item.rawStatus ?? item.status;
      badgeText = options.labels?.statusLabel
        ? options.labels.statusLabel(rawSt)
        : rawSt;
    } else if (item.toolKind === "agent") {
      const subCount = item.subCalls?.length ?? 0;
      if (subCount > 0) {
        badgeText = `${subCount} ${subCount === 1 ? "tool" : "tools"}`;
        badgeTone = running ? "in_progress" : "completed";
      } else if (running) {
        badgeText = "Running";
        badgeTone = "in_progress";
      }
    }

    badge.hidden = !badgeText;
    if (badgeText) {
      badge.textContent = badgeText;
      badge.dataset["status"] = badgeTone;
    }
    meta.hidden = addedCount.hidden && removedCount.hidden && badge.hidden;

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
