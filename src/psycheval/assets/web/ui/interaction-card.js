// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/session/interaction.js").ElicitationFieldValue} ElicitationFieldValue
 * @typedef {import("../vendor/pretty-aui/session/interaction.js").ElicitationResolution} ElicitationResolution
 * @typedef {import("../vendor/pretty-aui/session/interaction.js").InteractionResolution} InteractionResolution
 * @typedef {import("../vendor/pretty-aui/session/interaction.js").PendingInteraction} PendingInteraction
 * @typedef {import("../vendor/pretty-aui/session/interaction.js").PermissionResolution} PermissionResolution
 */
import { createElicitationFormModel } from "../vendor/pretty-aui/session/interaction.js";
import { t } from "../modules/shared.js";
import { createElement, nextDocId } from "./dom.js";

/**
 * @typedef {"default" | "primary" | "danger"} ButtonVariant
 */

/**
 * @typedef {{ readonly element: HTMLElement; readonly titleEl: HTMLElement; }} MountedInteractionCard
 */

/**
 * @param {{ readonly doc?: Document; readonly interaction: PendingInteraction; readonly onResolve: (resolution: InteractionResolution) => void; }} options
 * @returns {MountedInteractionCard}
 */
export function createInteractionCard(options) {
  const doc = options.doc ?? document;
  const { interaction, onResolve } = options;

  const card = createElement(doc, "section", "aui-interaction");
  card.dataset["interactionId"] = interaction.id;
  card.setAttribute("role", "region");
  card.tabIndex = -1;
  const titleEl = createElement(
    doc,
    "h3",
    "aui-interaction__title",
    interaction.type === "elicitation"
      ? interaction.message
      : interaction.title,
  );
  titleEl.id = nextDocId(doc, "aui-interaction-title");
  card.setAttribute("aria-labelledby", titleEl.id);
  card.append(titleEl);

  const actions = createElement(doc, "div", "aui-interaction__actions");
  /** @type {HTMLButtonElement[]} */
  const actionButtons = [];
  let resolved = false;

  /**
   * @param {ButtonVariant} variant
   * @param {string} label
   * @param {() => void} onClick
   * @returns {HTMLButtonElement}
   */
  const createActionButton = (variant, label, onClick) => {
    const className =
      variant === "primary"
        ? "aui-btn aui-btn--primary"
        : variant === "danger"
          ? "aui-btn aui-btn--danger"
          : "aui-btn";
    const button = createElement(doc, "button", className, label);
    button.type = "button";
    button.addEventListener("click", () => {
      if (resolved) return;
      onClick();
    });
    actionButtons.push(button);
    return button;
  };

  /**
   * @param {InteractionResolution} resolution
   */
  const resolveOnce = (resolution) => {
    if (resolved) return;
    resolved = true;
    for (const button of actionButtons) button.disabled = true;
    onResolve(resolution);
  };

  /**
   * @param {PermissionResolution} decision
   */
  const resolvePermission = (decision) => () =>
    resolveOnce({ type: "permission", decision });

  /**
   * @param {ElicitationResolution} decision
   */
  const resolveElicitation = (decision) => () =>
    resolveOnce({ type: "elicitation", decision });

  const finalizeCard = () => {
    card.append(actions);
    return { element: card, titleEl };
  };

  if (interaction.type === "permission") {
    if (interaction.description) {
      card.append(createElement(doc, "p", undefined, interaction.description));
    }
    if (interaction.locations && interaction.locations.length > 0) {
      card.append(
        createElement(doc, "code", undefined, interaction.locations.join(", ")),
      );
    }
    if (interaction.options.length > 0) {
      for (const option of interaction.options) {
        actions.append(
          createActionButton(
            option.kind.startsWith("allow")
              ? "danger"
              : option.kind === "choice"
                ? "primary"
                : "default",
            option.name,
            resolvePermission({ outcome: "selected", optionId: option.id }),
          ),
        );
      }
    } else if (!interaction.requiresExplicitSelection) {
      actions.append(
        createActionButton(
          "danger",
          t("allow", "Allow"),
          resolvePermission({ outcome: "approved" }),
        ),
        createActionButton(
          "default",
          t("acp_deny", "Deny"),
          resolvePermission({ outcome: "denied" }),
        ),
      );
    }
    actions.append(
      createActionButton(
        "default",
        t("cancel", "Cancel"),
        resolvePermission({ outcome: "cancelled" }),
      ),
    );
    return finalizeCard();
  }

  if (interaction.type === "user_input") {
    /** @type {Record<string, ElicitationFieldValue>} */
    const answers = {};
    for (const question of interaction.questions) {
      const wrapper = createElement(doc, "label");
      wrapper.append(createElement(doc, "div", undefined, question.question));
      if (question.options && question.options.length > 0) {
        const select = createElement(doc, "select", "aui-select");
        for (const opt of question.options) {
          const optEl = createElement(doc, "option", undefined, opt.label);
          optEl.value = opt.label;
          select.append(optEl);
        }
        answers[question.id] = question.options[0]?.label ?? "";
        select.addEventListener("change", () => {
          answers[question.id] = select.value;
        });
        wrapper.append(select);
      } else {
        const input = createElement(doc, "input", "aui-input");
        input.type = question.isSecret ? "password" : "text";
        input.addEventListener("input", () => {
          answers[question.id] = input.value;
        });
        wrapper.append(input);
      }
      card.append(wrapper);
    }
    actions.append(
      createActionButton("primary", t("acp_continue", "Continue"), () =>
        resolveOnce({ type: "user_input", answers }),
      ),
    );
    return finalizeCard();
  }

  if (interaction.mode === "url" && interaction.url) {
    const link = createElement(
      doc,
      "a",
      "aui-btn aui-btn--primary",
      t("acp_open_link", "Open link"),
    );
    link.href = interaction.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    actions.append(link);
  } else {
    const model = createElicitationFormModel(interaction.requestedSchema);
    /** @type {Map<string, { readonly focusTarget: HTMLElement; readonly errorElement: HTMLElement; }>} */
    const fieldControls = new Map();
    /**
     * @param {string} fieldId
     */
    const clearFieldError = (fieldId) => {
      const entry = fieldControls.get(fieldId);
      if (!entry) return;
      entry.focusTarget.removeAttribute("aria-invalid");
      entry.focusTarget.removeAttribute("aria-describedby");
      entry.errorElement.hidden = true;
      entry.errorElement.textContent = "";
    };

    for (const field of model.fields) {
      const isEnumArray =
        field.type === "string_array" && Boolean(field.enumValues?.length);
      const wrapper = createElement(doc, isEnumArray ? "div" : "label");
      wrapper.append(
        createElement(
          doc,
          "div",
          undefined,
          field.required ? `${field.title} *` : field.title,
        ),
      );
      const errorElement = createElement(doc, "div", "aui-interaction__error");
      errorElement.id = nextDocId(doc, "acp-field-error");
      errorElement.hidden = true;
      /** @type {HTMLElement} */
      let focusTarget;
      /** @type {HTMLElement} */
      let controlHost;

      if (field.type === "boolean") {
        const checkbox = createElement(doc, "input");
        checkbox.type = "checkbox";
        checkbox.checked = Boolean(field.defaultValue);
        checkbox.addEventListener("change", () => {
          model.setValue(field.id, checkbox.checked);
          clearFieldError(field.id);
        });
        focusTarget = controlHost = checkbox;
      } else if (field.enumValues && field.type === "string") {
        const select = createElement(doc, "select", "aui-select");
        const initialValue =
          typeof field.defaultValue === "string" &&
          field.enumValues.includes(field.defaultValue)
            ? field.defaultValue
            : (field.enumValues[0] ?? "");
        for (const enumValue of field.enumValues) {
          const optEl = createElement(doc, "option", undefined, enumValue);
          optEl.value = enumValue;
          optEl.selected = enumValue === initialValue;
          select.append(optEl);
        }
        if (initialValue) model.setValue(field.id, initialValue);
        select.addEventListener("change", () => {
          model.setValue(field.id, select.value);
          clearFieldError(field.id);
        });
        focusTarget = controlHost = select;
      } else if (isEnumArray && field.enumValues) {
        const group = createElement(doc, "div");
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", field.title);
        const initialSet = new Set(
          Array.isArray(field.defaultValue) ? field.defaultValue : [],
        );
        /** @type {HTMLInputElement[]} */
        const checkboxes = [];
        const syncGroup = () => {
          model.setValue(
            field.id,
            checkboxes.filter((cb) => cb.checked).map((cb) => cb.value),
          );
          clearFieldError(field.id);
        };
        for (const enumValue of field.enumValues) {
          const itemLabel = createElement(doc, "label");
          const checkbox = createElement(doc, "input");
          checkbox.type = "checkbox";
          checkbox.value = enumValue;
          checkbox.checked = initialSet.has(enumValue);
          checkbox.addEventListener("change", syncGroup);
          checkboxes.push(checkbox);
          itemLabel.append(
            checkbox,
            createElement(doc, "span", undefined, enumValue),
          );
          group.append(itemLabel);
        }
        if (initialSet.size > 0) syncGroup();
        controlHost = group;
        focusTarget = checkboxes[0] ?? group;
      } else {
        const input = createElement(doc, "input", "aui-input");
        const isStringArray = field.type === "string_array";
        input.type =
          field.type === "number" || field.type === "integer"
            ? "number"
            : "text";
        if (isStringArray) {
          input.dataset["fieldType"] = "string_array";
          if (Array.isArray(field.defaultValue)) {
            input.value = field.defaultValue.join(", ");
          }
        } else if (field.defaultValue !== undefined) {
          input.value = String(field.defaultValue);
        }
        input.addEventListener("input", () => {
          model.setValue(
            field.id,
            isStringArray
              ? input.value
                  .split(/[\n,]+/)
                  .map((part) => part.trim())
                  .filter(Boolean)
              : input.value,
          );
          clearFieldError(field.id);
        });
        focusTarget = controlHost = input;
      }
      wrapper.append(controlHost, errorElement);
      fieldControls.set(field.id, { focusTarget, errorElement });
      card.append(wrapper);
    }

    actions.append(
      createActionButton("primary", t("acp_continue", "Continue"), () => {
        const validation = model.validate();
        if (validation.valid) {
          resolveElicitation({
            action: "accept",
            content: validation.content,
          })();
          return;
        }
        /** @type {HTMLElement | null} */
        let firstInvalid = null;
        for (const [fieldId, entry] of fieldControls) {
          const isMissing = validation.missingFields.includes(fieldId);
          const isInvalid = validation.invalidFields.includes(fieldId);
          if (isMissing || isInvalid) {
            entry.focusTarget.setAttribute("aria-invalid", "true");
            entry.focusTarget.setAttribute("aria-describedby", entry.errorElement.id);
            entry.errorElement.hidden = false;
            entry.errorElement.textContent = isMissing
              ? t("required", "Required")
              : t("acp_invalid_value", "Invalid value");
            firstInvalid ??= entry.focusTarget;
          } else {
            clearFieldError(fieldId);
          }
        }
        firstInvalid?.focus();
      }),
    );
  }

  actions.append(
    createActionButton(
      "default",
      t("acp_decline", "Decline"),
      resolveElicitation({ action: "decline" }),
    ),
    createActionButton(
      "default",
      t("cancel", "Cancel"),
      resolveElicitation({ action: "cancel" }),
    ),
  );
  return finalizeCard();
}
