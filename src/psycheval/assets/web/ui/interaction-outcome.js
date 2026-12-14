// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/session/interaction.js").SettledInteractionItem} SettledInteractionItem
 */
const outcomeLabels = {
  selected: "Selected",
  allowed: "Allowed",
  allowed_for_session: "Allowed for session",
  denied: "Denied",
  cancelled: "Cancelled",
  answered: "Answered",
  skipped: "Skipped",
  approved_plan: "Approved plan",
  requested_changes: "Requested changes",
  submitted: "Submitted",
  declined: "Declined",
};

/**
 * @param {SettledInteractionItem} record
 * @returns {string}
 */
export function formatSettledOutcome(record) {
  if (record.selectedOption) return record.selectedOption.name;
  return outcomeLabels[record.outcome];
}
