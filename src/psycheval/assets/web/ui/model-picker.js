// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/session/store.js").SessionConfigOption} SessionConfigOption
 */
import { isComposingKeyEvent } from "../vendor/pretty-aui/core/dom.js";
import { bindPopoverBehavior } from "../vendor/pretty-aui/core/overlays.js";
import {
  groupSessionConfigModels,
  isSearchableModelCatalog,
} from "../vendor/pretty-aui/session/composer.js";
import { createIcon } from "./icons.js";

/**
 * @typedef {{ readonly config: SessionConfigOption; readonly label: string; readonly value: string; readonly isModel: boolean; }} ModelPickerField
 */

/**
 * @param {| { readonly id?: string; readonly category?: string; readonly name?: string; } | null | undefined} cfg
 * @returns {boolean}
 */
export function isModelConfigOption(
  cfg,
) {
  return Boolean(
    cfg &&
    (cfg.category === "model" ||
      cfg.id === "model" ||
      /^model\b/i.test(cfg.name ?? "")),
  );
}

/**
 * @typedef {{ readonly modelSettings?: string; readonly searchModels?: string; readonly noMatchingModels?: string; readonly loadingModels?: string; }} ModelPickerLabels
 */

/**
 * @typedef {{ readonly onOpen?: () => void | Promise<void>; }} MountModelPickerOptions
 */

/**
 * @param {readonly ModelPickerField[]} a
 * @param {readonly ModelPickerField[]} b
 * @returns {boolean}
 */
