// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/core/dom.js").DisposeBag} DisposeBag
 * @typedef {import("../vendor/pretty-aui/session/markdown.js").MarkdownBlock} MarkdownBlock
 * @typedef {import("../vendor/pretty-aui/session/markdown.js").MarkdownInlineToken} MarkdownInlineToken
 * @typedef {import("../vendor/pretty-aui/session/markdown.js").MarkdownPatch} MarkdownPatch
 */
import { getOwnerDocument } from "../vendor/pretty-aui/core/dom.js";
import { StreamingMarkdownBuffer } from "../vendor/pretty-aui/session/markdown.js";
import { t } from "../modules/shared.js";
import { bindCopyFeedback, createElement } from "./dom.js";

/**
 * @typedef {{ readonly element: HTMLElement; readonly codeTextNode: Text; appendCode(delta: string): void; setCode(code: string): void; }} MountedCodeBlock
 */

/**
 * @param {{ readonly doc?: Document; readonly language?: string; readonly initialCode?: string; readonly bag?: DisposeBag; }} options
 * @returns {MountedCodeBlock}
 */
export function createCodeBlock(options) {
  const doc = options.doc ?? document;
  const wrapper = createElement(doc, "div", "aui-code-block");
  const toolbar = createElement(doc, "div", "aui-code-block__toolbar");
  const languageBadge = createElement(
    doc,
    "span",
    "aui-badge",
    options.language || "text",
  );
  languageBadge.hidden = !options.language;

  const copyButton = createElement(doc, "button", "aui-btn", t("acp_copy", "Copy"));
  copyButton.type = "button";

  const pre = createElement(doc, "pre");
  const codeElement = createElement(
    doc,
    "code",
    options.language ? `language-${options.language}` : "",
  );
  const codeTextNode = doc.createTextNode(options.initialCode ?? "");
  codeElement.append(codeTextNode);
  pre.append(codeElement);

  bindCopyFeedback(copyButton, () => codeTextNode.data, doc, options.bag);

  toolbar.append(languageBadge, copyButton);
  wrapper.append(toolbar, pre);

  return {
    element: wrapper,
    codeTextNode,
    appendCode: (delta) => codeTextNode.appendData(delta),
    setCode: (code) => {
      codeTextNode.data = code;
    },
  };
}

/**
 * @typedef {{ readonly container: HTMLElement; readonly bag?: DisposeBag; }} MarkdownDomViewOptions
 */

/**
 * @typedef {{ updateText(fullText: string, finalized: boolean, contentRevision: number): void; }} MarkdownDomView
 */

/**
 * @typedef {{ element: HTMLElement; committed: boolean; codeBlock?: MountedCodeBlock; tableBody?: HTMLTableSectionElement; alignments?: readonly ("left" | "center" | "right" | null)[]; pendingRow?: HTMLTableRowElement | null; listOrdered?: boolean; listStart?: number; listItemCount?: number; }} BlockDomRecord
 */

/**
 * @param {MarkdownDomViewOptions} options
 * @returns {MarkdownDomView}
 */
