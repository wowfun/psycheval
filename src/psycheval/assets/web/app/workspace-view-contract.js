// @ts-check

const BROWSER_VIEW_LIMIT = 100;
const VIEW_NAME_MAX_CHARS = 120;
const VIEW_GROUPS = new Set(["agent", "model", "category", "task", "job", "provider"]);
const SUMMARY_DEFAULTS = Object.freeze({ group_by: Object.freeze(["agent"]), statistic: "mean", table_open: false, chart_type: "bar", metrics: null, comparison_groups: null });

function upgradeScalarGrouping(field) {
  return field === "overall" ? [] : [field];
}

function validGroupBy(fields) {
  return Array.isArray(fields) && fields.every(field => VIEW_GROUPS.has(field)) && new Set(fields).size === fields.length;
}

function normalizeViewFilterValues(values) {
  if (!Array.isArray(values) || values.some(value => typeof value !== "string" || value.includes("\0"))) throw new Error("View filter values must be strings without NUL characters.");
  return [...new Set(values.map(value => value.trim()).filter(Boolean))];
}

export { BROWSER_VIEW_LIMIT, VIEW_NAME_MAX_CHARS, VIEW_GROUPS, validGroupBy, upgradeScalarGrouping, normalizeViewFilterValues, SUMMARY_DEFAULTS };

export const reviewColumnKey = key => /^(?:trial|item):[0-9a-f]{32}$/.test(key);
export function validReviewFilters(value) {
  return value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length <= 128 &&
    Object.entries(value).every(([key, values]) => (["result_comments", "item_comments"].includes(key) || reviewColumnKey(key)) &&
      Array.isArray(values) && values.length > 0 && values.every(v => typeof v === "string" &&
        (!["result_comments", "item_comments"].includes(key) || ["commented", "uncommented"].includes(v))));
}
