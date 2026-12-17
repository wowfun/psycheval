// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/core/dom.js").Destroyable} Destroyable
 * @typedef {import("../vendor/pretty-aui/session/composer.js").ComposerActionFn} ComposerActionFn
 * @typedef {import("../vendor/pretty-aui/session/composer.js").ComposerAttachmentInput} ComposerAttachmentInput
 * @typedef {import("../vendor/pretty-aui/session/composer.js").ComposerAttachmentKind} ComposerAttachmentKind
 * @typedef {import("../vendor/pretty-aui/session/composer.js").ComposerDraftSnapshot} ComposerDraftSnapshot
 * @typedef {import("../vendor/pretty-aui/session/composer.js").SessionKey} SessionKey
 * @typedef {import("../vendor/pretty-aui/session/store.js").ConversationStore} ConversationStore
 * @typedef {import("../vendor/pretty-aui/session/store.js").PlanEntryItem} PlanEntryItem
 * @typedef {import("../vendor/pretty-aui/session/store.js").SessionCommandDescriptor} SessionCommandDescriptor
 * @typedef {import("../vendor/pretty-aui/session/store.js").SessionContextOccupancy} SessionContextOccupancy
 * @typedef {import("../vendor/pretty-aui/session/store.js").SessionPhase} SessionPhase
 * @typedef {import("../vendor/pretty-aui/session/store.js").SessionTokenUsage} SessionTokenUsage
 */
import { DisposeBag, getOwnerDocument, getOwnerWindow, isComposingKeyEvent, setCssVar, setInlineStyle } from "../vendor/pretty-aui/core/dom.js";
import { MAX_QUEUED_PROMPTS, applyComposerTriggerReplacement, inferImageMimeFromFilename, isAllowedImageMimeType, scanComposerTrigger } from "../vendor/pretty-aui/session/composer.js";

import { bindMenuBehavior } from "../vendor/pretty-aui/core/overlays.js";
import { createIcon, setButtonIcon } from "./icons.js";

/**
 * @typedef {{ readonly id: string; readonly label: string; readonly run: ComposerActionFn; }} ComposerActionDescriptor
 */

/**
 * @typedef {"insert" | "drilldown" | "action"} ComposerPopupItemKind
 */
/**
 * @typedef {"command" | "skill" | "folder" | "file"} ComposerPopupItemIcon
 */

/**
 * @typedef {{ readonly sessionKey: SessionKey; readonly activeTurnId?: string; readonly workspaceKey: string; readonly agentId: string; }} ComposerPopupTriggerMeta
 */

/**
 * @typedef {{ readonly id: string; readonly label: string; readonly insertText: string; readonly description?: string; readonly kind?: ComposerPopupItemKind; readonly section?: string; readonly icon?: ComposerPopupItemIcon; readonly truncatedHint?: string; readonly onSelect?: () => void; }} ComposerPopupItem
 */

/**
 * @typedef {{ readonly header?: HTMLElement | null; readonly accessory?: HTMLElement | null; readonly leading?: HTMLElement | null; readonly trailing?: HTMLElement | null; }} ComposerSlots
 */

/**
 * @typedef {{ readonly placeholder?: string; readonly send?: string; readonly sending?: string; readonly steer?: string; readonly queue?: string; readonly stop?: string; readonly add?: string; readonly attachFile?: string; readonly attachImage?: string; readonly restoreDraft?: string; readonly removeAttachment?: string; readonly recallQueued?: string; readonly removeQueued?: string; readonly planHeading?: string; readonly queuedAttachments?: (count: number) => string; readonly filesUnsupported?: string; readonly fileErrorBudget?: string; readonly fileErrorDecode?: string; readonly imagesUnsupported?: string; readonly imageErrorType?: string; readonly imageErrorDecode?: string; readonly imageErrorDimensions?: string; readonly imageErrorBudget?: string; readonly imageErrorCount?: string; readonly draftTooLong?: (currentChars: number, maxChars: number) => string; readonly queueFull?: (maxQueued: number) => string; }} ComposerLabels
 */

/**
 * @typedef {{ readonly hero?: boolean; readonly canSend?: boolean; readonly canSteer?: boolean; readonly activeTurnId?: string | null; readonly workspaceKey?: string; readonly agentId?: string; readonly commands?: readonly SessionCommandDescriptor[]; readonly planEntries?: readonly PlanEntryItem[]; readonly usage?: SessionTokenUsage; readonly contextOccupancy?: SessionContextOccupancy; }} ComposerTelemetryContext
 */

/**
 * @typedef {{ readonly container: HTMLElement; readonly store: ConversationStore; readonly getSessionKey: () => SessionKey | null; readonly onSend: (sessionKey: SessionKey) => void; readonly onSteer?: (sessionKey: SessionKey, expectedTurnId?: string) => void; readonly onInterrupt?: ( sessionKey: SessionKey, expectedTurnId?: string, ) => void; readonly actions?: readonly ComposerActionDescriptor[]; readonly slashCommands?: ( query: string, meta: ComposerPopupTriggerMeta, ) => readonly ComposerPopupItem[] | Promise<readonly ComposerPopupItem[]>; readonly references?: ( query: string, meta: ComposerPopupTriggerMeta, ) => readonly ComposerPopupItem[] | Promise<readonly ComposerPopupItem[]>; readonly slots?: ComposerSlots; readonly variant?: "hero" | "composer"; readonly heightVarTarget?: HTMLElement; readonly enablePromptQueue?: boolean; readonly allowImages?: boolean; readonly allowFiles?: boolean; readonly labels?: ComposerLabels; }} MountComposerOptions
 */

/**
 * @typedef {Destroyable & { readonly textarea: HTMLTextAreaElement; readonly actionsHost: HTMLElement; sync( draft: ComposerDraftSnapshot | null, phase: SessionPhase | null, context?: ComposerTelemetryContext, ): void; }} MountedComposer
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
 * @param {number} count
 * @returns {string}
 */
function formatCompactTokens(count) {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

/**
 * @param {number} bytes
 * @returns {string}
 */
function formatCompactBytes(bytes) {
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1_024) return `${Math.max(1, Math.round(bytes / 1_024))} KB`;
  return `${bytes} B`;
}

let popupSequence = 0;

/**
 * @param {MountComposerOptions} options
 * @returns {MountedComposer}
 */