export function createMarkdownDomView(options) {
  const { container, bag } = options;
  const doc = getOwnerDocument(container);
  container.classList.add("aui-md");

  const createBuffer = () => new StreamingMarkdownBuffer({ enableWikilinks: false });
  let buffer = createBuffer();
  let consumed = 0;
  let finalizedDone = false;
  /** @type {number | undefined} */
  let previousRevision;
  /** @type {Map<string, BlockDomRecord>} */
  const blocks = new Map();

  /**
   * @param {Element} parent
   * @param {readonly MarkdownInlineToken[]} tokens
   */
  const renderInlines = (parent, tokens) => {
    for (const token of tokens) {
      if (token.type === "text") {
        parent.append(token.text);
      } else if (token.type === "code") {
        parent.append(createElement(doc, "code", undefined, token.text));
      } else if (token.type === "br") {
        parent.append(createElement(doc, "br"));
      } else if (
        token.type === "strong" ||
        token.type === "em" ||
        token.type === "del"
      ) {
        const element = createElement(doc, token.type);
        renderInlines(element, token.children);
        parent.append(element);
      } else if (token.type === "link") {
        const anchor = createElement(doc, "a", undefined, token.label);
        anchor.href = token.href;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        parent.append(anchor);
      }
    }
  };

  /**
   * @param {readonly (readonly MarkdownInlineToken[])[]} cells
   * @param {readonly ("left" | "center" | "right" | null)[]} alignments
   * @param {boolean} isHeader
   * @returns {HTMLTableRowElement}
   */
  const buildTableRow = (cells, alignments, isHeader) => {
    const row = createElement(doc, "tr");
    for (let col = 0; col < cells.length; col += 1) {
      const cell = createElement(doc, isHeader ? "th" : "td");
      if (isHeader) cell.setAttribute("scope", "col");
      if (alignments[col]) {
        cell.dataset["align"] = /** @type {"center" | "left" | "right"} */ (alignments[col]);
      }
      renderInlines(cell, cells[col] ?? []);
      row.append(cell);
    }
    return row;
  };

  /**
   * @param {{ readonly inlines: readonly MarkdownInlineToken[] }} item
   * @returns {HTMLLIElement}
   */
  const buildListItem = (item) => {
    const listItem = createElement(doc, "li");
    const first = item.inlines[0];
    const task = first?.type === "text" && /^\[([ xX])\](?:[ \t]+|$)/.exec(first.text);
    if (task && first.type === "text") {
      const check = doc.createElement("input");
      check.type = "checkbox";
      check.disabled = true;
      check.checked = task[1].toLowerCase() === "x";
      listItem.append(check, " ", first.text.slice(task[0].length));
      renderInlines(listItem, item.inlines.slice(1));
      check.setAttribute("aria-label", listItem.textContent.trim() || t("task", "Task"));
    } else {
      renderInlines(listItem, item.inlines);
    }
    return listItem;
  };

  /**
   * @param {MarkdownBlock} block
   * @returns {Omit<BlockDomRecord, "committed">}
   */
  const renderBlock = (block) => {
    if (
      block.type === "heading" ||
      block.type === "paragraph" ||
      block.type === "blockquote"
    ) {
      const element = doc.createElement(
        block.type === "heading"
          ? `h${block.level}`
          : block.type === "paragraph"
            ? "p"
            : "blockquote",
      );
      renderInlines(element, block.inlines);
      return { element };
    }
    if (block.type === "hr") return { element: createElement(doc, "hr") };
    if (block.type === "list") {
      const listElement = createElement(doc, block.ordered ? "ol" : "ul");
      if (block.ordered && block.start !== 1) {
        (/** @type {HTMLOListElement} */ (listElement)).start = block.start;
      }
      for (const item of block.items) {
        listElement.append(buildListItem(item));
      }
      return {
        element: listElement,
        listOrdered: block.ordered,
        ...(block.ordered ? { listStart: block.start } : {}),
        listItemCount: block.items.length,
      };
    }
    if (block.type === "code") {
      const codeBlock = createCodeBlock({
        doc,
        language: block.language,
        initialCode: block.code,
        ...(bag ? { bag } : {}),
      });
      return { element: codeBlock.element, codeBlock };
    }
    const table = createElement(doc, "table");
    const thead = createElement(doc, "thead");
    thead.append(buildTableRow(block.headers, block.alignments, true));
    const tableBody = createElement(doc, "tbody");
    for (const rowCells of block.rows) {
      tableBody.append(buildTableRow(rowCells, block.alignments, false));
    }
    const pendingRow = block.pendingRow
      ? buildTableRow(block.pendingRow, block.alignments, false)
      : null;
    if (pendingRow) tableBody.append(pendingRow);
    table.append(thead, tableBody);
    return {
      element: table,
      tableBody,
      alignments: block.alignments,
      pendingRow,
    };
  };

  /**
   * @param {BlockDomRecord} record
   * @param {readonly (readonly MarkdownInlineToken[])[] | null | undefined} cells
   */
  const updatePendingTableRow = (record, cells) => {
    if (!record.tableBody) return;
    record.pendingRow?.remove();
    record.pendingRow = cells
      ? buildTableRow(cells, record.alignments ?? [], false)
      : null;
    if (record.pendingRow) record.tableBody.append(record.pendingRow);
  };

  /**
   * @param {readonly MarkdownPatch[]} patches
   */
  const applyPatches = (patches) => {
    for (let i = 0; i < patches.length; i++) {
      const patch = patches[i];
      const next = patches[i + 1];
      // Consecutive snapshots supersede one another. Delta operations must still
      // see their initial code/table node and be applied in original order.
      if (
        patch.op === "upsert-block" &&
        (next?.op === "upsert-block" || next?.op === "commit-block") &&
        patch.block.id === next.block.id
      ) {
        continue;
      }
      if (patch.op === "append-code") {
        blocks.get(patch.blockId)?.codeBlock?.appendCode(patch.textDelta);
      } else if (patch.op === "append-table-row") {
        const record = blocks.get(patch.blockId);
        if (record?.tableBody) {
          updatePendingTableRow(record, null);
          record.tableBody.append(
            buildTableRow(patch.cells, record.alignments ?? [], false),
          );
        }
      } else if (patch.op === "set-table-pending-row") {
        const record = blocks.get(patch.blockId);
        if (record) updatePendingTableRow(record, patch.cells);
      } else {
        const blockId =
          patch.op === "commit-block" ? patch.blockId : patch.block.id;
        const isCommit = patch.op === "commit-block";
        const existing = blocks.get(blockId);
        if (existing?.committed) continue;
        if (
          existing &&
          ((patch.block.type === "code" && existing.codeBlock) ||
            (patch.block.type === "table" && existing.tableBody))
        ) {
          if (patch.block.type === "table") {
            updatePendingTableRow(
              existing,
              !isCommit ? patch.block.pendingRow : null,
            );
          }
          if (isCommit) existing.committed = true;
          continue;
        }
        if (
          existing &&
          patch.block.type === "list" &&
          existing.listOrdered === patch.block.ordered &&
          (!patch.block.ordered || existing.listStart === patch.block.start) &&
          typeof existing.listItemCount === "number" &&
          patch.block.items.length >= existing.listItemCount
        ) {
          const prevCount = existing.listItemCount;
          if (prevCount > 0 && existing.element.lastElementChild) {
            const lastItem = patch.block.items[prevCount - 1];
            if (lastItem) {
              existing.element.lastElementChild.replaceWith(buildListItem(lastItem));
            }
          }
          for (let j = prevCount; j < patch.block.items.length; j += 1) {
            existing.element.append(buildListItem(patch.block.items[j]));
          }
          existing.listItemCount = patch.block.items.length;
          if (isCommit) existing.committed = true;
          continue;
        }
        const built = renderBlock(patch.block);
        if (existing) existing.element.replaceWith(built.element);
        else container.append(built.element);
        blocks.set(blockId, { ...built, committed: isCommit });
      }
    }
  };

  const reset = () => {
    buffer = createBuffer();
    consumed = 0;
    finalizedDone = false;
    previousRevision = undefined;
    blocks.clear();
    container.replaceChildren();
  };

  return {
    updateText(text, finalized, contentRevision) {
      if (
        (previousRevision !== undefined && contentRevision !== previousRevision) ||
        text.length < consumed ||
        (finalizedDone && (!finalized || text.length !== consumed))
      ) {
        reset();
      }
      previousRevision = contentRevision;
      let patches = text.length > consumed ? buffer.append(text.slice(consumed)) : [];
      consumed = text.length;
      if (finalized && !finalizedDone) {
        finalizedDone = true;
        patches = patches.concat(buffer.finish());
      }
      applyPatches(patches);
    },
  };
}
