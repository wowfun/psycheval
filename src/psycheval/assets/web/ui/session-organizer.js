// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/core/dom.js").Destroyable} Destroyable
 * @typedef {import("../vendor/pretty-aui/session/store.js").SessionPhase} SessionPhase
 * @typedef {import("./icons.js").IconName} IconName
 * @typedef {import("./menu.js").MenuEntryDescriptor} MenuEntryDescriptor
 * @typedef {import("./menu.js").MountedMenu} MountedMenu
 */
import { DisposeBag, getOwnerDocument, getOwnerWindow, isComposingKeyEvent } from "../vendor/pretty-aui/core/dom.js";
import { mountDialog } from "./dialog.js";
import { createIcon, setButtonIcon } from "./icons.js";
import { createMenu } from "./menu.js";
import { createStateDot } from "./state-dot.js";

/**
 * @typedef {{ readonly id: string; readonly title?: string; readonly subtitle?: string; readonly groupKey?: string; readonly badges?: readonly string[]; readonly canOpenInSplit?: boolean; readonly phase?: SessionPhase; readonly pendingInteractionCount?: number; readonly updatedAt?: number; readonly pinned?: boolean; readonly archived?: boolean; readonly active?: boolean; readonly closable?: boolean; readonly deletable?: boolean; readonly renamable?: boolean; }} SessionOrganizerRow
 */

/**
 * @typedef {{ readonly key: string; readonly label: string; readonly fullPath?: string; readonly distinguishingSuffix?: string; readonly runningCount?: number; readonly pendingInteractionCount?: number; readonly hasMore?: boolean; readonly canCreateSession?: boolean; readonly canHideGroup?: boolean; readonly rows: readonly SessionOrganizerRow[]; }} SessionOrganizerGroup
 */

/**
 * @typedef {{ readonly label: string; readonly active: boolean; readonly count?: number; }} SessionOrganizerFilterToggle
 */

/**
 * @typedef {{ readonly nativeSessionId: string; readonly agentId: string; readonly agentLabel?: string; readonly title?: string; readonly updatedAt?: number; readonly cwd?: string; }} SessionOrganizerNativeRow
 */

/**
 * @typedef {{ readonly activeId?: string | null; readonly activeTitle?: string; readonly activeBadges?: readonly string[]; readonly filterKey?: string; readonly readOnly?: boolean; readonly hideTrigger?: boolean; readonly rows: readonly SessionOrganizerRow[]; readonly groups?: readonly SessionOrganizerGroup[]; readonly searchQuery?: string; readonly filterToggle?: SessionOrganizerFilterToggle; readonly hasMore?: boolean; readonly nativeRows?: readonly SessionOrganizerNativeRow[]; readonly includeDeletedNative?: boolean; }} SessionOrganizerData
 */

/**
 * @typedef {{ readonly dialogTitle?: string; readonly historyButton?: string; readonly archivedToggle?: string; readonly closeDialog?: string; readonly untitledSession?: string; readonly renameSession?: string; readonly renameTitleAria?: (title: string) => string; readonly renameHintTitle?: (title: string) => string; readonly save?: string; readonly cancel?: string; readonly pinSession?: string; readonly unpinSession?: string; readonly pinnedBadge?: string; readonly archiveSession?: string; readonly restoreSession?: string; readonly closeSession?: string; readonly deleteSession?: string; readonly confirmDelete?: (title: string) => string; readonly rowActionsAria?: (title: string) => string; readonly loadMore?: string; readonly emptyActive?: string; readonly emptyArchived?: string; readonly emptySearch?: string; readonly awaitingUser?: string; readonly pendingInteractions?: (count: number) => string; readonly phaseLabel?: (phase: string) => string; readonly importHeading?: string; readonly importButton?: string; readonly emptyImport?: string; readonly includeDeletedNative?: string; readonly searchPlaceholder?: string; readonly newInGroup?: (label: string) => string; readonly hideGroup?: string; readonly groupActionsAria?: (label: string) => string; readonly openInSplit?: string; readonly showMoreInGroup?: string; readonly ageNow?: string; readonly ageMinute?: (minutes: number) => string; readonly ageHour?: (hours: number) => string; readonly ageDay?: (days: number) => string; readonly ageMonth?: (months: number) => string; readonly ageYear?: (years: number) => string; readonly actionFailed?: (detail: string) => string; }} SessionOrganizerLabels
 */

/**
 * @typedef {{ readonly dialogOpen: boolean; readonly showArchived: boolean; readonly activeRenameRowId: string | null; readonly inlineIdentityEditing: boolean; readonly openMenuRowId: string | null; readonly pendingRowIds: ReadonlySet<string>; readonly loadingMore: boolean; readonly importingNativeKey: string | null; readonly bannerError: string | null; }} SessionOrganizerUiState
 */

/**
 * @typedef {{ readonly doc?: Document; readonly layout?: "dialog" | "tree"; readonly treeHost?: HTMLElement | null; readonly initialGroupWatermark?: number; readonly dialogHost?: HTMLElement; readonly identityHost: HTMLElement; readonly triggerHost?: HTMLElement | null; readonly initialData?: SessionOrganizerData; readonly readOnly?: boolean; readonly hideTrigger?: boolean; readonly labels?: SessionOrganizerLabels; readonly onOpen?: () => void | Promise<void>; readonly onSelect: (id: string) => void | Promise<void>; readonly onRename?: (id: string, nextTitle: string) => void | Promise<void>; readonly onTogglePin?: ( id: string, nextPinned: boolean, ) => void | Promise<void>; readonly onToggleArchive?: ( id: string, nextArchived: boolean, ) => void | Promise<void>; readonly onClose?: (id: string) => void | Promise<void>; readonly onDelete?: (id: string, title: string) => void | Promise<void>; readonly confirmDelete?: ( id: string, title: string, ) => boolean | Promise<boolean>; readonly onLoadMore?: () => void | Promise<void>; readonly onSearchChange?: (query: string) => void; readonly onToggleFilter?: (nextActive: boolean) => void; readonly onNewInGroup?: (groupKey: string) => void | Promise<void>; readonly onHideGroup?: (groupKey: string) => void | Promise<void>; readonly onLoadMoreGroup?: (groupKey: string) => void | Promise<void>; readonly onOpenInSplit?: (id: string) => void | Promise<void>; readonly onImportNative?: ( nativeRow: SessionOrganizerNativeRow, ) => void | Promise<void>; readonly onLoadNativeSessions?: () => void | Promise<void>; readonly onToggleIncludeDeletedNative?: ( includeDeleted: boolean, ) => void | Promise<void>; readonly onReportError?: (message: string) => void; }} MountSessionOrganizerOptions
 */

/**
 * @typedef {Destroyable & { readonly dialog: HTMLDialogElement; readonly trigger: HTMLButtonElement; readonly treeRoot: HTMLElement | null; update(data: SessionOrganizerData): void; open(): void; close(): void; getState(): SessionOrganizerUiState; }} MountedSessionOrganizer
 */

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {Document} doc
 * @param {K} tag
 * @param {string} [className]
 * @param {string} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
function createElement(
  doc,
  tag,
  className,
  text,
) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/**
 * @param {number} timestampMs
 * @param {SessionOrganizerLabels | undefined} labels
 * @param {number} [nowMs]
 * @returns {string}
 */
function formatRelativeAge(
  timestampMs,
  labels,
  nowMs = Date.now(),
) {
  const minutes = Math.max(0, Math.floor((nowMs - timestampMs) / 60_000));
  if (minutes === 0) return labels?.ageNow ?? "now";
  if (minutes < 60) {
    return labels?.ageMinute ? labels.ageMinute(minutes) : `${minutes}min`;
  }
  if (minutes < 1_440) {
    const hours = Math.floor(minutes / 60);
    return labels?.ageHour ? labels.ageHour(hours) : `${hours}h`;
  }
  const days = Math.floor(minutes / 1_440);
  if (days < 30) {
    return labels?.ageDay ? labels.ageDay(days) : `${days}d`;
  }
  if (days < 365) {
    const months = Math.floor(days / 30);
    return labels?.ageMonth ? labels.ageMonth(months) : `${months}mo`;
  }
  const years = Math.floor(days / 365);
  return labels?.ageYear ? labels.ageYear(years) : `${years}y`;
}

/**
 * @param {HTMLElement} containerEl
 * @param {string} rowId
 * @returns {HTMLElement | undefined}
 */
function findSessionRowElement(
  containerEl,
  rowId,
) {
  for (const el of /** @type {NodeListOf<HTMLElement>} */ (containerEl.querySelectorAll(
    "[data-session-id]",
  ))) {
    if (el.dataset["sessionId"] === rowId) return el;
  }
  return undefined;
}

/**
 * @param {HTMLElement} containerEl
 * @param {string} groupKey
 * @returns {HTMLButtonElement | undefined}
 */