export function mountComposer(options) {
  const { container, store } = options;
  const doc = getOwnerDocument(container);
  const win = getOwnerWindow(container);
  const bag = new DisposeBag();
  const labels = options.labels;

  /**
   * @param {string} className
   * @param {string} text
   * @param {boolean} [hidden]
   */
  const createButton = (className, text, hidden = false) => {
    const button = createElement(doc, "button", className, text);
    button.type = "button";
    button.hidden = hidden;
    return button;
  };

  container.classList.add("aui-composer");
  /** @type {"hero" | "composer"} */
  let currentVariant = options.variant ?? "composer";
  container.dataset["variant"] = currentVariant;
  const column = createElement(doc, "div", "aui-composer__column");

  const recoveryBanner = createElement(doc, "div", "aui-banner");
  recoveryBanner.dataset["tone"] = "warn";
  recoveryBanner.hidden = true;
  const recoveryText = createElement(doc, "span");
  const restoreBtn = createButton(
    "aui-btn",
    labels?.restoreDraft ?? "Restore draft",
  );
  recoveryBanner.append(recoveryText, restoreBtn);

  const errorBanner = createElement(doc, "div", "aui-banner");
  errorBanner.dataset["tone"] = "error";
  errorBanner.setAttribute("role", "alert");
  errorBanner.hidden = true;

  const todoDock = createElement(doc, "div", "aui-composer__dock");
  todoDock.hidden = true;

  const queueDock = createElement(doc, "div", "aui-composer__dock");
  queueDock.hidden = true;

  const shell = createElement(doc, "div", "aui-composer__shell");
  const popup = createElement(doc, "div", "aui-composer__popup");
  popup.id = `aui-composer-options-${++popupSequence}`;
  popup.setAttribute("role", "listbox");
  popup.hidden = true;

  const attachmentStrip = createElement(
    doc,
    "div",
    "aui-composer__attachments",
  );
  attachmentStrip.hidden = true;

  const textarea = createElement(doc, "textarea", "aui-composer__textarea");
  textarea.placeholder = labels?.placeholder ?? "Ask a follow-up…";
  textarea.setAttribute("aria-label", labels?.placeholder ?? "Prompt");
  textarea.setAttribute("aria-autocomplete", "list");
  textarea.setAttribute("aria-controls", popup.id);
  textarea.setAttribute("aria-expanded", "false");
  textarea.rows = 1;

  const footer = createElement(doc, "div", "aui-composer__footer");
  const leftTools = createElement(doc, "div", "aui-composer__tools");
  const canAttachImages = options.allowImages !== false;
  const canAttachFiles = options.allowFiles === true;
  const hasCustomActions = Boolean(options.actions && options.actions.length);

  /**
   * @param {"image" | "file"} kind
   */
  const attachmentInput = (kind) => {
    const input = createElement(doc, "input");
    input.type = "file";
    input.multiple = true;
    input.hidden = true;
    if (kind === "image")
      input.accept = "image/png,image/jpeg,image/webp,image/gif";
    bag.listen(input, "change", () => {
      const files = Array.from(input.files ?? []);
      input.value = "";
      ingestAttachmentBatch(files, kind);
    });
    return input;
  };
  const imageInput = canAttachImages ? attachmentInput("image") : undefined;
  const genericFileInput = canAttachFiles ? attachmentInput("file") : undefined;

  const addBtn = createButton(
    "aui-btn aui-btn--ghost aui-btn--icon aui-btn--pill aui-composer__add",
    "",
  );
  addBtn.disabled = !canAttachImages && !canAttachFiles;
  addBtn.hidden = !canAttachImages && !canAttachFiles && !hasCustomActions;
  setButtonIcon(addBtn, "plus", labels?.add ?? "Add");
  const addMenu = createElement(doc, "div", "aui-root aui-menu");
  addMenu.hidden = true;
  if (canAttachFiles) {
    const attachFileBtn = createButton(
      "aui-menu__item",
      labels?.attachFile ?? "Attach file",
    );
    attachFileBtn.dataset["attachMode"] = "file";
    attachFileBtn.setAttribute("role", "menuitem");
    attachFileBtn.prepend(createIcon({ name: "file", doc }));
    addMenu.append(attachFileBtn);
  }
  if (canAttachImages) {
    const attachImageBtn = createButton(
      "aui-menu__item",
      labels?.attachImage ?? "Attach image",
    );
    attachImageBtn.dataset["attachMode"] = "image";
    attachImageBtn.setAttribute("role", "menuitem");
    attachImageBtn.prepend(createIcon({ name: "image", doc }));
    addMenu.append(attachImageBtn);
  }
  leftTools.append(addBtn);
  if (imageInput) leftTools.append(imageInput);
  if (genericFileInput) leftTools.append(genericFileInput);
  leftTools.append(addMenu);
  if (options.slots?.leading) leftTools.append(options.slots.leading);
  bag.add(
    bindMenuBehavior({
      trigger: addBtn,
      menu: addMenu,
      side: "top",
      sheetOnCoarsePointer: false,
      onSelect: (selectedEl) => {
        if (selectedEl.dataset["attachMode"] === "file") {
          genericFileInput?.click();
        } else {
          imageInput?.click();
        }
      },
    }),
  );

  for (const act of options.actions ?? []) {
    const actBtn = createButton("aui-btn aui-btn--ghost", act.label);
    actBtn.dataset["composerAction"] = act.id;
    bag.listen(actBtn, "click", () => {
      const sk = options.getSessionKey();
      if (sk) void store.runComposerAction(sk, act.run);
    });
    leftTools.appendChild(actBtn);
  }

  const rightTools = createElement(doc, "div", "aui-composer__tools");
  if (options.slots?.trailing) {
    rightTools.appendChild(options.slots.trailing);
  }
  const sendBtn = createButton(
    "aui-btn aui-btn--primary aui-btn--pill aui-composer__send",
    labels?.send ?? "Send",
  );
  setButtonIcon(sendBtn, "arrow-up", labels?.send ?? "Send");
  rightTools.append(sendBtn);
  footer.append(leftTools, rightTools);

  if (options.slots?.accessory) {
    options.slots.accessory.classList.add("aui-composer__accessory");
    shell.append(options.slots.accessory, attachmentStrip, textarea, footer);
  } else {
    shell.append(attachmentStrip, textarea, footer);
  }

  const telemetryBar = createElement(doc, "div", "aui-telemetry-bar");
  telemetryBar.hidden = true;
  const statsSpan = createElement(doc, "span");
  const meterWrap = createElement(doc, "span", "aui-context-meter");
  const meterTrack = createElement(doc, "span", "aui-context-meter__track");
  const segSys = createElement(doc, "span", "aui-context-meter__seg--system");
  const segTools = createElement(doc, "span", "aui-context-meter__seg--tools");
  const segMsgs = createElement(
    doc,
    "span",
    "aui-context-meter__seg--messages",
  );
  meterTrack.append(segSys, segTools, segMsgs);
  const meterLabel = createElement(doc, "span");
  meterWrap.append(meterTrack, meterLabel);
  telemetryBar.append(statsSpan, meterWrap);

  column.append(
    popup,
    recoveryBanner,
    errorBanner,
    todoDock,
    queueDock,
    shell,
    telemetryBar,
  );
  if (options.slots?.header) {
    options.slots.header.classList.add("aui-composer__header-actions");
    shell.before(options.slots.header);
  }
  container.replaceChildren(column);

  // Sync `--aui-composer-height` on host target via CSSOM
  // Auto-grow draft box (36px docked floor / 52px hero floor -> 14-line 336px cap) & sync `--aui-composer-height`
  let lastAppliedTextHeightPx = -1;
  /** @type {string | null} */
  let lastMeasuredText = null;
  let cachedMaxTextHeightPx = -1;
  /**
   * @returns {number}
   */
  const resolveMaxTextHeightPx = () => {
    if (cachedMaxTextHeightPx > 0) return cachedMaxTextHeightPx;
    const style = win.getComputedStyle(textarea);
    const raw =
      style.getPropertyValue("max-block-size").trim() ||
      style.getPropertyValue("max-height").trim();
    if (raw.endsWith("px")) {
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        cachedMaxTextHeightPx = parsed;
        return parsed;
      }
    }
    cachedMaxTextHeightPx = 336;
    return 336;
  };
  /**
   * @returns {void}
   */
  const syncTextareaHeight = () => {
    const prevScrollTop = textarea.scrollTop;
    setInlineStyle(textarea, "block-size", "0px");
    const rawScrollHeight = textarea.scrollHeight;
    lastMeasuredText = textarea.value;
    if (rawScrollHeight <= 0) {
      lastAppliedTextHeightPx = -1;
      setInlineStyle(textarea, "block-size", null);
      setInlineStyle(textarea, "overflow-y", null);
      return;
    }
    const maxPx = resolveMaxTextHeightPx();
    const clampedPx = Math.ceil(Math.min(rawScrollHeight, maxPx));
    const capped = rawScrollHeight > maxPx + 0.5;
    setInlineStyle(textarea, "block-size", `${clampedPx}px`);
    setInlineStyle(textarea, "overflow-y", capped ? "auto" : "hidden");
    lastAppliedTextHeightPx = clampedPx;
    if (capped) {
      const caretAtEnd =
        (textarea.selectionStart ?? 0) >= textarea.value.length;
      textarea.scrollTop = caretAtEnd ? textarea.scrollHeight : prevScrollTop;
    }
  };

  const heightTarget = options.heightVarTarget ?? container;
  let lastHeightPx = -1;
  let lastContainerWidthPx = -1;
  const syncHeightVar = () => {
    const h = column.offsetHeight || container.offsetHeight;
    if (h > 0 && h !== lastHeightPx) {
      lastHeightPx = h;
      setCssVar(heightTarget, "--aui-composer-height", `${h}px`);
    }
  };
  const hasResizeObserver = typeof win.ResizeObserver === "function";
  syncTextareaHeight();
  if (hasResizeObserver) {
    lastContainerWidthPx = container.clientWidth;
    const ro = new win.ResizeObserver(() => {
      cachedMaxTextHeightPx = -1;
      const nextWidth = container.clientWidth;
      if (nextWidth > 0 && nextWidth !== lastContainerWidthPx) {
        lastContainerWidthPx = nextWidth;
        syncTextareaHeight();
      }
      syncHeightVar();
    });
    ro.observe(container);
    bag.add(() => ro.disconnect());
    syncHeightVar();
  }

  /**
 * @typedef {"send" | "sending" | "steer" | "queue" | "stop"} PrimaryActionMode
 */
  /** @type {PrimaryActionMode} */
  let primaryMode = "send";
  let hasDraftSession = false;
  let canSend = true;
  let currentCanSteer = false;
  /** @type {string | undefined} */
  let currentActiveTurnId;
  let currentDraftLocked = false;
  let currentQueuedCount = 0;
  let currentMaxDraftChars = store.composer.maxDraftChars;
  let showingDraftLimitError = false;
  /** @type {SessionPhase | null} */
  let currentPhase = null;

  /**
   * @returns {boolean}
   */
  const syncDraftLimitFeedback = () => {
    const len = textarea.value.length;
    const overLimit = hasDraftSession && len > currentMaxDraftChars;
    if (overLimit) {
      showingDraftLimitError = true;
      errorBanner.hidden = false;
      errorBanner.textContent = labels?.draftTooLong
        ? labels.draftTooLong(len, currentMaxDraftChars)
        : `Draft exceeds the ${currentMaxDraftChars.toLocaleString()}-character limit (${len.toLocaleString()} / ${currentMaxDraftChars.toLocaleString()}). Shorten it before sending.`;
    } else if (showingDraftLimitError) {
      showingDraftLimitError = false;
      errorBanner.hidden = true;
      errorBanner.textContent = "";
    }
    return overLimit;
  };

  const clearSendingIndicator = () => {
    delete sendBtn.dataset["sending"];
    sendBtn.removeAttribute("aria-busy");
  };

  const syncPrimaryButton = () => {
    if (!hasDraftSession) {
      clearSendingIndicator();
      primaryMode = "send";
      delete sendBtn.dataset["mode"];
      setButtonIcon(sendBtn, "arrow-up", labels?.send ?? "Send");
      sendBtn.disabled = true;
      return;
    }

    const phase = currentPhase;
    const isInterruptPhase = phase === "running" || phase === "requires_action";
    const isCancelling = phase === "cancelling";
    const busy = isInterruptPhase || isCancelling;

    const isOverDraftLimit = textarea.value.length > currentMaxDraftChars;
    const hasTrimmedText = textarea.value.trim().length > 0;
    const hasPayload = hasTrimmedText || previousAttachments.length > 0;

    const canSteerCapable =
      canSend &&
      !currentDraftLocked &&
      phase === "running" &&
      currentCanSteer &&
      options.onSteer !== undefined;
    const canQueueCapable =
      canSend &&
      !currentDraftLocked &&
      !canSteerCapable &&
      isInterruptPhase &&
      options.enablePromptQueue !== false;

    const canDispatchSteer =
      canSteerCapable && hasTrimmedText && !isOverDraftLimit;
    const canDispatchQueue =
      canQueueCapable &&
      hasPayload &&
      !isOverDraftLimit &&
      currentQueuedCount < MAX_QUEUED_PROMPTS;

    if (isCancelling) {
      clearSendingIndicator();
      primaryMode = "stop";
      sendBtn.dataset["mode"] = "stop";
      setButtonIcon(sendBtn, "stop", labels?.stop ?? "Stop");
      sendBtn.disabled = true;
      return;
    }

    if (currentDraftLocked) {
      primaryMode = "sending";
      sendBtn.dataset["mode"] = "sending";
      sendBtn.dataset["sending"] = "true";
      sendBtn.setAttribute("aria-busy", "true");
      setButtonIcon(
        sendBtn,
        "spinner",
        labels?.sending ?? labels?.send ?? "Sending",
      );
      sendBtn.disabled = true;
      return;
    }

    clearSendingIndicator();

    const shouldShowStop =
      isInterruptPhase &&
      options.onInterrupt !== undefined &&
      !canDispatchSteer &&
      !canDispatchQueue;

    if (shouldShowStop) {
      primaryMode = "stop";
      sendBtn.dataset["mode"] = "stop";
      setButtonIcon(sendBtn, "stop", labels?.stop ?? "Stop");
      sendBtn.disabled = false;
      return;
    }

    if (canSteerCapable) {
      primaryMode = "steer";
      sendBtn.dataset["mode"] = "steer";
      setButtonIcon(sendBtn, "arrow-up", labels?.steer ?? "Steer");
      sendBtn.disabled = !canDispatchSteer;
      return;
    }

    if (canQueueCapable) {
      primaryMode = "queue";
      sendBtn.dataset["mode"] = "queue";
      setButtonIcon(sendBtn, "clock", labels?.queue ?? "Queue");
      sendBtn.disabled = !canDispatchQueue;
      return;
    }

    primaryMode = "send";
    delete sendBtn.dataset["mode"];
    setButtonIcon(sendBtn, "arrow-up", labels?.send ?? "Send");
    sendBtn.disabled =
      busy || !canSend || currentDraftLocked || !hasPayload || isOverDraftLimit;
  };
  /**
 * @typedef {{ readonly reqId: number; readonly sessionKey: SessionKey; readonly draftEpoch: number; readonly textSnapshot: string; readonly replaceStart: number; readonly replaceEnd: number; readonly caretOffset: number; readonly activeTurnId: string | undefined; readonly workspaceKey: string; readonly agentId: string; }} TriggerQueryContext
 */

  /** @type {readonly SessionCommandDescriptor[]} */
  let sessionCommands = [];
  let currentWorkspaceKey = "";
  let currentAgentId = "";
  /** @type {SessionKey | null} */
  let lastSyncedSessionKey = null;
  let lastSyncedDraftEpoch = -1;
  let imeComposing = false;
  /** @type {readonly ComposerPopupItem[]} */
  let popupItems = [];
  let activePopupIdx = 0;
  /** @type {TriggerQueryContext | null} */
  let activeQueryContext = null;
  let popupReqSeq = 0;

  /**
   * @param {string} raw
   * @returns {string}
   */
  const extractSlashTokenName = (raw) =>
    raw.replace(/^\/+/, "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";

  /**
   * @param {TriggerQueryContext | null} ctx
   * @returns {boolean}
   */
  const isQueryContextLive = (ctx) => {
    if (!ctx || bag.isDestroyed) return false;
    const sk = options.getSessionKey();
    if (!sk || sk !== ctx.sessionKey) return false;
    /** @type {ComposerDraftSnapshot} */
    let snap;
    try {
      snap = store.composer.getSnapshot(sk);
    } catch {
      return false;
    }
    if (snap.locked || snap.draftEpoch !== ctx.draftEpoch) return false;
    if (
      currentWorkspaceKey !== ctx.workspaceKey ||
      currentAgentId !== ctx.agentId
    ) {
      return false;
    }
    const caret = textarea.selectionStart ?? textarea.value.length;
    return textarea.value === ctx.textSnapshot && caret === ctx.caretOffset;
  };

  const closePopup = () => {
    popupReqSeq += 1;
    popupItems = [];
    activePopupIdx = 0;
    activeQueryContext = null;
    popup.hidden = true;
    textarea.setAttribute("aria-expanded", "false");
    textarea.removeAttribute("aria-activedescendant");
    popup.replaceChildren();
  };

  /**
   * @param {ComposerPopupItemIcon | undefined} icon
   * @returns {"terminal" | "prompt" | "folder" | "file" | null}
   */
  const popupIconName = (
    icon,
  ) => {
    if (icon === "command") return "terminal";
    if (icon === "skill") return "prompt";
    if (icon === "folder") return "folder";
    if (icon === "file") return "file";
    return null;
  };

  /**
   * @param {ComposerPopupItem} item
   * @param {"enter" | "tab" | "pointer"} gesture
   */
  const applyPopupSelection = (
    item,
    gesture,
  ) => {
    const ctx = activeQueryContext;
    if (!ctx || !isQueryContextLive(ctx)) {
      closePopup();
      return;
    }
    const sk = ctx.sessionKey;
    const itemKind = item.kind ?? "insert";

    if (itemKind === "action") {
      if (gesture === "tab") {
        const completed = applyComposerTriggerReplacement(
          textarea.value,
          ctx,
          item.insertText,
          { appendSpace: true },
        );
        textarea.value = completed.text;
        textarea.setSelectionRange(
          completed.caretOffset,
          completed.caretOffset,
        );
        closePopup();
        store.composer.setText(sk, completed.text);
        syncTextareaHeight();
        syncPrimaryButton();
        textarea.focus();
        return;
      }
      const before = textarea.value.slice(0, ctx.replaceStart);
      const after = textarea.value.slice(ctx.replaceEnd);
      const stripped =
        before.endsWith(" ") && after.startsWith(" ")
          ? `${before}${after.slice(1)}`
          : `${before}${after}`;
      const nextCaret = before.length;
      const originalText = textarea.value;
      textarea.value = stripped;
      textarea.setSelectionRange(nextCaret, nextCaret);
      closePopup();
      store.composer.setText(sk, stripped);
      syncTextareaHeight();
      syncPrimaryButton();
      try {
        item.onSelect?.();
      } catch (err) {
        textarea.value = originalText;
        textarea.setSelectionRange(ctx.caretOffset, ctx.caretOffset);
        store.composer.setText(sk, originalText);
        syncTextareaHeight();
        syncPrimaryButton();
        errorBanner.hidden = false;
        errorBanner.textContent =
          err instanceof Error ? err.message : String(err);
      }
      if (!bag.isDestroyed && options.getSessionKey() === sk) {
        textarea.focus();
      }
      return;
    }

    const isDrilldown = itemKind === "drilldown";
    const replaced = applyComposerTriggerReplacement(
      textarea.value,
      ctx,
      item.insertText,
      { appendSpace: !isDrilldown },
    );
    textarea.value = replaced.text;
    textarea.setSelectionRange(replaced.caretOffset, replaced.caretOffset);
    closePopup();
    store.composer.setText(sk, replaced.text);
    syncTextareaHeight();
    syncPrimaryButton();
    textarea.focus();
    if (isDrilldown) {
      updateTriggerPopup();
    }
  };

  /**
   * @param {readonly SessionCommandDescriptor[]} builtInCmds
   * @param {readonly ComposerPopupItem[]} hostItems
   * @param {string} qLower
   * @returns {readonly ComposerPopupItem[]}
   */
  const mergeSlashPopupItems = (
    builtInCmds,
    hostItems,
    qLower,
  ) => {
    /** @type {ComposerPopupItem[]} */
    const actions = [];
    /** @type {ComposerPopupItem[]} */
    const nonActions = [];
    /** @type {Set<string>} */
    const reservedActionNames = new Set();
    for (const h of hostItems) {
      if (h.kind === "action") {
        const name = extractSlashTokenName(h.label || h.insertText);
        if (name && !reservedActionNames.has(name)) {
          reservedActionNames.add(name);
          actions.push(h);
        }
      } else {
        nonActions.push(h);
      }
    }

    /** @type {Set<string>} */
    const seenCmdNames = new Set(reservedActionNames);
    /** @type {ComposerPopupItem[]} */
    const sessionMatches = [];
    for (const c of builtInCmds) {
      const lower = c.name.toLowerCase();
      if (!lower || seenCmdNames.has(lower)) continue;
      if (
        qLower &&
        !lower.includes(qLower) &&
        !(c.description?.toLowerCase().includes(qLower) ?? false)
      ) {
        continue;
      }
      seenCmdNames.add(lower);
      sessionMatches.push({
        id: `cmd:${c.name}`,
        label: `/${c.name}`,
        insertText: `/${c.name}`,
        kind: "insert",
        icon: "command",
        ...(c.description !== undefined ? { description: c.description } : {}),
      });
    }

    /** @type {Set<string>} */
    const seenSkillNames = new Set();
    /** @type {ComposerPopupItem[]} */
    const mergedTail = [];
    for (const item of nonActions) {
      /** @type {ComposerPopupItem} */
      const safeItem =
        item.kind === "action" ? { ...item, kind: "insert" } : item;
      const name = extractSlashTokenName(safeItem.label || safeItem.insertText);
      const isSkill =
        safeItem.icon === "skill" || safeItem.id.startsWith("skill:");
      if (isSkill) {
        if (!name || seenSkillNames.has(name)) continue;
        seenSkillNames.add(name);
        mergedTail.push(safeItem);
      } else {
        if (!name || seenCmdNames.has(name)) continue;
        seenCmdNames.add(name);
        mergedTail.push(safeItem);
      }
    }

    return [...actions, ...sessionMatches, ...mergedTail].slice(0, 24);
  };

  /**
   * @param {readonly ComposerPopupItem[]} items
   */
  const renderPopupItems = (items) => {
    popupItems = items;
    if (items.length === 0) {
      closePopup();
      return;
    }
    activePopupIdx = Math.min(activePopupIdx, items.length - 1);
    popup.hidden = false;
    textarea.setAttribute("aria-expanded", "true");
    textarea.setAttribute(
      "aria-activedescendant",
      `${popup.id}-${activePopupIdx}`,
    );
    popup.replaceChildren();
    /** @type {string | undefined} */
    let lastSection;
    /** @type {string | undefined} */
    let truncatedNotice;
    /** @type {HTMLButtonElement | null} */
    let activeBtn = null;
    for (let idx = 0; idx < items.length; idx += 1) {
      const item = /** @type {ComposerPopupItem} */ (items[idx]);
      if (item.truncatedHint && !truncatedNotice) {
        truncatedNotice = item.truncatedHint;
      }
      if (item.section && item.section !== lastSection) {
        lastSection = item.section;
        const secEl = createElement(
          doc,
          "div",
          "aui-composer__popup-section",
          item.section,
        );
        secEl.setAttribute("aria-hidden", "true");
        popup.appendChild(secEl);
      }
      const btn = createElement(doc, "button", "aui-composer__popup-item");
      btn.type = "button";
      btn.id = `${popup.id}-${idx}`;
      btn.tabIndex = -1;
      btn.setAttribute("role", "option");
      const isActive = idx === activePopupIdx;
      btn.dataset["active"] = String(isActive);
      btn.setAttribute("aria-selected", String(isActive));
      if (isActive) activeBtn = btn;

      const mainWrap = createElement(doc, "span", "aui-composer__popup-main");
      const icName = popupIconName(item.icon);
      if (icName) {
        mainWrap.appendChild(
          createIcon({
            doc,
            name: icName,
            size: 14,
            className: "aui-composer__popup-icon",
          }),
        );
      }
      mainWrap.appendChild(
        createElement(doc, "span", "aui-composer__popup-label", item.label),
      );
      btn.appendChild(mainWrap);
      if (item.description) {
        btn.appendChild(
          createElement(
            doc,
            "span",
            "aui-composer__popup-desc",
            item.description,
          ),
        );
      }
      btn.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        applyPopupSelection(item, "pointer");
      });
      popup.appendChild(btn);
    }
    if (truncatedNotice) {
      const hintEl = createElement(
        doc,
        "div",
        "aui-composer__popup-hint",
        truncatedNotice,
      );
      popup.appendChild(hintEl);
    }
    activeBtn?.scrollIntoView?.({ block: "nearest" });
  };

  const updateTriggerPopup = () => {
    if (imeComposing || currentDraftLocked || textarea.disabled) {
      closePopup();
      return;
    }
    const sk = options.getSessionKey();
    if (!sk) {
      closePopup();
      return;
    }
    /** @type {ComposerDraftSnapshot} */
    let snap;
    try {
      snap = store.composer.getSnapshot(sk);
    } catch {
      closePopup();
      return;
    }
    if (snap.locked) {
      closePopup();
      return;
    }
    const caret = textarea.selectionStart ?? textarea.value.length;
    if (textarea.selectionEnd !== null && textarea.selectionEnd !== caret) {
      closePopup();
      return;
    }
    const match = scanComposerTrigger(textarea.value, caret);
    closePopup();
    if (!match) return;

    const reqId = ++popupReqSeq;
    /** @type {TriggerQueryContext} */
    const ctx = {
      reqId,
      sessionKey: sk,
      draftEpoch: snap.draftEpoch,
      textSnapshot: textarea.value,
      replaceStart: match.replaceStart,
      replaceEnd: match.replaceEnd,
      caretOffset: caret,
      activeTurnId: currentActiveTurnId,
      workspaceKey: currentWorkspaceKey,
      agentId: currentAgentId,
    };
    activeQueryContext = ctx;
    const qLower = match.query.toLowerCase();
    /** @type {ComposerPopupTriggerMeta} */
    const meta = {
      sessionKey: sk,
      ...(currentActiveTurnId !== undefined
        ? { activeTurnId: currentActiveTurnId }
        : {}),
      workspaceKey: currentWorkspaceKey,
      agentId: currentAgentId,
    };

    if (match.kind === "slash") {
      const currentCmds = sessionCommands;
      if (!options.slashCommands) {
        renderPopupItems(mergeSlashPopupItems(currentCmds, [], qLower));
        return;
      }
      void Promise.resolve(options.slashCommands(match.query, meta))
        .then((extra) => {
          if (reqId !== popupReqSeq || !isQueryContextLive(ctx)) return;
          renderPopupItems(mergeSlashPopupItems(currentCmds, extra, qLower));
        })
        .catch(() => {
          if (reqId === popupReqSeq) closePopup();
        });
      return;
    }

    if (match.kind === "reference" && options.references) {
      void Promise.resolve(options.references(match.query, meta))
        .then((refs) => {
          if (reqId !== popupReqSeq || !isQueryContextLive(ctx)) return;
          /** @type {ComposerPopupItem[]} */
          const safeRefs = [];
          for (const r of refs) {
            if (safeRefs.length >= 24) break;
            safeRefs.push(r.kind === "action" ? { ...r, kind: "insert" } : r);
          }
          renderPopupItems(safeRefs);
        })
        .catch(() => {
          if (reqId === popupReqSeq) closePopup();
        });
      return;
    }

    closePopup();
  };

  /** @type {SessionKey | null} */
  let errorSession = null;
  /** @type {number | null} */
  let errorEpoch = null;
  /** @type {Map<string, { row: HTMLElement; recall: HTMLButtonElement; }>} */
  const queuedRows = new Map();
  /** @type {readonly PlanEntryItem[] | undefined} */
  let lastPlan;
  /** @type {SessionKey | null} */
  let queueSession = null;
  /** @type {HTMLElement | null} */
  let queueFullRow = null;
  /** @type {ComposerDraftSnapshot["attachments"]} */
  let previousAttachments = [];

  /**
   * @param {string} code
   * @param {string} defaultMessage
   * @param {ComposerAttachmentKind} [kind]
   * @returns {string}
   */
  const localizeAdmissionError = (
    code,
    defaultMessage,
    kind = "image",
  ) => {
    const lower = defaultMessage.toLowerCase();
    if (lower.includes("count limit")) {
      return (
        labels?.imageErrorCount ??
        `A message allows at most ${store.composer.maxAttachmentsPerDraft} attachments.`
      );
    }
    if (lower.includes("dimensions")) {
      return labels?.imageErrorDimensions ?? defaultMessage;
    }
    if (code === "IMAGE_BUDGET_EXCEEDED") {
      return kind === "file"
        ? (labels?.fileErrorBudget ?? defaultMessage)
        : (labels?.imageErrorBudget ?? defaultMessage);
    }
    if (
      lower.includes("empty") ||
      lower.includes("corrupt") ||
      lower.includes("malformed")
    ) {
      return kind === "file"
        ? (labels?.fileErrorDecode ?? defaultMessage)
        : (labels?.imageErrorDecode ?? defaultMessage);
    }
    if (code === "INVALID_ATTACHMENT") {
      return labels?.imageErrorType ?? defaultMessage;
    }
    return defaultMessage;
  };

  /**
   * @param {readonly File[]} files
   * @param {"auto" | "image" | "file"} [sourceMode]
   */
  const ingestAttachmentBatch = (
    files,
    sourceMode = "auto",
  ) => {
    const sk = options.getSessionKey();
    if (!sk || files.length === 0) return;
    const startEpoch = store.composer.getSnapshot(sk).draftEpoch;
    /**
     * @returns {boolean}
     */
    const isStillCurrent = () => {
      if (bag.isDestroyed || options.getSessionKey() !== sk) return false;
      const curSnap = store.composer.getSnapshot(sk);
      return curSnap.draftEpoch === startEpoch && !curSnap.locked;
    };

    /** @type {string[]} */
    const failures = [];
    const publishErrors = () => {
      if (!isStillCurrent()) return;
      errorSession = sk;
      errorEpoch = startEpoch;
      errorBanner.textContent = failures.join("\n");
      errorBanner.hidden = failures.length === 0;
    };

    if (sourceMode === "image" && !canAttachImages) {
      failures.push(
        labels?.imagesUnsupported ??
          "This Agent does not accept images. Your draft is unchanged.",
      );
      publishErrors();
      return;
    }
    if (!canAttachImages && !canAttachFiles) {
      failures.push(
        labels?.imagesUnsupported ??
          "This Agent does not accept images. Your draft is unchanged.",
      );
      publishErrors();
      return;
    }

    // Synchronous preflight on each file so oversized/unsupported files and aggregate frame-budget overflows fail immediately without invoking FileReader
    /** @type {Array<{ readonly file: File; readonly kind: ComposerAttachmentKind; readonly effectiveMime: string; }>} */
    const admitted = [];
    const initialSnap = store.composer.getSnapshot(sk);
    const maxFrameChars = store.composer.maxTransportFrameChars;
    let projectedCount = initialSnap.attachments.length;
    let projectedFrameChars = initialSnap.text.length;
    for (const existingAtt of initialSnap.attachments) {
      projectedFrameChars += existingAtt.dataBase64
        ? existingAtt.dataBase64.length
        : Math.ceil(existingAtt.byteLength / 3) * 4;
    }
    for (const file of files) {
      const rawMime = file.type.trim().toLowerCase();
      const inferredImgMime =
        !rawMime || rawMime === "application/octet-stream"
          ? inferImageMimeFromFilename(file.name)
          : null;
      const effectiveMime = inferredImgMime ?? rawMime;
      const isRasterImage = isAllowedImageMimeType(effectiveMime);
      /** @type {ComposerAttachmentKind} */
      const kind =
        sourceMode === "image"
          ? "image"
          : isRasterImage && canAttachImages
            ? "image"
            : canAttachFiles
              ? "file"
              : "image";
      const preflight = store.composer.canAcceptAttachment(sk, {
        ...(kind === "file" ? { kind: "file" } : {}),
        mimeType: effectiveMime,
        byteLength: file.size,
      });
      if (preflight.ok === false) {
        failures.push(
          `${file.name}: ${localizeAdmissionError(preflight.code, preflight.message, kind)}`,
        );
        continue;
      }
      if (projectedCount >= store.composer.maxAttachmentsPerDraft) {
        failures.push(
          `${file.name}: ${labels?.imageErrorCount ?? `A message allows at most ${store.composer.maxAttachmentsPerDraft} attachments.`}`,
        );
        continue;
      }
      const estimatedEncodedBytes = Math.ceil(file.size / 3) * 4;
      if (
        maxFrameChars !== undefined &&
        maxFrameChars > 0 &&
        projectedFrameChars + estimatedEncodedBytes > maxFrameChars
      ) {
        failures.push(
          `${file.name}: ${localizeAdmissionError("IMAGE_BUDGET_EXCEEDED", "Attachment exceeds transport frame budget after base64 encoding", kind)}`,
        );
        continue;
      }
      projectedCount += 1;
      projectedFrameChars += estimatedEncodedBytes;
      admitted.push({ file, kind, effectiveMime });
    }
    publishErrors();
    if (admitted.length === 0) return;

    void (async () => {
      for (const { file, kind, effectiveMime } of admitted) {
        if (!isStillCurrent()) return;
        /** @type {Uint8Array | undefined} */
        let headerBytes;
        if (
          kind === "image" &&
          file.size >= 10 &&
          typeof file.slice === "function"
        ) {
          const sliceBlob = file.slice(0, Math.min(file.size, 4096));
          try {
            headerBytes =
              typeof sliceBlob.arrayBuffer === "function"
                ? new Uint8Array(await sliceBlob.arrayBuffer())
                : await /** @type {Promise<Uint8Array<ArrayBufferLike>>} */ (new Promise((res, rej) => {
                    const Reader = win.FileReader ?? FileReader;
                    const r = new Reader();
                    r.onload = () =>
                      res(new Uint8Array(/** @type {ArrayBuffer} */ (r.result)));
                    r.onerror = () => rej(r.error);
                    r.readAsArrayBuffer(sliceBlob);
                  }));
          } catch {
            headerBytes = undefined;
          }
        }
        if (!isStillCurrent()) return;
        const preReadCheck = store.composer.canAcceptAttachment(sk, {
          ...(kind === "file" ? { kind: "file" } : {}),
          mimeType: effectiveMime,
          byteLength: file.size,
          ...(headerBytes ? { headerBytes } : {}),
        });
        if (preReadCheck.ok === false) {
          failures.push(
            `${file.name}: ${localizeAdmissionError(preReadCheck.code, preReadCheck.message, kind)}`,
          );
          publishErrors();
          continue;
        }
        /** @type {ComposerAttachmentInput | undefined} */
        let att;
        try {
          att = await readFileAttachment(
            file,
            kind,
            effectiveMime,
            win,
            headerBytes,
            labels,
          );
          if (!isStillCurrent()) {
            att.revokePreview?.();
            return;
          }
          const postReadCheck = store.composer.canAcceptAttachment(sk, {
            ...(kind === "file" ? { kind: "file" } : {}),
            mimeType: att.mimeType,
            byteLength: att.byteLength,
            ...(att.dataBase64 !== undefined
              ? { base64Length: att.dataBase64.length }
              : {}),
            ...(headerBytes ? { headerBytes } : {}),
          });
          if (postReadCheck.ok === false) {
            att.revokePreview?.();
            failures.push(
              `${file.name}: ${localizeAdmissionError(postReadCheck.code, postReadCheck.message, kind)}`,
            );
            publishErrors();
            continue;
          }
          store.composer.addAttachment(sk, att);
        } catch (err) {
          att?.revokePreview?.();
          const code =
            err && typeof err === "object" && "code" in err
              ? String((/** @type {{ code: unknown }} */ (err)).code)
              : "";
          const rawMsg = err instanceof Error ? err.message : String(err);
          const msg = code
            ? localizeAdmissionError(code, rawMsg, kind)
            : rawMsg;
          failures.push(`${file.name}: ${msg}`);
        }
        publishErrors();
      }
    })();
  };

  bag.listen(textarea, "compositionstart", () => {
    imeComposing = true;
  });

  bag.listen(textarea, "compositionend", () => {
    imeComposing = false;
    updateTriggerPopup();
  });

  bag.listen(textarea, "input", () => {
    const sk = options.getSessionKey();
    if (!sk) return;
    const rawValue = textarea.value;
    store.composer.setText(sk, rawValue);
    if (textarea.value !== rawValue) {
      textarea.value = rawValue;
    }
    syncDraftLimitFeedback();
    syncTextareaHeight();
    if (!imeComposing) {
      updateTriggerPopup();
    }
    syncPrimaryButton();
    if (!hasResizeObserver) syncHeightVar();
  });

  bag.listen(textarea, "click", () => {
    if (imeComposing) return;
    const caret = textarea.selectionStart ?? textarea.value.length;
    if (!activeQueryContext || activeQueryContext.caretOffset !== caret) {
      updateTriggerPopup();
    }
  });

  bag.listen(textarea, "keyup", (/** @type {KeyboardEvent} */ ev) => {
    if (imeComposing || isComposingKeyEvent(ev)) return;
    if (
      ev.key === "ArrowLeft" ||
      ev.key === "ArrowRight" ||
      ev.key === "Home" ||
      ev.key === "End"
    ) {
      const caret = textarea.selectionStart ?? textarea.value.length;
      if (!activeQueryContext || activeQueryContext.caretOffset !== caret) {
        updateTriggerPopup();
      }
    }
  });

  bag.listen(textarea, "blur", () => {
    queueMicrotask(() => {
      if (bag.isDestroyed) return;
      if (
        doc.activeElement !== textarea &&
        !popup.contains(doc.activeElement)
      ) {
        closePopup();
      }
    });
  });

  bag.listen(doc, "pointerdown", (/** @type {PointerEvent} */ ev) => {
    if (popup.hidden) return;
    const target = ev.target instanceof Node ? ev.target : null;
    if (!target || (!popup.contains(target) && target !== textarea)) {
      closePopup();
    }
  });

  // Edge wheel chaining: keep native draft scroll while capped & away from edge; forward to conversation stream at edges
  bag.listen(
    textarea,
    "wheel",
    (/** @type {WheelEvent} */ ev) => {
      if (ev.deltaY === 0 || ev.ctrlKey || ev.metaKey) return;
      const streamViewport = /** @type {HTMLElement | null | undefined} */ (container
        .closest(".aui-session")
        ?.querySelector(".aui-stream"));
      if (!streamViewport) return;
      if (textarea.scrollHeight > textarea.clientHeight + 1) {
        const atTop = textarea.scrollTop <= 0;
        const atEnd =
          textarea.scrollTop + textarea.clientHeight >=
          textarea.scrollHeight - 1;
        if ((ev.deltaY < 0 && !atTop) || (ev.deltaY > 0 && !atEnd)) {
          return;
        }
      }
      if (streamViewport.scrollHeight <= streamViewport.clientHeight + 1) {
        return;
      }
      ev.preventDefault();
      streamViewport.scrollTop += ev.deltaY;
    },
    { passive: false },
  );

  // Card background press focuses editor without disturbing active controls or overlays
  bag.listen(shell, "mousedown", (/** @type {MouseEvent} */ ev) => {
    if (textarea.disabled || ev.button !== 0 || ev.defaultPrevented) return;
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target || !shell.contains(target)) return;
    if (
      target === textarea ||
      popup.contains(target) ||
      target.closest(
        'button, a, input, select, textarea, [role="button"], [role="menuitem"], [role="menuitemradio"], [role="option"], [tabindex]',
      )
    ) {
      return;
    }
    ev.preventDefault();
    if (doc.activeElement !== textarea) {
      textarea.focus({ preventScroll: true });
    }
  });

  bag.listen(textarea, "keydown", (/** @type {KeyboardEvent} */ ev) => {
    if (isComposingKeyEvent(ev)) return;

    if (ev.key === "Escape" && (!popup.hidden || activeQueryContext !== null)) {
      ev.preventDefault();
      closePopup();
      return;
    }

    if (!popup.hidden && popupItems.length > 0) {
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        activePopupIdx = (activePopupIdx + 1) % popupItems.length;
        renderPopupItems(popupItems);
        return;
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        activePopupIdx =
          (activePopupIdx - 1 + popupItems.length) % popupItems.length;
        renderPopupItems(popupItems);
        return;
      }
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        const chosen = popupItems[activePopupIdx];
        if (chosen) applyPopupSelection(chosen, "enter");
        return;
      }
      if (ev.key === "Tab" && !ev.shiftKey) {
        ev.preventDefault();
        const chosen = popupItems[activePopupIdx];
        if (chosen) applyPopupSelection(chosen, "tab");
        return;
      }
    }

    if (
      !currentDraftLocked &&
      ev.key === "ArrowUp" &&
      !ev.shiftKey &&
      textarea.selectionStart === 0 &&
      textarea.selectionEnd === 0
    ) {
      const sk = options.getSessionKey();
      if (sk) {
        const recalled = store.composer.recallHistory(sk, "previous");
        if (recalled !== null) {
          ev.preventDefault();
          textarea.value = recalled;
          sync(store.composer.getSnapshot(sk), currentPhase);
          return;
        }
      }
    }

    if (
      !currentDraftLocked &&
      ev.key === "ArrowDown" &&
      !ev.shiftKey &&
      textarea.selectionStart === textarea.value.length &&
      textarea.selectionEnd === textarea.value.length
    ) {
      const sk = options.getSessionKey();
      if (sk) {
        const recalled = store.composer.recallHistory(sk, "next");
        if (recalled !== null) {
          ev.preventDefault();
          textarea.value = recalled;
          sync(store.composer.getSnapshot(sk), currentPhase);
          return;
        }
      }
    }

    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      if (primaryMode !== "stop" && !sendBtn.disabled) {
        sendBtn.click();
      }
    }
  });

  bag.listen(container, "paste", (/** @type {ClipboardEvent} */ ev) => {
    if (
      currentDraftLocked ||
      !ev.clipboardData ||
      ev.clipboardData.getData("text/plain") ||
      ev.clipboardData.files.length === 0
    ) {
      return;
    }
    ev.preventDefault();
    ingestAttachmentBatch(Array.from(ev.clipboardData.files), "auto");
  });

  bag.listen(container, "dragover", (/** @type {DragEvent} */ ev) => {
    if (!currentDraftLocked && ev.dataTransfer?.types.includes("Files")) {
      ev.preventDefault();
    }
  });

  bag.listen(container, "drop", (/** @type {DragEvent} */ ev) => {
    if (
      currentDraftLocked ||
      !ev.dataTransfer ||
      ev.dataTransfer.files.length === 0
    )
      return;
    ev.preventDefault();
    ingestAttachmentBatch(Array.from(ev.dataTransfer.files), "auto");
  });

  bag.listen(sendBtn, "mousedown", (/** @type {MouseEvent} */ ev) => {
    if (ev.button === 0 && doc.activeElement === textarea) {
      ev.preventDefault();
    }
  });

  bag.listen(sendBtn, "click", () => {
    const sk = options.getSessionKey();
    if (!sk) return;
    if (primaryMode === "stop") {
      options.onInterrupt?.(sk, currentActiveTurnId);
      return;
    }
    if (syncDraftLimitFeedback()) {
      syncPrimaryButton();
      return;
    }
    /**
     * @param {unknown} err
     */
    const reportDispatchError = (err) => {
      showingDraftLimitError = false;
      errorSession = sk;
      try {
        errorEpoch = store.composer.getSnapshot(sk).draftEpoch;
      } catch {
        errorEpoch = null;
      }
      errorBanner.hidden = false;
      errorBanner.textContent =
        err instanceof Error ? err.message : String(err);
      syncPrimaryButton();
    };
    if (primaryMode === "steer") {
      try {
        options.onSteer?.(sk, currentActiveTurnId);
      } catch (err) {
        reportDispatchError(err);
      }
      return;
    }
    if (primaryMode === "queue") {
      try {
        store.composer.enqueueDraft(sk);
        closePopup();
        sync(store.composer.getSnapshot(sk), currentPhase);
      } catch (err) {
        reportDispatchError(err);
      }
      return;
    }
    try {
      options.onSend(sk);
    } catch (err) {
      reportDispatchError(err);
    }
  });

  bag.listen(restoreBtn, "click", () => {
    const sk = options.getSessionKey();
    if (sk) store.composer.restoreRecoverable(sk);
  });

  /**
   * @param {ComposerDraftSnapshot | null} draft
   * @param {SessionPhase | null} phase
   * @param {ComposerTelemetryContext} [context]
   * @returns {void}
   */
  const sync = (
    draft,
    phase,
    context,
  ) => {
    currentPhase = phase;
    let triggerScopeChanged = false;
    if (context?.canSend !== undefined) canSend = context.canSend;
    if (context?.canSteer !== undefined) currentCanSteer = context.canSteer;
    if (context && "activeTurnId" in context) {
      const nextTurnId = context.activeTurnId ?? undefined;
      if (nextTurnId !== currentActiveTurnId) {
        currentActiveTurnId = nextTurnId;
      }
    }
    if (
      context?.workspaceKey !== undefined &&
      context.workspaceKey !== currentWorkspaceKey
    ) {
      currentWorkspaceKey = context.workspaceKey;
      triggerScopeChanged = true;
    }
    if (context?.agentId !== undefined && context.agentId !== currentAgentId) {
      currentAgentId = context.agentId;
      triggerScopeChanged = true;
    }
    if (
      draft?.sessionKey !== lastSyncedSessionKey ||
      (draft?.draftEpoch ?? -1) !== lastSyncedDraftEpoch
    ) {
      lastSyncedSessionKey = draft?.sessionKey ?? null;
      lastSyncedDraftEpoch = draft?.draftEpoch ?? -1;
      triggerScopeChanged = true;
    }
    if (
      triggerScopeChanged ||
      Boolean(draft?.locked) ||
      (activeQueryContext !== null &&
        draft !== null &&
        draft.text !== activeQueryContext.textSnapshot)
    ) {
      closePopup();
    }
    if (
      draft?.sessionKey !== errorSession ||
      draft?.draftEpoch !== errorEpoch
    ) {
      errorBanner.hidden = true;
    }
    if (context?.commands !== undefined) {
      sessionCommands = context.commands;
    }

    let variantChanged = false;
    if (context?.hero !== undefined) {
      const nextVariant = context.hero ? "hero" : "composer";
      if (nextVariant !== currentVariant) {
        currentVariant = nextVariant;
        container.dataset["variant"] = nextVariant;
        variantChanged = true;
      }
    }

    if (!draft) {
      hasDraftSession = false;
      showingDraftLimitError = false;
      currentDraftLocked = true;
      currentQueuedCount = 0;
      lastPlan = undefined;
      queuedRows.clear();
      queueFullRow?.remove();
      queueFullRow = null;
      queueDock.replaceChildren();
      previousAttachments = [];
      attachmentStrip.replaceChildren();
      textarea.value = "";
      textarea.readOnly = false;
      textarea.removeAttribute("aria-readonly");
      textarea.disabled = true;
      addBtn.disabled = true;
      if (
        textarea.value !== lastMeasuredText ||
        variantChanged ||
        lastAppliedTextHeightPx <= 0
      ) {
        syncTextareaHeight();
      }
      syncPrimaryButton();
      attachmentStrip.hidden = true;
      recoveryBanner.hidden = true;
      errorBanner.hidden = true;
      todoDock.hidden = true;
      queueDock.hidden = true;
      telemetryBar.hidden = true;
      closePopup();
      return;
    }

    hasDraftSession = true;
    currentMaxDraftChars = draft.maxDraftChars;
    currentDraftLocked = draft.locked;
    currentQueuedCount = draft.queuedPrompts.length;
    textarea.disabled = phase === "cancelling";
    textarea.readOnly = draft.locked;
    if (draft.locked) {
      textarea.setAttribute("aria-readonly", "true");
    } else {
      textarea.removeAttribute("aria-readonly");
    }
    addBtn.disabled =
      draft.locked ||
      phase === "cancelling" ||
      (!canAttachImages && !canAttachFiles);
    if (textarea.value !== draft.text) {
      textarea.value = draft.text;
    }
    syncDraftLimitFeedback();
    if (
      textarea.value !== lastMeasuredText ||
      variantChanged ||
      lastAppliedTextHeightPx <= 0
    ) {
      syncTextareaHeight();
    }

    if (draft.recoverableSubmission) {
      recoveryBanner.hidden = false;
      recoveryText.textContent = draft.recoverableSubmission.errorMessage;
    } else {
      recoveryBanner.hidden = true;
    }

    // TodoPanel (Plan entries dock)
    const planEntries = context?.planEntries;
    if (planEntries?.length && planEntries !== lastPlan) {
      lastPlan = planEntries;
      todoDock.hidden = false;
      todoDock.replaceChildren();
      for (const entry of planEntries.slice(0, 6)) {
        const row = createElement(doc, "div", "aui-composer__dock-row");
        let mark = "○";
        if (entry.status === "completed" || entry.status === "done") {
          mark = "✓";
        } else if (entry.status === "in_progress") {
          mark = "●";
        }
        row.appendChild(
          createElement(
            doc,
            "span",
            "aui-composer__dock-text",
            `${mark} ${entry.content}`,
          ),
        );
        todoDock.appendChild(row);
      }
    } else if (planEntries && !planEntries.length && !todoDock.hidden) {
      lastPlan = planEntries;
      todoDock.hidden = true;
      todoDock.replaceChildren();
    }

    // QueueDock (Queued prompts while busy)
    if (queueSession !== draft.sessionKey) {
      queueDock.replaceChildren();
      queuedRows.clear();
      queueFullRow = null;
      queueSession = draft.sessionKey;
    }
    const queuedIds = new Set(draft.queuedPrompts.map((entry) => entry.id));
    for (const [id, { row }] of queuedRows) {
      if (!queuedIds.has(id)) {
        row.remove();
        queuedRows.delete(id);
      }
    }
    queueDock.hidden = draft.queuedPrompts.length === 0;
    const queueKey = draft.sessionKey;
    for (const q of draft.queuedPrompts) {
      const existing = queuedRows.get(q.id);
      const cannotRecall =
        draft.locked || Boolean(draft.text || draft.attachments.length);
      if (existing) {
        existing.recall.disabled = cannotRecall;
        continue;
      }
      const row = createElement(doc, "div", "aui-composer__dock-row");
      row.appendChild(
        createElement(
          doc,
          "span",
          "aui-composer__dock-text",
          q.text ||
            (labels?.queuedAttachments?.(q.attachments.length) ??
              `(${q.attachments.length} attachments)`),
        ),
      );
      const qActions = createElement(doc, "div", "aui-composer__tools");
      const recallBtn = createButton(
        "aui-btn aui-btn--ghost",
        labels?.recallQueued ?? "Edit",
      );
      recallBtn.disabled = cannotRecall;
      recallBtn.addEventListener("click", () => {
        store.composer.restoreQueuedPrompt(queueKey, q.id);
      });
      const delBtn = createButton("aui-btn aui-btn--ghost", "×");
      delBtn.setAttribute(
        "aria-label",
        labels?.removeQueued ?? "Remove queued prompt",
      );
      delBtn.addEventListener("click", () => {
        store.composer.removeQueuedPrompt(queueKey, q.id);
      });
      qActions.append(recallBtn, delBtn);
      row.appendChild(qActions);
      queuedRows.set(q.id, { row, recall: recallBtn });
      if (queueFullRow?.parentElement === queueDock) {
        queueDock.insertBefore(row, queueFullRow);
      } else {
        queueDock.appendChild(row);
      }
    }
    if (draft.queuedPrompts.length >= MAX_QUEUED_PROMPTS) {
      if (!queueFullRow) {
        queueFullRow = createElement(doc, "div", "aui-composer__dock-row");
        queueFullRow.dataset["queueFull"] = "true";
        queueFullRow.appendChild(
          createElement(
            doc,
            "span",
            "aui-composer__dock-text",
            labels?.queueFull
              ? labels.queueFull(MAX_QUEUED_PROMPTS)
              : `Queue full (${MAX_QUEUED_PROMPTS} / ${MAX_QUEUED_PROMPTS})`,
          ),
        );
      }
      if (queueFullRow.parentElement !== queueDock) {
        queueDock.appendChild(queueFullRow);
      }
    } else if (queueFullRow) {
      queueFullRow.remove();
    }

    // Attachments strip (preserve existing <img> preview nodes across typing)
    const attachmentsUnchanged =
      draft.attachments.length === previousAttachments.length &&
      draft.attachments.every(
        (item, idx) =>
          item.id === previousAttachments[idx]?.id &&
          item.name === previousAttachments[idx]?.name &&
          item.byteLength === previousAttachments[idx]?.byteLength &&
          item.previewUrl === previousAttachments[idx]?.previewUrl,
      );
    attachmentStrip.hidden = draft.attachments.length === 0;
    if (!attachmentsUnchanged) {
      previousAttachments = draft.attachments;
      attachmentStrip.replaceChildren();
      for (const att of draft.attachments) {
        const chip = createElement(doc, "div", "aui-composer__attachment-chip");
        chip.dataset["attachmentKind"] = att.kind ?? "image";
        if (att.previewUrl) {
          const img = createElement(doc, "img", "aui-composer__thumb");
          img.src = att.previewUrl;
          img.alt = att.name;
          chip.appendChild(img);
        } else {
          chip.append(
            createIcon({ name: "file", doc, size: 14 }),
            createElement(doc, "span", "aui-composer__file-name", att.name),
            createElement(
              doc,
              "span",
              "aui-composer__file-size",
              formatCompactBytes(att.byteLength),
            ),
          );
        }
        const rmBtn = createButton("aui-btn aui-btn--ghost", "×");
        rmBtn.setAttribute(
          "aria-label",
          `${labels?.removeAttachment ?? "Remove attachment"}: ${att.name}`,
        );
        rmBtn.addEventListener("click", () => {
          store.composer.removeAttachment(draft.sessionKey, att.id);
        });
        chip.appendChild(rmBtn);
        attachmentStrip.appendChild(chip);
      }
    }

    syncPrimaryButton();

    // Telemetry Bar (StatsPills & ContextMeter — hidden when absent, never fake zeros)
    if (
      context &&
      (context.usage !== undefined || context.contextOccupancy !== undefined)
    ) {
      const usage = context.usage;
      const occ = context.contextOccupancy;
      /** @type {string[]} */
      const parts = [];
      if (usage?.inputTokens !== undefined) {
        parts.push(`in ${formatCompactTokens(usage.inputTokens)}`);
      }
      if (usage?.outputTokens !== undefined) {
        parts.push(`out ${formatCompactTokens(usage.outputTokens)}`);
      }
      statsSpan.textContent = parts.join(" · ");
      statsSpan.hidden = parts.length === 0;

      if (occ && occ.contextWindow > 0) {
        meterWrap.hidden = false;
        const pct = Math.min(
          100,
          Math.round((occ.usedTokens / occ.contextWindow) * 100),
        );
        meterLabel.textContent = `${pct}% (${formatCompactTokens(occ.usedTokens)} / ${formatCompactTokens(occ.contextWindow)})`;
        const winTotal = occ.contextWindow;
        if (occ.breakdown) {
          meterWrap.dataset["breakdown"] = "true";
          const sysPct = occ.breakdown.systemTokens
            ? Math.min(100, (occ.breakdown.systemTokens / winTotal) * 100)
            : 0;
          const toolsPct = occ.breakdown.toolsTokens
            ? Math.min(100, (occ.breakdown.toolsTokens / winTotal) * 100)
            : 0;
          const msgPct = occ.breakdown.messagesTokens
            ? Math.min(100, (occ.breakdown.messagesTokens / winTotal) * 100)
            : 0;
          setInlineStyle(segSys, "width", `${sysPct}%`);
          setInlineStyle(segTools, "width", `${toolsPct}%`);
          setInlineStyle(segMsgs, "width", `${msgPct}%`);
        } else {
          meterWrap.dataset["breakdown"] = "false";
          setInlineStyle(segSys, "width", "0%");
          setInlineStyle(segTools, "width", "0%");
          setInlineStyle(segMsgs, "width", `${pct}%`);
        }
      } else {
        meterWrap.hidden = true;
      }
      telemetryBar.hidden = statsSpan.hidden && meterWrap.hidden;
    } else if (context) {
      telemetryBar.hidden = true;
    }

    if (!hasResizeObserver) {
      syncHeightVar();
    }
  };

  return {
    textarea,
    actionsHost: leftTools,
    sync,
    destroy: () => {
      closePopup();
      bag.destroy();
    },
  };
}

