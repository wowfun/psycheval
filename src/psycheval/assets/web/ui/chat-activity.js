// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/session/process-groups.js").ProcessGroup} ProcessGroup
 * @typedef {import("../vendor/pretty-aui/session/process-groups.js").ToolCategory} ToolCategory
 * @typedef {import("./icons.js").IconName} IconName
 */
/**
 * @typedef {{ readonly processActivity?: ( category: ToolCategory | "thinking", state: "live" | "done" | "prepare", fallback: string, ) => string; readonly thinkingNext?: (work: string) => string; readonly processList?: (names: readonly string[], more: boolean) => string; }} ActivityLabels
 */
/** @type {Record< ToolCategory | "thinking", readonly [live: string, done: string, preparing: string] >} */
const activityLabels = {
  thinking: [
    "Analyzing the request",
    "Analysis completed",
    "Analyzing the request",
  ],
  terminal: ["Running commands", "Ran commands", "Preparing to run commands"],
  read: ["Reading files", "Read files", "Preparing to read files"],
  edit: ["Editing files", "Edited files", "Preparing to edit files"],
  write: ["Writing files", "Wrote files", "Preparing to write files"],
  search: ["Searching code", "Searched code", "Preparing to search code"],
  web_search: [
    "Searching the web",
    "Searched the web",
    "Preparing to search the web",
  ],
  web_fetch: [
    "Visiting web pages",
    "Visited web pages",
    "Preparing to visit web pages",
  ],
  agent: [
    "Coordinating subagents",
    "Coordinated subagents",
    "Preparing to coordinate subagents",
  ],
  question: [
    "Waiting for your action",
    "Asked questions",
    "Preparing questions",
  ],
  plan: [
    "Updating the plan",
    "Updated the plan",
    "Preparing to update the plan",
  ],
  mcp: ["Calling tools", "Called tools", "Preparing tool calls"],
  notebook: ["Running code", "Ran code", "Preparing to run code"],
  diagnostics: ["Calling tools", "Called tools", "Preparing tool calls"],
  other: ["Calling tools", "Called tools", "Preparing tool calls"],
};

/** @type {Partial<Record<ToolCategory, IconName>>} */
export const activityIcons = {
  terminal: "terminal",
  read: "file",
  write: "file",
  edit: "diff",
  search: "search",
  web_fetch: "globe",
  web_search: "globe",
  agent: "agent",
};

/**
 * @param {string} text
 * @returns {string}
 */
export function latestCompletedParagraphFirstLine(text) {
  let summary = "";
  let paragraphStart = 0;
  const separator = /\r?\n(?:[\t ]*\r?\n)+/g;
  while (true) {
    const nextParagraph = separator.exec(text);
    const paragraphEnd =
      nextParagraph === null
        ? text.length
        : nextParagraph.index + nextParagraph[0].indexOf("\n");
    const newline = text.indexOf("\n", paragraphStart);
    if (newline !== -1 && newline <= paragraphEnd) {
      const candidate = text.slice(paragraphStart, newline).trim();
      if (candidate !== "") summary = candidate;
    }
    if (nextParagraph === null) return summary;
    paragraphStart = nextParagraph.index + nextParagraph[0].length;
  }
}

/**
 * @param {string} text
 * @returns {string}
 */
export function lastReasoningHeading(text) {
  return latestCompletedParagraphFirstLine(text);
}

/**
 * @param {ProcessGroup} group
 * @param {ActivityLabels} [labels]
 * @param {boolean} [hideDetails]
 * @returns {string}
 */
export function groupLabel(
  group,
  labels,
  hideDetails,
) {
  /**
   * @param {ToolCategory | "thinking"} category
   * @param {"live" | "done" | "prepare"} state
   */
  const activity = (
    category,
    state,
  ) => {
    const fallback =
      activityLabels[category][
        state === "done" ? 1 : state === "prepare" ? 2 : 0
      ];
    return labels?.processActivity?.(category, state, fallback) ?? fallback;
  };
  const current = group.activeActivity;
  const detail = current?.subject;
  /**
   * @param {string} title
   */
  const withDetail = (title) =>
    detail && !hideDetails ? `${title} · ${detail}` : title;
  if (group.isStreaming && current?.category) {
    return withDetail(
      activity(current.category, current.preparing ? "prepare" : "live"),
    );
  }
  const names = group.categoryCounts.map(({ category }) =>
    activity(category, "done"),
  );
  if (!names.length)
    return withDetail(
      activity("thinking", group.isStreaming ? "live" : "done"),
    );
  const unique = [...new Set(names)];
  const more = unique.length > 3;
  const parts = unique
    .slice(0, 3)
    .map((name, i) =>
      i ? name.charAt(0).toLowerCase() + name.slice(1) : name,
    );
  const work =
    labels?.processList?.(parts, more) ??
    (parts.length === 2
      ? parts.join(" and ")
      : parts.join(", ") + (more ? ", etc." : ""));
  return group.isStreaming
    ? withDetail(
        labels?.thinkingNext?.(work) ?? `${work}, thinking about the next step`,
      )
    : work;
}
