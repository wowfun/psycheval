// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/core/overlays.js").MenuBehaviorHandle} MenuBehaviorHandle
 * @typedef {import("../vendor/pretty-aui/core/overlays.js").MenuBehaviorOptions} MenuBehaviorOptions
 */
import { getOwnerDocument } from "../vendor/pretty-aui/core/dom.js";
import { bindMenuBehavior } from "../vendor/pretty-aui/core/overlays.js";

/**
 * @typedef {{ readonly id: string; readonly label: string; }} MenuEntryDescriptor
 */

/**
 * @param {MenuBehaviorOptions} options
 * @returns {MenuBehaviorHandle}
 */
export function mountMenu(options) {
  options.menu.classList.add("aui-root", "aui-menu");
  return bindMenuBehavior(options);
}

/**
 * @typedef {Omit<MenuBehaviorOptions, "menu" | "onSelect"> & { readonly items: readonly MenuEntryDescriptor[]; readonly onAction?: (id: string, element: HTMLElement) => void; }} CreateMenuOptions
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
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "aui-menu__item";
    btn.dataset["menuId"] = item.id;
    btn.setAttribute("role", "menuitem");
    btn.textContent = item.label;
    menu.appendChild(btn);
  }

  const mountHost = options.trigger.closest("dialog") ?? doc.body;
  mountHost.appendChild(menu);
  const behavior = bindMenuBehavior({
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
