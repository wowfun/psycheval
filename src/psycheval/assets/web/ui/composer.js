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
 * @typedef {{ readonly id: string; readonly label: string; readonly insertText: string; readonly description?: string; }} ComposerPopupItem
 */

/**
 * @typedef {{ readonly header?: HTMLElement | null; readonly accessory?: HTMLElement | null; readonly leading?: HTMLElement | null; readonly trailing?: HTMLElement | null; }} ComposerSlots
 */

/**
 * @typedef {{ readonly placeholder?: string; readonly send?: string; readonly steer?: string; readonly queue?: string; readonly stop?: string; readonly add?: string; readonly attachFile?: string; readonly attachImage?: string; readonly restoreDraft?: string; readonly removeAttachment?: string; readonly recallQueued?: string; readonly removeQueued?: string; readonly planHeading?: string; readonly queuedAttachments?: (count: number) => string; readonly filesUnsupported?: string; readonly fileErrorBudget?: string; readonly fileErrorDecode?: string; readonly imagesUnsupported?: string; readonly imageErrorType?: string; readonly imageErrorDecode?: string; readonly imageErrorDimensions?: string; readonly imageErrorBudget?: string; readonly imageErrorCount?: string; }} ComposerLabels
 */

/**
 * @typedef {{ readonly canSend?: boolean; readonly canSteer?: boolean; readonly activeTurnId?: string | null; readonly commands?: readonly SessionCommandDescriptor[]; readonly planEntries?: readonly PlanEntryItem[]; readonly usage?: SessionTokenUsage; readonly contextOccupancy?: SessionContextOccupancy; }} ComposerTelemetryContext
 */

