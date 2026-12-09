export const SUBMENU_DETAILS_SELECTOR = ".export-menu,.filter-control,.column-control,.toolbar-menu";

export function closeRouteDisclosures(root) {
  for (const details of root.querySelectorAll("details[open]")) {
    if (!details.closest("[data-preserve-disclosures]") || details.matches(SUBMENU_DETAILS_SELECTOR)) {
      details.open = false;
    }
  }
}