function findGroupToggleElement(
  containerEl,
  groupKey,
) {
  for (const btn of /** @type {NodeListOf<HTMLButtonElement>} */ (containerEl.querySelectorAll(
    ".aui-organizer__group-toggle",
  ))) {
    if (btn.dataset["groupKey"] === groupKey) return btn;
  }
  return undefined;
}

/**
 * @param {readonly SessionOrganizerRow[]} rows
 * @returns {SessionOrganizerRow[]}
 */
function sortSessionRows(
  rows,
) {
  return rows
    .slice()
    .sort(
      (a, b) =>
        Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
        (b.updatedAt ?? -Number.MAX_VALUE) - (a.updatedAt ?? -Number.MAX_VALUE),
    );
}

/**
 * @param {MountSessionOrganizerOptions} options
 * @returns {MountedSessionOrganizer}
 */
export function mountSessionOrganizer(
  options,
) {
  const doc = options.doc ?? getOwnerDocument(options.identityHost);
  const win = getOwnerWindow(options.identityHost);
  const bag = new DisposeBag();
  const labels = options.labels;
  const baseWatermark = Math.max(1, options.initialGroupWatermark ?? 5);

  /**
   * @param {string} label
   * @param {() => void} onClick
   * @param {IconName} [icon]
   * @returns {HTMLButtonElement}
   */
  const createGhostButton = (
    label,
    onClick,
    icon,
  ) => {
    const btn = createElement(doc, "button", "aui-btn aui-btn--ghost");
    btn.type = "button";
    if (icon) setButtonIcon(btn, icon, label);
    else btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  };

  // Transient UI state machine
  /** @type {SessionOrganizerData} */
  let data = options.initialData ?? { rows: [] };
  let readOnly = Boolean(options.readOnly ?? data.readOnly);
  let hideTrigger = Boolean(options.hideTrigger ?? data.hideTrigger);
  let showArchived = false;
  let searchDraft = data.searchQuery ?? "";
  /** @type {string | null} */
  let activeRenameRowId = null;
  let renameDraftText = "";
  let inlineIdentityEditing = false;
  /** @type {string | null} */
  let openMenuRowId = null;
  /** @type {MountedMenu | null} */
  let activeMenu = null;
  let deferredRenderOnMenuClose = false;
  /** @type {string | undefined} */
  let lastFilterKey = data.filterKey;
  /** @type {Set<string>} */
  const pendingRowIds = new Set();
  /** @type {Set<string>} */
  const collapsedGroupKeys = new Set();
  /** @type {Map<string, number>} */
  const groupWatermarks = new Map();
  /** @type {Set<string>} */
  const loadingGroupKeys = new Set();
  let loadingMore = false;
  /** @type {string | null} */
  let importingNativeKey = null;
  /** @type {string | null} */
  let bannerError = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let ageTimer = null;
  let openGeneration = 0;

  const hasTreeSurface = Boolean(options.treeHost || options.layout === "tree");

  // Identity header host (`slots.sessionIdentity`)
  const identityHost = options.identityHost;
  identityHost.classList.add("aui-organizer-identity");
  const titleButton = createElement(
    doc,
    "button",
    "aui-organizer-identity__title",
  );
  titleButton.type = "button";
  const staticTitle = createElement(
    doc,
    "span",
    "aui-organizer-identity__static",
  );
  const badgesHost = createElement(
    doc,
    "span",
    "aui-organizer-identity__badges",
  );

  // Trigger button (`slots.beforeNewSession`)
  /** @type {HTMLButtonElement} */
  const trigger =
    options.triggerHost instanceof win.HTMLButtonElement
      ? options.triggerHost
      : createElement(doc, "button", "aui-btn aui-btn--ghost");
  trigger.type = "button";
  trigger.classList.add("aui-btn", "aui-btn--ghost");
  setButtonIcon(trigger, "history", labels?.historyButton ?? "Session history");
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.hidden = hideTrigger;
  if (options.triggerHost && options.triggerHost !== trigger) {
    options.triggerHost.replaceChildren(trigger);
  }

  // Modal dialog
  const dialog = createElement(doc, "dialog", "aui-organizer");
  dialog.setAttribute("closedby", "any");
  const header = createElement(doc, "header", "aui-dialog__header");
  const heading = createElement(
    doc,
    "h2",
    "aui-dialog__title",
    labels?.dialogTitle ?? "Sessions",
  );
  const headerControls = createElement(doc, "div", "aui-session__controls");
  const archivedToggle = createGhostButton(
    labels?.archivedToggle ?? "Archived",
    () => {
      showArchived = !showArchived;
      activeRenameRowId = null;
      closeRowMenu();
      renderActiveSurfaces();
    },
    "archive",
  );
  const closeBtn = createElement(doc, "button", "aui-btn aui-btn--ghost");
  closeBtn.type = "button";
  setButtonIcon(closeBtn, "close", labels?.closeDialog ?? "Close");
  closeBtn.autofocus = true;
  headerControls.append(archivedToggle, closeBtn);
  header.append(heading, headerControls);

  const errorBanner = createElement(doc, "div", "aui-banner");
  errorBanner.dataset["tone"] = "error";
  errorBanner.setAttribute("role", "alert");
  errorBanner.hidden = true;

  const body = createElement(
    doc,
    "div",
    "aui-dialog__body aui-organizer__body",
  );
  const rowsHost = createElement(doc, "div", "aui-organizer__list");
  const loadMoreBtn = createGhostButton(
    labels?.loadMore ?? "Load more",
    () => {
      if (loadingMore || !options.onLoadMore) return;
      const ticket = openGeneration;
      loadingMore = true;
      setBannerError(null);
      syncFooterControls();
      void Promise.resolve(options.onLoadMore())
        .catch((/** @type {unknown} */ err) => {
          if (ticket === openGeneration && !bag.isDestroyed) {
            reportActionError(err);
          }
        })
        .finally(() => {
          if (!bag.isDestroyed) {
            loadingMore = false;
            syncFooterControls();
          }
        });
    },
    "chevron-down",
  );
  loadMoreBtn.classList.add("aui-organizer__more");

  /**
   * @returns {{ readonly detailsEl: HTMLDetailsElement; readonly listEl: HTMLElement; readonly deletedCheckbox: HTMLInputElement | null; }}
   */
  const buildImportDisclosure = () => {
    const detailsEl = createElement(doc, "details", "aui-organizer__import");
    const summaryEl = createElement(
      doc,
      "summary",
      "aui-organizer__import-summary",
      labels?.importHeading ?? "Import existing CLI sessions",
    );
    detailsEl.appendChild(summaryEl);

    /** @type {HTMLInputElement | null} */
    let deletedCheckbox = null;
    if (options.onToggleIncludeDeletedNative) {
      const toggleRow = createElement(
        doc,
        "label",
        "aui-organizer__import-deleted",
      );
      deletedCheckbox = createElement(doc, "input");
      deletedCheckbox.type = "checkbox";
      deletedCheckbox.checked = Boolean(data.includeDeletedNative);
      const caption = createElement(
        doc,
        "span",
        undefined,
        labels?.includeDeletedNative ?? "Include deleted native records",
      );
      toggleRow.append(deletedCheckbox, caption);
      bag.listen(deletedCheckbox, "change", () => {
        const nextChecked = Boolean(deletedCheckbox?.checked);
        void Promise.resolve(
          options.onToggleIncludeDeletedNative?.(nextChecked),
        ).catch((/** @type {unknown} */ err) => {
          if (!bag.isDestroyed) reportActionError(err);
        });
      });
      detailsEl.appendChild(toggleRow);
    }

    const listEl = createElement(doc, "div", "aui-organizer__import-list");
    detailsEl.appendChild(listEl);
    detailsEl.hidden = !options.onImportNative;
    bag.listen(detailsEl, "toggle", () => {
      if (detailsEl.open && options.onLoadNativeSessions) {
        const ticket = openGeneration;
        void Promise.resolve(options.onLoadNativeSessions()).catch(
          (/** @type {unknown} */ err) => {
            if (ticket === openGeneration && !bag.isDestroyed) {
              reportActionError(err);
            }
          },
        );
      }
    });
    return { detailsEl, listEl, deletedCheckbox };
  };

  const dialogImport = buildImportDisclosure();
  body.append(errorBanner, rowsHost, loadMoreBtn, dialogImport.detailsEl);
  dialog.append(header, body);
  (options.dialogHost ?? doc.body).appendChild(dialog);

  // Optional persistent left-rail workspace-grouped tree surface (`layout: "tree"` / `treeHost`)
  /** @type {HTMLElement | null} */
  let treeRoot = null;
  /** @type {HTMLInputElement | null} */
  let treeSearchInput = null;
  /** @type {HTMLButtonElement | null} */
  let treeFilterBtn = null;
  /** @type {HTMLButtonElement | null} */
  let treeArchivedBtn = null;
  /** @type {HTMLElement | null} */
  let treeErrorBanner = null;
  /** @type {HTMLElement | null} */
  let treeGroupsHost = null;
  /** @type {ReturnType<typeof buildImportDisclosure> | null} */
  let treeImport = null;

  if (hasTreeSurface) {
    treeRoot = createElement(doc, "div", "aui-organizer-tree");
    const toolbar = createElement(doc, "div", "aui-organizer-tree__toolbar");
    treeSearchInput = createElement(
      doc,
      "input",
      "aui-input aui-organizer-tree__search",
    );
    treeSearchInput.type = "search";
    treeSearchInput.dataset["auiFocusSuppress"] = "true";
    const searchLabel = labels?.searchPlaceholder ?? "Search sessions";
    treeSearchInput.placeholder = searchLabel;
    treeSearchInput.setAttribute("aria-label", searchLabel);
    treeSearchInput.value = searchDraft;
    bag.listen(treeSearchInput, "input", () => {
      searchDraft = treeSearchInput?.value ?? "";
      options.onSearchChange?.(searchDraft);
      renderTreeRows();
    });

    const filtersRow = createElement(doc, "div", "aui-organizer-tree__filters");
    treeFilterBtn = createElement(
      doc,
      "button",
      "aui-btn aui-btn--ghost aui-organizer-tree__filter-pill",
    );
    treeFilterBtn.type = "button";
    treeFilterBtn.hidden = true;
    bag.listen(treeFilterBtn, "click", () => {
      if (!data.filterToggle || !options.onToggleFilter) return;
      options.onToggleFilter(!data.filterToggle.active);
    });

    treeArchivedBtn = createElement(
      doc,
      "button",
      "aui-btn aui-btn--ghost aui-organizer-tree__filter-pill",
      labels?.archivedToggle ?? "Archived",
    );
    treeArchivedBtn.type = "button";
    bag.listen(treeArchivedBtn, "click", () => {
      showArchived = !showArchived;
      activeRenameRowId = null;
      closeRowMenu();
      renderActiveSurfaces();
    });

    filtersRow.append(treeFilterBtn, treeArchivedBtn);
    toolbar.append(treeSearchInput, filtersRow);

    treeErrorBanner = createElement(doc, "div", "aui-banner");
    treeErrorBanner.dataset["tone"] = "error";
    treeErrorBanner.setAttribute("role", "alert");
    treeErrorBanner.hidden = true;

    treeGroupsHost = createElement(doc, "div", "aui-organizer-tree__groups");
    treeGroupsHost.setAttribute("role", "list");

    treeImport = buildImportDisclosure();
    treeRoot.append(
      toolbar,
      treeErrorBanner,
      treeGroupsHost,
      treeImport.detailsEl,
    );
    if (options.treeHost) {
      options.treeHost.appendChild(treeRoot);
    }

    bag.listen(treeGroupsHost, "keydown", (/** @type {KeyboardEvent} */ event) => {
      if (isComposingKeyEvent(event)) return;
      const winTarget = /** @type {HTMLElement | null} */ (event.target);
      if (winTarget?.tagName === "INPUT") return;
      if (!treeGroupsHost) return;

      if (event.key === "Escape" && activeMenu?.behavior.isOpen) {
        event.preventDefault();
        event.stopPropagation();
        activeMenu.behavior.close("escape");
        closeRowMenu();
        return;
      }

      const navStops = Array.from(
        /** @type {NodeListOf<HTMLButtonElement>} */ (treeGroupsHost.querySelectorAll(
          ".aui-organizer__group-toggle, .aui-organizer__row-select, .aui-organizer-tree__more",
        )),
      ).filter((el) => !el.disabled && !el.closest("[hidden]"));
      if (navStops.length === 0) return;

      const curIdx = navStops.indexOf(/** @type {HTMLButtonElement} */ (doc.activeElement));
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const nextIdx =
          event.key === "ArrowDown"
            ? curIdx + 1
            : (curIdx < 0 ? navStops.length : curIdx) - 1;
        navStops[(nextIdx + navStops.length) % navStops.length]?.focus();
        return;
      }
      if (event.key === "Home") {
        event.preventDefault();
        navStops[0]?.focus();
        return;
      }
      if (event.key === "End") {
        event.preventDefault();
        navStops[navStops.length - 1]?.focus();
        return;
      }
      const activeToggle = /** @type {HTMLButtonElement | null | undefined} */ ((
        /** @type {HTMLElement | null} */ (doc.activeElement)
      )?.closest(".aui-organizer__group-toggle"));
      if (activeToggle) {
        const groupKey = activeToggle.dataset["groupKey"];
        if (!groupKey) return;
        const isCollapsed = collapsedGroupKeys.has(groupKey);
        if (event.key === "ArrowLeft" && !isCollapsed) {
          event.preventDefault();
          collapsedGroupKeys.add(groupKey);
          renderTreeRows();
          findGroupToggleElement(treeGroupsHost, groupKey)?.focus({
            preventScroll: true,
          });
        } else if (event.key === "ArrowRight" && isCollapsed) {
          event.preventDefault();
          collapsedGroupKeys.delete(groupKey);
          renderTreeRows();
          findGroupToggleElement(treeGroupsHost, groupKey)?.focus({
            preventScroll: true,
          });
        }
      }
    });
  }

  const closeRowMenu = () => {
    deferredRenderOnMenuClose = false;
    const menu = activeMenu;
    activeMenu = null;
    openMenuRowId = null;
    menu?.destroy();
  };

  /**
   * @param {string | null} message
   */
  const setBannerError = (message) => {
    bannerError = message;
    errorBanner.hidden = !message;
    errorBanner.textContent = message ?? "";
    if (treeErrorBanner) {
      treeErrorBanner.hidden = !message || Boolean(options.onReportError);
      treeErrorBanner.textContent = message ?? "";
    }
  };

  /**
   * @param {unknown} err
   */
  const reportActionError = (err) => {
    const detail =
      err instanceof Error && err.message ? err.message : String(err);
    const formatted = labels?.actionFailed
      ? labels.actionFailed(detail)
      : `Session action failed: ${detail}`;
    if (dialogBehavior.isOpen || !options.onReportError) {
      setBannerError(formatted);
    } else {
      options.onReportError(formatted);
    }
  };

  const clearAgeTimer = () => {
    if (ageTimer !== null) {
      clearInterval(ageTimer);
      ageTimer = null;
    }
  };

  const refreshVisibleRelativeTimes = () => {
    if (doc.hidden) return;
    /** @type {HTMLElement[]} */
    const hosts = [];
    if (dialogBehavior.isOpen) hosts.push(rowsHost);
    if (treeGroupsHost) hosts.push(treeGroupsHost);
    for (const host of hosts) {
      for (const time of host.querySelectorAll("time")) {
        const parsed = Date.parse(time.dateTime);
        if (Number.isFinite(parsed)) {
          const nextText = formatRelativeAge(parsed, labels);
          if (time.textContent !== nextText) {
            time.textContent = nextText;
          }
        }
      }
    }
  };

  const dialogBehavior = mountDialog(dialog, {
    contentHost: body,
    triggers: [trigger],
    closeButtons: [closeBtn],
    closeOnBackdrop: true,
    closeOnEscape: false,
    onOpenChange(isOpen) {
      openGeneration += 1;
      if (isOpen) {
        if (inlineIdentityEditing) {
          inlineIdentityEditing = false;
          syncIdentity();
        }
        showArchived = false;
        activeRenameRowId = null;
        setBannerError(null);
        renderDialogRows();
        if (ageTimer === null) {
          ageTimer = setInterval(refreshVisibleRelativeTimes, 60_000);
        }
        if (options.onOpen) {
          const ticket = openGeneration;
          void Promise.resolve(options.onOpen()).catch((/** @type {unknown} */ err) => {
            if (ticket === openGeneration && !bag.isDestroyed) {
              reportActionError(err);
            }
          });
        }
      } else {
        if (!treeRoot) clearAgeTimer();
        activeRenameRowId = null;
        loadingMore = false;
        closeRowMenu();
        if (treeRoot) renderTreeRows();
      }
    },
  });
  bag.add(dialogBehavior);

  bag.listen(dialog, "keydown", (/** @type {KeyboardEvent} */ event) => {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      isComposingKeyEvent(event)
    ) {
      return;
    }
    if (activeMenu?.behavior.isOpen) {
      event.preventDefault();
      event.stopPropagation();
      activeMenu.behavior.close("escape");
      closeRowMenu();
      return;
    }
    if (activeRenameRowId !== null) {
      event.preventDefault();
      event.stopPropagation();
      const restoredId = activeRenameRowId;
      activeRenameRowId = null;
      renderDialogRows();
      focusRowControl(restoredId, rowsHost, archivedToggle);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    dialogBehavior.close("escape");
  });

  /**
   * @param {string} initialValue
   * @param {(nextTitle: string, form: HTMLFormElement) => void} onSubmitTitle
   * @param {() => void} onCancelEdit
   * @returns {HTMLFormElement}
   */
  const buildInlineEditForm = (
    initialValue,
    onSubmitTitle,
    onCancelEdit,
  ) => {
    const form = createElement(doc, "form", "aui-organizer__rename-form");
    form.dataset["open"] = "true";
    const input = createElement(doc, "input", "aui-input");
    input.type = "text";
    input.maxLength = 256;
    input.value = initialValue;
    input.setAttribute("aria-label", labels?.renameSession ?? "Rename session");
    const submitBtn = createElement(doc, "button", "aui-btn aui-btn--ghost");
    submitBtn.type = "submit";
    setButtonIcon(submitBtn, "check", labels?.save ?? "Save");
    const cancelBtn = createGhostButton(
      labels?.cancel ?? "Cancel",
      onCancelEdit,
      "close",
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!form.inert) onSubmitTitle(input.value.trim(), form);
    });
    form.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !isComposingKeyEvent(event)) {
        event.preventDefault();
        event.stopPropagation();
        onCancelEdit();
      }
    });
    form.append(input, submitBtn, cancelBtn);
    return form;
  };

  /**
   * @returns {SessionOrganizerRow[]}
   */
  const collectAllKnownRows = () => {
    /** @type {Set<string>} */
    const seen = new Set();
    /** @type {SessionOrganizerRow[]} */
    const out = [];
    for (const row of data.rows) {
      if (!seen.has(row.id)) {
        seen.add(row.id);
        out.push(row);
      }
    }
    for (const group of data.groups ?? []) {
      for (const row of group.rows) {
        if (!seen.has(row.id)) {
          seen.add(row.id);
          out.push(row);
        }
      }
    }
    return out;
  };

  /**
   * @returns {SessionOrganizerRow | undefined}
   */
  const resolveActiveRow = () => {
    const allRows = collectAllKnownRows();
    if (data.activeId) {
      const byId = allRows.find((r) => r.id === data.activeId);
      if (byId) return byId;
    }
    return allRows.find((r) => r.active);
  };

  /**
   * @param {SessionOrganizerRow} [row]
   * @returns {string}
   */
  const resolveDisplayTitle = (row) => {
    const candidate =
      row?.title?.trim() ||
      (row && row.id === data.activeId ? data.activeTitle?.trim() : "") ||
      data.activeTitle?.trim();
    return candidate || (labels?.untitledSession ?? "Untitled session");
  };

  const syncIdentity = () => {
    if (inlineIdentityEditing) return;
    const activeRow = resolveActiveRow();
    const activeId = data.activeId ?? activeRow?.id ?? "";
    identityHost.dataset["sessionId"] = activeId;
    const displayTitle = resolveDisplayTitle(activeRow);

    badgesHost.replaceChildren(
      ...(data.activeBadges ?? []).map((b) =>
        createElement(doc, "span", "aui-badge", b),
      ),
    );
    badgesHost.hidden = !(data.activeBadges && data.activeBadges.length > 0);

    const canEditIdentity =
      !readOnly &&
      Boolean(options.onRename) &&
      Boolean(activeId) &&
      activeRow?.renamable !== false;

    if (!canEditIdentity) {
      staticTitle.textContent = displayTitle;
      staticTitle.title = displayTitle;
      identityHost.replaceChildren(
        staticTitle,
        ...(badgesHost.hidden ? [] : [badgesHost]),
      );
      return;
    }

    if (titleButton.textContent !== displayTitle) {
      titleButton.textContent = displayTitle;
      const aria = labels?.renameTitleAria
        ? labels.renameTitleAria(displayTitle)
        : `Rename ${displayTitle}`;
      const hint = labels?.renameHintTitle
        ? labels.renameHintTitle(displayTitle)
        : `${displayTitle} — double-click to rename`;
      titleButton.setAttribute("aria-label", aria);
      titleButton.title = hint;
    }
    titleButton.disabled = !activeId;
    identityHost.replaceChildren(
      titleButton,
      ...(badgesHost.hidden ? [] : [badgesHost]),
    );
  };

  const beginIdentityEdit = () => {
    if (readOnly || !options.onRename || inlineIdentityEditing) return;
    const activeRow = resolveActiveRow();
    const activeId = data.activeId ?? activeRow?.id;
    if (!activeId || activeRow?.renamable === false) return;

    inlineIdentityEditing = true;
    const currentRaw =
      activeRow?.title?.trim() || data.activeTitle?.trim() || "";
    const finishIdentityEdit = () => {
      inlineIdentityEditing = false;
      syncIdentity();
      if (titleButton.isConnected) titleButton.focus({ preventScroll: true });
    };
    const form = buildInlineEditForm(
      currentRaw,
      (nextTitle, formEl) => {
        formEl.inert = true;
        void Promise.resolve(/** @type {(id: string, nextTitle: string) => void | Promise<void>} */ (options.onRename)(activeId, nextTitle))
          .then(() => {
            if (!bag.isDestroyed) finishIdentityEdit();
          })
          .catch((/** @type {unknown} */ err) => {
            formEl.inert = false;
            if (!bag.isDestroyed) {
              reportActionError(err);
              formEl.querySelector("input")?.focus();
            }
          });
      },
      finishIdentityEdit,
    );
    identityHost.replaceChildren(form);
    const input = form.querySelector("input");
    input?.focus();
    input?.select();
  };

  bag.listen(titleButton, "dblclick", beginIdentityEdit);
  bag.listen(titleButton, "click", (/** @type {MouseEvent} */ event) => {
    if (event.detail === 0) beginIdentityEdit();
  });
  bag.listen(titleButton, "keydown", (/** @type {KeyboardEvent} */ event) => {
    if (event.key === "F2") {
      event.preventDefault();
      beginIdentityEdit();
    }
  });

  /**
   * @param {string} rowId
   * @param {HTMLElement} containerEl
   * @param {HTMLElement | null} fallbackEl
   */
  const focusRowControl = (
    rowId,
    containerEl,
    fallbackEl,
  ) => {
    const rowEl = findSessionRowElement(containerEl, rowId);
    const target =
      /** @type {HTMLElement | null | undefined} */ (rowEl?.querySelector("form input")) ??
      /** @type {HTMLElement | null | undefined} */ (rowEl?.querySelector('[aria-haspopup="menu"]')) ??
      /** @type {HTMLElement | null | undefined} */ (rowEl?.querySelector(".aui-organizer__row-select")) ??
      /** @type {HTMLElement | null} */ (containerEl.querySelector(".aui-organizer__row-select"));
    (target ?? fallbackEl)?.focus({ preventScroll: true });
  };

  /**
   * @param {string} rowId
   */
  const syncRowPendingDom = (rowId) => {
    const isPending = pendingRowIds.has(rowId);
    /** @type {HTMLElement[]} */
    const targets = [];
    for (const host of [rowsHost, treeGroupsHost]) {
      if (!host) continue;
      const found = findSessionRowElement(host, rowId);
      if (found) targets.push(found);
    }
    for (const rowEl of targets) {
      rowEl.inert = isPending;
      if (isPending) rowEl.setAttribute("aria-busy", "true");
      else rowEl.removeAttribute("aria-busy");
    }
  };

  /**
   * @param {string} rowId
   * @param {() => void | Promise<void>} operation
   * @param {{ readonly closeOnSuccess?: boolean; readonly focusAfter?: boolean; readonly surface?: "dialog" | "tree"; }} [optionsAfter]
   */
  const runRowMutation = (
    rowId,
    operation,
    optionsAfter,
  ) => {
    if (pendingRowIds.has(rowId)) return;
    const ticket = openGeneration;
    pendingRowIds.add(rowId);
    setBannerError(null);
    syncRowPendingDom(rowId);
    /** @type {Promise<void>} */
    let invocation;
    try {
      invocation = Promise.resolve(operation());
    } catch (err) {
      invocation = Promise.reject(err);
    }
    void invocation
      .then(() => {
        if (bag.isDestroyed) return;
        pendingRowIds.delete(rowId);
        if (
          optionsAfter?.closeOnSuccess &&
          optionsAfter.surface === "dialog" &&
          ticket === openGeneration &&
          dialogBehavior.isOpen
        ) {
          dialogBehavior.close("selection");
          return;
        }
        renderActiveSurfaces();
        if (optionsAfter?.focusAfter) {
          if (dialogBehavior.isOpen) {
            focusRowControl(rowId, rowsHost, archivedToggle);
          } else if (treeGroupsHost) {
            focusRowControl(rowId, treeGroupsHost, treeArchivedBtn);
          }
        }
      })
      .catch((/** @type {unknown} */ err) => {
        pendingRowIds.delete(rowId);
        if (!bag.isDestroyed) {
          syncRowPendingDom(rowId);
          reportActionError(err);
        }
      });
  };

  const syncFooterControls = () => {
    archivedToggle.setAttribute("aria-pressed", String(showArchived));
    loadMoreBtn.hidden = !options.onLoadMore || !data.hasMore || showArchived;
    loadMoreBtn.disabled = loadingMore;
    dialogImport.detailsEl.hidden = !options.onImportNative;
    if (dialogImport.deletedCheckbox) {
      dialogImport.deletedCheckbox.checked = Boolean(data.includeDeletedNative);
    }
    if (treeArchivedBtn) {
      treeArchivedBtn.setAttribute("aria-pressed", String(showArchived));
    }
    if (treeFilterBtn) {
      const ft = data.filterToggle;
      if (ft && options.onToggleFilter) {
        treeFilterBtn.hidden = false;
        treeFilterBtn.setAttribute("aria-pressed", String(ft.active));
        treeFilterBtn.textContent =
          ft.count && ft.count > 0 ? `${ft.label} (${ft.count})` : ft.label;
      } else {
        treeFilterBtn.hidden = true;
      }
    }
    if (treeImport) {
      treeImport.detailsEl.hidden = !options.onImportNative;
      if (treeImport.deletedCheckbox) {
        treeImport.deletedCheckbox.checked = Boolean(data.includeDeletedNative);
      }
    }
  };

  /**
   * @param {HTMLElement} targetListEl
   * @param {boolean} closeDialogAfterImport
   */
  const populateNativeList = (
    targetListEl,
    closeDialogAfterImport,
  ) => {
    if (!options.onImportNative) return;
    targetListEl.replaceChildren();
    const nativeRows = data.nativeRows ?? [];
    if (nativeRows.length === 0) {
      targetListEl.appendChild(
        createElement(
          doc,
          "p",
          "aui-organizer__empty",
          labels?.emptyImport ?? "No extra CLI sessions found.",
        ),
      );
      return;
    }
    for (const nativeRow of nativeRows) {
      const key = `${nativeRow.agentId}:${nativeRow.nativeSessionId}`;
      const rowEl = createElement(
        doc,
        "div",
        "aui-organizer__row aui-organizer__row--native",
      );
      const isBusy = importingNativeKey === key;
      rowEl.inert = isBusy;
      const title =
        nativeRow.title?.trim() ||
        `${nativeRow.agentLabel ?? nativeRow.agentId} · ${nativeRow.nativeSessionId.slice(0, 12)}`;
      const titleSpan = createElement(
        doc,
        "span",
        "aui-organizer__native-title",
        title,
      );
      const meta = createElement(doc, "span", "aui-organizer__meta");
      if (nativeRow.agentLabel || nativeRow.agentId) {
        meta.appendChild(
          createElement(
            doc,
            "span",
            "aui-badge",
            nativeRow.agentLabel ?? nativeRow.agentId,
          ),
        );
      }
      if (nativeRow.updatedAt !== undefined) {
        const time = createElement(
          doc,
          "time",
          undefined,
          formatRelativeAge(nativeRow.updatedAt, labels),
        );
        time.dateTime = new Date(nativeRow.updatedAt).toISOString();
        meta.appendChild(time);
      }
      const importBtn = createElement(
        doc,
        "button",
        "aui-btn",
        labels?.importButton ?? "Import",
      );
      importBtn.type = "button";
      importBtn.disabled = isBusy;
      importBtn.addEventListener("click", () => {
        if (importingNativeKey !== null || !options.onImportNative) return;
        const ticket = openGeneration;
        importingNativeKey = key;
        setBannerError(null);
        renderNativeLists();
        void Promise.resolve(options.onImportNative(nativeRow))
          .then(() => {
            importingNativeKey = null;
            if (bag.isDestroyed) return;
            if (
              closeDialogAfterImport &&
              dialogBehavior.isOpen &&
              ticket === openGeneration
            ) {
              dialogBehavior.close("selection");
            } else {
              renderNativeLists();
            }
          })
          .catch((/** @type {unknown} */ err) => {
            importingNativeKey = null;
            if (!bag.isDestroyed) {
              renderNativeLists();
              reportActionError(err);
            }
          });
      });
      rowEl.append(titleSpan, meta, importBtn);
      targetListEl.appendChild(rowEl);
    }
  };

  const renderNativeLists = () => {
    if (dialogBehavior.isOpen) {
      populateNativeList(dialogImport.listEl, true);
    }
    if (treeImport) {
      populateNativeList(treeImport.listEl, false);
    }
  };

  /**
 * @typedef {{ readonly start: number | null; readonly end: number | null; readonly hadFocus: boolean; }} PreservedRenameSelection
 */

  /**
 * @typedef {{ readonly rowId?: string; readonly rowAction?: string; readonly groupKey?: string; readonly groupControl?: "toggle" | "new" | "more" | "show-more"; }} PreservedSurfaceFocus
 */

  /**
   * @param {HTMLElement} hostEl
   * @returns {PreservedSurfaceFocus | null}
   */
  const captureFocusedSurfaceControl = (
    hostEl,
  ) => {
    if (activeRenameRowId !== null) return null;
    const active = doc.activeElement;
    if (!(active instanceof HTMLElement) || !hostEl.contains(active)) {
      return null;
    }
    const rowEl = /** @type {HTMLElement | null} */ (active.closest("[data-session-id]"));
    if (rowEl?.dataset["sessionId"]) {
      return {
        rowId: rowEl.dataset["sessionId"],
        rowAction: active.dataset["rowAction"] ?? "select",
      };
    }
    const groupEl = /** @type {HTMLElement | null} */ (active.closest(
      ".aui-organizer__group[data-group-key]",
    ));
    if (groupEl?.dataset["groupKey"]) {
      const groupKey = groupEl.dataset["groupKey"];
      const groupControl = active.classList.contains("aui-organizer-tree__more")
        ? "show-more"
        : active.dataset["groupAction"] === "new"
          ? "new"
          : active.dataset["groupAction"] === "more"
            ? "more"
            : "toggle";
      return { groupKey, groupControl };
    }
    return null;
  };

  /**
   * @param {HTMLElement} hostEl
   * @param {PreservedSurfaceFocus | null} preserved
   */
  const restoreFocusedSurfaceControl = (
    hostEl,
    preserved,
  ) => {
    if (!preserved || activeRenameRowId !== null) return;
    if (preserved.rowId) {
      const rowEl = findSessionRowElement(hostEl, preserved.rowId);
      if (!rowEl) return;
      const target =
        (preserved.rowAction && preserved.rowAction !== "select"
          ? /** @type {HTMLElement | null} */ (rowEl.querySelector(
              `[data-row-action="${preserved.rowAction}"]`,
            ))
          : null) ??
        /** @type {HTMLElement | null} */ (rowEl.querySelector(".aui-organizer__row-select"));
      target?.focus({ preventScroll: true });
      return;
    }
    if (preserved.groupKey) {
      const toggle = findGroupToggleElement(hostEl, preserved.groupKey);
      const groupEl = /** @type {HTMLElement | null | undefined} */ (toggle?.closest(".aui-organizer__group"));
      if (!groupEl) return;
      const target =
        preserved.groupControl === "new"
          ? /** @type {HTMLElement | null} */ (groupEl.querySelector('[data-group-action="new"]'))
          : preserved.groupControl === "more"
            ? /** @type {HTMLElement | null} */ (groupEl.querySelector('[data-group-action="more"]'))
            : preserved.groupControl === "show-more"
              ? (/** @type {HTMLElement | null} */ (groupEl.querySelector(
                  ".aui-organizer-tree__more",
                )) ?? toggle)
              : toggle;
      target?.focus({ preventScroll: true });
    }
  };

  /**
   * @param {HTMLElement} hostEl
   * @returns {PreservedRenameSelection | null}
   */
  const captureRenameSelection = (
    hostEl,
  ) => {
    if (activeRenameRowId === null) return null;
    const rowEl = findSessionRowElement(hostEl, activeRenameRowId);
    const activeInput = /** @type {HTMLInputElement | null | undefined} */ (rowEl?.querySelector("form input"));
    if (!activeInput) return null;
    renameDraftText = activeInput.value;
    return {
      start: activeInput.selectionStart,
      end: activeInput.selectionEnd,
      hadFocus: doc.activeElement === activeInput,
    };
  };

  /**
   * @param {HTMLElement} hostEl
   * @param {PreservedRenameSelection | null} preservedRenameSelection
   */
  const restoreRenameInputFocus = (
    hostEl,
    preservedRenameSelection,
  ) => {
    if (activeRenameRowId === null) return;
    const rowEl = findSessionRowElement(hostEl, activeRenameRowId);
    const input = /** @type {HTMLInputElement | null | undefined} */ (rowEl?.querySelector("form input"));
    if (!input) return;
    if (preservedRenameSelection) {
      if (preservedRenameSelection.hadFocus) {
        input.focus({ preventScroll: true });
      }
      if (
        preservedRenameSelection.start !== null &&
        preservedRenameSelection.end !== null
      ) {
        input.setSelectionRange(
          preservedRenameSelection.start,
          preservedRenameSelection.end,
        );
      }
    } else {
      input.focus({ preventScroll: true });
      input.select();
    }
  };

  /**
   * @param {SessionOrganizerRow} row
   * @param {string | null} activeId
   * @param {"dialog" | "tree"} surface
   * @returns {HTMLElement}
   */
  const buildRowElement = (
    row,
    activeId,
    surface,
  ) => {
    const id = row.id;
    const label =
      row.title?.trim() || (labels?.untitledSession ?? "Untitled session");
    const rowEl = createElement(doc, "div", "aui-organizer__row");
    rowEl.dataset["sessionId"] = id;
    if (showArchived) rowEl.dataset["archived"] = "true";
    if (id === activeId || row.active) {
      rowEl.setAttribute("aria-current", "true");
    }
    const isRowPending = pendingRowIds.has(id);
    rowEl.inert = isRowPending;
    if (isRowPending) rowEl.setAttribute("aria-busy", "true");

    const surfaceContainer =
      surface === "dialog" ? rowsHost : (treeGroupsHost ?? rowsHost);
    const surfaceFallback =
      surface === "dialog" ? archivedToggle : treeArchivedBtn;

    if (activeRenameRowId === id && options.onRename) {
      const cancelRowRename = () => {
        activeRenameRowId = null;
        if (surface === "dialog") renderDialogRows();
        else renderTreeRows();
        focusRowControl(id, surfaceContainer, surfaceFallback);
      };
      const form = buildInlineEditForm(
        renameDraftText,
        (nextTitle) => {
          activeRenameRowId = null;
          runRowMutation(id, () => /** @type {(id: string, nextTitle: string) => void | Promise<void>} */ (options.onRename)(id, nextTitle), {
            focusAfter: true,
            surface,
          });
        },
        cancelRowRename,
      );
      rowEl.appendChild(form);
      return rowEl;
    }

    const leading = createElement(doc, "span", "aui-organizer__status");
    const pendingCount = row.pendingInteractionCount ?? 0;
    const effectivePhase = pendingCount > 0 ? "requires_action" : row.phase;
    const showStatusDot =
      !showArchived &&
      effectivePhase !== undefined &&
      effectivePhase !== "idle";
    const dot = createStateDot({
      doc,
      state: effectivePhase ?? "idle",
    });
    dot.element.hidden = !showStatusDot;
    if (showStatusDot && effectivePhase) {
      const phaseDesc =
        effectivePhase === "requires_action"
          ? (labels?.awaitingUser ?? "Awaiting user")
          : (labels?.phaseLabel?.(effectivePhase) ?? effectivePhase);
      dot.element.removeAttribute("aria-hidden");
      dot.element.setAttribute("role", "img");
      dot.element.setAttribute("aria-label", phaseDesc);
      dot.element.title = phaseDesc;
    }
    leading.appendChild(dot.element);

    const selectBtn = createGhostButton(label, () => {
      if (activeMenu?.behavior.isOpen && openMenuRowId === id) return;
      runRowMutation(id, () => options.onSelect(id), {
        closeOnSuccess: surface === "dialog",
        surface,
      });
    });
    selectBtn.classList.add("aui-organizer__row-select");
    selectBtn.title = row.subtitle ? `${label} · ${row.subtitle}` : label;
    const clip = createElement(doc, "span", "aui-organizer__title-clip");
    clip.appendChild(createElement(doc, "span", undefined, label));
    if (row.subtitle) {
      clip.appendChild(
        createElement(doc, "small", "aui-organizer__subtitle", row.subtitle),
      );
    }
    selectBtn.replaceChildren(clip);

    const details = createElement(doc, "span", "aui-organizer__meta");
    if (row.badges && row.badges.length > 0) {
      for (const b of row.badges) {
        details.appendChild(createElement(doc, "span", "aui-badge", b));
      }
    }
    const showPendingText =
      !showArchived &&
      (pendingCount > 0 || effectivePhase === "requires_action");
    if (row.updatedAt !== undefined && !showPendingText) {
      const time = createElement(
        doc,
        "time",
        undefined,
        formatRelativeAge(row.updatedAt, labels),
      );
      time.dateTime = new Date(row.updatedAt).toISOString();
      time.title = new Date(row.updatedAt).toLocaleString();
      details.appendChild(time);
    }
    if (showPendingText) {
      const pendingSpan = createElement(
        doc,
        "span",
        "aui-organizer__pending",
        pendingCount > 1
          ? (labels?.pendingInteractions?.(pendingCount) ??
              `${pendingCount} pending interactions`)
          : (labels?.awaitingUser ?? "Awaiting user"),
      );
      details.appendChild(pendingSpan);
    }
    if (row.pinned && !showArchived) {
      const pinMarker = createElement(doc, "span", "aui-organizer__pinned");
      pinMarker.setAttribute("role", "img");
      const pinTitle = labels?.pinnedBadge ?? "Pinned";
      pinMarker.title = pinTitle;
      pinMarker.setAttribute("aria-label", pinTitle);
      pinMarker.appendChild(createIcon({ doc, name: "pin", size: 14 }));
      details.appendChild(pinMarker);
    }

    const controls = createElement(doc, "span", "aui-organizer__actions");
    /** @type {Map<string, () => void>} */
    const menuActions = new Map();
    /** @type {MenuEntryDescriptor[]} */
    const menuEntries = [];

    const allowSplitOpen =
      Boolean(options.onOpenInSplit) && row.canOpenInSplit !== false;
    if (allowSplitOpen) {
      const splitLabel = labels?.openInSplit ?? "Open in Extra Side Chat";
      const doOpenSplit = () =>
        runRowMutation(id, () => /** @type {(id: string) => void | Promise<void>} */ (options.onOpenInSplit)(id), { surface });
      menuEntries.push({ id: "open-split", label: splitLabel });
      menuActions.set("open-split", doOpenSplit);
      if (surface === "tree") {
        const splitBtn = createGhostButton(
          splitLabel,
          doOpenSplit,
          "panel-right",
        );
        splitBtn.classList.add("aui-organizer__quick");
        controls.appendChild(splitBtn);
      }
    }

    const pinLabel = row.pinned
      ? (labels?.unpinSession ?? "Unpin session")
      : (labels?.pinSession ?? "Pin session");
    const archiveLabel = showArchived
      ? (labels?.restoreSession ?? "Restore session")
      : (labels?.archiveSession ?? "Archive session");

    if (!showArchived && options.onTogglePin) {
      const doPin = () =>
        runRowMutation(
          id,
          () => /** @type {(id: string, nextPinned: boolean) => void | Promise<void>} */ (options.onTogglePin)(id, !Boolean(row.pinned)),
          { focusAfter: true, surface },
        );
      menuEntries.push({ id: "pin", label: pinLabel });
      menuActions.set("pin", doPin);
    }
    if (options.onToggleArchive) {
      const doArchive = () =>
        runRowMutation(id, () => /** @type {(id: string, nextArchived: boolean) => void | Promise<void>} */ (options.onToggleArchive)(id, !showArchived), {
          focusAfter: true,
          surface,
        });
      menuEntries.push({ id: "archive", label: archiveLabel });
      menuActions.set("archive", doArchive);
    }
    if (options.onRename && row.renamable !== false) {
      const doRename = () => {
        activeRenameRowId = id;
        renameDraftText = row.title?.trim() ?? "";
        if (surface === "dialog") renderDialogRows();
        else renderTreeRows();
      };
      menuEntries.push({
        id: "rename",
        label: labels?.renameSession ?? "Rename session",
      });
      menuActions.set("rename", doRename);
    }
    if (options.onClose && row.closable) {
      const doClose = () =>
        runRowMutation(id, () => /** @type {(id: string) => void | Promise<void>} */ (options.onClose)(id), {
          focusAfter: true,
          surface,
        });
      menuEntries.push({
        id: "close",
        label: labels?.closeSession ?? "Close active driver",
      });
      menuActions.set("close", doClose);
    }
    if (options.onDelete && row.deletable !== false) {
      /**
       * @returns {boolean | Promise<boolean>}
       */
      const confirmRowDeletion = () => {
        if (options.confirmDelete) {
          return options.confirmDelete(id, label);
        }
        if (typeof win.confirm === "function") {
          const promptMessage = labels?.confirmDelete
            ? labels.confirmDelete(label)
            : `Delete "${label}"?`;
          return win.confirm(promptMessage);
        }
        return true;
      };
      const doDelete = () => {
        void Promise.resolve(confirmRowDeletion()).then((confirmed) => {
          if (!confirmed || bag.isDestroyed) return;
          runRowMutation(id, () => /** @type {(id: string, title: string) => void | Promise<void>} */ (options.onDelete)(id, label), {
            focusAfter: true,
            surface,
          });
        });
      };
      menuEntries.push({
        id: "delete",
        label: labels?.deleteSession ?? "Delete session",
      });
      menuActions.set("delete", doDelete);
    }

    if (menuEntries.length > 0) {
      const moreLabel = labels?.rowActionsAria
        ? labels.rowActionsAria(label)
        : `Actions for ${label}`;
      const moreBtn = createGhostButton(moreLabel, openMenu, "more");
      moreBtn.dataset["rowAction"] = "more";
      moreBtn.setAttribute("aria-haspopup", "menu");
      function openMenu() {
        if (activeMenu?.behavior.isOpen && openMenuRowId === id) return;
        closeRowMenu();
        openMenuRowId = id;
        activeMenu = createMenu({
          trigger: moreBtn,
          items: menuEntries,
          onOpenChange(isOpen) {
            if (!isOpen && openMenuRowId === id) {
              openMenuRowId = null;
              if (deferredRenderOnMenuClose) {
                deferredRenderOnMenuClose = false;
                renderActiveSurfaces();
              }
            }
          },
          onAction(actionId) {
            queueMicrotask(() => {
              menuActions.get(actionId)?.();
            });
          },
        });
        activeMenu.behavior.open();
      }
      controls.appendChild(moreBtn);
      rowEl.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        openMenu();
      });
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let holdTimer;
      selectBtn.addEventListener("pointerdown", (/** @type {PointerEvent} */ event) => {
        clearTimeout(holdTimer);
        if (event.pointerType !== "touch" || !event.isPrimary) return;
        const { clientX, clientY } = event;
        holdTimer = setTimeout(() => {
          const surfaceActive =
            surface === "dialog" ? dialogBehavior.isOpen : true;
          if (surfaceActive && selectBtn.isConnected && !rowEl.inert) {
            openMenu();
          }
        }, 500);
        selectBtn.onpointermove = (/** @type {PointerEvent} */ move) => {
          if (Math.hypot(move.clientX - clientX, move.clientY - clientY) > 8) {
            clearTimeout(holdTimer);
          }
        };
      });
      const clearHold = () => {
        clearTimeout(holdTimer);
        selectBtn.onpointermove = null;
      };
      selectBtn.addEventListener("pointerup", clearHold);
      selectBtn.addEventListener("pointercancel", clearHold);
      selectBtn.addEventListener("lostpointercapture", clearHold);
    }

    if (surface === "dialog") {
      if (options.onToggleArchive) {
        const archiveBtn = createGhostButton(
          archiveLabel,
          () => menuActions.get("archive")?.(),
          showArchived ? "unarchive" : "archive",
        );
        archiveBtn.classList.add("aui-organizer__quick");
        archiveBtn.dataset["rowAction"] = "archive";
        controls.appendChild(archiveBtn);
      }
      if (!showArchived && options.onTogglePin) {
        const pinBtn = createGhostButton(
          pinLabel,
          () => menuActions.get("pin")?.(),
          "pin",
        );
        pinBtn.setAttribute("aria-pressed", String(Boolean(row.pinned)));
        pinBtn.classList.add("aui-organizer__quick");
        pinBtn.dataset["rowAction"] = "pin";
        controls.appendChild(pinBtn);
      }
    }

    rowEl.append(leading, selectBtn, details, controls);
    return rowEl;
  };

  const renderDialogRows = () => {
    syncFooterControls();
    populateNativeList(dialogImport.listEl, true);
    closeRowMenu();

    const preservedRename = captureRenameSelection(rowsHost);
    const preservedFocus = captureFocusedSurfaceControl(rowsHost);
    rowsHost.replaceChildren();
    const activeId = data.activeId ?? resolveActiveRow()?.id ?? null;
    const filtered = sortSessionRows(
      collectAllKnownRows().filter((r) => Boolean(r.archived) === showArchived),
    );

    if (filtered.length === 0) {
      activeRenameRowId = null;
      rowsHost.appendChild(
        createElement(
          doc,
          "p",
          "aui-organizer__empty",
          showArchived
            ? (labels?.emptyArchived ?? "No archived sessions")
            : (labels?.emptyActive ?? "No sessions yet"),
        ),
      );
      return;
    }

    if (
      activeRenameRowId !== null &&
      !filtered.some((r) => r.id === activeRenameRowId)
    ) {
      activeRenameRowId = null;
    }

    for (const row of filtered) {
      rowsHost.appendChild(buildRowElement(row, activeId, "dialog"));
    }
    restoreRenameInputFocus(rowsHost, preservedRename);
    restoreFocusedSurfaceControl(rowsHost, preservedFocus);
  };

  /**
   * @returns {readonly SessionOrganizerGroup[]}
   */
  const resolveTreeGroups = () => {
    if (data.groups && data.groups.length > 0) {
      return data.groups;
    }
    /** @type {Map<string, SessionOrganizerRow[]>} */
    const grouped = new Map();
    for (const row of data.rows) {
      const key = row.groupKey ?? "__default__";
      const list = grouped.get(key);
      if (list) list.push(row);
      else grouped.set(key, [row]);
    }
    return Array.from(grouped.entries()).map(([key, rows]) => ({
      key,
      label: key === "__default__" ? (labels?.dialogTitle ?? "Sessions") : key,
      rows,
    }));
  };

  const renderTreeRows = () => {
    if (!treeGroupsHost) return;
    syncFooterControls();
    if (treeImport) {
      populateNativeList(treeImport.listEl, false);
    }
    if (!dialogBehavior.isOpen) {
      closeRowMenu();
    }

    const preservedRename = !dialogBehavior.isOpen
      ? captureRenameSelection(treeGroupsHost)
      : null;
    const preservedFocus = !dialogBehavior.isOpen
      ? captureFocusedSurfaceControl(treeGroupsHost)
      : null;

    treeGroupsHost.replaceChildren();
    const activeId = data.activeId ?? resolveActiveRow()?.id ?? null;
    const query = searchDraft.trim().toLowerCase();
    const terms = query ? query.split(/\s+/).filter(Boolean) : [];
    const groups = resolveTreeGroups();

    let totalRenderedGroups = 0;

    for (const group of groups) {
      const matchingRows = sortSessionRows(
        group.rows.filter((row) => {
          if (Boolean(row.archived) !== showArchived) return false;
          if (terms.length === 0) return true;
          const haystack = [
            row.title ?? "",
            row.subtitle ?? "",
            group.label,
            group.distinguishingSuffix ?? "",
            group.fullPath ?? "",
          ]
            .join(" ")
            .toLowerCase();
          return terms.every((t) => haystack.includes(t));
        }),
      );

      // Keep empty registered workspaces visible in the active non-search view so users can hit `+` or `Hide from list`
      if (
        matchingRows.length === 0 &&
        (showArchived || terms.length > 0 || !data.groups)
      ) {
        continue;
      }

      totalRenderedGroups += 1;
      const isCollapsed = collapsedGroupKeys.has(group.key);
      const groupSection = createElement(
        doc,
        "section",
        "aui-organizer__group",
      );
      groupSection.dataset["groupKey"] = group.key;
      groupSection.setAttribute("role", "listitem");

      const groupHeader = createElement(
        doc,
        "div",
        "aui-organizer__group-header",
      );
      const displayGroupName = group.distinguishingSuffix ?? group.label;
      const groupToggle = createElement(
        doc,
        "button",
        "aui-btn aui-btn--ghost aui-organizer__group-toggle",
      );
      groupToggle.type = "button";
      groupToggle.dataset["groupKey"] = group.key;
      groupToggle.setAttribute("aria-expanded", String(!isCollapsed));
      groupToggle.title = group.fullPath ?? group.label;
      const chevron = createIcon({ doc, name: "chevron-right", size: 12 });
      chevron.classList.add("aui-organizer__group-chevron");
      const folder = createIcon({ doc, name: "folder", size: 14 });
      const nameSpan = createElement(
        doc,
        "span",
        "aui-organizer__group-label",
        displayGroupName,
      );
      groupToggle.append(chevron, folder, nameSpan);

      if ((group.pendingInteractionCount ?? 0) > 0) {
        const dot = createStateDot({ doc, state: "requires_action" });
        groupToggle.appendChild(dot.element);
      } else if ((group.runningCount ?? 0) > 0) {
        const dot = createStateDot({ doc, state: "running" });
        groupToggle.appendChild(dot.element);
      }

      groupToggle.addEventListener("click", () => {
        if (collapsedGroupKeys.has(group.key)) {
          collapsedGroupKeys.delete(group.key);
        } else {
          collapsedGroupKeys.add(group.key);
        }
        renderTreeRows();
      });

      const groupActions = createElement(
        doc,
        "span",
        "aui-organizer__group-actions",
      );
      if (options.onNewInGroup && group.canCreateSession !== false) {
        const newLabel = labels?.newInGroup
          ? labels.newInGroup(displayGroupName)
          : `New session in ${displayGroupName}`;
        const newBtn = createGhostButton(
          newLabel,
          () => {
            void Promise.resolve(/** @type {(groupKey: string) => void | Promise<void>} */ (options.onNewInGroup)(group.key)).catch(
              (/** @type {unknown} */ err) => {
                if (!bag.isDestroyed) reportActionError(err);
              },
            );
          },
          "plus",
        );
        newBtn.dataset["groupAction"] = "new";
        groupActions.appendChild(newBtn);
      }
      if (options.onHideGroup && group.canHideGroup !== false) {
        const menuId = `group:${group.key}`;
        const groupMoreLabel = labels?.groupActionsAria
          ? labels.groupActionsAria(displayGroupName)
          : `Workspace actions for ${displayGroupName}`;
        const groupMoreBtn = createGhostButton(
          groupMoreLabel,
          () => {
            if (activeMenu?.behavior.isOpen && openMenuRowId === menuId) return;
            closeRowMenu();
            openMenuRowId = menuId;
            activeMenu = createMenu({
              trigger: groupMoreBtn,
              items: [
                {
                  id: "hide",
                  label: labels?.hideGroup ?? "Hide from list",
                },
              ],
              onOpenChange(isOpen) {
                if (!isOpen && openMenuRowId === menuId) {
                  openMenuRowId = null;
                  if (deferredRenderOnMenuClose) {
                    deferredRenderOnMenuClose = false;
                    renderActiveSurfaces();
                  }
                }
              },
              onAction(actionId) {
                if (actionId === "hide") {
                  queueMicrotask(() => {
                    void Promise.resolve(/** @type {(groupKey: string) => void | Promise<void>} */ (options.onHideGroup)(group.key)).catch(
                      (/** @type {unknown} */ err) => {
                        if (!bag.isDestroyed) reportActionError(err);
                      },
                    );
                  });
                }
              },
            });
            activeMenu.behavior.open();
          },
          "more",
        );
        groupMoreBtn.dataset["groupAction"] = "more";
        groupMoreBtn.setAttribute("aria-haspopup", "menu");
        groupActions.appendChild(groupMoreBtn);
      }

      groupHeader.append(groupToggle, groupActions);
      groupSection.appendChild(groupHeader);

      if (!isCollapsed) {
        const groupRowsEl = createElement(
          doc,
          "div",
          "aui-organizer__group-rows",
        );
        const watermark = groupWatermarks.get(group.key) ?? baseWatermark;
        const visibleSlice =
          terms.length > 0 ? matchingRows : matchingRows.slice(0, watermark);

        if (visibleSlice.length === 0) {
          groupRowsEl.appendChild(
            createElement(
              doc,
              "p",
              "aui-organizer__group-empty",
              labels?.emptyActive ?? "No sessions yet",
            ),
          );
        } else {
          for (const row of visibleSlice) {
            groupRowsEl.appendChild(buildRowElement(row, activeId, "tree"));
          }
        }

        const hasHiddenLocal =
          terms.length === 0 && matchingRows.length > watermark;
        const canFetchMore =
          Boolean(group.hasMore) && Boolean(options.onLoadMoreGroup);
        if (hasHiddenLocal || canFetchMore) {
          const isGroupLoading = loadingGroupKeys.has(group.key);
          const showMoreBtn = createElement(
            doc,
            "button",
            "aui-btn aui-btn--ghost aui-organizer-tree__more",
            labels?.showMoreInGroup ?? "Show more",
          );
          showMoreBtn.type = "button";
          showMoreBtn.disabled = isGroupLoading;
          showMoreBtn.addEventListener("click", () => {
            const nextWatermark = watermark + 10;
            groupWatermarks.set(group.key, nextWatermark);
            if (
              matchingRows.length <= nextWatermark &&
              group.hasMore &&
              options.onLoadMoreGroup &&
              !loadingGroupKeys.has(group.key)
            ) {
              loadingGroupKeys.add(group.key);
              renderTreeRows();
              void Promise.resolve(options.onLoadMoreGroup(group.key))
                .catch((/** @type {unknown} */ err) => {
                  if (!bag.isDestroyed) reportActionError(err);
                })
                .finally(() => {
                  loadingGroupKeys.delete(group.key);
                  if (!bag.isDestroyed) renderTreeRows();
                });
            } else {
              renderTreeRows();
            }
          });
          groupRowsEl.appendChild(showMoreBtn);
        }

        groupSection.appendChild(groupRowsEl);
      }

      treeGroupsHost.appendChild(groupSection);
    }

    if (!dialogBehavior.isOpen) {
      restoreRenameInputFocus(treeGroupsHost, preservedRename);
      restoreFocusedSurfaceControl(treeGroupsHost, preservedFocus);
    }

    if (totalRenderedGroups === 0) {
      treeGroupsHost.appendChild(
        createElement(
          doc,
          "p",
          "aui-organizer__empty",
          terms.length > 0
            ? (labels?.emptySearch ?? "No matching sessions")
            : showArchived
              ? (labels?.emptyArchived ?? "No archived sessions")
              : (labels?.emptyActive ?? "No sessions yet"),
        ),
      );
    }
  };

  const renderActiveSurfaces = () => {
    if (dialogBehavior.isOpen) {
      renderDialogRows();
    }
    if (treeRoot) {
      renderTreeRows();
    }
  };

  bag.listen(doc, "visibilitychange", () => {
    if (!doc.hidden && (dialogBehavior.isOpen || treeRoot)) {
      refreshVisibleRelativeTimes();
    }
  });
  syncIdentity();
  if (treeRoot) {
    renderTreeRows();
    if (ageTimer === null) {
      ageTimer = setInterval(refreshVisibleRelativeTimes, 60_000);
    }
  }

  return {
    dialog,
    trigger,
    treeRoot,
    /**
     * @param {SessionOrganizerData} nextData
     */
    update(nextData) {
      const filterChanged =
        nextData.filterKey !== undefined &&
        nextData.filterKey !== lastFilterKey;
      if (nextData.filterKey !== undefined) {
        lastFilterKey = nextData.filterKey;
      }
      if (filterChanged) {
        loadingMore = false;
        importingNativeKey = null;
        groupWatermarks.clear();
        loadingGroupKeys.clear();
      }
      data = nextData;
      if (
        nextData.searchQuery !== undefined &&
        treeSearchInput &&
        doc.activeElement !== treeSearchInput
      ) {
        searchDraft = nextData.searchQuery;
        treeSearchInput.value = searchDraft;
      }
      if (nextData.readOnly !== undefined) readOnly = nextData.readOnly;
      if (nextData.hideTrigger !== undefined) {
        hideTrigger = nextData.hideTrigger;
        trigger.hidden = hideTrigger;
      }
      syncIdentity();

      const allRowsNow = collectAllKnownRows();
      const menuStillValid =
        activeMenu?.behavior.isOpen === true &&
        openMenuRowId !== null &&
        !filterChanged &&
        (openMenuRowId.startsWith("group:")
          ? (data.groups ?? []).some((g) => `group:${g.key}` === openMenuRowId)
          : allRowsNow.some(
              (row) =>
                row.id === openMenuRowId &&
                Boolean(row.archived) === showArchived,
            ));

      if (menuStillValid && (dialogBehavior.isOpen || treeRoot)) {
        deferredRenderOnMenuClose = true;
        syncFooterControls();
        return;
      }

      renderActiveSurfaces();
    },
    open() {
      dialogBehavior.open(trigger);
    },
    close() {
      dialogBehavior.close("programmatic");
    },
    /**
     * @returns {SessionOrganizerUiState}
     */
    getState() {
      return {
        dialogOpen: dialogBehavior.isOpen,
        showArchived,
        activeRenameRowId,
        inlineIdentityEditing,
        openMenuRowId: activeMenu?.behavior.isOpen ? openMenuRowId : null,
        pendingRowIds: new Set(pendingRowIds),
        loadingMore,
        importingNativeKey,
        bannerError,
      };
    },
    destroy() {
      clearAgeTimer();
      openGeneration += 1;
      closeRowMenu();
      bag.destroy();
      dialog.remove();
      treeRoot?.remove();
      identityHost.replaceChildren();
    },
  };
}