/**
 * @typedef {{ readonly container: HTMLElement; readonly store: ConversationStore; readonly getSessionKey: () => SessionKey | null; readonly onSend: (sessionKey: SessionKey) => void; readonly onSteer?: (sessionKey: SessionKey, expectedTurnId?: string) => void; readonly onInterrupt?: ( sessionKey: SessionKey, expectedTurnId?: string, ) => void; readonly actions?: readonly ComposerActionDescriptor[]; readonly slashCommands?: ( query: string, ) => readonly ComposerPopupItem[] | Promise<readonly ComposerPopupItem[]>; readonly references?: ( query: string, ) => readonly ComposerPopupItem[] | Promise<readonly ComposerPopupItem[]>; readonly slots?: ComposerSlots; readonly heightVarTarget?: HTMLElement; readonly enablePromptQueue?: boolean; readonly allowImages?: boolean; readonly allowFiles?: boolean; readonly labels?: ComposerLabels; }} MountComposerOptions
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
  textarea.rows = 2;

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
  const stopBtn = createButton(
    "aui-btn aui-btn--danger aui-composer__stop",
    labels?.stop ?? "Stop",
    true,
  );
  const sendBtn = createButton(
    "aui-btn aui-btn--primary aui-btn--pill aui-composer__send",
    labels?.send ?? "Send",
  );
  setButtonIcon(stopBtn, "stop", labels?.stop ?? "Stop");
  setButtonIcon(sendBtn, "arrow-up", labels?.send ?? "Send");
  rightTools.append(stopBtn, sendBtn);
  footer.append(leftTools, rightTools);

  if (options.slots?.accessory) {
    options.slots.accessory.classList.add("aui-composer__accessory");
    shell.append(
      popup,
      options.slots.accessory,
      attachmentStrip,
      textarea,
      footer,
    );
  } else {
    shell.append(popup, attachmentStrip, textarea, footer);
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
  const heightTarget = options.heightVarTarget ?? container;
  let lastHeightPx = -1;
  const syncHeightVar = () => {
    const h = container.offsetHeight;
    if (h > 0 && h !== lastHeightPx) {
      lastHeightPx = h;
      setCssVar(heightTarget, "--aui-composer-height", `${h}px`);
    }
  };
  const hasResizeObserver = typeof win.ResizeObserver === "function";
  if (hasResizeObserver) {
    const ro = new win.ResizeObserver(syncHeightVar);
    ro.observe(container);
    bag.add(() => ro.disconnect());
    syncHeightVar();
  }

  let canSend = true;
  let currentCanSteer = false;
  /** @type {string | undefined} */
  let currentActiveTurnId;
  let acceptsPayload = false;
  const syncSendButton = () => {
    const isSteeringNow =
      currentPhase === "running" &&
      currentCanSteer &&
      options.onSteer !== undefined;
    sendBtn.disabled =
      !acceptsPayload ||
      (isSteeringNow
        ? !textarea.value.trim()
        : !textarea.value.trim() && previousAttachments.length === 0);
  };
  /** @type {SessionPhase | null} */
  let currentPhase = null;
  /** @type {readonly SessionCommandDescriptor[]} */
  let sessionCommands = [];
  /** @type {readonly ComposerPopupItem[]} */
  let popupItems = [];
  let activePopupIdx = 0;
  /** @type {{ replaceStart: number; replaceEnd: number } | null} */
  let activeTriggerSpan =
    null;
  let popupReqSeq = 0;

  const closePopup = () => {
    popupReqSeq += 1;
    popupItems = [];
    activePopupIdx = 0;
    activeTriggerSpan = null;
    popup.hidden = true;
    textarea.setAttribute("aria-expanded", "false");
    textarea.removeAttribute("aria-activedescendant");
    popup.replaceChildren();
  };

  /**
   * @param {ComposerPopupItem} item
   */
  const applyPopupSelection = (item) => {
    const sk = options.getSessionKey();
    if (!sk || !activeTriggerSpan) return;
    const replaced = applyComposerTriggerReplacement(
      textarea.value,
      activeTriggerSpan,
      item.insertText,
    );
    textarea.value = replaced.text;
    textarea.setSelectionRange(replaced.caretOffset, replaced.caretOffset);
    closePopup();
    store.composer.setText(sk, replaced.text);
    sync(store.composer.getSnapshot(sk), currentPhase);
    textarea.focus();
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
    items.forEach((item, idx) => {
      const btn = createElement(doc, "button", "aui-composer__popup-item");
      btn.type = "button";
      btn.id = `${popup.id}-${idx}`;
      btn.tabIndex = -1;
      btn.setAttribute("role", "option");
      btn.dataset["active"] = String(idx === activePopupIdx);
      btn.setAttribute("aria-selected", String(idx === activePopupIdx));
      btn.appendChild(createElement(doc, "span", undefined, item.label));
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
        applyPopupSelection(item);
      });
      popup.appendChild(btn);
    });
  };

  const updateTriggerPopup = () => {
    const caret = textarea.selectionStart ?? textarea.value.length;
    const match = scanComposerTrigger(textarea.value, caret);
    closePopup();
    if (!match) return;
    activeTriggerSpan = {
      replaceStart: match.replaceStart,
      replaceEnd: match.replaceEnd,
    };
    const reqId = ++popupReqSeq;
    const qLower = match.query.toLowerCase();

    if (match.kind === "slash") {
      /** @type {ComposerPopupItem[]} */
      const builtIn = sessionCommands
        .filter((c) => c.name.toLowerCase().includes(qLower))
        .map((c) => ({
          id: `cmd:${c.name}`,
          label: `/${c.name}`,
          insertText: `/${c.name} `,
          ...(c.description !== undefined
            ? { description: c.description }
            : {}),
        }));
      if (!options.slashCommands) {
        renderPopupItems(builtIn.slice(0, 24));
        return;
      }
      void Promise.resolve(options.slashCommands(match.query)).then((extra) => {
        if (bag.isDestroyed || reqId !== popupReqSeq) return;
        const merged = [...builtIn, ...extra].slice(0, 24);
        renderPopupItems(merged);
      });
      return;
    }

    if (match.kind === "reference" && options.references) {
      void Promise.resolve(options.references(match.query)).then((refs) => {
        if (bag.isDestroyed || reqId !== popupReqSeq) return;
        renderPopupItems(refs.slice(0, 24));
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

    // Synchronous preflight on each file so oversized/unsupported files fail immediately without invoking FileReader
    /** @type {Array<{ readonly file: File; readonly kind: ComposerAttachmentKind; readonly effectiveMime: string; }>} */
    const admitted = [];
    let projectedCount = store.composer.getSnapshot(sk).attachments.length;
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
      projectedCount += 1;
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
        if (kind === "image" && headerBytes) {
          const dimCheck = store.composer.canAcceptAttachment(sk, {
            mimeType: effectiveMime,
            byteLength: file.size,
            headerBytes,
          });
          if (dimCheck.ok === false) {
            failures.push(
              `${file.name}: ${localizeAdmissionError(dimCheck.code, dimCheck.message, kind)}`,
            );
            publishErrors();
            continue;
          }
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

  bag.listen(textarea, "input", () => {
    const sk = options.getSessionKey();
    if (!sk) return;
    store.composer.setText(sk, textarea.value);
    updateTriggerPopup();
    syncSendButton();
  });

  bag.listen(textarea, "keydown", (/** @type {KeyboardEvent} */ ev) => {
    if (isComposingKeyEvent(ev)) return;

    if (ev.key === "Escape" && (!popup.hidden || activeTriggerSpan !== null)) {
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
      if (ev.key === "Enter" || ev.key === "Tab") {
        ev.preventDefault();
        const chosen = popupItems[activePopupIdx];
        if (chosen) applyPopupSelection(chosen);
        return;
      }
    }

    if (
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
      if (!sendBtn.disabled) {
        sendBtn.click();
      }
    }
  });

  bag.listen(container, "paste", (/** @type {ClipboardEvent} */ ev) => {
    if (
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
    if (ev.dataTransfer?.types.includes("Files")) {
      ev.preventDefault();
    }
  });

  bag.listen(container, "drop", (/** @type {DragEvent} */ ev) => {
    if (!ev.dataTransfer || ev.dataTransfer.files.length === 0) return;
    ev.preventDefault();
    ingestAttachmentBatch(Array.from(ev.dataTransfer.files), "auto");
  });

  bag.listen(sendBtn, "click", () => {
    const sk = options.getSessionKey();
    if (!sk) return;
    if (
      currentPhase === "running" &&
      currentCanSteer &&
      options.onSteer !== undefined
    ) {
      options.onSteer(sk, currentActiveTurnId);
      return;
    }
    const busy =
      currentPhase === "running" || currentPhase === "requires_action";
    if (busy && options.enablePromptQueue !== false) {
      try {
        store.composer.enqueueDraft(sk);
        closePopup();
        sync(store.composer.getSnapshot(sk), currentPhase);
      } catch (err) {
        errorBanner.hidden = false;
        errorBanner.textContent =
          err instanceof Error ? err.message : String(err);
      }
      return;
    }
    options.onSend(sk);
  });

  bag.listen(stopBtn, "click", () => {
    const sk = options.getSessionKey();
    if (sk) options.onInterrupt?.(sk, currentActiveTurnId);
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
    if (context?.canSend !== undefined) canSend = context.canSend;
    if (context?.canSteer !== undefined) currentCanSteer = context.canSteer;
    if (context && "activeTurnId" in context) {
      currentActiveTurnId = context.activeTurnId ?? undefined;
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

    const busy =
      phase === "running" ||
      phase === "requires_action" ||
      phase === "cancelling";
    const canSteerWhileRunning =
      phase === "running" && currentCanSteer && options.onSteer !== undefined;
    const canQueueWhileBusy =
      !canSteerWhileRunning &&
      options.enablePromptQueue !== false &&
      (phase === "running" || phase === "requires_action");

    if (!draft) {
      acceptsPayload = false;
      lastPlan = undefined;
      queuedRows.clear();
      queueDock.replaceChildren();
      previousAttachments = [];
      attachmentStrip.replaceChildren();
      textarea.value = "";
      textarea.disabled = true;
      sendBtn.disabled = true;
      sendBtn.hidden = false;
      stopBtn.hidden = true;
      attachmentStrip.hidden = true;
      recoveryBanner.hidden = true;
      errorBanner.hidden = true;
      todoDock.hidden = true;
      queueDock.hidden = true;
      telemetryBar.hidden = true;
      closePopup();
      return;
    }

    textarea.disabled = draft.locked || phase === "cancelling";
    if (textarea.value !== draft.text) {
      textarea.value = draft.text;
    }

    const queueNotFull = draft.queuedPrompts.length < MAX_QUEUED_PROMPTS;
    acceptsPayload =
      canSend &&
      !draft.locked &&
      (!busy || canSteerWhileRunning || (canQueueWhileBusy && queueNotFull));
    if (canSteerWhileRunning) {
      sendBtn.dataset["mode"] = "steer";
    } else {
      delete sendBtn.dataset["mode"];
    }
    let sendButtonLabel = labels?.send ?? "Send";
    if (canSteerWhileRunning) {
      sendButtonLabel = labels?.steer ?? "Steer";
    } else if (busy && canQueueWhileBusy) {
      sendButtonLabel = labels?.queue ?? "Queue";
    }
    setButtonIcon(
      sendBtn,
      canQueueWhileBusy ? "clock" : "arrow-up",
      sendButtonLabel,
    );
    sendBtn.hidden =
      busy && !canSteerWhileRunning && options.enablePromptQueue === false;
    stopBtn.hidden = !(phase === "running" || phase === "requires_action");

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
      queueDock.appendChild(row);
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

    syncSendButton();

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
        const sysPct = occ.breakdown?.systemTokens
          ? Math.min(100, (occ.breakdown.systemTokens / winTotal) * 100)
          : 0;
        const toolsPct = occ.breakdown?.toolsTokens
          ? Math.min(100, (occ.breakdown.toolsTokens / winTotal) * 100)
          : 0;
        const msgPct = occ.breakdown?.messagesTokens
          ? Math.min(100, (occ.breakdown.messagesTokens / winTotal) * 100)
          : Math.max(0, pct - sysPct - toolsPct);
        setInlineStyle(segSys, "width", `${sysPct}%`);
        setInlineStyle(segTools, "width", `${toolsPct}%`);
        setInlineStyle(segMsgs, "width", `${msgPct}%`);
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

export const createComposer = mountComposer;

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
