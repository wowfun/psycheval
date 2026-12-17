// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/core/overlays.js").MenuBehaviorHandle} MenuBehaviorHandle
 * @typedef {import("../vendor/pretty-aui/core/overlays.js").MenuBehaviorOptions} MenuBehaviorOptions
 */
import { getOwnerDocument } from "../vendor/pretty-aui/core/dom.js";
import { bindMenuBehavior } from "../vendor/pretty-aui/core/overlays.js";
import { createIcon } from "./icons.js";

/**
 * @typedef {| { readonly kind?: "action"; readonly id: string; readonly label: string; readonly disabled?: boolean; readonly checked?: boolean; } | { readonly kind: "link"; readonly id: string; readonly label: string; readonly href: string; } | { readonly kind: "separator" }} MenuEntryDescriptor
 */

/**
 * @param {MenuBehaviorOptions} options
 * @returns {MenuBehaviorHandle}
 */
export function mountMenu(options) {
  options.menu.classList.add("aui-root", "aui-menu");
  if (options.backdrop || options.sheetOnCoarsePointer === false) {
    return bindMenuBehavior(options);
  }
  const doc = getOwnerDocument(options.menu);
  const backdrop = doc.createElement("div");
  backdrop.className = "aui-root aui-sheet-backdrop";
  backdrop.hidden = true;
  if (options.menu.parentNode) {
    options.menu.before(backdrop);
  } else {
    (options.trigger.closest("dialog") ?? doc.body).appendChild(backdrop);
  }
  const behavior = bindMenuBehavior({ ...options, backdrop });
  return {
    get isOpen() {
      return behavior.isOpen;
    },
    open: behavior.open,
    close: behavior.close,
    toggle: behavior.toggle,
    destroy() {
      behavior.destroy();
      backdrop.remove();
    },
  };
}

/**
 * @typedef {Omit< MenuBehaviorOptions, "menu" | "onSelect" > & { readonly items: readonly MenuEntryDescriptor[]; readonly onAction?: (id: string, element: HTMLElement) => void; }} CreateMenuOptions
 */

/**
 * @typedef {{ readonly menu: HTMLElement; readonly behavior: MenuBehaviorHandle; destroy(): void; }} MountedMenu
 */

/**
 * @param {CreateMenuOptions} options
 * @returns {MountedMenu}
 */
export function createMenu(options) {
  const doc = getOwnerDocument(options.trigger);
  const menu = doc.createElement("div");
  menu.className = "aui-root aui-menu";
  menu.setAttribute("focusgroup", "menu nomemory");
  menu.hidden = true;

  for (const item of options.items) {
    if (item.kind === "separator") {
      const hr = doc.createElement("hr");
      hr.className = "aui-menu__separator";
      hr.setAttribute("aria-hidden", "true");
      menu.appendChild(hr);
      continue;
    }
    if (item.kind === "link") {
      const a = doc.createElement("a");
      a.className = "aui-menu__item";
      a.href = item.href;
      a.dataset["menuId"] = item.id;
      a.setAttribute("role", "menuitem");
      a.textContent = item.label;
      menu.appendChild(a);
      continue;
    }
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "aui-menu__item";
    btn.dataset["menuId"] = item.id;
    if (item.disabled) btn.disabled = true;
    if (item.checked !== undefined) {
      const labelSpan = doc.createElement("span");
      labelSpan.className = "aui-menu__label";
      labelSpan.textContent = item.label;
      btn.append(labelSpan, createIcon({ doc, name: "check", size: 14 }));
      btn.setAttribute("role", "menuitemcheckbox");
      btn.setAttribute("aria-checked", String(item.checked));
    } else {
      btn.textContent = item.label;
      btn.setAttribute("role", "menuitem");
    }
    menu.appendChild(btn);
  }

  const mountHost = options.trigger.closest("dialog") ?? doc.body;
  mountHost.appendChild(menu);
  const behavior = mountMenu({
    ...options,
    menu,
    onSelect: (el) => {
      const id = el.dataset["menuId"];
      if (id) options.onAction?.(id, el);
    },
  });

  return {
    menu,
    behavior,
    destroy() {
      behavior.destroy();
      menu.remove();
    },
  };
}
