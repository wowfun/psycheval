// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/core/dom.js").Destroyable} Destroyable
 * @typedef {import("../vendor/pretty-aui/session/composer.js").ComposerAttachmentInput} ComposerAttachmentInput
 * @typedef {import("../vendor/pretty-aui/session/composer.js").ComposerDraftSnapshot} ComposerDraftSnapshot
 * @typedef {import("../vendor/pretty-aui/session/composer.js").SessionKey} SessionKey
 * @typedef {import("../vendor/pretty-aui/session/store.js").ConversationStore} ConversationStore
 * @typedef {import("../vendor/pretty-aui/session/store.js").SessionPhase} SessionPhase
 */
import { DisposeBag, getOwnerDocument, isComposingKeyEvent } from "../vendor/pretty-aui/core/dom.js";
import { t } from "../modules/shared.js";
import { createElement } from "./dom.js";

const MIB = 1024 * 1024;
const BASE64_BUDGET = 8 * MIB;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/**
 * @typedef {{ readonly container: HTMLElement; readonly store: ConversationStore; readonly getSessionKey: () => SessionKey | null; readonly onSend: (sessionKey: SessionKey) => void; readonly onInterrupt?: (sessionKey: SessionKey) => void; readonly allowImages?: boolean; }} MountComposerOptions
 */

/**
 * @typedef {Destroyable & { readonly textarea: HTMLTextAreaElement; readonly actionsHost: HTMLElement; sync(draft: ComposerDraftSnapshot | null, phase: SessionPhase | null): void; }} MountedComposer
 */

/**
 * @param {MountComposerOptions} options
 * @returns {MountedComposer}
 */
