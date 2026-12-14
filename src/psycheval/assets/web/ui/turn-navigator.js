// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/core/dom.js").Destroyable} Destroyable
 * @typedef {import("../vendor/pretty-aui/session/process-groups.js").TurnRailItem} TurnRailItem
 */
import { DisposeBag, getOwnerDocument } from "../vendor/pretty-aui/core/dom.js";

/**
 * @typedef {{ readonly container: HTMLElement; readonly viewport: HTMLElement; readonly turnLabel?: (index: number) => string; readonly ariaLabel?: string; }} MountTurnNavigatorOptions
 */

/**
 * @typedef {Destroyable & { readonly element: HTMLElement; update(items: readonly TurnRailItem[], activeTurnId?: string | null): void; }} MountedTurnNavigator
 */

/**
 * @param {MountTurnNavigatorOptions} options
 * @returns {MountedTurnNavigator}
 */
export function mountTurnNavigator(
  options,
) {
  const doc = getOwnerDocument(options.container);
  const bag = new DisposeBag();

  const nav = doc.createElement("nav");
  nav.className = "aui-turn-rail";
  nav.setAttribute("aria-label", options.ariaLabel ?? "Conversation turns");
  nav.hidden = true;
  options.container.appendChild(nav);

  /** @type {readonly TurnRailItem[]} */
  let currentItems = [];
  /** @type {string | null} */
  let hoveredKey = null;
  /** @type {string | null} */
  let visibleTurnId = null;
  /** @type {HTMLElement[]} */
  let cachedTurnEls = [];
  let cachedTurnSig = "";
  /** @type {Map<string, { btn: HTMLButtonElement; preview: HTMLSpanElement; turnId: string; }>} */
  const tickByKey = new Map();

  /**
   * @returns {readonly HTMLElement[]}
   */
  const ensureTurnElements = () => {
    if (
      cachedTurnEls.length > 0 &&
      /** @type {HTMLElement} */ (cachedTurnEls[0]).isConnected &&
      /** @type {HTMLElement} */ (cachedTurnEls[cachedTurnEls.length - 1]).isConnected
    ) {
      return cachedTurnEls;
    }
    cachedTurnEls = Array.from(
      /** @type {NodeListOf<HTMLElement>} */ (options.viewport.querySelectorAll("[data-turn-id]")),
    );
    return cachedTurnEls;
  };

  const updateVisibleTurnFromScroll = () => {
    if (currentItems.length === 0) return;
    const turnEls = ensureTurnElements();
    if (turnEls.length === 0) return;
    const viewRect = options.viewport.getBoundingClientRect();
    const probeY = viewRect.top + Math.min(120, viewRect.height * 0.35);

    let lo = 0;
    let hi = turnEls.length - 1;
    let matchIdx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const rect = /** @type {HTMLElement} */ (turnEls[mid]).getBoundingClientRect();
      if (rect.top <= probeY) {
        matchIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const chosen = turnEls[matchIdx >= 0 ? matchIdx : 0];
    const bestId = chosen?.dataset["turnId"] ?? null;
    if (bestId !== visibleTurnId) {
      visibleTurnId = bestId;
      for (const entry of tickByKey.values()) {
        entry.btn.dataset["active"] = String(entry.turnId === visibleTurnId);
      }
    }
  };

  const win = doc.defaultView;
  /** @type {number | undefined} */
  let frame;
  const scheduleScrollSpy = () => {
    if (nav.hidden || frame !== undefined) return;
    if (!win?.requestAnimationFrame) return updateVisibleTurnFromScroll();
    frame = win.requestAnimationFrame(() => {
      frame = undefined;
      updateVisibleTurnFromScroll();
    });
  };
  bag.add(() => {
    if (frame !== undefined) win?.cancelAnimationFrame(frame);
  });
  bag.listen(options.viewport, "scroll", scheduleScrollSpy, {
    passive: true,
  });

  bag.listen(nav, "keydown", (/** @type {KeyboardEvent} */ event) => {
    const ticks = Array.from(tickByKey.values(), (entry) => entry.btn);
    const index = ticks.findIndex((btn) => btn === event.target);
    if (index < 0) return;
    /** @type {number} */
    let next;
    switch (event.key) {
      case "ArrowUp":
        next = Math.max(0, index - 1);
        break;
      case "ArrowDown":
        next = Math.min(ticks.length - 1, index + 1);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = ticks.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    ticks[next]?.focus();
  });

  /**
   * @param {TurnRailItem} item
   */
  const scrollToTurn = (item) => {
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(item.turnId)
        : item.turnId.replace(/"/g, '\\"');
    const target = /** @type {HTMLElement | null} */ (options.viewport.querySelector(
      `[data-turn-id="${escaped}"]`,
    ));
    if (target) {
      const reducedMotion = win?.matchMedia?.(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      target.scrollIntoView({
        behavior: reducedMotion ? "instant" : "smooth",
        block: "start",
      });
    }
  };

  /**
   * @param {readonly TurnRailItem[]} items
   * @param {string | null} [activeTurnId]
   */
  const update = (
    items,
    activeTurnId,
  ) => {
    currentItems = items;
    const nextSig = items.map((i) => i.turnId).join("\0");
    if (nextSig !== cachedTurnSig) {
      cachedTurnSig = nextSig;
      cachedTurnEls = [];
    }
    if (items.length <= 1) {
      nav.hidden = true;
      nav.replaceChildren();
      tickByKey.clear();
      return;
    }

    nav.hidden = false;
    const focused = items.find(
      (item) => tickByKey.get(item.turnId)?.btn === doc.activeElement,
    );
    /** @type {Set<string>} */
    const seen = new Set();
    for (const item of items) {
      seen.add(item.turnId);
      let entry = tickByKey.get(item.turnId);
      if (!entry) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "aui-turn-rail__tick";
        const bar = doc.createElement("span");
        bar.className = "aui-turn-rail__bar";
        const preview = doc.createElement("span");
        preview.className = "aui-turn-rail__preview";
        preview.hidden = true;
        btn.append(bar, preview);

        btn.addEventListener("click", () => scrollToTurn(item));
        btn.addEventListener("pointerenter", () => {
          hoveredKey = item.turnId;
          preview.hidden = false;
        });
        btn.addEventListener("pointerleave", () => {
          if (hoveredKey === item.turnId) hoveredKey = null;
          preview.hidden = true;
        });
        btn.addEventListener("focus", () => {
          for (const tick of tickByKey.values())
            tick.btn.tabIndex = tick.btn === btn ? 0 : -1;
          preview.hidden = false;
        });
        btn.addEventListener("blur", () => {
          preview.hidden = true;
        });

        entry = { btn, preview, turnId: item.turnId };
        tickByKey.set(item.turnId, entry);
        nav.appendChild(btn);
      }
      entry.turnId = item.turnId;
      entry.btn.tabIndex = item === (focused ?? items[0]) ? 0 : -1;
      const turnLabel =
        options.turnLabel?.(item.turnIndex) ?? `Turn ${item.turnIndex}`;
      const ariaLabel = item.label ? `${turnLabel}: ${item.label}` : turnLabel;
      if (entry.btn.ariaLabel !== ariaLabel) entry.btn.ariaLabel = ariaLabel;
      const status = item.hasFailure
        ? "failed"
        : item.isStreaming
          ? "running"
          : "completed";
      if (entry.btn.dataset["status"] !== status)
        entry.btn.dataset["status"] = status;
      const isActive =
        (visibleTurnId !== null && item.turnId === visibleTurnId) ||
        (visibleTurnId === null &&
          activeTurnId !== undefined &&
          activeTurnId !== null &&
          item.turnId === activeTurnId);
      if (entry.btn.dataset["active"] !== String(isActive))
        entry.btn.dataset["active"] = String(isActive);
      const preview = item.preview
        ? `${item.turnIndex}. ${item.label} — ${item.preview}`
        : item.label
          ? `${item.turnIndex}. ${item.label}`
          : turnLabel;
      if (entry.preview.textContent !== preview)
        entry.preview.textContent = preview;
    }

    for (const [k, entry] of [...tickByKey]) {
      if (!seen.has(k)) {
        entry.btn.remove();
        tickByKey.delete(k);
      }
    }
    scheduleScrollSpy();
  };

  return {
    element: nav,
    update,
    destroy: () => {
      bag.destroy();
      nav.remove();
      tickByKey.clear();
    },
  };
}
