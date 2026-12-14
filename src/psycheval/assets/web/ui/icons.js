// @ts-check
const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * @typedef {| "chevron-right" | "chevron-down" | "arrow-down" | "arrow-up" | "copy" | "check" | "close" | "plus" | "image" | "stop" | "search" | "terminal" | "file" | "diff" | "globe" | "sliders" | "list" | "think" | "archive" | "unarchive" | "pin" | "more" | "history" | "clock" | "retry" | "new-chat" | "link" | "prompt" | "folder" | "folder-plus" | "sidebar-left" | "panel-right" | "eye"} IconName
 */

/**
 * @param {Document} doc
 * @param {string} d
 * @param {number} [size]
 * @param {string} [className]
 * @returns {SVGSVGElement}
 */
function buildSvg(
  doc,
  d,
  size = 14,
  className,
) {
  const s = String(size);
  const svg = doc.createElementNS(SVG_NS, "svg");
  /** @type {Record<string, string>} */
  const attrs = {
    viewBox: "0 0 16 16",
    width: s,
    height: s,
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.5",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    class: className ? `aui-icon ${className}` : "aui-icon",
  };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", d);
  svg.appendChild(path);
  return svg;
}

/**
 * @param {Document} [doc]
 * @param {number} [size]
 * @returns {SVGSVGElement}
 */
export function createChevronRightIcon(
  doc = document,
  size = 12,
) {
  return buildSvg(doc, "M6 4l4 4-4 4", size);
}

/** @type {Record<IconName, string>} */
const ICON_PATHS = {
  "chevron-right": "M6 4l4 4-4 4",
  "chevron-down":
    "M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6",
  "arrow-down": "M8 3v10M4 9l4 4 4-4",
  "arrow-up": "M8 13V3M4 7l4-4 4 4",
  copy: "M6 6h7v7H6zM3 10V3h7",
  check: "M3.5 8.5l3 3 6-6.5",
  close: "M4.5 4.5l7 7M11.5 4.5l-7 7",
  plus: "M8 3.5v9M3.5 8h9",
  image: "M2.5 3.5h11v9h-11zM2.5 10l3-3 2.5 2.5 2-2 3.5 3.5",
  stop: "M4.5 4.5h7v7h-7z",
  search: "M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM10 10l3 3",
  terminal: "M3 5l3 3-3 3M8 11h5",
  file: "M4 2.5h5.5L12.5 5.5v8H4zM9.5 2.5v3h3",
  diff: "M5 5h6M8 2v6M5 12h6",
  globe: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM2 8h12M8 2c1.8 1.8 1.8 10.2 0 12",
  sliders: "M3 5h10M3 11h10M6 3.5v3M10 9.5v3",
  list: "M4 4.5h9M4 8h9M4 11.5h9",
  retry: "M13 3v4H9M12.8 6.5A5.2 5.2 0 1 0 13 10",
  "new-chat":
    "M2.37091 11.2501C1.58745 9.89288 1.32067 8.29835 1.61969 6.76006C1.91872 5.22177 2.76342 3.8433 3.99826 2.87846C5.2331 1.91362 6.77494 1.42737 8.33988 1.50925C9.90482 1.59113 11.3875 2.23562 12.5149 3.32406C13.6425 4.41269 14.3387 5.87206 14.4754 7.4334C14.612 8.99474 14.18 10.5529 13.2587 11.8209C12.3375 13.0888 10.9891 13.9813 9.46194 14.3337C8.18691 14.628 6.85895 14.5294 5.64989 14.0605C5.1712 13.8748 4.76962 13.4932 4.26534 13.3967C3.67413 13.2835 2.95257 13.5598 2.03794 14.3337M8 5V11M5 8H11",
  link: "M6.5 9.5l3-3M6 6l2-2a3 3 0 0 1 4.3 4.3l-2 2M10 10l-2 2a3 3 0 0 1-4.3-4.3l2-2",
  prompt: "M2.5 3.5h11v7h-6L4 13v-2.5H2.5zM5 6h6M5 8h4",
  think:
    "M10.2854 5.71481C12.9673 8.39663 14.1182 11.5938 12.8562 12.8559C11.5942 14.1179 8.39706 12.9669 5.71518 10.2851C3.03333 7.60323 1.88236 4.40608 3.14441 3.14403C4.40644 1.882 7.6036 3.03297 10.2854 5.71481ZM10.2854 10.2851C7.6036 12.9669 4.40644 14.1179 3.14441 12.8559C1.88236 11.5938 3.03333 8.39663 5.71518 5.71481C8.39706 3.03297 11.5942 1.882 12.8562 3.14403C14.1182 4.40608 12.9673 7.60323 10.2854 10.2851Z",
  archive: "M2 3h12v3H2zM3.2 6v7h9.6V6M6.4 8.5h3.2",
  unarchive: "M2 3h12v3H2zM3.2 6v7h9.6V6M8 11.5V8M6.4 9.6 8 8l1.6 1.6",
  pin: "m8.5 2.5 5 5-1.8.2-2 2 .1 1.9-2.7-1.5-3.7 3.7M7.1 10.1 4.4 7.4l1.9.1 2-2z",
  more: "M3 8h.4M7.8 8h.4M12.6 8h.4",
  history: "M2 4v4h4M2.3 7.4a5.8 5.8 0 1 1 1.2 4.5M8 4.7v3.5l2.4 1.5",
  clock: "M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 5v3.2l2.2 1.3",
  folder:
    "M2 4.5A1 1 0 0 1 3 3.5h3.2l1.3 1.5H13a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z",
  "folder-plus":
    "M2 4.5A1 1 0 0 1 3 3.5h3.2l1.3 1.5H13a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1zM8 7v3.5M6.25 8.75h3.5",
  "sidebar-left": "M2.5 3h11v10h-11zM6 3v10",
  "panel-right": "M2.5 3h11v10h-11zM10 3v10",
  eye: "M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8zM8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z",
};

