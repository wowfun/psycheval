// @ts-check

/**
 * Defer DOM replacement while an interactive overlay (open menu, popover, or
 * inline cell editor or fill handle) is active inside a region, flushing once
 * all matching overlays close or unmount.
 *
 * @param {{
 *   root: () => Element | null,
 *   selector: string,
 *   onFlush: () => void,
 * }} options
 */
function createDeferredRenderRegion({ root, selector, onFlush }) {
  let pending = false;
  /** @type {MutationObserver | null} */
  let observer = null;
  /** @type {Element | null} */
  let observedNode = null;

  function checkAndFlush() {
    if (!pending) return;
    const node = root();
    if (!node || !node.isConnected) {
      clear();
      return;
    }
    if (node.querySelector(selector)) return;
    clear();
    onFlush();
  }

  function onToggle() {
    queueMicrotask(checkAndFlush);
  }

  function clear() {
    pending = false;
    observer?.disconnect();
    observer = null;
    if (observedNode) {
      observedNode.removeEventListener("toggle", onToggle, true);
      observedNode = null;
    }
  }

  function defer() {
    const node = root();
    if (!node || !node.querySelector(selector)) return false;
    pending = true;
    if (observedNode !== node) {
      if (observedNode) observedNode.removeEventListener("toggle", onToggle, true);
      observer?.disconnect();
      observer = null;
      observedNode = node;
      node.addEventListener("toggle", onToggle, true);
      if (typeof MutationObserver === "function") {
        observer = new MutationObserver(() => {
          const active = root();
          if (!active || !active.querySelector(selector)) {
            queueMicrotask(checkAndFlush);
          }
        });
        observer.observe(node, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["open", "data-table-fill-active"],
        });
      }
    }
    return true;
  }

  return {
    clear,
    defer,
    isPending: () => pending,
  };
}

export { createDeferredRenderRegion };