/**
 * @param {File} file
 * @param {ComposerAttachmentKind} kind
 * @param {string} effectiveMime
 * @param {Window & typeof globalThis} win
 * @param {Uint8Array} [headerBytes]
 * @param {ComposerLabels} [labels]
 * @returns {Promise<ComposerAttachmentInput>}
 */
async function readFileAttachment(
  file,
  kind,
  effectiveMime,
  win,
  headerBytes,
  labels,
) {
  const ReaderCtor = win.FileReader ?? FileReader;
  const UrlApi = win.URL ?? URL;
  const dataBase64 = await /** @type {Promise<string>} */ (new Promise((resolve, reject) => {
    const reader = new ReaderCtor();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () =>
      reject(
        new Error(
          kind === "file"
            ? (labels?.fileErrorDecode ?? "The file could not be read.")
            : (labels?.imageErrorDecode ??
                "The image could not be read or decoded."),
        ),
      );
    reader.readAsDataURL(file);
  }));
  const previewUrl =
    kind === "image" &&
    typeof UrlApi !== "undefined" &&
    typeof UrlApi.createObjectURL === "function"
      ? UrlApi.createObjectURL(file)
      : undefined;

  return {
    ...(kind === "file" ? { kind: "file" } : {}),
    name: file.name,
    mimeType:
      effectiveMime ||
      (kind === "file" ? "application/octet-stream" : file.type),
    byteLength: file.size,
    dataBase64,
    ...(headerBytes !== undefined ? { headerBytes } : {}),
    ...(previewUrl !== undefined
      ? {
          previewUrl,
          revokePreview: () => UrlApi.revokeObjectURL(previewUrl),
        }
      : {}),
  };
}
