// @ts-check
import { mountMenu } from "../ui/menu.js";
import { t } from "./shared.js";

/** @type {WeakMap<Document, number>} */
const docIdCounters = new WeakMap();

/**
 * @param {Document} doc
 * @param {string} prefix
 * @returns {string}
 */
function nextDocId(doc, prefix) {
  const next = (docIdCounters.get(doc) ?? 0) + 1;
  docIdCounters.set(doc, next);
  return `${prefix}-${next}`;
}

/**
 * @typedef {{ readonly id: string; readonly label: string; readonly description: string; readonly run: () => string; }} PromptItem
 * @typedef {{ readonly id: string; readonly label: string; readonly children: readonly PromptItem[]; }} PromptGroup
 */

/**
 * @param {HTMLElement} host
 * @param {HTMLElement} toolbar
 * @param {import("../vendor/pretty-aui/session/store.js").ConversationStore} store
 * @param {() => import("../vendor/pretty-aui/session/composer.js").SessionKey | null} activeKey
 * @param {{ readonly hasReference: () => boolean; readonly loadReference: (ctx: { signal: AbortSignal }) => Promise<string | undefined>; readonly getPromptGroups: () => readonly PromptGroup[]; }} sources
 * @param {(message: string) => void} reportError
 */
export function mountPromptMenu(host, toolbar, store, activeKey, sources, reportError) {
  const doc = host.ownerDocument;
  const reference = doc.createElement("button");
  const trigger = doc.createElement("button");
  for (const button of [trigger, reference]) {
    button.type = "button";
    button.className = "aui-btn aui-btn--ghost";
  }
  trigger.textContent = t("acp_prompts", "Prompts");
  reference.textContent = t("acp_references", "References");
  const menu = doc.createElement("div");
  menu.className = "aui-root aui-menu acp-prompts";
  menu.setAttribute("aria-label", trigger.textContent);
  menu.hidden = true;
  toolbar.append(trigger, reference);
  host.append(menu);

  let selection = new AbortController();
  /** @param {(ctx: { signal: AbortSignal }) => Promise<string | undefined> | string | undefined} runFn */
  const run = runFn => {
    const key = activeKey();
    if (!key || !runFn) return;
    const selectionSignal = selection.signal;
    return store.runComposerAction(key, async context => {
      const signal = AbortSignal.any([selectionSignal, context.signal]);
      const result = await runFn({ ...context, signal });
      if (!signal.aborted) return result;
    }).catch(error => {
      if (!selectionSignal.aborted) reportError(error.message);
    });
  };
  reference.onclick = () => run(sources.loadReference);
  /** @type {WeakMap<Element, PromptItem>} */
  const byButton = new WeakMap();

  function syncReference() {
    reference.hidden = !sources.hasReference();
  }

  function refresh() {
    syncReference();
    const groups = sources.getPromptGroups();
    menu.replaceChildren();
    for (const group of groups) {
      if (!group.children.length) continue;
      const section = doc.createElement("div");
      section.setAttribute("role", "group");
      section.setAttribute("aria-label", group.label);
      const heading = doc.createElement("strong");
      heading.textContent = group.label;
      section.append(heading);
      for (const action of group.children) {
        const item = doc.createElement("button");
        item.type = "button";
        item.className = "aui-menu__item";
        item.setAttribute("role", "menuitem");
        item.title = action.description;
        const titleEl = doc.createElement("span");
        titleEl.className = "acp-prompt-title";
        titleEl.id = nextDocId(doc, "acp-prompt-title");
        titleEl.textContent = action.label;
        const preview = doc.createElement("small");
        preview.id = nextDocId(doc, "acp-prompt-preview");
        preview.textContent = action.description;
        item.setAttribute("aria-labelledby", titleEl.id);
        item.setAttribute("aria-describedby", preview.id);
        item.append(titleEl, preview);
        byButton.set(item, action);
        section.append(item);
      }
      menu.append(section);
    }
    trigger.hidden = !menu.childElementCount;
  }

  const behavior = mountMenu({
    trigger,
    menu,
    side: "top",
    onSelect: item => {
      const prompt = byButton.get(item);
      if (prompt) void run(prompt.run);
    },
  });
  refresh();

  return {
    run,
    refresh,
    syncReference,
    cancelSelection() {
      selection.abort();
      selection = new AbortController();
    },
    destroy() {
      selection.abort();
      behavior.destroy();
      menu.remove();
      reference.remove();
      trigger.remove();
    },
  };
}
