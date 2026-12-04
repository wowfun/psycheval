import { createCloseButton, esc, t } from "./shared.js";

const readers = new WeakMap();

export function disposeMainDetail(page) {
  readers.get(page?.querySelector(".workspace-main"))?.close(false);
}

/** The list stays mounted while its page-local detail is visible. */
export function openMainDetail(main, { id, title, opener, dispose }) {
  readers.get(main)?.close(false);
  const list = main.querySelector(":scope > .main-detail-list");
  list.id = `${id}-list`;
  list.setAttribute("role", "tabpanel");
  list.setAttribute("aria-labelledby", `${id}-list-tab`);
  const host = document.createElement("section");
  host.className = "main-detail-reader";
  host.dataset.preserveDisclosures = "";
  host.id = `${id}-reader`;
  host.setAttribute("role", "tabpanel");
  host.setAttribute("aria-labelledby", `${id}-reader-tab`);
  const bar = document.createElement("div");
  bar.className = "main-detail-bar";
  bar.innerHTML = `<div role="tablist" aria-label="${esc(t("main_content", "Main content"))}">
    <button type="button" role="tab" id="${id}-list-tab" aria-controls="${list.id}">${esc(t("list", "List"))}</button>
    <button type="button" role="tab" id="${id}-reader-tab" aria-controls="${host.id}">${esc(title)}</button>
    </div>${createCloseButton("data-close-main", t("close_main_detail", "Close main detail")).outerHTML}`;
  const tabs = [...bar.querySelectorAll("[role=tab]")];
  const layout = main.closest(".workspace-content");
  layout?.classList.add("comparing-details");
  function show(index) {
    list.hidden = index !== 0;
    host.hidden = index !== 1;
    tabs.forEach((tab, i) => {
      tab.tabIndex = i === index ? 0 : -1;
      tab.setAttribute("aria-selected", String(i === index));
    });
    tabs[index].focus({ preventScroll: true });
  }
  function close(focus = true) {
    dispose?.();
    layout?.classList.remove("comparing-details");
    list.hidden = false;
    list.removeAttribute("role");
    list.removeAttribute("aria-labelledby");
    host.remove();
    bar.remove();
    readers.delete(main);
    if (focus) {
      const button = opener?.isConnected && !opener.closest("[hidden]") ? opener
        : layout?.querySelector("aside:not([hidden]) [data-open-main]");
      if (button) button.focus();
      else { main.tabIndex = -1; main.focus(); }
    }
  }
  tabs.forEach((tab, index) => {
    tab.onclick = () => show(index);
    tab.onkeydown = event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      show(event.key === "Home" ? 0 : event.key === "End" ? 1 : 1 - index);
    };
  });
  bar.querySelector("[data-close-main]").onclick = () => close();
  list.before(bar);
  list.after(host);
  readers.set(main, { close });
  show(1);
  return host;
}