export function mountComposer(options) {
  const { container, store } = options;
  const doc = getOwnerDocument(container);
  const bag = new DisposeBag();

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

  const recoveryBanner = createElement(doc, "div", "aui-banner");
  recoveryBanner.hidden = true;
  const recoveryText = createElement(doc, "span");
  const restoreBtn = createButton(
    "aui-btn",
    t("acp_recover_draft", "Append undelivered draft"),
  );
  recoveryBanner.append(recoveryText, restoreBtn);

  const errorBanner = createElement(doc, "div", "aui-banner");
  errorBanner.setAttribute("role", "alert");
  errorBanner.dataset["tone"] = "error";
  errorBanner.hidden = true;

  const attachmentStrip = createElement(doc, "div", "aui-msg__attachments");
  attachmentStrip.hidden = true;

  const textarea = createElement(doc, "textarea", "aui-composer__textarea");
  textarea.placeholder = t("acp_prompt_placeholder", "Ask about this evaluation…");
  textarea.setAttribute("aria-label", textarea.placeholder);
  textarea.rows = 2;

  const footer = createElement(doc, "div", "aui-composer__footer");
  const leftTools = createElement(doc, "div", "aui-session__controls");
  const fileInput = createElement(doc, "input");
  fileInput.type = "file";
  fileInput.multiple = true;
  fileInput.accept = IMAGE_TYPES.join(",");
  fileInput.hidden = true;

  const attachBtn = createButton(
    "aui-btn",
    t("acp_images", "Images"),
    options.allowImages === false,
  );
  leftTools.append(fileInput, attachBtn);

  const rightTools = createElement(doc, "div", "aui-session__controls");
  const stopBtn = createButton(
    "aui-btn aui-btn--danger",
    t("acp_stop", "Stop"),
    true,
  );
  const sendBtn = createButton(
    "aui-btn aui-btn--primary",
    t("acp_send", "Send"),
  );

  rightTools.append(stopBtn, sendBtn);
  footer.append(leftTools, rightTools);
  container.replaceChildren(
    recoveryBanner,
    errorBanner,
    attachmentStrip,
    textarea,
    footer,
  );

  /** @type {SessionPhase | null} */
  let currentPhase = null;

  bag.listen(textarea, "input", () => {
    const sk = options.getSessionKey();
    if (!sk) return;
    store.composer.setText(sk, textarea.value);
    sync(store.composer.getSnapshot(sk), currentPhase);
  });

  bag.listen(textarea, "keydown", (/** @type {KeyboardEvent} */ ev) => {
    if (isComposingKeyEvent(ev)) return;
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      if (!sendBtn.disabled) {
        sendBtn.click();
      }
    }
  });

  bag.listen(sendBtn, "click", () => {
    const sk = options.getSessionKey();
    if (sk) options.onSend(sk);
  });

  bag.listen(stopBtn, "click", () => {
    const sk = options.getSessionKey();
    if (sk) options.onInterrupt?.(sk);
  });

  bag.listen(restoreBtn, "click", () => {
    const sk = options.getSessionKey();
    if (sk) store.composer.restoreRecoverable(sk);
  });

  bag.listen(attachBtn, "click", () => {
    fileInput.click();
  });

  let errorSession = null;
  let errorEpoch = null;
  async function addFiles(files) {
    const sk = options.getSessionKey();
    if (!sk || !files.length) return;
    const epoch = store.composer.getSnapshot(sk).draftEpoch;
    const current = () => {
      if (bag.isDestroyed || options.getSessionKey() !== sk) return false;
      const draft = store.composer.getSnapshot(sk);
      return draft.draftEpoch === epoch && !draft.locked;
    };
    const checkAdmission = file => {
      if (!IMAGE_TYPES.includes(file.type)) {
        throw new Error(t("acp_image_error_type", "Image signature and MIME must match PNG, JPEG, WebP or GIF."));
      }
      if (!file.size) throw new Error(t("acp_image_error_decode", "The image could not be read or decoded."));
      const attached = store.composer.getSnapshot(sk).attachments;
      const total = attached.reduce((n, a) => n + (a.dataBase64?.length ?? 0), 4 * Math.ceil(file.size / 3));
      if (total > BASE64_BUDGET) throw new Error(t("acp_image_error_budget", "Images exceed the remaining 8 MiB base64 budget."));
      if (attached.length >= store.composer.maxAttachmentsPerDraft) {
        throw new Error(t("acp_image_error_count", "A message allows at most four images."));
      }
    };
    const failures = [];
    if (options.allowImages === false) {
      failures.push(t("acp_images_unsupported", "This Agent does not accept images. Your draft is unchanged."));
    } else {
      for (const file of files) {
        if (!current()) return;
        let attachment;
        try {
          checkAdmission(file);
          attachment = await readFileAttachment(file);
          if (!current()) { attachment.revokePreview(); return; }
          checkAdmission(file);
          store.composer.addAttachment(sk, attachment);
        } catch (error) {
          attachment?.revokePreview();
          failures.push(`${file.name}: ${error.message}`);
        }
      }
    }
    if (current()) {
      errorSession = sk;
      errorEpoch = epoch;
      errorBanner.textContent = failures.join("\n");
      errorBanner.hidden = !failures.length;
    }
  }
  bag.listen(fileInput, "change", () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = "";
    void addFiles(files);
  });
  bag.listen(container, "paste", event => {
    if (event.clipboardData?.getData("text/plain") || !event.clipboardData?.files.length) return;
    event.preventDefault();
    void addFiles(Array.from(event.clipboardData.files));
  });
  bag.listen(container, "drop", event => {
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    void addFiles(Array.from(event.dataTransfer.files));
  });

  /** @type {ComposerDraftSnapshot["attachments"]} */
  let previousAttachments = [];
  /**
   * @param {ComposerDraftSnapshot | null} draft
   * @param {SessionPhase | null} phase
   * @returns {void}
   */
  const sync = (draft, phase) => {
    currentPhase = phase;
    if (draft?.sessionKey !== errorSession || draft?.draftEpoch !== errorEpoch) errorBanner.hidden = true;
    const busy =
      phase === "running" ||
      phase === "requires_action" ||
      phase === "cancelling";

    if (!draft) {
      previousAttachments = [];
      attachmentStrip.replaceChildren();
      textarea.value = "";
      textarea.disabled = true;
      sendBtn.disabled = true;
      stopBtn.hidden = true;
      attachmentStrip.hidden = true;
      recoveryBanner.hidden = true;
      errorBanner.hidden = true;
      return;
    }

    textarea.disabled = draft.locked || phase === "cancelling";
    if (textarea.value !== draft.text) {
      textarea.value = draft.text;
    }

    const canSend =
      !busy &&
      !draft.locked &&
      (draft.text.trim().length > 0 || draft.attachments.length > 0);
    sendBtn.disabled = !canSend;
    stopBtn.hidden = !(phase === "running" || phase === "requires_action");

    if (draft.recoverableSubmission) {
      recoveryBanner.hidden = false;
      recoveryText.textContent = draft.recoverableSubmission.errorMessage;
    } else {
      recoveryBanner.hidden = true;
    }

    if (
      draft.attachments.length === previousAttachments.length &&
      draft.attachments.every((item, i) => item.id === previousAttachments[i].id && item.previewUrl === previousAttachments[i].previewUrl)
    ) {
      attachmentStrip.hidden = draft.attachments.length === 0;
      return;
    }
    previousAttachments = draft.attachments;
    attachmentStrip.replaceChildren();
    attachmentStrip.hidden = draft.attachments.length === 0;
    for (const att of draft.attachments) {
      const chip = doc.createElement("div");
      if (att.previewUrl) {
        const img = doc.createElement("img");
        img.className = "aui-composer__thumb";
        img.src = att.previewUrl;
        img.alt = att.name;
        chip.appendChild(img);
      }
      const rmBtn = doc.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "aui-btn";
      rmBtn.textContent = "×";
      rmBtn.setAttribute(
        "aria-label",
        `${t("acp_remove_image", "Remove image")}: ${att.name}`,
      );
      rmBtn.addEventListener("click", () => {
        store.composer.removeAttachment(draft.sessionKey, att.id);
      });
      chip.appendChild(rmBtn);
      attachmentStrip.appendChild(chip);
    }
    if (draft.attachments.length) {
      const used = draft.attachments.reduce((n, a) => n + (a.dataBase64?.length ?? 0), 0);
      attachmentStrip.append(
        `${(used / MIB).toFixed(2)} MiB · ${t("acp_remaining", "remaining")} ${((BASE64_BUDGET - used) / MIB).toFixed(2)} MiB`,
      );
    }
  };

  return {
    textarea,
    actionsHost: leftTools,
    sync,
    destroy: () => bag.destroy(),
  };
}