/**
 * @typedef {{ readonly doc?: Document; readonly name: IconName; readonly size?: number; readonly className?: string; }} CreateIconOptions
 */

/**
 * @param {CreateIconOptions} options
 * @returns {SVGSVGElement}
 */
export function createIcon(options) {
  const svg = buildSvg(
    options.doc ?? document,
    ICON_PATHS[options.name],
    options.size,
    options.className,
  );
  if (
    options.name === "new-chat" ||
    options.name === "think" ||
    options.name === "chevron-down"
  ) {
    svg.setAttribute("stroke-width", "1");
    svg.setAttribute("stroke-linecap", "butt");
    svg.firstElementChild?.setAttribute("vector-effect", "non-scaling-stroke");
  }
  if (options.name === "chevron-down") svg.setAttribute("viewBox", "1 1 14 14");
  if (options.name === "think") {
    svg.setAttribute("viewBox", ".75 .75 14.5 14.5");
    const dot = svg.ownerDocument.createElementNS(SVG_NS, "circle");
    dot.setAttribute("cx", "8");
    dot.setAttribute("cy", "8");
    dot.setAttribute("r", ".86");
    dot.setAttribute("stroke", "none");
    dot.setAttribute("fill", "currentColor");
    svg.append(dot);
  }
  return svg;
}

/**
 * @param {HTMLButtonElement} button
 * @param {IconName} name
 * @param {string} label
 * @returns {void}
 */
export function setButtonIcon(
  button,
  name,
  label,
) {
  button.classList.add("aui-btn--icon");
  button.setAttribute("aria-label", label);
  button.title = label;
  if (button.dataset["icon"] !== name) {
    button.replaceChildren(
      createIcon({ doc: button.ownerDocument, name, size: 16 }),
    );
    button.dataset["icon"] = name;
  }
}