function samePickerCatalog(
  a,
  b,
) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = /** @type {ModelPickerField} */ (a[i]);
    const right = /** @type {ModelPickerField} */ (b[i]);
    if (
      left.config.id !== right.config.id ||
      left.label !== right.label ||
      left.isModel !== right.isModel ||
      Boolean(left.config.readOnly) !== Boolean(right.config.readOnly)
    ) {
      return false;
    }
    const lo = left.config.options ?? [];
    const ro = right.config.options ?? [];
    if (lo.length !== ro.length) return false;
    for (let j = 0; j < lo.length; j += 1) {
      if (
        /** @type {{ readonly id: string; readonly name: string; readonly description?: string; }} */ (lo[j]).id !== /** @type {{ readonly id: string; readonly name: string; readonly description?: string; }} */ (ro[j]).id ||
        /** @type {{ readonly id: string; readonly name: string; readonly description?: string; }} */ (lo[j]).name !== /** @type {{ readonly id: string; readonly name: string; readonly description?: string; }} */ (ro[j]).name ||
        /** @type {{ readonly id: string; readonly name: string; readonly description?: string; }} */ (lo[j]).description !== /** @type {{ readonly id: string; readonly name: string; readonly description?: string; }} */ (ro[j]).description
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * @param {Document} doc
 * @param {ModelPickerLabels | undefined} labels
 * @param {(id: string, value: string) => Promise<boolean>} choose
 * @param {MountModelPickerOptions} [options]
 */
export function mountModelPicker(
  doc,
  labels,
  choose,
  options,
) {
  const element = doc.createElement("div");
  element.className = "aui-composer__model";
  const trigger = doc.createElement("button");
  trigger.type = "button";
  trigger.className = "aui-btn aui-btn--ghost";
  trigger.setAttribute("aria-haspopup", "dialog");
  const name = doc.createElement("span"),
    effort = doc.createElement("small"),
    chevron = createIcon({ doc, name: "chevron-down", size: 12 });
  trigger.append(name, effort, chevron);
  const panel = doc.createElement("div");
  panel.className = "aui-root aui-popover aui-composer__model-fields";
  panel.setAttribute("role", "dialog");
  const title = labels?.modelSettings ?? "Model settings";
  panel.setAttribute("aria-label", title);
  panel.hidden = element.hidden = true;
  element.append(trigger, panel);

  /** @type {readonly ModelPickerField[]} */
  let fields = [];
  /** @type {string | undefined} */
  let currentId;
  let busy = false;
  let loading = false;
  /** @type {Promise<void> | null} */
  let activeLoadPromise = null;
  let query = "";
  let generation = 0;

  function triggerOnOpen() {
    if (!options?.onOpen || activeLoadPromise) return;
    /** @type {void | Promise<void>} */
    let maybePromise;
    try {
      maybePromise = options.onOpen();
    } catch {
      return;
    }
    if (
      maybePromise &&
      typeof (/** @type {PromiseLike<void>} */ (maybePromise)).then === "function"
    ) {
      loading = true;
      panel.setAttribute("aria-busy", "true");
      const tracked = Promise.resolve(maybePromise).finally(() => {
        if (activeLoadPromise !== tracked) return;
        activeLoadPromise = null;
        loading = false;
        panel.setAttribute("aria-busy", String(busy));
        for (const el of Array.from(
          panel.querySelectorAll('[data-loading-models="true"]'),
        )) {
          el.remove();
        }
        /** @type {HTMLElement | null} */ (panel
          .querySelector(".aui-picker-choices"))
          ?.removeAttribute("aria-busy");
        if (overlay.isOpen) {
          overlay.updatePosition();
        }
      });
      activeLoadPromise = tracked;
    }
  }

  const overlay = bindPopoverBehavior({
    trigger,
    surface: panel,
    side: "top",
    align: "end",
    closeOnEscape: false,
    initialFocus: "none",
    onOpenChange(open) {
      generation++;
      currentId = undefined;
      query = "";
      if (open) {
        triggerOnOpen();
        showPane();
      }
    },
  });

  /**
   * @param {ModelPickerField} field
   */
  function groups(field) {
    const choices = field.config.options ?? [];
    if (field.isModel) return groupSessionConfigModels(choices).groups;
    return [
      {
        provider: "",
        items: choices.map((item) => ({ ...item, shortName: item.name })),
      },
    ];
  }
  /**
   * @param {ModelPickerField} field
   */
  function selection(field) {
    for (const group of groups(field)) {
      const match = group.items.find((item) => item.id === field.value);
      if (match) return match.shortName;
    }
    return field.value;
  }
  /**
   * @param {string} label
   * @param {() => void} action
   */
  function row(label, action) {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "aui-menu__item";
    button.textContent = label;
    button.addEventListener("click", action);
    return button;
  }
  /**
   * @param {string} [focusId]
   */
  function showPane(focusId) {
    const field = fields.find((item) => item.config.id === currentId);
    const prevSearch =
      doc.activeElement instanceof
        (doc.defaultView?.HTMLInputElement ?? HTMLInputElement) &&
      panel.contains(doc.activeElement) &&
      doc.activeElement.classList.contains("aui-picker-search")
        ? doc.activeElement
        : undefined;
    const prevSelStart = prevSearch?.selectionStart ?? null;
    const prevSelEnd = prevSearch?.selectionEnd ?? null;
    const prevSelDir = prevSearch?.selectionDirection ?? undefined;
    panel.replaceChildren();
    if (!field) {
      currentId = undefined;
      for (const entry of fields) {
        const isFieldReadOnly = Boolean(entry.config.readOnly);
        const button = row(entry.label, () => {
          if (isFieldReadOnly) return;
          currentId = entry.config.id;
          query = "";
          if (entry.isModel) triggerOnOpen();
          showPane();
        });
        button.dataset["field"] = entry.config.id;
        button.disabled = isFieldReadOnly;
        const value = doc.createElement("span");
        value.className = "aui-picker-value";
        value.textContent = selection(entry);
        button.append(value);
        if (!isFieldReadOnly) {
          button.append(createIcon({ doc, name: "chevron-right", size: 12 }));
        }
        panel.append(button);
      }
      if (loading) {
        const loadingRow = doc.createElement("div");
        loadingRow.className = "aui-picker-provider";
        loadingRow.dataset["loadingModels"] = "true";
        loadingRow.textContent = labels?.loadingModels ?? "Loading models…";
        panel.append(loadingRow);
      }
      (
        Array.from(panel.querySelectorAll("button")).find(
          (button) => button.dataset["field"] === focusId,
        ) ?? panel.querySelector("button")
      )?.focus();
      overlay.updatePosition();
      return;
    }

    const back = row(field.label, () => {
      currentId = undefined;
      showPane(field.config.id);
    });
    back.classList.add("aui-picker-back");
    back.prepend(createIcon({ doc, name: "chevron-right", size: 12 }));
    panel.append(back);
    const list = doc.createElement("div");
    list.className = "aui-picker-choices";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", field.label);
    const empty = doc.createElement("div");
    empty.className = "aui-picker-provider";
    empty.setAttribute("role", "status");
    empty.textContent = labels?.noMatchingModels ?? "No matching models";
    empty.hidden = true;
    const choices = groups(field);
    /**
     * @param {HTMLButtonElement} button
     * @param {boolean} isSelected
     */
    const syncOptionState = (
      button,
      isSelected,
    ) => {
      button.setAttribute("aria-selected", String(isSelected));
      if (busy) button.setAttribute("aria-disabled", "true");
      else button.removeAttribute("aria-disabled");
      const existingIcon = button.querySelector("svg");
      if (isSelected && !existingIcon) {
        button.append(createIcon({ doc, name: "check", size: 14 }));
      } else if (!isSelected && existingIcon) {
        existingIcon.remove();
      }
    };
    const indexed = choices.map((group) => ({
      provider: group.provider,
      items: group.items.map((item) => ({
        item,
        term: [group.provider, item.id, item.name, item.description]
          .join(" ")
          .toLowerCase(),
      })),
    }));
    /** @type {Map<string, HTMLButtonElement>} */
    const buttons = new Map();
    const draw = () => {
      const activeField =
        fields.find((item) => item.config.id === field.config.id) ?? field;
      list.replaceChildren();
      const term = query.trim().toLowerCase();
      for (const group of indexed) {
        const matches = group.items.filter((entry) =>
          entry.term.includes(term),
        );
        if (!matches.length) continue;
        const section = doc.createElement("div");
        if (group.provider) {
          const heading = doc.createElement("div");
          heading.className = "aui-picker-provider";
          heading.textContent =
            group.provider === "Models" ? activeField.label : group.provider;
          section.setAttribute("role", "group");
          section.setAttribute("aria-label", heading.textContent);
          section.append(heading);
        }
        for (const { item } of matches) {
          const previous = buttons.get(item.id);
          if (previous) {
            syncOptionState(previous, item.id === activeField.value);
            section.append(previous);
            continue;
          }
          const button = row(item.shortName, async () => {
            if (busy) return;
            const opened = generation;
            if (
              (await choose(activeField.config.id, item.id)) &&
              opened === generation &&
              overlay.isOpen
            ) {
              overlay.close("close-button");
            }
          });
          const caption = doc.createElement("span");
          caption.className = "aui-picker-name";
          caption.textContent = item.shortName;
          button.replaceChildren(caption);
          button.dataset["value"] = item.id;
          button.setAttribute("role", "option");
          syncOptionState(button, item.id === activeField.value);
          if (item.description) button.title = item.description;
          buttons.set(item.id, button);
          section.append(button);
        }
        list.append(section);
      }
      const optionEls = Array.from(
        /** @type {NodeListOf<HTMLButtonElement>} */ (list.querySelectorAll('button[role="option"]')),
      );
      const activeOpt =
        optionEls.find((b) => b.dataset["value"] === focusId) ??
        optionEls.find((b) => b.getAttribute("aria-selected") === "true") ??
        optionEls[0];
      for (const opt of optionEls) {
        opt.tabIndex = opt === activeOpt ? 0 : -1;
      }
      const hasMatches = list.childElementCount > 0;
      list.hidden = !hasMatches;
      empty.hidden = hasMatches;
    };
    list.addEventListener("focusin", (/** @type {FocusEvent} */ event) => {
      const target = /** @type {HTMLElement | null} */ (event.target);
      if (
        target?.tagName === "BUTTON" &&
        target.getAttribute("role") === "option"
      ) {
        for (const opt of Array.from(
          /** @type {NodeListOf<HTMLButtonElement>} */ (list.querySelectorAll('button[role="option"]')),
        )) {
          opt.tabIndex = opt === target ? 0 : -1;
        }
      }
    });
    /** @type {HTMLInputElement | undefined} */
    let search;
    if (
      field.isModel &&
      isSearchableModelCatalog(field.config.options?.length ?? 0)
    ) {
      search = prevSearch ?? doc.createElement("input");
      if (!prevSearch) {
        search.type = "search";
        search.className = "aui-input aui-picker-search";
        search.placeholder = labels?.searchModels ?? "Search models";
        search.setAttribute("aria-label", search.placeholder);
        search.value = query;
      }
      search.oninput = () => {
        query = /** @type {HTMLInputElement} */ (search).value;
        draw();
      };
      panel.append(search);
    }
    if (field.isModel && loading) {
      const loadingRow = doc.createElement("div");
      loadingRow.className = "aui-picker-provider";
      loadingRow.dataset["loadingModels"] = "true";
      loadingRow.textContent = labels?.loadingModels ?? "Loading models…";
      panel.append(loadingRow);
      list.setAttribute("aria-busy", "true");
    }
    panel.append(list, empty);
    draw();
    const rows = Array.from(list.querySelectorAll("button"));
    const focused = rows.find((item) => item.dataset["value"] === focusId);
    const focusTarget =
      (prevSearch && search ? search : undefined) ??
      focused ??
      search ??
      /** @type {HTMLElement | null} */ (list.querySelector('[aria-selected="true"]')) ??
      rows[0] ??
      back;
    if (doc.activeElement !== focusTarget) {
      focusTarget.focus({ preventScroll: true });
    }
    if (
      focusTarget === search &&
      prevSelStart !== null &&
      prevSelEnd !== null
    ) {
      try {
        search.setSelectionRange(prevSelStart, prevSelEnd, prevSelDir);
      } catch {
        // Ignore input types that reject selection ranges in legacy hosts.
      }
    }
    overlay.updatePosition();
  }

  function syncOpenPaneInPlace() {
    if (!currentId) {
      for (const entry of fields) {
        const btn = /** @type {HTMLButtonElement | null} */ (panel.querySelector(
          `button[data-field="${CSS.escape(entry.config.id)}"]`,
        ));
        const valEl = /** @type {HTMLElement | null | undefined} */ (btn?.querySelector(".aui-picker-value"));
        if (valEl) {
          const nextText = selection(entry);
          if (valEl.textContent !== nextText) valEl.textContent = nextText;
        }
      }
      return;
    }
    const activeField = fields.find((item) => item.config.id === currentId);
    if (!activeField) {
      showPane();
      return;
    }
    for (const btn of /** @type {NodeListOf<HTMLButtonElement>} */ (panel.querySelectorAll(
      '[role="option"]',
    ))) {
      const isSelected = btn.dataset["value"] === activeField.value;
      btn.setAttribute("aria-selected", String(isSelected));
      if (busy) btn.setAttribute("aria-disabled", "true");
      else btn.removeAttribute("aria-disabled");
      const existingIcon = btn.querySelector("svg");
      if (isSelected && !existingIcon) {
        btn.append(createIcon({ doc, name: "check", size: 14 }));
      } else if (!isSelected && existingIcon) {
        existingIcon.remove();
      }
    }
  }

  panel.onkeydown = (event) => {
    if (isComposingKeyEvent(event)) return;
    const inSearchInput =
      event.target instanceof
      (doc.defaultView?.HTMLInputElement ?? HTMLInputElement);
    if (
      event.key === "Escape" ||
      (event.key === "ArrowLeft" && !inSearchInput)
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (currentId) {
        const previous = currentId;
        currentId = undefined;
        showPane(previous);
      } else overlay.close("escape");
      return;
    }
    const choices = Array.from(
      /** @type {NodeListOf<HTMLButtonElement>} */ (panel.querySelectorAll(
        currentId ? '[role="option"]' : "button:not(:disabled)",
      )),
    );
    if (!choices.length) return;
    const index = choices.indexOf(/** @type {HTMLButtonElement} */ (doc.activeElement));
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next =
        event.key === "ArrowDown"
          ? index + 1
          : (index < 0 ? choices.length : index) - 1;
      choices[(next + choices.length) % choices.length]?.focus();
    } else if (!inSearchInput && event.key === "Home") {
      event.preventDefault();
      choices[0]?.focus();
    } else if (!inSearchInput && event.key === "End") {
      event.preventDefault();
      choices[choices.length - 1]?.focus();
    } else if (event.key === "Enter" && inSearchInput) {
      event.preventDefault();
      choices[0]?.focus();
    }
  };
  return {
    element,
    close: () => overlay.close(),
    /**
     * @param {readonly ModelPickerField[]} next
     * @param {boolean} pending
     */
    update(next, pending) {
      const sorted = [...next].sort(
        (a, b) => Number(b.isModel) - Number(a.isModel),
      );
      const sameCatalog = samePickerCatalog(fields, sorted);
      const sameValues =
        sameCatalog &&
        fields.every((field, idx) => field.value === /** @type {ModelPickerField} */ (sorted[idx]).value);
      const sameBusy = busy === pending;
      fields = sorted;
      busy = pending;
      const allReadOnly =
        fields.length > 0 &&
        fields.every((field) => Boolean(field.config.readOnly));
      element.hidden = !fields.length;
      if (element.hidden || allReadOnly) overlay.close();
      trigger.disabled = allReadOnly;
      if (allReadOnly) trigger.dataset["readonly"] = "true";
      else delete trigger.dataset["readonly"];
      chevron.toggleAttribute("hidden", allReadOnly);
      chevron.style.display = allReadOnly ? "none" : "";
      name.textContent = fields
        .filter((field) => field.isModel)
        .map(selection)
        .join(" · ");
      effort.textContent = fields
        .filter((field) => !field.isModel)
        .map(selection)
        .join(" · ");
      const summaryLabel = [name.textContent, effort.textContent]
        .filter(Boolean)
        .join(" · ");
      trigger.title = allReadOnly
        ? summaryLabel
        : [title, summaryLabel].filter(Boolean).join(" — ");
      trigger.setAttribute("aria-label", trigger.title);
      if (
        loading &&
        !sameCatalog &&
        fields.some(
          (field) =>
            field.isModel &&
            (field.config.options ?? []).some((opt) => opt.id !== ""),
        )
      ) {
        loading = false;
      }
      panel.setAttribute("aria-busy", String(busy || loading));
      if (overlay.isOpen) {
        if (!sameCatalog) {
          const active = /** @type {HTMLElement | null} */ (doc.activeElement);
          showPane(active?.dataset["value"] ?? active?.dataset["field"]);
        } else if (!sameValues || !sameBusy) {
          syncOpenPaneInPlace();
        }
      }
    },
    destroy: () => overlay.destroy(),
  };
}