/**
 * @param {File} file
 * @returns {Promise<ComposerAttachmentInput>}
 */
async function readFileAttachment(file) {
  const dataBase64 = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error(t("acp_image_error_decode", "The image could not be read or decoded.")));
    reader.readAsDataURL(file);
  });
  const header = atob(dataBase64.slice(0, 16));
  const type = header.startsWith("\x89PNG\r\n\x1a\n") ? "image/png"
    : header.startsWith("\xff\xd8\xff") ? "image/jpeg"
    : /^GIF8[79]a/.test(header) ? "image/gif"
    : header.startsWith("RIFF") && header.slice(8, 12) === "WEBP" ? "image/webp" : "";
  if (!type || type !== file.type) {
    throw new Error(t("acp_image_error_type", "Image signature and MIME must match PNG, JPEG, WebP or GIF."));
  }
  const previewUrl = URL.createObjectURL(file);
  const revokePreview = () => URL.revokeObjectURL(previewUrl);
  try {
    const image = new Image();
    image.src = previewUrl;
    // Reject corrupt payloads before handing the original bytes to the Agent.
    await image.decode().catch(() => { throw new Error(t("acp_image_error_decode", "The image could not be read or decoded.")); });
    if (image.naturalWidth > 8000 || image.naturalHeight > 8000 || image.naturalWidth * image.naturalHeight > 16_000_000) {
      throw new Error(t("acp_image_error_dimensions", "Images must fit 8,000 pixels per edge and 16 million pixels total."));
    }
    return { name: file.name, mimeType: type, byteLength: file.size, dataBase64, previewUrl, revokePreview };
  } catch (error) {
    revokePreview();
    throw error;
  }
}
