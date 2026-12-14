// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/core/scroll.js").StreamScrollerHandle} StreamScrollerHandle
 * @typedef {import("../vendor/pretty-aui/core/scroll.js").StreamScrollerOptions} StreamScrollerOptions
 */
import { DisposeBag, getOwnerDocument } from "../vendor/pretty-aui/core/dom.js";
import { createStreamScroller } from "../vendor/pretty-aui/core/scroll.js";

import { setButtonIcon } from "./icons.js";

/**
 * @typedef {{ readonly jumpToLatest?: string; }} StreamScrollerLabels
 */

/**
 * @typedef {StreamScrollerOptions & { readonly labels?: StreamScrollerLabels; }} MountStreamScrollerOptions
 */

/**
 * @param {MountStreamScrollerOptions} options
 * @returns {StreamScrollerHandle}
 */
export function mountStreamScroller(
  options,
) {
  const doc = getOwnerDocument(options.viewport);
  const bag = new DisposeBag();
  const jumpBtn = doc.createElement("button");
  jumpBtn.type = "button";
  jumpBtn.className = "aui-to-bottom";
  setButtonIcon(
    jumpBtn,
    "chevron-down",
    options.labels?.jumpToLatest ?? "Jump to latest",
  );
  jumpBtn.hidden = true;
  options.viewport.parentElement?.appendChild(jumpBtn);

  const scroller = createStreamScroller({
    ...options,
    onPinChange: (pinned) => {
      jumpBtn.hidden = pinned;
      options.onPinChange?.(pinned);
    },
  });
  bag.add(scroller);
  bag.listen(jumpBtn, "click", () => scroller.pinToBottom("smooth"));
  bag.add(() => jumpBtn.remove());

  return {
    isPinned: () => scroller.isPinned(),
    canScrollUp: () => scroller.canScrollUp(),
    canScrollDown: () => scroller.canScrollDown(),
    pinToBottom: (b) => scroller.pinToBottom(b),
    notifyContentGrew: () => scroller.notifyContentGrew(),
    capturePrependAnchor: () => scroller.capturePrependAnchor(),
    restorePrependAnchor: (anchor) => scroller.restorePrependAnchor(anchor),
    destroy: () => bag.destroy(),
  };
}
