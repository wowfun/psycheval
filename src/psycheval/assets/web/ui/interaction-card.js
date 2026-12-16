// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/session/interaction.js").ElicitationFieldValue} ElicitationFieldValue
 * @typedef {import("../vendor/pretty-aui/session/interaction.js").InteractionResolution} InteractionResolution
 * @typedef {import("../vendor/pretty-aui/session/interaction.js").PendingInteraction} PendingInteraction
 * @typedef {import("../vendor/pretty-aui/session/interaction.js").SettledInteractionItem} SettledInteractionItem
 */
import { formatSettledOutcome } from "./interaction-outcome.js";
import { REDACTED_SECRET_PLACEHOLDER, createElicitationFormModel, getInteractionRemainingMs, parseRecommendedLabel } from "../vendor/pretty-aui/session/interaction.js";
import { createMarkdownDomView } from "./code-block.js";

/**
 * @typedef {{ readonly settledOutcome?: (record: SettledInteractionItem) => string; readonly allow?: string; readonly rememberForSession?: string; readonly deny?: string; readonly cancel?: string; readonly submit?: string; readonly decline?: string; readonly openUrl?: string; readonly inspectDetails?: string; readonly approvePlan?: string; readonly requestPlanChanges?: string; readonly rejectPlan?: string; readonly planFeedbackPlaceholder?: string; readonly previousQuestion?: string; readonly nextQuestion?: string; readonly recommended?: string; readonly takeTime?: string; readonly timerPaused?: string; readonly regionAriaLabel?: string; readonly selectPlaceholder?: string; readonly required?: string; readonly invalid?: string; readonly submitting?: string; }} InteractionCardLabels
 */

/**
 * @typedef {{ readonly doc?: Document; readonly interaction: PendingInteraction; readonly locations?: readonly string[]; readonly detailsPreview?: string; readonly labels?: InteractionCardLabels; readonly onResolve: (resolution: InteractionResolution) => void; readonly onRemember?: () => void; readonly onCancelUserInput?: () => void; readonly onPauseTimer?: () => void; readonly onResumeTimer?: () => void; readonly onHoldTimer?: () => void; }} CreateInteractionCardOptions
 */

/** @type {WeakMap<Document, number>} */
const docIds = /* @__PURE__ */ new WeakMap();
/**
 * @param {Document} doc
 * @param {string} p
 * @returns {string}
 */
function nextId(doc, p) {
  const n = (docIds.get(doc) ?? 0) + 1;
  docIds.set(doc, n);
  return `${p}-${n}`;
}

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {Document} doc
 * @param {K} tag
 * @param {string} [cls]
 * @param {string} [txt]
 * @returns {HTMLElementTagNameMap[K]}
 */
function el(
  doc,
  tag,
  cls,
  txt,
) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (txt !== undefined) n.textContent = txt;
  return n;
}

/**
 * @typedef {"default" | "primary" | "danger" | "ghost"} BtnVariant
 */

/**
 * @typedef {{ readonly element: HTMLElement; update(interaction: PendingInteraction): void; destroy(): void; }} MountedInteractionCard
 */

/**
 * @param {CreateInteractionCardOptions} options
 * @returns {MountedInteractionCard}
 */
export function createInteractionCard(
  options,
) {
  const doc = options.doc ?? document;
  const { interaction, labels, onResolve } = options;
  /** @type {HTMLButtonElement[]} */
  const buttons = [];
  /** @type {( | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement )[]} */
  const formControls = [];
  let locked = Boolean(interaction.submitting);
  /** @type {(() => void) | undefined} */
  let pagerSync;

  /**
   * @template {| HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement} T
   * @param {T} control
   * @returns {T}
   */
  const trackControl = (
    control,
  ) => {
    formControls.push(control);
    if (locked) control.disabled = true;
    return control;
  };

  /**
   * @param {BtnVariant} v
   * @param {string} txt
   * @param {() => void} fn
   * @param {boolean} [track]
   */
  const createButton = (
    v,
    txt,
    fn,
    track = true,
  ) => {
    const b = el(
      doc,
      "button",
      v === "primary"
        ? "aui-btn aui-btn--primary"
        : v === "danger"
          ? "aui-btn aui-btn--danger"
          : v === "ghost"
            ? "aui-btn aui-btn--ghost"
            : "aui-btn",
      txt,
    );
    b.type = "button";
    b.addEventListener("click", () => {
      if (!track || !locked) fn();
    });
    if (track) {
      buttons.push(b);
      if (locked) b.disabled = true;
    }
    return b;
  };

  const card = el(doc, "section", "aui-interaction");
  card.dataset["interactionId"] = interaction.id;
  card.dataset["interactionType"] = interaction.type;
  card.setAttribute("role", "region");
  card.tabIndex = -1;

  const header = el(doc, "div", "aui-interaction__header");
  const titleEl = el(
    doc,
    "h3",
    "aui-interaction__title",
    interaction.type === "elicitation"
      ? interaction.message
      : interaction.title,
  );
  if (labels?.regionAriaLabel)
    card.setAttribute("aria-label", labels.regionAriaLabel);
  else {
    titleEl.id = nextId(doc, "aui-int");
    card.setAttribute("aria-labelledby", titleEl.id);
  }
  header.append(titleEl);

  let current = interaction;
  /** @type {(() => void) | undefined} */
  let refreshTimer;
  /** @type {(() => void) | undefined} */
  let destroyPreview;
  /** @type {(() => void) | undefined} */
  let stopTimer;
  if (
    interaction.deadlineAtMs !== undefined ||
    interaction.pausedRemainingMs !== undefined ||
    interaction.holdIndefinitely
  ) {
    const box = el(doc, "div", "aui-interaction__timer");
    const badge = el(doc, "span", "aui-badge");
    box.append(badge);
    /** @type {HTMLButtonElement | undefined} */
    let holdButton;
    if (options.onHoldTimer) {
      const takeTimeButton = createButton(
        "ghost",
        labels?.takeTime ?? "Take time",
        () => {
          options.onHoldTimer?.();
          takeTimeButton.hidden = true;
          badge.textContent = labels?.timerPaused ?? "Paused";
        },
        false,
      );
      holdButton = takeTimeButton;
      box.append(takeTimeButton);
    }
    header.append(box);
    const tick = () => {
      if (holdButton) holdButton.hidden = Boolean(current.holdIndefinitely);
      const remainingMs = getInteractionRemainingMs(current);
      const next =
        remainingMs === null
          ? (labels?.timerPaused ?? "Paused")
          : current.pausedRemainingMs !== undefined
            ? `${Math.ceil(remainingMs / 1000)}s (${labels?.timerPaused ?? "paused"})`
            : `${Math.ceil(remainingMs / 1000)}s`;
      if (badge.textContent !== next) badge.textContent = next;
    };
    refreshTimer = tick;
    tick();
    const win = doc.defaultView ?? globalThis;
    const onInterval = () => {
      if (!doc.hidden) tick();
    };
    const onVisibility = () => {
      if (!doc.hidden) tick();
    };
    const intervalId = win.setInterval(onInterval, 500);
    doc.addEventListener("visibilitychange", onVisibility);
    const pause = () => options.onPauseTimer?.();
    /**
     * @param {FocusEvent} ev
     */
    const resume = (ev) => {
      if (!(
        ev.relatedTarget instanceof Node && card.contains(ev.relatedTarget)
      ))
        options.onResumeTimer?.();
    };
    if (options.onPauseTimer || options.onResumeTimer) {
      card.addEventListener("focusin", pause);
      card.addEventListener("focusout", resume);
    }
    stopTimer = () => {
      card.removeEventListener("focusin", pause);
      card.removeEventListener("focusout", resume);
      doc.removeEventListener("visibilitychange", onVisibility);
      win.clearInterval(intervalId);
    };
  }
  card.append(header);

  const locations =
    options.locations ??
    (interaction.type === "permission" ? interaction.locations : undefined);
  if (locations?.length)
    card.append(el(doc, "code", "aui-interaction__desc", locations.join(", ")));
  if (options.detailsPreview) {
    const details = el(doc, "details", "aui-interaction__details");
    details.append(
      el(
        doc,
        "summary",
        undefined,
        labels?.inspectDetails ?? "Inspect request details",
      ),
      el(doc, "pre", undefined, options.detailsPreview),
    );
    card.append(details);
  }

  const submitErrorEl = el(
    doc,
    "div",
    "aui-banner aui-interaction__submit-error",
  );
  submitErrorEl.dataset["tone"] = "error";
  submitErrorEl.setAttribute("role", "alert");
  submitErrorEl.hidden = !interaction.submitError;
  if (interaction.submitError) {
    submitErrorEl.textContent = interaction.submitError;
  }

  const actions = el(doc, "div", "aui-interaction__actions");
  /**
   * @param {boolean} nextLocked
   */
  const setLocked = (nextLocked) => {
    locked = nextLocked;
    if (nextLocked) {
      card.setAttribute("aria-busy", "true");
    } else {
      card.removeAttribute("aria-busy");
    }
    for (const b of buttons) b.disabled = nextLocked;
    for (const c of formControls) c.disabled = nextLocked;
    if (!nextLocked) pagerSync?.();
  };
  const lock = () => {
    setLocked(true);
  };
  /**
   * @param {InteractionResolution} res
   */
  const settle = (res) => {
    if (!locked) {
      submitErrorEl.hidden = true;
      lock();
      onResolve(res);
    }
  };
  const finishCard = () => {
    if (interaction.submitting) {
      card.setAttribute("aria-busy", "true");
    }
    card.append(submitErrorEl, actions);
    return {
      element: card,
      /**
       * @param {PendingInteraction} next
       */
      update(next) {
        current = next;
        const title = next.type === "elicitation" ? next.message : next.title;
        if (titleEl.textContent !== title) titleEl.textContent = title;
        const isSubmitting = Boolean(next.submitting);
        if (isSubmitting !== locked) {
          setLocked(isSubmitting);
        }
        if (next.submitError && !isSubmitting) {
          submitErrorEl.textContent = next.submitError;
          submitErrorEl.hidden = false;
        } else {
          submitErrorEl.hidden = true;
          submitErrorEl.textContent = "";
        }
        refreshTimer?.();
      },
      destroy() {
        stopTimer?.();
        destroyPreview?.();
        card.remove();
      },
    };
  };

  if (interaction.type === "plan_review") {
    if (interaction.summary)
      card.append(el(doc, "p", "aui-interaction__desc", interaction.summary));
    const prev = el(doc, "div", "aui-interaction__plan-preview");
    const preview = createMarkdownDomView({ container: prev });
    destroyPreview = () => preview.destroy();
    preview.updateText(interaction.planMarkdown, true, 1);
    const feedbackInput = trackControl(el(doc, "textarea", "aui-input"));
    feedbackInput.rows = 2;
    feedbackInput.placeholder =
      labels?.planFeedbackPlaceholder ?? "Optional revision notes…";
    feedbackInput.setAttribute(
      "aria-label",
      labels?.planFeedbackPlaceholder ?? "Revision notes",
    );
    card.append(prev, feedbackInput);
    actions.append(
      createButton("primary", labels?.approvePlan ?? "Approve plan", () => {
        const note = feedbackInput.value.trim();
        settle({
          type: "plan_review",
          decision: {
            action: "approve",
            ...(note ? { feedback: note } : {}),
          },
        });
      }),
      createButton(
        "default",
        labels?.requestPlanChanges ?? "Request changes",
        () =>
          settle({
            type: "plan_review",
            decision: {
              action: "revise",
              feedback: feedbackInput.value.trim() || "Please revise the plan.",
            },
          }),
      ),
      createButton("danger", labels?.rejectPlan ?? "Cancel", () =>
        settle({ type: "plan_review", decision: { action: "cancel" } }),
      ),
    );
    return finishCard();
  }

  if (interaction.type === "permission") {
    if (interaction.description)
      card.append(
        el(doc, "p", "aui-interaction__desc", interaction.description),
      );
    if (interaction.options.length) {
      for (const opt of interaction.options) {
        actions.append(
          createButton("default", opt.name, () =>
            settle({
              type: "permission",
              decision: { outcome: "selected", optionId: opt.id },
            }),
          ),
        );
      }
    } else if (!interaction.requiresExplicitSelection) {
      actions.append(
        createButton("default", labels?.allow ?? "Allow", () =>
          settle({ type: "permission", decision: { outcome: "approved" } }),
        ),
      );
      if (options.onRemember) {
        actions.append(
          createButton(
            "default",
            labels?.rememberForSession ?? "Remember for session",
            () => {
              lock();
              options.onRemember?.();
            },
          ),
        );
      }
      actions.append(
        createButton("default", labels?.deny ?? "Deny", () =>
          settle({ type: "permission", decision: { outcome: "denied" } }),
        ),
      );
    }
    actions.append(
      createButton("default", labels?.cancel ?? "Cancel", () =>
        settle({ type: "permission", decision: { outcome: "cancelled" } }),
      ),
    );
    return finishCard();
  }

  if (interaction.type === "user_input") {
    /** @type {Record<string, ElicitationFieldValue>} */
    const answers = {};
    /** @type {HTMLElement[]} */
    const pages = [];
    const total = interaction.questions.length;
    let pageIndex = 0;
    /** @type {HTMLSpanElement | undefined} */
    let cnt;
    /** @type {HTMLButtonElement | undefined} */
    let pBtn;
    /** @type {HTMLButtonElement | undefined} */
    let nBtn;

    /**
     * @param {number} index
     */
    const show = (index) => {
      pageIndex = Math.max(0, Math.min(total - 1, index));
      pages.forEach((p, i) => {
        p.hidden = i !== pageIndex;
      });
      if (cnt) cnt.textContent = `${pageIndex + 1} / ${total}`;
      if (pBtn) pBtn.disabled = locked || pageIndex === 0;
      if (nBtn) nBtn.disabled = locked || pageIndex >= total - 1;
    };
    pagerSync = () => show(pageIndex);

    if (total > 1) {
      const pager = el(doc, "div", "aui-interaction__pager");
      cnt = el(doc, "span");
      const nav = el(doc, "div", "aui-session__controls");
      pBtn = trackControl(
        createButton(
          "ghost",
          labels?.previousQuestion ?? "Previous",
          () => show(pageIndex - 1),
          false,
        ),
      );
      nBtn = trackControl(
        createButton(
          "ghost",
          labels?.nextQuestion ?? "Next",
          () => show(pageIndex + 1),
          false,
        ),
      );
      nav.append(pBtn, nBtn);
      pager.append(cnt, nav);
      card.append(pager);
    }

    /**
     * @param {boolean | undefined} secret
     * @param {string | undefined} ph
     */
    const createTextInput = (
      secret,
      ph,
    ) => {
      const input = trackControl(el(doc, "input", "aui-input"));
      input.type = secret ? "password" : "text";
      if (secret) input.autocomplete = "off";
      if (ph) input.placeholder = ph;
      return input;
    };

    for (const q of interaction.questions) {
      const pageEl = el(doc, "div", "aui-interaction__field");
      pageEl.dataset["questionId"] = q.id;
      if (q.options?.length) {
        pageEl.append(
          el(doc, "div", "aui-interaction__question-label", q.question),
        );
        const list = el(doc, "div", "aui-interaction__options");
        const multi = Boolean(q.multiSelect);
        list.setAttribute("role", "group");
        list.setAttribute("aria-label", q.question);

        const parsed = q.options.map((o) => ({
          raw: o.label,
          desc: o.description,
          ...parseRecommendedLabel(o.label),
        }));
        const firstOpt = parsed.find((o) => o.isRecommended) ?? parsed[0];
        /** @type {Set<string>} */
        const sel = new Set(
          multi
            ? parsed.filter((o) => o.isRecommended).map((o) => o.raw)
            : firstOpt
              ? [firstOpt.raw]
              : [],
        );
        /** @type {HTMLButtonElement[]} */
        const optBtns = [];
        const sync = () => {
          answers[q.id] = multi ? [...sel] : ([...sel][0] ?? "");
          for (const b of optBtns) {
            const on = String(sel.has(b.dataset["optionValue"] ?? ""));
            b.dataset["selected"] = on;
            b.setAttribute(multi ? "aria-checked" : "aria-pressed", on);
          }
        };
        for (const opt of parsed) {
          const b = trackControl(el(doc, "button", "aui-interaction__option"));
          b.type = "button";
          if (multi) b.setAttribute("role", "checkbox");
          b.dataset["optionValue"] = opt.raw;
          const wrap = el(doc, "span");
          wrap.append(el(doc, "span", undefined, opt.displayLabel));
          if (opt.desc)
            wrap.append(
              el(doc, "span", "aui-interaction__option-desc", opt.desc),
            );
          b.append(wrap);
          if (opt.isRecommended) {
            const recommendedBadge = el(
              doc,
              "span",
              "aui-badge",
              labels?.recommended ?? "Recommended",
            );
            recommendedBadge.dataset["status"] = "running";
            b.append(recommendedBadge);
          }
          b.addEventListener("click", () => {
            if (multi)
              sel.has(opt.raw) ? sel.delete(opt.raw) : sel.add(opt.raw);
            else {
              sel.clear();
              sel.add(opt.raw);
            }
            sync();
          });
          optBtns.push(b);
          list.append(b);
        }
        sync();
        pageEl.append(list);

        if (q.isOther) {
          const input = createTextInput(q.isSecret, q.placeholder ?? "Other…");
          input.setAttribute("aria-label", `${q.question} (other)`);
          input.addEventListener("input", () => {
            if (input.value.trim()) {
              answers[q.id] = input.value;
            } else {
              sync();
            }
          });
          pageEl.append(input);
        }
      } else {
        const wrap = el(doc, "label", "aui-interaction__field");
        const input = createTextInput(q.isSecret, q.placeholder);
        input.addEventListener("input", () => {
          answers[q.id] = input.value;
        });
        wrap.append(
          el(doc, "span", "aui-interaction__question-label", q.question),
          input,
        );
        pageEl.append(wrap);
      }
      pages.push(pageEl);
      card.append(pageEl);
    }
    if (total > 1) show(0);

    actions.append(
      createButton("primary", labels?.submit ?? "Submit", () =>
        settle({ type: "user_input", answers }),
      ),
    );
    if (options.onCancelUserInput) {
      actions.append(
        createButton("default", labels?.cancel ?? "Cancel", () => {
          lock();
          options.onCancelUserInput?.();
        }),
      );
    }
    return finishCard();
  }

  if (interaction.mode === "url" && interaction.url) {
    const a = el(
      doc,
      "a",
      "aui-btn aui-btn--primary",
      labels?.openUrl ?? "Continue in browser",
    );
    a.href = interaction.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    actions.append(a);
  } else {
    const model = createElicitationFormModel(interaction.requestedSchema);
    /** @type {Map<string, { t: HTMLElement; e: HTMLElement; }>} */
    const fieldControls = new Map();
    /**
     * @param {string} id
     */
    const clearError = (id) => {
      const c = fieldControls.get(id);
      if (c) {
        c.t.removeAttribute("aria-invalid");
        c.t.removeAttribute("aria-describedby");
        c.e.hidden = true;
        c.e.textContent = "";
      }
    };

    for (const f of model.fields) {
      const isEnumArray =
        f.type === "string_array" && Boolean(f.enumValues?.length);
      const wrap = el(
        doc,
        isEnumArray ? "div" : "label",
        "aui-interaction__field",
      );
      wrap.append(
        el(
          doc,
          "div",
          "aui-interaction__question-label",
          f.required ? `${f.title} *` : f.title,
        ),
      );
      const err = el(doc, "div", "aui-interaction__error");
      err.id = nextId(doc, "aui-err");
      err.hidden = true;
      /** @type {HTMLElement} */
      let target;
      /** @type {HTMLElement} */
      let host;

      if (f.type === "boolean") {
        const cb = trackControl(el(doc, "input"));
        cb.type = "checkbox";
        cb.checked = Boolean(f.defaultValue);
        cb.addEventListener("change", () => {
          model.setValue(f.id, cb.checked);
          clearError(f.id);
        });
        target = host = cb;
      } else if (f.enumValues && f.type === "string") {
        const sel = trackControl(el(doc, "select", "aui-select"));
        const init =
          typeof f.defaultValue === "string" &&
          f.enumValues.includes(f.defaultValue)
            ? f.defaultValue
            : "";
        /**
         * @param {string} txt
         * @param {string} val
         */
        const mkOpt = (txt, val) => {
          const o = el(doc, "option", undefined, txt);
          o.value = val;
          o.selected = val === init;
          return o;
        };
        sel.append(
          mkOpt(labels?.selectPlaceholder ?? "Select an option...", ""),
          ...f.enumValues.map((v) => mkOpt(v, v)),
        );
        if (init) model.setValue(f.id, init);
        sel.addEventListener("change", () => {
          model.setValue(f.id, sel.value);
          clearError(f.id);
        });
        target = host = sel;
      } else if (isEnumArray && f.enumValues) {
        const grp = el(doc, "div", "aui-interaction__options");
        grp.setAttribute("role", "group");
        grp.setAttribute("aria-label", f.title);
        const initSet = new Set(
          Array.isArray(f.defaultValue) ? f.defaultValue : [],
        );
        /** @type {HTMLInputElement[]} */
        const cbs = [];
        const sync = () => {
          model.setValue(
            f.id,
            cbs.filter((c) => c.checked).map((c) => c.value),
          );
          clearError(f.id);
        };
        for (const v of f.enumValues) {
          const lbl = el(doc, "label");
          const cb = trackControl(el(doc, "input"));
          cb.type = "checkbox";
          cb.value = v;
          cb.checked = initSet.has(v);
          cb.addEventListener("change", sync);
          cbs.push(cb);
          lbl.append(cb, el(doc, "span", undefined, v));
          grp.append(lbl);
        }
        if (initSet.size) sync();
        host = grp;
        target = cbs[0] ?? grp;
      } else {
        const input = trackControl(el(doc, "input", "aui-input"));
        const isArr = f.type === "string_array";
        input.type = f.isSecret
          ? "password"
          : f.type === "number" || f.type === "integer"
            ? "number"
            : "text";
        if (f.isSecret) input.autocomplete = "off";
        if (isArr) {
          input.dataset["fieldType"] = "string_array";
          if (Array.isArray(f.defaultValue))
            input.value = f.defaultValue.join(", ");
        } else if (f.defaultValue !== undefined)
          input.value = String(f.defaultValue);
        input.addEventListener("input", () => {
          model.setValue(
            f.id,
            isArr
              ? input.value
                  .split(/[\n,]+/)
                  .map((s) => s.trim())
                  .filter(Boolean)
              : input.value,
          );
          clearError(f.id);
        });
        target = host = input;
      }
      wrap.append(host, err);
      fieldControls.set(f.id, { t: target, e: err });
      card.append(wrap);
    }

    actions.append(
      createButton("primary", labels?.submit ?? "Submit", () => {
        const v = model.validate();
        if (v.valid)
          return settle({
            type: "elicitation",
            decision: { action: "accept", content: v.content },
          });
        /** @type {HTMLElement | undefined} */
        let first;
        for (const [id, c] of fieldControls) {
          const miss = v.missingFields.includes(id);
          if (miss || v.invalidFields.includes(id)) {
            c.t.setAttribute("aria-invalid", "true");
            c.t.setAttribute("aria-describedby", c.e.id);
            c.e.hidden = false;
            c.e.textContent = miss
              ? (labels?.required ?? "Required")
              : (labels?.invalid ?? "Invalid value");
            first ??= c.t;
          } else clearError(id);
        }
        first?.focus();
      }),
    );
  }

  actions.append(
    createButton("default", labels?.decline ?? "Decline", () =>
      settle({ type: "elicitation", decision: { action: "decline" } }),
    ),
    createButton("default", labels?.cancel ?? "Cancel", () =>
      settle({ type: "elicitation", decision: { action: "cancel" } }),
    ),
  );
  return finishCard();
}

/**
 * @param {{ readonly doc?: Document; readonly record: SettledInteractionItem; readonly labels?: InteractionCardLabels; }} options
 * @returns {HTMLElement}
 */
export function createSettledInteractionCard(options) {
  const doc = options.doc ?? document;
  const { record } = options;
  const box = el(doc, "div", "aui-settled-qa");
  const header = el(doc, "div", "aui-settled-qa__header");
  header.append(
    el(doc, "span", undefined, record.title),
    el(
      doc,
      "span",
      "aui-badge",
      (options.labels?.settledOutcome ?? formatSettledOutcome)(record),
    ),
  );
  box.append(header);
  for (const qa of record.questionAnswers ?? []) {
    const p = el(doc, "div", "aui-settled-qa__pair");
    p.append(
      el(doc, "span", "aui-settled-qa__q", qa.question),
      el(
        doc,
        "span",
        "aui-settled-qa__a",
        qa.redacted ? REDACTED_SECRET_PLACEHOLDER : (qa.displayValue ?? ""),
      ),
    );
    box.append(p);
  }
  if (record.feedback)
    box.append(el(doc, "div", "aui-settled-qa__a", record.feedback));
  return box;
}
