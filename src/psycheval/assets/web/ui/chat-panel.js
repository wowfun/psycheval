// @ts-check
/**
 * @typedef {import("./chat-activity.js").ActivityLabels} ActivityLabels
 * @typedef {import("../vendor/pretty-aui/core/scroll.js").StreamScrollerHandle} StreamScrollerHandle
 * @typedef {import("./model-picker.js").ModelPickerField} ModelPickerField
 * @typedef {import("../vendor/pretty-aui/core/dom.js").Destroyable} Destroyable
 * @typedef {import("../vendor/pretty-aui/session/composer.js").SessionKey} SessionKey
 * @typedef {import("../vendor/pretty-aui/session/interaction.js").PendingInteraction} PendingInteraction
 * @typedef {import("../vendor/pretty-aui/session/process-groups.js").ProcessGroup} ProcessGroup
 * @typedef {import("../vendor/pretty-aui/session/process-groups.js").ProjectedTurn} ProjectedTurn
 * @typedef {import("../vendor/pretty-aui/session/process-groups.js").SessionTurnProjection} SessionTurnProjection
 * @typedef {import("../vendor/pretty-aui/session/process-groups.js").TurnEntry} TurnEntry
 * @typedef {import("../vendor/pretty-aui/session/store.js").ConnectionPhase} ConnectionPhase
 * @typedef {import("../vendor/pretty-aui/session/store.js").ConversationStore} ConversationStore
 * @typedef {import("../vendor/pretty-aui/session/store.js").SessionNoticeItem} SessionNoticeItem
 * @typedef {import("../vendor/pretty-aui/session/store.js").SessionSnapshot} SessionSnapshot
 * @typedef {import("../vendor/pretty-aui/session/store.js").SessionSummarySnapshot} SessionSummarySnapshot
 * @typedef {import("../vendor/pretty-aui/session/store.js").TurnSubmission} TurnSubmission
 * @typedef {import("./code-block.js").CodeBlockLabels} CodeBlockLabels
 * @typedef {import("./code-block.js").MarkdownDomView} MarkdownDomView
 * @typedef {import("./code-block.js").MarkdownRenderDelegates} MarkdownRenderDelegates
 * @typedef {import("./composer.js").ComposerActionDescriptor} ComposerActionDescriptor
 * @typedef {import("./composer.js").ComposerLabels} ComposerLabels
 * @typedef {import("./composer.js").ComposerPopupItem} ComposerPopupItem
 * @typedef {import("./composer.js").ComposerPopupTriggerMeta} ComposerPopupTriggerMeta
 * @typedef {import("./interaction-card.js").MountedInteractionCard} MountedInteractionCard
 * @typedef {import("./interaction-card.js").InteractionCardLabels} InteractionCardLabels
 * @typedef {import("./icons.js").IconName} IconName
 * @typedef {import("./text-shimmer.js").MountedTextShimmer} MountedTextShimmer
 * @typedef {import("./tool-card.js").MountedToolCard} MountedToolCard
 * @typedef {import("./tool-card.js").ToolCardLabels} ToolCardLabels
 */
import { activityIcons, groupLabel, latestCompletedParagraphFirstLine } from "./chat-activity.js";
import { createStreamScroller } from "../vendor/pretty-aui/core/scroll.js";
import { bindCopyFeedback } from "./button.js";
import { isModelConfigOption, mountModelPicker } from "./model-picker.js";
import { DisposeBag, getOwnerDocument, reconcileChildren, trackInputModality } from "../vendor/pretty-aui/core/dom.js";
import { bindMenuBehavior } from "../vendor/pretty-aui/core/overlays.js";
import { createProcessProjectionCache, projectSessionTurns, reasoningDisplayText } from "../vendor/pretty-aui/session/process-groups.js";
import { createMarkdownDomView } from "./code-block.js";
import { mountComposer } from "./composer.js";
import { createSessionInteractionCard, createSettledInteractionCard } from "./interaction-card.js";
import { createIcon, setButtonIcon } from "./icons.js";
import { mountStreamScroller } from "./stream-scroller.js";
import { createTextShimmer } from "./text-shimmer.js";
import { createToolCard } from "./tool-card.js";
import { mountTurnNavigator } from "./turn-navigator.js";

/**
 * @typedef {{ readonly sessionIdentity?: HTMLElement | null; readonly beforeNewSession?: HTMLElement | null; readonly headerLeading?: HTMLElement | null; readonly headerTrailing?: HTMLElement | null; readonly composerWorkspace?: HTMLElement | null; readonly composerHeader?: HTMLElement | null; readonly composerAccessory?: HTMLElement | null; readonly composerLeading?: HTMLElement | null; readonly composerTrailing?: HTMLElement | null; }} ChatPanelSlots
 */

/**
 * @typedef {ActivityLabels & CodeBlockLabels & ToolCardLabels & InteractionCardLabels & ComposerLabels & { readonly newSession?: string; readonly resetSession?: string; readonly reconnect?: string; readonly sessionOptionPrefix?: string; readonly historyOmitted?: string; readonly emptyHeroTitle?: string; readonly emptyHeroSubtitle?: string; readonly turnSteps?: string; readonly conversationTurns?: string; readonly pendingActionLabel?: string; readonly turnLabel?: (index: number) => string; readonly turnStarted?: string; readonly turnCompleted?: string; readonly turnCancelled?: string; readonly turnFailed?: string; readonly turnDeliveryUncertain?: string; readonly reasoning?: string; readonly jumpToLatest?: string; readonly searchModels?: string; readonly modelSettings?: string; readonly noMatchingModels?: string; readonly loadingModels?: string; readonly earlierNotices?: (count: number) => string; readonly turnCompletedIn?: (seconds: number) => string; readonly imageUnavailable?: string; readonly configLabel?: (cfg: { readonly id: string; readonly name: string; readonly category?: string; }) => string; readonly phaseLabel?: (phase: string) => string; readonly connectionLabel?: (phase: string) => string; readonly loadMoreOutput?: string; readonly loadingOutput?: string; }} ChatPanelLabels
 */

/**
 * @typedef {{ readonly container: HTMLElement; readonly store: ConversationStore; readonly theme?: "light" | "dark" | "system" | "host"; readonly allowImages?: boolean; readonly allowFiles?: boolean; readonly enablePromptQueue?: boolean; readonly slots?: ChatPanelSlots; readonly topbar?: HTMLElement | null; readonly actionsHost?: HTMLElement | null; readonly composerActions?: readonly ComposerActionDescriptor[]; readonly slashCommands?: ( query: string, meta: ComposerPopupTriggerMeta, ) => readonly ComposerPopupItem[] | Promise<readonly ComposerPopupItem[]>; readonly references?: ( query: string, meta: ComposerPopupTriggerMeta, ) => readonly ComposerPopupItem[] | Promise<readonly ComposerPopupItem[]>; readonly markdownDelegates?: MarkdownRenderDelegates; readonly labels?: ChatPanelLabels; readonly onSend: (sessionKey: SessionKey) => void | TurnSubmission; readonly onSteer?: (sessionKey: SessionKey, expectedTurnId?: string) => void; readonly onInterrupt?: ( sessionKey: SessionKey, expectedTurnId?: string, ) => void; readonly onLoadMoreTurnOutput?: ( sessionKey: SessionKey, turnId: string, afterByteOffset: number, ) => void | Promise<void>; readonly onNewSession?: () => void; readonly onResetSession?: (sessionKey: SessionKey) => void; readonly onReconnect?: () => void; readonly onSetConfigOption?: ( sessionKey: SessionKey, configId: string, value: string | boolean, ) => void | Promise<void>; readonly onRequestModelCatalog?: ( sessionKey: SessionKey, ) => void | Promise<void>; }} MountChatPanelOptions
 */

/**
 * @typedef {Destroyable & { readonly root: HTMLElement; readonly topbar: HTMLElement; readonly actionsHost: HTMLElement; flushNow(): void; focusComposer(): void; refreshPresentation(resetWork?: boolean): void; }} MountedChatPanel
 */

/** @type {Readonly<Record<string, string>>} */
const DEFAULT_PHASE_LABELS = {
  idle: "Idle",
  starting: "Starting…",
  running: "Running",
  requires_action: "Action required",
  cancelling: "Stopping…",
  closing: "Closing…",
  closed: "Closed",
  failed: "Failed",
  error: "Error",
};

/** @type {Readonly<Record<string, string>>} */
const DEFAULT_CONNECTION_LABELS = {
  connecting: "Connecting…",
  connected: "Connected",
  reconnecting: "Reconnecting…",
  disconnected: "Disconnected",
  error: "Connection error",
};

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
 * @typedef {{ readonly details: HTMLDetailsElement; readonly icon: HTMLSpanElement; iconName?: IconName; readonly shimmer: MountedTextShimmer; readonly itemsHost: HTMLDivElement; scroller?: StreamScrollerHandle | undefined; pendingTitle?: string | undefined; titleTimer?: ReturnType<typeof setTimeout> | undefined; lastTitleAt: number; userToggled: boolean; }} MountedProcessGroupDom
 */

/**
 * @typedef {{ readonly root: HTMLDivElement; processButton?: HTMLButtonElement; processLabelEl?: HTMLSpanElement; loadMoreButton?: HTMLButtonElement; loadMoreErrorBanner?: HTMLElement; thinking?: HTMLDivElement; tail?: HTMLElement; outcome?: HTMLElement; closingText?: string; tailLabel?: string; tailTimestamp?: number | undefined; lastTurnRef?: ProjectedTurn; lastWorkMode?: string; lastWaiting?: boolean; lastTruncOffset?: number | undefined; lastLoadBusy?: boolean; lastLoadError?: string | undefined; lastSettledSig?: string; }} MountedTurn
 */
/**
 * @typedef {SessionSnapshot["configOptions"][number]} SessionConfigItem
 */

/**
 * @typedef {{ readonly type: "select" | "boolean"; readonly readOnly: boolean; root: HTMLElement; readonly trigger: HTMLButtonElement | null; readonly labelEl: HTMLSpanElement | null; readonly menu: HTMLElement | null; readonly input: HTMLInputElement | null; readonly caption: Text | null; readonly dispose?: () => void; config: SessionConfigItem; lastRenderedValue: string | boolean; }} ConfigControlField
 */

/**
 * @param {number} bytes
 * @returns {string}
 */
function formatCompactAttachmentBytes(bytes) {
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1_024) return `${Math.max(1, Math.round(bytes / 1_024))} KB`;
  return `${bytes} B`;
}

/**
 * @param {SessionConfigItem} cfg
 * @returns {boolean}
 */
function isEffortConfigOption(cfg) {
  return [cfg.category, cfg.id, cfg.name].some((value) =>
    /(?:effort|thought[ _-]?level|reasoning[ _-]?level)/i.test(value ?? ""),
  );
}

/**
 * @param {SessionConfigItem} cfg
 * @returns {boolean}
 */
function isAgentConfigOption(cfg) {
  return cfg.category === "agent" || cfg.id === "agent";
}

/**
 * @param {SessionConfigItem} cfg
 * @returns {boolean}
 */
function isModeConfigOption(cfg) {
  return cfg.category === "mode" || cfg.id === "mode";
}

let nextProcessId = 0;

/**
 * @typedef {"compact" | "standard" | "detailed" | "verbose"} WorkDetailsMode
 */

/**
 * @typedef {{ readonly control?: HTMLElement; readonly work: { readonly id: string; readonly hideDetails: boolean; readonly expandTools: boolean; readonly expandRunning: boolean; readonly foldReplies: boolean; }; update( stage: HTMLElement, session: SessionSnapshot | null, projection?: SessionTurnProjection, ): boolean; }} ChatPanelPresentation
 */

/**
 * @param {WorkDetailsMode} [mode]
 * @returns {ChatPanelPresentation["work"]}
 */
export function resolveWorkDetailsPolicy(
  mode = "detailed",
) {
  return {
    id: mode,
    hideDetails: mode === "compact",
    foldReplies: mode === "compact",
    expandTools: mode === "verbose",
    expandRunning: mode === "detailed",
  };
}

const DEFAULT_WORK_DETAILS = resolveWorkDetailsPolicy("detailed");

/**
 * @param {MountChatPanelOptions} options
 * @param {ChatPanelPresentation} [presentation]
 * @returns {MountedChatPanel}
 */
export function mountChatPanel(
  options,
  presentation,
) {
  const { container, store } = options;
  const doc = getOwnerDocument(container);
  const bag = new DisposeBag();
  const labels = options.labels;

  bag.add(trackInputModality(doc));

  /**
   * @param {string} text
   * @param {boolean} [hidden]
   */
  const createButton = (text, hidden = false) => {
    const button = createElement(doc, "button", "aui-btn", text);
    button.type = "button";
    button.hidden = hidden;
    return button;
  };

  container.classList.add("aui-root", "aui-session");
  if (options.theme) {
    container.dataset["auiTheme"] = options.theme;
  }

  const topbar =
    options.topbar ?? createElement(doc, "header", "aui-session__topbar");
  if (options.topbar) {
    topbar.classList.add("aui-session__topbar");
  }
  const leftBar = createElement(doc, "div", "aui-session__controls");
  if (options.slots?.headerLeading) {
    leftBar.appendChild(options.slots.headerLeading);
  }
  const sessionSelect = createElement(doc, "select", "aui-select");
  sessionSelect.setAttribute("aria-label", "Session");
  const phaseBadge = createElement(doc, "span", "aui-badge");
  if (options.slots?.sessionIdentity)
    leftBar.append(options.slots.sessionIdentity);
  else leftBar.append(sessionSelect, phaseBadge);

  const rightBar =
    options.actionsHost ?? createElement(doc, "div", "aui-session__controls");
  const configHost = createElement(doc, "div", "aui-session__controls");

  const resetBtn = createButton(labels?.resetSession ?? "Reset", true);
  const reconnectBtn = createButton(labels?.reconnect ?? "Reconnect", true);
  const newBtn = createButton(
    labels?.newSession ?? "New",
    !options.onNewSession,
  );

  newBtn.classList.add("aui-btn--ghost");
  newBtn.dataset["auiNewSession"] = "true";
  setButtonIcon(newBtn, "new-chat", /** @type {string} */ (newBtn.textContent));
  setButtonIcon(resetBtn, "retry", /** @type {string} */ (resetBtn.textContent));
  setButtonIcon(reconnectBtn, "retry", /** @type {string} */ (reconnectBtn.textContent));
  rightBar.append(configHost);
  if (presentation?.control) rightBar.appendChild(presentation.control);
  rightBar.append(resetBtn, reconnectBtn);
  if (options.slots?.beforeNewSession)
    rightBar.append(options.slots.beforeNewSession);
  rightBar.append(newBtn);
  if (options.slots?.headerTrailing) {
    rightBar.appendChild(options.slots.headerTrailing);
  }
  if (!options.actionsHost) {
    topbar.append(leftBar, rightBar);
  } else {
    topbar.appendChild(leftBar);
  }

  const noticesHost = createElement(doc, "div", "aui-session__notices");
  const stageEl = createElement(doc, "div", "aui-session__stage");
  const streamEl = createElement(doc, "div", "aui-stream");
  const streamColumn = createElement(doc, "div", "aui-stream__column");
  const emptyHero = createElement(doc, "div", "aui-empty-hero");
  emptyHero.append(
    createElement(
      doc,
      "h2",
      "aui-empty-hero__title",
      labels?.emptyHeroTitle ?? "Ready when you are",
    ),
    createElement(
      doc,
      "p",
      "aui-empty-hero__subtitle",
      labels?.emptyHeroSubtitle ??
        "Ask a question, inspect code, or review execution trajectories.",
    ),
  );
  streamEl.append(emptyHero, streamColumn);

  stageEl.append(streamEl);

  const scroller = mountStreamScroller({
    viewport: streamEl,
    content: streamColumn,
    ...(labels?.jumpToLatest !== undefined
      ? { labels: { jumpToLatest: labels.jumpToLatest } }
      : {}),
  });
  bag.add(scroller);

  const turnNavigator = mountTurnNavigator({
    container: stageEl,
    viewport: streamEl,
    ...(labels?.conversationTurns
      ? { ariaLabel: labels.conversationTurns }
      : {}),
    ...(labels?.pendingActionLabel
      ? { pendingActionLabel: labels.pendingActionLabel }
      : {}),
    ...(labels?.turnLabel ? { turnLabel: labels.turnLabel } : {}),
  });
  bag.add(turnNavigator);

  const liveStatus = createElement(doc, "div", "aui-sr-only");
  liveStatus.setAttribute("role", "status");
  liveStatus.setAttribute("aria-live", "polite");
  liveStatus.setAttribute("aria-atomic", "true");
  const interactionsHost = createElement(doc, "div", "aui-interactions-stack");
  const composerHost = createElement(doc, "div");

  /** @type {HTMLElement[]} */
  const ownedChildren = [];
  if (!options.topbar) ownedChildren.push(topbar);
  ownedChildren.push(
    noticesHost,
    stageEl,
    liveStatus,
    interactionsHost,
    composerHost,
  );
  container.replaceChildren(...ownedChildren);

  /** @type {SessionKey | null} */
  let currentSessionKey = null;
  /** @type {SessionSnapshot | null} */
  let latestSessionSnapshot = null;
  /** @type {string | null} */
  let lastAnnouncedInteractionId = null;
  const timeFormat = new Intl.DateTimeFormat(
    doc.documentElement.lang || undefined,
    {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    },
  );
  /**
   * @param {number} when
   * @returns {HTMLTimeElement}
   */
  const createTimestampEl = (when) => {
    const date = new Date(when);
    const time = createElement(doc, "time", undefined, timeFormat.format(date));
    time.dateTime = date.toISOString();
    return time;
  };

  /**
   * @param {number} ms
   * @returns {string}
   */
  const formatTurnDurationLabel = (ms) => {
    const secs = Math.max(1, Math.round(ms / 1000));
    if (labels?.turnCompletedIn) {
      return labels.turnCompletedIn(secs);
    }
    if (/^zh\b/i.test(doc.documentElement.lang)) {
      const mins = Math.floor(secs / 60);
      const rem = secs % 60;
      const zhDuration =
        mins === 0
          ? `${secs} 秒`
          : rem === 0
            ? `${mins} 分`
            : `${mins} 分 ${rem} 秒`;
      return `已完成，用时 ${zhDuration}`;
    }
    const duration =
      secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}min ${secs % 60}s`;
    return `Completed in ${duration}`;
  };

  /** @type {Map<HTMLButtonElement, () => void>} */
  const copyBindings = new Map();
  /**
   * @param {() => string} getText
   * @returns {HTMLButtonElement}
   */
  const buildCopyButton = (getText) => {
    const copyLabel = labels?.copy ?? "Copy";
    const copiedLabel = labels?.copied ?? "Copied";
    const btn = createElement(doc, "button", "aui-btn aui-btn--ghost");
    btn.type = "button";
    setButtonIcon(btn, "copy", copyLabel);
    copyBindings.set(
      btn,
      bindCopyFeedback(btn, getText, false, labels, (copied) => {
        if (!bag.isDestroyed) {
          setButtonIcon(
            btn,
            copied ? "check" : "copy",
            copied ? copiedLabel : copyLabel,
          );
        }
      }),
    );
    return btn;
  };

  const projectionCache = createProcessProjectionCache();
  /** @type {Map<string, { root: HTMLElement; reasonShimmer?: HTMLSpanElement; reasonPreview?: HTMLSpanElement; reasonPreviewMirror?: HTMLSpanElement; body: HTMLElement; view: MarkdownDomView; userToggled?: boolean; lastExpandTools?: boolean; pendingMd?: { text: string; settled: boolean; rev: number; } | null; }>} */
  const mdViews = new Map();
  /** @type {Map<string, MountedToolCard>} */
  const toolViews = new Map();
  /** @type {Map<string, HTMLElement>} */
  const plainEls = new Map();
  /** @type {Map<string, MountedTurn>} */
  const turnEls = new Map();
  /** @type {Map<string, MountedProcessGroupDom>} */
  const groupDoms = new Map();
  /** @type {Map<string, HTMLElement>} */
  const settledEls = new Map();
  /** @type {Map<string, { readonly registrationKey: string | PendingInteraction; readonly card: MountedInteractionCard; }>} */
  const interactionEls = new Map();
  /** @type {Set<string>} */
  const loadingMoreTurnKeys = new Set();
  /** @type {Map<string, string>} */
  const loadMoreErrors = new Map();
  let prevInteractionCount = 0;
  let sessionSwitchGeneration = 0;
  let wasTurnActive = false;
  // A fast turn can start and settle between two animation frames.
  bag.add(
    store.onLifecycle((event) => {
      if (
        event.type === "session_selected" ||
        (event.type === "phase_changed" &&
          event.connectionPhase !== "connected")
      ) {
        wasTurnActive = false;
      } else if (
        event.type === "turn_started" &&
        event.sessionKey === currentSessionKey &&
        event.sessionKey === store.activeSessionKey &&
        store.connectionPhase === "connected"
      ) {
        wasTurnActive = true;
      }
    }),
  );

  /**
 * @typedef {{ readonly sessionKey: SessionKey; readonly phase: string; readonly activeTurnId: string | null | undefined; readonly items: SessionSnapshot["items"]; readonly turns: SessionSnapshot["turns"]; readonly notices: SessionSnapshot["notices"]; readonly pendingInteractions: SessionSnapshot["pendingInteractions"]; readonly settledInteractions: SessionSnapshot["settledInteractions"]; readonly truncatedTurnOutputs: SessionSnapshot["truncatedTurnOutputs"]; readonly historyGap: unknown; readonly workDetailsMode: string; readonly isHero: boolean; readonly latestPlanEntries: Extract< SessionSnapshot["items"][number], { readonly kind: "plan" } >["entries"]; }} RenderedTranscriptInputs
 */
  /** @type {RenderedTranscriptInputs | null} */
  let lastTranscriptInputs = null;

  const composerHeaderHost = createElement(doc, "div");
  const modeHost = createElement(doc, "div", "aui-composer__mode");
  const modelPicker = mountModelPicker(doc, labels, applyConfig, {
    onOpen: () =>
      configSessionKey
        ? options.onRequestModelCatalog?.(configSessionKey)
        : undefined,
  });
  bag.add(modelPicker);
  /**
   * @param {HTMLElement[]} [agentNodes]
   * @returns {void}
   */
  const reconcileComposerHeader = (agentNodes = []) => {
    /** @type {HTMLElement[]} */
    const allHeaderNodes = [];
    if (options.slots?.composerWorkspace) {
      allHeaderNodes.push(options.slots.composerWorkspace);
    }
    allHeaderNodes.push(...agentNodes);
    if (options.slots?.composerHeader) {
      allHeaderNodes.push(options.slots.composerHeader);
    }
    reconcileChildren(composerHeaderHost, allHeaderNodes);
  };
  reconcileComposerHeader();
  const composer = mountComposer({
    container: composerHost,
    heightVarTarget: container,
    store,
    getSessionKey: () => currentSessionKey,
    onSend: options.onSend,
    ...(options.onSteer !== undefined
      ? {
          onSteer: (sk, expectedTurnId) =>
            /** @type {(sessionKey: SessionKey, expectedTurnId?: string) => void} */ (options.onSteer)(
              sk,
              expectedTurnId ??
                latestSessionSnapshot?.activeTurnId ??
                undefined,
            ),
        }
      : {}),
    ...(options.onInterrupt !== undefined
      ? {
          onInterrupt: (sk, expectedTurnId) =>
            /** @type {(sessionKey: SessionKey, expectedTurnId?: string) => void} */ (options.onInterrupt)(
              sk,
              expectedTurnId ??
                latestSessionSnapshot?.activeTurnId ??
                undefined,
            ),
        }
      : {}),
    ...(options.composerActions !== undefined
      ? { actions: options.composerActions }
      : {}),
    ...(options.slashCommands !== undefined
      ? { slashCommands: options.slashCommands }
      : {}),
    ...(options.references !== undefined
      ? { references: options.references }
      : {}),
    slots: {
      header: composerHeaderHost,
      ...(options.slots?.composerAccessory
        ? { accessory: options.slots.composerAccessory }
        : {}),
      leading: modeHost,
      trailing: modelPicker.element,
    },
    ...(options.enablePromptQueue !== undefined
      ? { enablePromptQueue: options.enablePromptQueue }
      : {}),
    ...(options.allowImages !== undefined
      ? { allowImages: options.allowImages }
      : {}),
    ...(options.allowFiles !== undefined
      ? { allowFiles: options.allowFiles }
      : {}),
    ...(labels !== undefined ? { labels } : {}),
  });
  if (options.slots?.composerLeading)
    modeHost.after(options.slots.composerLeading);
  if (options.slots?.composerTrailing)
    modelPicker.element.before(options.slots.composerTrailing);
  bag.add(composer);

  bag.listen(sessionSelect, "change", () => {
    if (sessionSelect.value) store.selectSession(sessionSelect.value);
  });
  bag.listen(newBtn, "click", () => options.onNewSession?.());
  bag.listen(resetBtn, "click", () => {
    if (currentSessionKey) options.onResetSession?.(currentSessionKey);
  });
  bag.listen(reconnectBtn, "click", () => options.onReconnect?.());

  /**
   * @returns {void}
   */
  const clearRenderedMaps = () => {
    for (const entry of mdViews.values()) entry.view.destroy();
    for (const dispose of copyBindings.values()) dispose();
    copyBindings.clear();
    plainEls.clear();
    mdViews.clear();
    for (const card of toolViews.values()) card.destroy();
    toolViews.clear();
    turnEls.clear();
    for (const group of groupDoms.values()) {
      group.scroller?.destroy();
      clearTimeout(group.titleTimer);
    }
    groupDoms.clear();
    settledEls.clear();
    for (const entry of interactionEls.values()) entry.card.destroy();
    interactionEls.clear();
    loadingMoreTurnKeys.clear();
    loadMoreErrors.clear();
    lastTranscriptInputs = null;
  };

  /** @type {readonly SessionSummarySnapshot[] | null} */
  let lastRenderedSummaries = null;
  /** @type {SessionKey | null | undefined} */
  let lastRenderedActiveKey = undefined;

  /**
   * @param {readonly SessionSummarySnapshot[]} summaries
   * @param {SessionKey | null} activeKey
   * @returns {void}
   */
  const syncSessionDropdown = (
    summaries,
    activeKey,
  ) => {
    if (
      summaries === lastRenderedSummaries &&
      activeKey === lastRenderedActiveKey
    ) {
      return;
    }
    lastRenderedSummaries = summaries;
    lastRenderedActiveKey = activeKey;
    if (options.slots?.sessionIdentity) return;
    sessionSelect.replaceChildren();
    sessionSelect.hidden = summaries.length <= 1;
    const prefix = labels?.sessionOptionPrefix ?? "Session";
    summaries.forEach((s, idx) => {
      const opt = doc.createElement("option");
      opt.value = s.sessionKey;
      const pendingBadge =
        s.pendingInteractionCount > 0 ? ` (${s.pendingInteractionCount})` : "";
      opt.textContent = `${s.title ?? `${prefix} ${idx + 1}`}${pendingBadge}`;
      opt.selected = s.sessionKey === activeKey;
      sessionSelect.appendChild(opt);
    });
  };

  /** @type {Map<string, ConfigControlField>} */
  const configControls = new Map();
  /** @type {Set<string>} */
  const pendingConfigSessions = new Set();
  /** @type {SessionKey | null} */
  let configSessionKey = null;
  /** @type {readonly SessionConfigItem[]} */
  let lastConfigOptions = [];
  let lastConfigBusy = false;

  /** @type {Map<string, string | boolean>} */
  const renderedValues = new Map();

  /**
   * @param {string} id
   * @param {string | boolean} value
   * @returns {Promise<boolean>}
   */
  async function applyConfig(
    id,
    value,
  ) {
    const key = configSessionKey;
    if (!key || pendingConfigSessions.has(key) || !options.onSetConfigOption)
      return false;
    pendingConfigSessions.add(key);
    syncConfigControls(store.getSessionSnapshot(key));
    try {
      await options.onSetConfigOption(key, id, value);
      return (
        !bag.isDestroyed &&
        configSessionKey === key &&
        store
          .getSessionSnapshot(key)
          ?.configOptions.find((cfg) => cfg.id === id)?.currentValue === value
      );
    } catch {
      return false;
    } finally {
      pendingConfigSessions.delete(key);
      if (!bag.isDestroyed && configSessionKey === key)
        syncConfigControls(store.getSessionSnapshot(key));
    }
  }

  /**
   * @returns {void}
   */
  const destroyConfigFields = () => {
    for (const field of configControls.values()) {
      field.dispose?.();
      field.root.remove();
    }
    configControls.clear();
  };
  bag.add(destroyConfigFields);

  /**
   * @param {SessionKey | null} nextKey
   * @returns {void}
   */
  const resetConfigUi = (nextKey) => {
    modelPicker.close();
    destroyConfigFields();
    reconcileComposerHeader([]);
    modeHost.replaceChildren();
    modelPicker.update([], false);
    renderedValues.clear();
    configHost.replaceChildren();
    configSessionKey = nextKey;
  };

  /**
   * @param {SessionSnapshot | null} session
   * @returns {void}
   */
  const syncConfigControls = (session) => {
    const hasReadOnlyOptions = Boolean(
      session?.configOptions.some((cfg) => cfg.readOnly === true),
    );
    if ((!options.onSetConfigOption && !hasReadOnlyOptions) || !session) {
      resetConfigUi(null);
      lastConfigOptions = [];
      lastConfigBusy = false;
      return;
    }

    const key = session.sessionKey;
    const cfgList = session.configOptions;
    const draft = session.composer;
    const busy =
      pendingConfigSessions.has(key) || draft.pendingConfigIds.length > 0;

    if (
      key === configSessionKey &&
      busy === lastConfigBusy &&
      cfgList.length === lastConfigOptions.length &&
      cfgList.every((c, i) => {
        const prev = lastConfigOptions[i];
        const eff = draft.optimisticConfigValues[c.id] ?? c.currentValue;
        return c === prev && renderedValues.get(c.id) === eff;
      })
    ) {
      return;
    }

    const focused =
      key === configSessionKey &&
      (configHost.contains(doc.activeElement) ||
        composerHeaderHost.contains(doc.activeElement) ||
        modeHost.contains(doc.activeElement))
        ? (/** @type {HTMLElement} */ (doc.activeElement))
        : null;

    if (configSessionKey !== key) resetConfigUi(key);
    lastConfigOptions = cfgList;
    lastConfigBusy = busy;
    const busyAttr = String(busy);
    configHost.setAttribute("aria-busy", busyAttr);

    /**
     * @param {SessionConfigItem} cfg
     * @param {HTMLElement} parent
     * @param {boolean} isReadOnly
     * @returns {ConfigControlField}
     */
    const createField = (
      cfg,
      parent,
      isReadOnly,
    ) => {
      if (isReadOnly) {
        const pill = createElement(
          doc,
          "span",
          "aui-badge aui-composer__readonly-pill",
        );
        pill.dataset["configId"] = cfg.id;
        pill.dataset["readonly"] = "true";
        return {
          type: cfg.type,
          readOnly: true,
          root: pill,
          trigger: null,
          labelEl: null,
          menu: null,
          input: null,
          caption: null,
          config: cfg,
          lastRenderedValue: cfg.currentValue,
        };
      }
      if (cfg.type === "select") {
        const root = createElement(doc, "div", "aui-composer__select");
        root.dataset["configId"] = cfg.id;
        const trigger = createElement(
          doc,
          "button",
          "aui-btn aui-btn--ghost aui-composer__select-trigger",
        );
        trigger.type = "button";
        const labelEl = createElement(
          doc,
          "span",
          "aui-composer__select-label",
        );
        trigger.append(
          labelEl,
          createIcon({ name: "chevron-down", doc, size: 12 }),
        );
        root.appendChild(trigger);

        const menu = createElement(doc, "div", "aui-root aui-menu");
        menu.setAttribute("focusgroup", "menu nomemory");
        menu.hidden = true;
        menu.dataset["configMenu"] = cfg.id;
        container.appendChild(menu);

        /** @type {ConfigControlField | undefined} */
        let fieldRef;
        const menuBehavior = bindMenuBehavior({
          trigger,
          menu,
          side: parent === configHost ? "bottom" : "top",
          align: "start",
          sheetOnCoarsePointer: false,
          onSelect: (selectedEl) => {
            if (
              bag.isDestroyed ||
              !trigger.isConnected ||
              !fieldRef ||
              configControls.get(cfg.id) !== fieldRef
            ) {
              return;
            }
            const nextVal = selectedEl.dataset["value"];
            if (
              nextVal === undefined ||
              nextVal === String(fieldRef.lastRenderedValue)
            ) {
              return;
            }
            void applyConfig(cfg.id, nextVal);
          },
        });

        /** @type {ConfigControlField} */
        const field = {
          type: "select",
          readOnly: false,
          root,
          trigger,
          labelEl,
          menu,
          input: null,
          caption: null,
          dispose: () => {
            menuBehavior.destroy();
            menu.remove();
          },
          config: cfg,
          lastRenderedValue: cfg.currentValue,
        };
        fieldRef = field;
        return field;
      }

      const input = createElement(doc, "input");
      input.type = "checkbox";
      const root = createElement(doc, "label", "aui-session__controls");
      const caption = doc.createTextNode("");
      root.append(input, caption);
      /** @type {ConfigControlField} */
      const field = {
        type: "boolean",
        readOnly: false,
        root,
        trigger: null,
        labelEl: null,
        menu: null,
        input,
        caption,
        config: cfg,
        lastRenderedValue: cfg.currentValue,
      };
      input.addEventListener("change", async () => {
        if (
          bag.isDestroyed ||
          !input.isConnected ||
          configControls.get(cfg.id) !== field
        )
          return;
        const next = input.checked;
        if (
          !(await applyConfig(cfg.id, next)) &&
          configControls.get(cfg.id) === field
        ) {
          input.checked = Boolean(field.lastRenderedValue);
        }
      });
      return field;
    };

    /** @type {HTMLElement[]} */
    const agentNodes = [];
    /** @type {Map<HTMLElement, HTMLElement[]>} */
    const fieldsByHost = new Map([
      [composerHeaderHost, agentNodes],
      [configHost, []],
      [modeHost, []],
    ]);
    /** @type {ModelPickerField[]} */
    const pickerFields = [];
    renderedValues.clear();
    /** @type {Set<string>} */
    const liveIds = new Set();

    for (const cfg of cfgList) {
      if (
        cfg.type !== "boolean" &&
        !(cfg.type === "select" && cfg.options && cfg.options.length > 0)
      ) {
        continue;
      }
      const isReadOnly = Boolean(cfg.readOnly) || !options.onSetConfigOption;
      if (!options.onSetConfigOption && !cfg.readOnly) {
        continue;
      }
      const normalizedCfg =
        isReadOnly && !cfg.readOnly ? { ...cfg, readOnly: true } : cfg;
      const isModel = isModelConfigOption(normalizedCfg);
      const inPicker =
        normalizedCfg.type === "select" &&
        (isModel || isEffortConfigOption(normalizedCfg));
      const effectiveValue =
        draft.optimisticConfigValues[normalizedCfg.id] ??
        normalizedCfg.currentValue;
      renderedValues.set(normalizedCfg.id, effectiveValue);
      const label = labels?.configLabel?.(normalizedCfg) ?? normalizedCfg.name;
      if (inPicker) {
        pickerFields.push({
          config: normalizedCfg,
          isModel,
          value: String(effectiveValue),
          label,
        });
        continue;
      }
      const parent = isAgentConfigOption(normalizedCfg)
        ? composerHeaderHost
        : isModeConfigOption(normalizedCfg)
          ? modeHost
          : configHost;
      const nodes = /** @type {HTMLElement[]} */ (fieldsByHost.get(parent));
      let field = configControls.get(normalizedCfg.id);
      const prevCfg = field?.config;
      if (
        !field ||
        field.type !== normalizedCfg.type ||
        field.readOnly !== isReadOnly ||
        field.root.parentElement !== parent
      ) {
        field?.dispose?.();
        field?.root.remove();
        field = createField(normalizedCfg, parent, isReadOnly);
        configControls.set(normalizedCfg.id, field);
      }
      liveIds.add(normalizedCfg.id);
      const changed =
        prevCfg !== normalizedCfg || field.lastRenderedValue !== effectiveValue;
      field.config = normalizedCfg;
      field.lastRenderedValue = effectiveValue;

      if (changed) {
        if (field.readOnly) {
          const displayValue =
            normalizedCfg.type === "select"
              ? ((normalizedCfg.options ?? []).find(
                  (c) => c.id === String(effectiveValue),
                )?.name ?? String(effectiveValue))
              : `${label}: ${effectiveValue ? "On" : "Off"}`;
          field.root.textContent = displayValue;
          field.root.title = `${label}: ${displayValue}`;
          field.root.setAttribute("aria-label", field.root.title);
        } else if (
          normalizedCfg.type === "select" &&
          field.trigger &&
          field.labelEl &&
          field.menu
        ) {
          const choices = normalizedCfg.options ?? [];
          const selectedChoice = choices.find(
            (c) => c.id === String(effectiveValue),
          );
          const displayValue = selectedChoice?.name ?? String(effectiveValue);
          field.labelEl.textContent = displayValue;
          field.trigger.setAttribute("aria-label", `${label}: ${displayValue}`);
          field.trigger.title = selectedChoice?.description
            ? `${displayValue} — ${selectedChoice.description}`
            : `${label}: ${displayValue}`;
          if (field.menu.getAttribute("aria-label") !== label) {
            field.menu.setAttribute("aria-label", label);
          }
          /** @type {Map<string, HTMLButtonElement>} */
          const existingById = new Map();
          for (const child of Array.from(field.menu.children)) {
            if (child.tagName === "BUTTON") {
              const btn = /** @type {HTMLButtonElement} */ (child);
              const val = btn.dataset["value"];
              if (val !== undefined) existingById.set(val, btn);
            }
          }
          const nextMenuItems = choices.map((choice) => {
            let itemBtn = existingById.get(choice.id);
            if (!itemBtn) {
              itemBtn = createElement(doc, "button", "aui-menu__item");
              itemBtn.type = "button";
              itemBtn.dataset["value"] = choice.id;
              itemBtn.setAttribute("role", "menuitemradio");
              itemBtn.append(
                createElement(doc, "span", "aui-menu__label", choice.name),
                createIcon({ doc, name: "check", size: 14 }),
              );
            } else {
              const labelSpan =
                /** @type {HTMLElement | null} */ (itemBtn.querySelector(".aui-menu__label"));
              if (labelSpan) {
                if (labelSpan.textContent !== choice.name) {
                  labelSpan.textContent = choice.name;
                }
              } else {
                itemBtn.replaceChildren(
                  createElement(doc, "span", "aui-menu__label", choice.name),
                  createIcon({ doc, name: "check", size: 14 }),
                );
              }
            }
            const checkedStr = String(choice.id === String(effectiveValue));
            if (itemBtn.getAttribute("aria-checked") !== checkedStr) {
              itemBtn.setAttribute("aria-checked", checkedStr);
            }
            const nextTitle = choice.description ?? "";
            if (nextTitle) {
              if (itemBtn.title !== nextTitle) itemBtn.title = nextTitle;
            } else if (itemBtn.hasAttribute("title")) {
              itemBtn.removeAttribute("title");
            }
            return itemBtn;
          });
          reconcileChildren(field.menu, nextMenuItems);
        } else if (field.input) {
          field.input.setAttribute("aria-label", label);
          if (field.caption) field.caption.data = label;
          field.input.checked = Boolean(effectiveValue);
        }
      }
      if (field.trigger) {
        field.trigger.disabled = busy;
        field.trigger.setAttribute("aria-disabled", busyAttr);
      }
      if (field.input) {
        field.input.setAttribute("aria-disabled", busyAttr);
      }
      nodes.push(field.root);
    }

    for (const [id, field] of [...configControls]) {
      if (!liveIds.has(id)) {
        field.dispose?.();
        field.root.remove();
        configControls.delete(id);
      }
    }

    reconcileComposerHeader(agentNodes);
    reconcileChildren(configHost, /** @type {HTMLElement[]} */ (fieldsByHost.get(configHost)));
    reconcileChildren(modeHost, /** @type {HTMLElement[]} */ (fieldsByHost.get(modeHost)));
    modelPicker.update(pickerFields, busy);

    if (focused && focused.isConnected && doc.activeElement !== focused) {
      focused.focus({ preventScroll: true });
    }
  };

  /** @type {Map<string, HTMLElement>} */
  const noticeBanners = new Map();
  const earlierNoticesDetails = createElement(doc, "details");
  const earlierNoticesSummary = createElement(doc, "summary");
  const earlierNoticesList = createElement(doc, "ul");
  earlierNoticesDetails.hidden = true;
  earlierNoticesDetails.append(earlierNoticesSummary, earlierNoticesList);
  noticesHost.appendChild(earlierNoticesDetails);
  /** @type {readonly SessionNoticeItem[]} */
  let earlierNoticesItems = [];
  bag.listen(earlierNoticesDetails, "toggle", () => {
    earlierNoticesList.replaceChildren(
      ...(earlierNoticesDetails.open
        ? earlierNoticesItems.map((n) =>
            createElement(doc, "li", undefined, n.text),
          )
        : []),
    );
  });

  /**
   * @param {readonly SessionNoticeItem[]} rawNotices
   * @param {boolean} hasTurns
   * @returns {void}
   */
  const syncNotices = (
    rawNotices,
    hasTurns,
  ) => {
    const filtered = rawNotices.filter(
      (n) => n.turnId === undefined && (!hasTurns || n.tone !== "info"),
    );
    const older = filtered.slice(0, -3);
    if (
      older.length !== earlierNoticesItems.length ||
      older.some((n, idx) => n.id !== earlierNoticesItems[idx]?.id)
    ) {
      earlierNoticesItems = older;
      earlierNoticesDetails.hidden = older.length === 0;
      earlierNoticesSummary.textContent = labels?.earlierNotices
        ? labels.earlierNotices(older.length)
        : `Earlier notices (${older.length})`;
      if (earlierNoticesDetails.open) {
        earlierNoticesList.replaceChildren(
          ...older.map((n) => createElement(doc, "li", undefined, n.text)),
        );
      }
    }
    const recent = filtered.slice(-3);
    const keepIds = new Set(recent.map((n) => n.id));
    for (const [id, el] of [...noticeBanners]) {
      if (!keepIds.has(id)) {
        el.remove();
        noticeBanners.delete(id);
      }
    }
    for (const notice of recent) {
      let el = noticeBanners.get(notice.id);
      if (!el) {
        el = createElement(doc, "div", "aui-banner", notice.text);
        noticeBanners.set(notice.id, el);
        noticesHost.appendChild(el);
      } else if (el.textContent !== notice.text) {
        el.textContent = notice.text;
      }
      el.dataset["tone"] = notice.tone;
      el.setAttribute("role", notice.tone === "error" ? "alert" : "status");
    }
  };

  /**
   * @param {HTMLElement} body
   * @returns {MarkdownDomView}
   */
  const mountMdView = (body) =>
    createMarkdownDomView({
      container: body,
      ...(options.markdownDelegates !== undefined
        ? { delegates: options.markdownDelegates }
        : {}),
      ...(labels !== undefined ? { labels } : {}),
    });

  /**
   * @param {string} id
   * @param {readonly { readonly status: string; readonly content: string }[]} entries
   * @param {boolean} dirty
   * @returns {HTMLElement}
   */
  const renderPlanBanner = (
    id,
    entries,
    dirty,
  ) => {
    let el = plainEls.get(id);
    const isNew = !el;
    if (!el) {
      el = createElement(doc, "ul", "aui-banner");
      plainEls.set(id, el);
    }
    if (isNew || dirty) {
      el.replaceChildren(
        ...entries.map((e) =>
          createElement(doc, "li", undefined, `[${e.status}] ${e.content}`),
        ),
      );
    }
    return el;
  };

  /**
   * @param {ProcessGroup} group
   * @param {ReadonlySet<string> | undefined} dirtyItems
   * @param {boolean} structureDirty
   * @param {Set<string>} seenItemIds
   * @param {boolean} flat
   * @returns {HTMLElement}
   */
  const renderProcessGroup = (
    group,
    dirtyItems,
    structureDirty,
    seenItemIds,
    flat,
  ) => {
    let gDom = groupDoms.get(group.key);
    if (!gDom) {
      const details = createElement(doc, "details", "aui-process-group");
      details.dataset["groupKey"] = group.key;
      const bar = createElement(doc, "summary", "aui-process-group__bar");
      const leading = createElement(doc, "span", "aui-process-group__leading");
      const icon = createElement(doc, "span", "aui-process-group__icon");
      leading.append(icon, createIcon({ name: "chevron-down", doc }));
      const shimmer = createTextShimmer({
        doc,
        text: groupLabel(group, labels, presentation?.work.hideDetails),
        active: group.isStreaming,
      });
      bar.append(leading, shimmer.element);
      details.id = `aui-process-${++nextProcessId}`;
      const itemsHost = createElement(doc, "div", "aui-process-group__items");
      const viewport = createElement(doc, "div", "aui-process-group__viewport");
      viewport.append(itemsHost);
      details.append(bar, viewport);

      /** @type {MountedProcessGroupDom} */
      const created = {
        details,
        icon,
        shimmer,
        itemsHost,
        userToggled: false,
        lastTitleAt: Date.now(),
      };
      bar.addEventListener("click", () => {
        created.userToggled = true;
      });
      details.addEventListener("toggle", () => {
        if (
          !details.open ||
          !details.isConnected ||
          details.dataset["flat"] === "true"
        ) {
          return;
        }
        const live = created.shimmer.element.dataset["active"] === "true";
        if (!created.scroller) {
          if (!live) viewport.scrollTop = 0;
          created.scroller = createStreamScroller({
            viewport,
            content: itemsHost,
            initialPinned: live,
            thresholdPx: 1,
          });
        } else if (live) {
          created.scroller.pinToBottom("instant");
        } else {
          viewport.scrollTop = 0;
        }
        created.scroller.notifyContentGrew();
      });
      gDom = created;
      groupDoms.set(group.key, gDom);
    }

    const category = group.isStreaming
      ? group.activeActivity?.category
      : group.categoryCounts[0]?.category;
    const iconName = category ? (activityIcons[category] ?? "list") : "think";
    if (gDom.iconName !== iconName) {
      gDom.icon.replaceChildren(createIcon({ name: iconName, doc }));
      gDom.iconName = iconName;
    }
    const work = presentation?.work ?? DEFAULT_WORK_DETAILS;
    const mode = work.id;
    if (gDom.details.dataset["mode"] !== mode)
      gDom.details.dataset["mode"] = mode;
    const title = groupLabel(group, labels, work.hideDetails);
    if (gDom.pendingTitle !== title || !group.isStreaming) {
      clearTimeout(gDom.titleTimer);
      gDom.pendingTitle = undefined;
    }
    if (
      gDom.shimmer.element.textContent !== title &&
      gDom.pendingTitle !== title
    ) {
      const mountedGroup = gDom;
      const applyTitle = () => {
        mountedGroup.pendingTitle = undefined;
        mountedGroup.shimmer.setText(title);
        mountedGroup.lastTitleAt = Date.now();
      };
      const delay = group.isStreaming
        ? 150 - (Date.now() - gDom.lastTitleAt)
        : 0;
      if (delay > 0) {
        gDom.pendingTitle = title;
        gDom.titleTimer = setTimeout(applyTitle, delay);
      } else applyTitle();
    }
    gDom.shimmer.setActive(group.isStreaming);
    if (gDom.details.dataset["flat"] !== String(flat)) {
      gDom.details.dataset["flat"] = String(flat);
      gDom.userToggled = false;
    }
    if (!gDom.userToggled) gDom.details.open = flat;

    for (const item of group.items) {
      seenItemIds.add(item.id);
      const itemDirty =
        structureDirty || !dirtyItems || dirtyItems.has(item.id);
      if (item.kind === "message") {
        let entry = mdViews.get(item.id);
        const isNew = !entry;
        if (!entry) {
          const root = createElement(
            doc,
            "details",
            "aui-msg aui-msg--thought",
          );
          const summary = createElement(
            doc,
            "summary",
            "aui-process-group__bar",
          );
          const leading = createElement(
            doc,
            "span",
            "aui-process-group__leading",
          );
          const icon = createElement(doc, "span", "aui-process-group__icon");
          icon.append(createIcon({ name: "think", doc }));
          leading.append(icon, createIcon({ name: "chevron-down", doc }));

          const titleText = labels?.reasoning ?? "Think";
          const reasonShimmer = createElement(
            doc,
            "span",
            "aui-shimmer aui-reasoning__shimmer",
          );
          reasonShimmer.dataset["active"] = "false";

          const realContent = createElement(
            doc,
            "span",
            "aui-shimmer__content aui-reasoning__content",
          );
          const title = createElement(
            doc,
            "span",
            "aui-reasoning__title",
            titleText,
          );
          const sep = createElement(doc, "span", "aui-reasoning__sep");
          sep.dataset["shimmerDecoration"] = "";
          sep.setAttribute("aria-hidden", "true");
          const reasonPreviewWrap = createElement(
            doc,
            "span",
            "aui-reasoning__preview",
          );
          const reasonPreview = createElement(
            doc,
            "span",
            "aui-reasoning__preview-text",
          );
          reasonPreviewWrap.appendChild(reasonPreview);
          realContent.append(title, sep, reasonPreviewWrap);

          const decoration = createElement(
            doc,
            "span",
            "aui-shimmer__decoration",
          );
          decoration.setAttribute("aria-hidden", "true");
          decoration.inert = true;
          const sweep = createElement(doc, "span", "aui-shimmer__sweep");
          const mirrorContent = createElement(
            doc,
            "span",
            "aui-shimmer__content aui-shimmer__highlight aui-reasoning__content",
          );
          const mirrorTitle = createElement(
            doc,
            "span",
            "aui-shimmer__text aui-reasoning__title",
          );
          mirrorTitle.dataset["shimmerText"] = titleText;
          const mirrorSep = createElement(doc, "span", "aui-reasoning__sep");
          mirrorSep.dataset["shimmerDecoration"] = "";
          const mirrorPreviewWrap = createElement(
            doc,
            "span",
            "aui-reasoning__preview",
          );
          const reasonPreviewMirror = createElement(
            doc,
            "span",
            "aui-shimmer__text aui-reasoning__preview-text",
          );
          mirrorPreviewWrap.appendChild(reasonPreviewMirror);
          mirrorContent.append(mirrorTitle, mirrorSep, mirrorPreviewWrap);
          sweep.appendChild(mirrorContent);
          decoration.appendChild(sweep);
          reasonShimmer.append(realContent, decoration);

          summary.append(leading, reasonShimmer);
          root.append(summary);
          root.dataset["role"] = "thought";
          const body = createElement(doc, "div", "aui-md--compact");
          root.appendChild(body);
          const createdEntry = {
            root,
            reasonShimmer,
            reasonPreview,
            reasonPreviewMirror,
            body,
            view: mountMdView(body),
            userToggled: false,
            lastExpandTools: Boolean(work.expandTools),
            pendingMd: /** @type {{ text: string; settled: boolean; rev: number; } | null} */ (null),
          };
          summary.addEventListener("click", () => {
            createdEntry.userToggled = true;
          });
          root.addEventListener("toggle", () => {
            if (root.open && createdEntry.pendingMd) {
              const p = createdEntry.pendingMd;
              createdEntry.pendingMd = null;
              createdEntry.view.updateText(p.text, p.settled, p.rev);
            }
          });
          entry = createdEntry;
          mdViews.set(item.id, entry);
        }
        if (entry.root.parentElement !== gDom.itemsHost) {
          gDom.itemsHost.appendChild(entry.root);
        }
        const running =
          group.isStreaming && item === group.items.at(-1) && item.streaming;
        const detailsEl = /** @type {HTMLDetailsElement} */ (entry.root);
        const expandByDefault = Boolean(work.expandTools);
        if (entry.lastExpandTools !== expandByDefault) {
          entry.lastExpandTools = expandByDefault;
          entry.userToggled = false;
        }
        if (!entry.userToggled && detailsEl.open !== expandByDefault) {
          detailsEl.open = expandByDefault;
        }
        if (entry.reasonShimmer) {
          entry.reasonShimmer.dataset["active"] = running ? "true" : "false";
        }
        const state = `${mode}:${running}`;
        if (
          isNew ||
          itemDirty ||
          entry.root.dataset["presentation"] !== state
        ) {
          const text = reasoningDisplayText(item.text);
          entry.root.hidden = !text.trim();
          const rawPreview = running
            ? latestCompletedParagraphFirstLine(text)
            : (text.split("\n", 1)[0] ?? "");
          const cleanPreview = rawPreview.replaceAll("**", "").trim();
          const showPreview =
            Boolean(cleanPreview) && (running || !Boolean(work.hideDetails));
          if (/** @type {HTMLSpanElement} */ (entry.reasonPreview).textContent !== cleanPreview) {
            /** @type {HTMLSpanElement} */ (entry.reasonPreview).textContent = cleanPreview;
          }
          if (entry.reasonPreviewMirror) {
            entry.reasonPreviewMirror.dataset["shimmerText"] = cleanPreview;
          }
          entry.root.dataset["preview"] = showPreview ? "true" : "false";
          entry.root.dataset["running"] = String(running);
          entry.root.dataset["presentation"] = state;
          if (detailsEl.open) {
            entry.pendingMd = null;
            entry.view.updateText(text, !running, item.contentRevision);
          } else {
            entry.pendingMd = {
              text,
              settled: !running,
              rev: item.contentRevision,
            };
          }
        }
      } else if (item.kind === "plan") {
        const pEl = renderPlanBanner(item.id, item.entries, itemDirty);
        if (pEl.parentElement !== gDom.itemsHost) {
          gDom.itemsHost.appendChild(pEl);
        }
      } else {
        let tc = toolViews.get(item.id);
        if (!tc) {
          tc = createToolCard({
            doc,
            item,
            defaultOpen: Boolean(work.expandTools),
            ...(labels !== undefined ? { labels } : {}),
          });
          toolViews.set(item.id, tc);
        } else if (itemDirty) {
          tc.update(item);
        }
        if (tc.element.parentElement !== gDom.itemsHost) {
          gDom.itemsHost.appendChild(tc.element);
        }
      }
    }

    return gDom.details;
  };

  /**
   * @param {TurnEntry} entry
   * @param {ProjectedTurn | null} turn
   * @param {ReadonlySet<string> | undefined} dirtyItems
   * @param {boolean} structureDirty
   * @param {Set<string>} seenIds
   * @param {Set<string>} seenGroupKeys
   * @returns {HTMLElement}
   */
  const renderTurnEntry = (
    entry,
    turn,
    dirtyItems,
    structureDirty,
    seenIds,
    seenGroupKeys,
  ) => {
    if (entry.kind === "process-group") {
      const work = presentation?.work ?? DEFAULT_WORK_DETAILS;
      seenGroupKeys.add(entry.key);
      return renderProcessGroup(
        entry,
        dirtyItems,
        structureDirty,
        seenIds,
        Boolean(
          work.expandTools ||
          (work.expandRunning &&
            Boolean(
              turn?.isStreaming ||
              turn?.status === "running" ||
              turn?.status === "dispatched",
            )),
        ),
      );
    }
    if (entry.kind === "gap") {
      const gap = entry.item;
      seenIds.add(gap.id);
      let el = plainEls.get(gap.id);
      if (!el) {
        el = createElement(doc, "div", "aui-banner");
        plainEls.set(gap.id, el);
      }
      el.textContent = (
        labels?.historyOmitted ?? "{count} earlier items omitted."
      ).replace("{count}", String(gap.omittedItems || gap.omittedEvents));
      return el;
    }
    if (entry.kind === "notice") {
      const n = entry.item;
      seenIds.add(n.id);
      let el = plainEls.get(n.id);
      if (!el) {
        el = createElement(doc, "div", "aui-banner");
        plainEls.set(n.id, el);
      }
      el.dataset["tone"] = n.tone;
      el.setAttribute("role", n.tone === "error" ? "alert" : "status");
      el.textContent = n.text;
      return el;
    }
    if (entry.kind === "plan") {
      const p = entry.item;
      seenIds.add(p.id);
      return renderPlanBanner(
        p.id,
        p.entries,
        structureDirty || !dirtyItems || dirtyItems.has(p.id),
      );
    }
    if (entry.kind === "user") {
      const u = entry.item;
      seenIds.add(u.id);
      const itemDirty = structureDirty || !dirtyItems || dirtyItems.has(u.id);
      let el = plainEls.get(u.id);
      const isNew = !el;
      if (!el) {
        el = createElement(doc, "div", "aui-msg aui-msg--user");
        el.dataset["role"] = "user";
        plainEls.set(u.id, el);
      }
      if (isNew || itemDirty) {
        el.replaceChildren();
        if (u.attachments && u.attachments.length > 0) {
          const strip = createElement(doc, "div", "aui-msg__attachments");
          for (const att of u.attachments) {
            if (att.previewUrl) {
              const img = createElement(doc, "img", "aui-msg__thumb");
              img.src = att.previewUrl;
              img.alt = att.name;
              strip.appendChild(img);
            } else {
              const chip = createElement(doc, "span", "aui-msg__file-chip");
              chip.append(
                createIcon({
                  name: att.kind === "file" ? "file" : "image",
                  doc,
                  size: 14,
                }),
                createElement(doc, "span", "aui-msg__file-name", att.name),
                createElement(
                  doc,
                  "span",
                  "aui-msg__file-size",
                  formatCompactAttachmentBytes(att.byteLength),
                ),
              );
              strip.appendChild(chip);
            }
          }
          if (strip.childElementCount > 0) el.appendChild(strip);
        }
        if (u.text.length > 0) {
          el.appendChild(createElement(doc, "div", "aui-msg__bubble", u.text));
          const footer = createElement(doc, "footer", "aui-msg__footer");
          if (turn?.startedAt !== undefined) {
            footer.appendChild(createTimestampEl(turn.startedAt));
          }
          footer.appendChild(buildCopyButton(() => u.text));
          el.appendChild(footer);
        }
      }
      return el;
    }
    const msg = entry.item;
    seenIds.add(msg.id);
    const itemDirty = structureDirty || !dirtyItems || dirtyItems.has(msg.id);
    let mdEntry = mdViews.get(msg.id);
    const isNew = !mdEntry;
    if (!mdEntry) {
      const root = createElement(doc, "div", "aui-msg aui-msg--assistant");
      root.dataset["role"] = "assistant";
      const body = createElement(doc, "div");
      root.appendChild(body);
      mdEntry = { root, body, view: mountMdView(body) };
      mdViews.set(msg.id, mdEntry);
    }
    if (isNew || itemDirty) {
      mdEntry.view.updateText(msg.text, !msg.streaming, msg.contentRevision);
    }
    return mdEntry.root;
  };

  /**
   * @param {string | null | undefined} phase
   * @returns {boolean}
   */
  const isTurnActivePhase = (phase) =>
    phase === "starting" || phase === "running" || phase === "requires_action";

  /**
   * @param {SessionSnapshot | null} session
   * @param {ConnectionPhase} connPhase
   * @param {readonly SessionSummarySnapshot[]} summaries
   * @param {SessionKey | null} activeKey
   * @param {ReadonlySet<string>} [dirtyItems]
   * @param {boolean} [sessionChromeDirty]
   * @returns {void}
   */
  const renderActiveSession = (
    session,
    connPhase,
    summaries,
    activeKey,
    dirtyItems,
    sessionChromeDirty = true,
  ) => {
    const switched = currentSessionKey !== (session?.sessionKey ?? null);
    const previousTurn = latestSessionSnapshot?.turns.at(-1);
    if (switched) {
      sessionSwitchGeneration += 1;
      liveStatus.textContent = "";
      lastAnnouncedInteractionId = null;
      clearRenderedMaps();
      interactionsHost.replaceChildren();
      prevInteractionCount = 0;
    }
    latestSessionSnapshot = session;
    currentSessionKey = session?.sessionKey ?? null;
    syncSessionDropdown(summaries, activeKey);

    reconnectBtn.hidden = !(options.onReconnect && connPhase === "error");

    if (!session) {
      wasTurnActive = false;
      const nextBadgeText = labels?.connectionLabel
        ? labels.connectionLabel(connPhase)
        : connPhase;
      if (phaseBadge.textContent !== nextBadgeText) {
        phaseBadge.textContent = nextBadgeText;
      }
      if (phaseBadge.dataset["status"] !== connPhase) {
        phaseBadge.dataset["status"] = connPhase;
      }
      resetBtn.hidden = true;
      clearRenderedMaps();
      syncConfigControls(null);
      for (const el of noticeBanners.values()) el.remove();
      noticeBanners.clear();
      earlierNoticesItems = [];
      earlierNoticesDetails.hidden = true;
      earlierNoticesDetails.open = false;
      streamColumn.replaceChildren();
      emptyHero.hidden = false;
      if (container.dataset["empty"] !== "true") {
        container.dataset["empty"] = "true";
      }
      liveStatus.textContent = "";
      lastAnnouncedInteractionId = null;
      interactionsHost.replaceChildren();
      prevInteractionCount = 0;
      turnNavigator.update([]);
      presentation?.update(stageEl, null);
      composer.sync(null, null, { hero: true });
      return;
    }

    const transitionedFromActiveTurnToIdle =
      !switched &&
      wasTurnActive &&
      session.phase === "idle" &&
      session.turns.at(-1)?.status !== "cancelled";
    wasTurnActive =
      connPhase === "connected" && isTurnActivePhase(session.phase);

    const connectionLost =
      connPhase === "error" || connPhase === "reconnecting";
    const nextBadgeText = connectionLost
      ? (labels?.connectionLabel?.(connPhase) ??
        DEFAULT_CONNECTION_LABELS[connPhase] ??
        connPhase)
      : (labels?.phaseLabel?.(session.phase) ??
        DEFAULT_PHASE_LABELS[session.phase] ??
        session.phase);
    const nextBadgeStatus = connectionLost ? connPhase : session.phase;
    if (phaseBadge.textContent !== nextBadgeText) {
      phaseBadge.textContent = nextBadgeText;
    }
    if (phaseBadge.dataset["status"] !== nextBadgeStatus) {
      phaseBadge.dataset["status"] = nextBadgeStatus;
    }
    const nextResetHidden = !(
      options.onResetSession &&
      (session.phase === "cancelling" || session.phase === "error")
    );
    if (resetBtn.hidden !== nextResetHidden) {
      resetBtn.hidden = nextResetHidden;
    }

    const work = presentation?.work ?? DEFAULT_WORK_DETAILS;
    const historyGapRef = (
      /** @type {SessionSnapshot & { readonly historyGap?: unknown }} */ (session)
    ).historyGap;
    const transcriptUnchanged =
      !switched &&
      lastTranscriptInputs !== null &&
      (!dirtyItems || dirtyItems.size === 0) &&
      lastTranscriptInputs.sessionKey === session.sessionKey &&
      lastTranscriptInputs.phase === session.phase &&
      lastTranscriptInputs.activeTurnId === session.activeTurnId &&
      lastTranscriptInputs.items === session.items &&
      lastTranscriptInputs.turns === session.turns &&
      lastTranscriptInputs.notices === session.notices &&
      lastTranscriptInputs.pendingInteractions ===
        session.pendingInteractions &&
      lastTranscriptInputs.settledInteractions ===
        session.settledInteractions &&
      lastTranscriptInputs.truncatedTurnOutputs ===
        session.truncatedTurnOutputs &&
      lastTranscriptInputs.historyGap === historyGapRef &&
      lastTranscriptInputs.workDetailsMode === work.id;

    if (transcriptUnchanged && lastTranscriptInputs) {
      if (!dirtyItems || sessionChromeDirty) {
        syncConfigControls(session);
      }
      const activeAgentOpt = session.configOptions.find(isAgentConfigOption);
      composer.sync(session.composer, session.phase, {
        hero: lastTranscriptInputs.isHero,
        canSend: !connectionLost,
        canSteer: Boolean(session.canSteer),
        activeTurnId: session.activeTurnId,
        workspaceKey: session.cwd ?? "",
        agentId:
          activeAgentOpt !== undefined
            ? String(activeAgentOpt.currentValue)
            : "",
        commands: session.commands,
        planEntries: lastTranscriptInputs.latestPlanEntries,
        ...(session.usage !== undefined ? { usage: session.usage } : {}),
        ...(session.contextOccupancy !== undefined
          ? { contextOccupancy: session.contextOccupancy }
          : {}),
      });
      return;
    }

    if (!dirtyItems || sessionChromeDirty) {
      syncConfigControls(session);
      syncNotices(session.notices, session.turns.length > 0);
    }

    const projection = projectSessionTurns(session, projectionCache);
    const displayTurns = projection.turns;
    const isHero =
      session.items.length === 0 &&
      displayTurns.length === 0 &&
      session.pendingInteractions.length === 0;
    if (emptyHero.hidden !== !isHero) emptyHero.hidden = !isHero;
    const isHeroStr = String(isHero);
    if (container.dataset["empty"] !== isHeroStr) {
      container.dataset["empty"] = isHeroStr;
    }

    // Structural flushes also cover prompts and notices. Reconcile membership
    // below, but only refresh the contents of changed transcript items.
    const structureDirty = switched || !dirtyItems;
    const latest = session.turns.at(-1);
    const outcomes = {
      completed: labels?.turnCompleted ?? "Turn completed",
      failed: labels?.turnFailed ?? "Turn failed",
      cancelled: labels?.turnCancelled ?? "Turn cancelled",
    };
    if (!structureDirty && latest) {
      const started = latest.turnId !== previousTurn?.turnId;
      if (latest.status === "running" || latest.status === "dispatched") {
        if (started)
          liveStatus.textContent = labels?.turnStarted ?? "Turn started";
      } else if (started || latest.status !== previousTurn?.status) {
        liveStatus.textContent = latest.deliveryUncertain
          ? (labels?.turnDeliveryUncertain ?? "Delivery uncertain")
          : outcomes[latest.status];
      }
    }
    /** @type {Set<string>} */
    const seenIds = new Set();
    /** @type {Set<string>} */
    const seenTurnKeys = new Set();
    /** @type {Set<string>} */
    const seenGroupKeys = new Set();
    /** @type {Set<string>} */
    const seenSettledIds = new Set();
    /** @type {HTMLElement[]} */
    const topColumnNodes = [];

    /**
     * @param {ProjectedTurn} turn
     */
    const collectTurnSeenKeys = (turn) => {
      for (const entry of turn.entries) {
        if (entry.kind === "process-group") {
          seenGroupKeys.add(entry.key);
          for (const item of entry.items) seenIds.add(item.id);
        } else {
          seenIds.add(entry.item.id);
        }
      }
    };

    /**
     * @param {ProjectedTurn} turn
     * @param {ReadonlySet<string> | undefined} dirty
     * @returns {boolean}
     */
    const turnHasDirtyItem = (
      turn,
      dirty,
    ) => {
      if (!dirty || dirty.size === 0) return false;
      for (const entry of turn.entries) {
        if (entry.kind === "process-group") {
          for (const item of entry.items) {
            if (dirty.has(item.id)) return true;
          }
        } else if (dirty.has(entry.item.id)) {
          return true;
        }
      }
      return false;
    };

    for (const lead of projection.leadingEntries) {
      if (lead.kind === "notice") continue;
      topColumnNodes.push(
        renderTurnEntry(
          lead,
          null,
          dirtyItems,
          structureDirty,
          seenIds,
          seenGroupKeys,
        ),
      );
    }

    /** @type {Extract< (typeof session.items)[number], { readonly kind: "plan" } >["entries"]} */
    let latestPlanEntries = [];
    for (let idx = session.items.length - 1; idx >= 0; idx -= 1) {
      const candidate = session.items[idx];
      if (candidate?.kind === "plan") {
        latestPlanEntries = candidate.entries;
        break;
      }
    }

    lastTranscriptInputs = {
      sessionKey: session.sessionKey,
      phase: session.phase,
      activeTurnId: session.activeTurnId,
      items: session.items,
      turns: session.turns,
      notices: session.notices,
      pendingInteractions: session.pendingInteractions,
      settledInteractions: session.settledInteractions,
      truncatedTurnOutputs: session.truncatedTurnOutputs,
      historyGap: historyGapRef,
      workDetailsMode: work.id,
      isHero,
      latestPlanEntries,
    };

    /** @type {Map<string, import("../vendor/pretty-aui/session/interaction.js").SettledInteractionItem[]>} */
    const settledByTurn = new Map();
    const lastTurnId = displayTurns.at(-1)?.turnId;
    for (const rec of session.settledInteractions) {
      const id = rec.turnId ?? lastTurnId;
      if (id === undefined) continue;
      const bucket = settledByTurn.get(id);
      if (bucket) bucket.push(rec);
      else settledByTurn.set(id, [rec]);
    }
    for (const turn of displayTurns) {
      seenTurnKeys.add(turn.turnId);
      let mounted = turnEls.get(turn.turnId);
      const isNewTurn = !mounted;
      if (!mounted) {
        mounted = { root: createElement(doc, "div", "aui-turn") };
        mounted.root.dataset["turnId"] = turn.turnId;
        turnEls.set(turn.turnId, mounted);
      }
      const turnEl = mounted.root;
      const settled =
        turn.status === "completed" ||
        turn.status === "cancelled" ||
        turn.status === "failed";
      const isWaitingFirstOutput =
        !settled &&
        turn.turnId === lastTurnId &&
        session.phase === "running" &&
        session.pendingInteractions.length === 0 &&
        !turn.entries.some(
          (entry) => entry.kind !== "user" && entry.kind !== "notice",
        );
      const truncInfo = session.truncatedTurnOutputs?.[turn.turnId];
      const turnBusyKey = `${session.sessionKey}\0${turn.turnId}`;
      const isLoadBusy = loadingMoreTurnKeys.has(turnBusyKey);
      const loadErr = loadMoreErrors.get(turnBusyKey);
      const turnSettledRecs = settledByTurn.get(turn.turnId) ?? [];
      const settledSig = turnSettledRecs.map((r) => r.id).join("\0");

      if (
        !isNewTurn &&
        !structureDirty &&
        mounted.lastTurnRef === turn &&
        mounted.lastWorkMode === work.id &&
        mounted.lastWaiting === isWaitingFirstOutput &&
        mounted.lastTruncOffset === truncInfo?.nextByteOffset &&
        mounted.lastLoadBusy === isLoadBusy &&
        mounted.lastLoadError === loadErr &&
        mounted.lastSettledSig === settledSig &&
        !turnHasDirtyItem(turn, dirtyItems)
      ) {
        collectTurnSeenKeys(turn);
        for (const rec of turnSettledRecs) seenSettledIds.add(rec.id);
        topColumnNodes.push(turnEl);
        continue;
      }

      mounted.lastTurnRef = turn;
      mounted.lastWorkMode = work.id;
      mounted.lastWaiting = isWaitingFirstOutput;
      mounted.lastTruncOffset = truncInfo?.nextByteOffset;
      mounted.lastLoadBusy = isLoadBusy;
      mounted.lastLoadError = loadErr;
      mounted.lastSettledSig = settledSig;

      /** @type {HTMLElement[]} */
      const orderedChildren = [];
      /** @type {HTMLElement[]} */
      const controlled = [];
      const closing = turn.closingAssistantItem;
      const settledStr = String(settled);
      if (turnEl.dataset["turnSettled"] !== settledStr) {
        turnEl.dataset["turnSettled"] = settledStr;
      }
      const fold =
        turn.isNormalCompletion &&
        !turn.hasPendingInteraction &&
        closing !== undefined &&
        turn.userMessages.length <= 1 &&
        !work.expandTools;
      const duration =
        turn.isNormalCompletion && turn.durationMs !== undefined
          ? formatTurnDurationLabel(turn.durationMs)
          : "";
      const closingEntryIndex = closing
        ? turn.entries.findIndex(
            (entry) => entry.kind === "assistant" && entry.item === closing,
          )
        : -1;
      let firstPostUserIndex = -1;
      for (let entryIdx = 0; entryIdx < turn.entries.length; entryIdx += 1) {
        const entry = /** @type {TurnEntry} */ (turn.entries[entryIdx]);
        const node = renderTurnEntry(
          entry,
          turn,
          dirtyItems,
          structureDirty,
          seenIds,
          seenGroupKeys,
        );
        if (entry.kind !== "user" && firstPostUserIndex === -1) {
          firstPostUserIndex = orderedChildren.length;
        }
        if (
          fold &&
          (entry.kind === "process-group" ||
            (entry.kind === "notice" &&
              closingEntryIndex !== -1 &&
              entryIdx < closingEntryIndex) ||
            (work.foldReplies &&
              entry.kind === "assistant" &&
              entry.item !== closing))
        ) {
          if (!node.id) node.id = `aui-process-${++nextProcessId}`;
          controlled.push(node);
        } else if (node.hidden) {
          node.hidden = false;
        }
        orderedChildren.push(node);
      }
      if (controlled.length) {
        if (!mounted.processButton) {
          const btn = createElement(doc, "button", "aui-turn__process");
          btn.type = "button";
          const lbl = createElement(doc, "span", "aui-turn__process-label");
          const chev = createIcon({
            doc,
            name: "chevron-down",
            size: 14,
            className: "aui-turn__process-chevron",
          });
          btn.append(lbl, chev);
          mounted.processButton = btn;
          mounted.processLabelEl = lbl;
        }
        const button = mounted.processButton;
        const labelEl = /** @type {HTMLSpanElement} */ (mounted.processLabelEl);
        const expanded =
          button.getAttribute("aria-expanded") === "true" ||
          controlled.some((node) => {
            const group = groupDoms.get(node.dataset["groupKey"] ?? "");
            return (
              node.contains(doc.activeElement) ||
              (group?.userToggled && group.details.open)
            );
          });
        const nextControls = controlled.map((node) => node.id).join(" ");
        if (button.getAttribute("aria-controls") !== nextControls) {
          button.setAttribute("aria-controls", nextControls);
        }
        const isZh = /^zh\b/i.test((doc.documentElement.lang || "").trim());
        const label =
          duration || labels?.turnSteps || (isZh ? "执行过程" : "Work details");
        if (labelEl.textContent !== label) labelEl.textContent = label;
        /**
         * @param {boolean} open
         */
        const showWork = (open) => {
          const openStr = String(open);
          if (button.getAttribute("aria-expanded") !== openStr) {
            button.setAttribute("aria-expanded", openStr);
          }
          for (const node of controlled) {
            if (node.hidden !== !open) node.hidden = !open;
            if (!open && node.dataset["groupKey"]) {
              const g = groupDoms.get(node.dataset["groupKey"]);
              if (g) {
                if (g.details.open) g.details.open = false;
                g.userToggled = false;
              }
            }
          }
        };
        showWork(expanded);
        button.onclick = () => {
          const open = button.getAttribute("aria-expanded") !== "true";
          showWork(open);
        };
        const insertIdx =
          firstPostUserIndex !== -1
            ? firstPostUserIndex
            : orderedChildren.indexOf(/** @type {HTMLElement} */ (controlled[0]));
        orderedChildren.splice(insertIdx, 0, button);
      }
      for (const rec of turnSettledRecs) {
        seenSettledIds.add(rec.id);
        let sEl = settledEls.get(rec.id);
        if (!sEl) {
          sEl = createSettledInteractionCard({
            doc,
            record: rec,
            ...(labels ? { labels } : {}),
          });
          settledEls.set(rec.id, sEl);
        }
        orderedChildren.push(sEl);
      }

      if (isWaitingFirstOutput) {
        const thinking = (mounted.thinking ??= (() => {
          const el = createElement(doc, "div", "aui-turn__thinking");
          el.setAttribute("aria-hidden", "true");
          for (let idx = 0; idx < 3; idx += 1) {
            el.appendChild(
              createElement(doc, "span", "aui-turn__thinking-dot"),
            );
          }
          return el;
        })());
        orderedChildren.push(thinking);
      }

      if (
        turn.deliveryUncertain ||
        turn.status === "cancelled" ||
        turn.status === "failed" ||
        (settled && !turn.isNormalCompletion)
      ) {
        const outcome = (mounted.outcome ??= createElement(
          doc,
          "p",
          "aui-turn__outcome",
        ));
        const baseOutcome = turn.deliveryUncertain
          ? (labels?.turnDeliveryUncertain ?? "Delivery uncertain")
          : turn.status === "cancelled" || turn.status === "failed"
            ? outcomes[turn.status]
            : (labels?.turnFailed ?? "Turn stopped");
        const message = [baseOutcome, turn.diagnostic || turn.stopReason]
          .filter(Boolean)
          .join(" · ");
        if (outcome.textContent !== message) outcome.textContent = message;
        orderedChildren.push(outcome);
      }

      if (truncInfo && options.onLoadMoreTurnOutput) {
        if (loadErr) {
          const errBanner = (mounted.loadMoreErrorBanner ??= (() => {
            const el = createElement(doc, "div", "aui-banner");
            el.dataset["tone"] = "error";
            el.setAttribute("role", "alert");
            return el;
          })());
          if (errBanner.textContent !== loadErr)
            errBanner.textContent = loadErr;
          orderedChildren.push(errBanner);
        }
        const targetTurnId = turn.turnId;
        const loadMoreBtn = (mounted.loadMoreButton ??= (() => {
          const b = createElement(
            doc,
            "button",
            "aui-btn aui-btn--ghost aui-turn__load-more",
          );
          b.type = "button";
          b.addEventListener("click", () => {
            const latestSnap = latestSessionSnapshot;
            if (
              !latestSnap ||
              bag.isDestroyed ||
              !streamColumn.contains(b) ||
              store.activeSessionKey !== latestSnap.sessionKey
            )
              return;
            const reqSessionKey = latestSnap.sessionKey;
            const reqBusyKey = `${reqSessionKey}\0${targetTurnId}`;
            if (loadingMoreTurnKeys.has(reqBusyKey)) return;
            const latestInfo = latestSnap.truncatedTurnOutputs?.[targetTurnId];
            if (!latestInfo || !options.onLoadMoreTurnOutput) return;

            loadMoreErrors.delete(reqBusyKey);
            loadingMoreTurnKeys.add(reqBusyKey);
            const reqSwitchGen = sessionSwitchGeneration;
            const ownsViewport = () =>
              !bag.isDestroyed &&
              currentSessionKey === reqSessionKey &&
              sessionSwitchGeneration === reqSwitchGen;
            refreshPresentation();
            const prependAnchor = scroller.capturePrependAnchor();
            const initialScrollTop = streamEl.scrollTop;
            let userMovedScroll = false;
            const onScroll = () => {
              if (Math.abs(streamEl.scrollTop - initialScrollTop) > 2) {
                userMovedScroll = true;
              }
            };
            streamEl.addEventListener("scroll", onScroll, { passive: true });

            void (async () => {
              let loaded = false;
              try {
                await /** @type {(sessionKey: SessionKey, turnId: string, afterByteOffset: number) => void | Promise<void>} */ (options.onLoadMoreTurnOutput)(
                  reqSessionKey,
                  targetTurnId,
                  latestInfo.nextByteOffset,
                );
                loaded = true;
              } catch (err) {
                if (ownsViewport()) {
                  loadMoreErrors.set(
                    reqBusyKey,
                    err instanceof Error ? err.message : String(err),
                  );
                }
              } finally {
                streamEl.removeEventListener("scroll", onScroll);
                if (ownsViewport()) {
                  loadingMoreTurnKeys.delete(reqBusyKey);
                  const restore =
                    loaded &&
                    !userMovedScroll &&
                    Math.abs(streamEl.scrollTop - initialScrollTop) <= 2;
                  viewHandle.flushNow();
                  if (ownsViewport()) {
                    refreshPresentation();
                    if (restore) scroller.restorePrependAnchor(prependAnchor);
                  }
                }
              }
            })();
          });
          return b;
        })());
        loadMoreBtn.disabled = isLoadBusy;
        const nextBtnText = isLoadBusy
          ? (labels?.loadingOutput ?? "Loading…")
          : (labels?.loadMoreOutput ?? "Load more");
        if (loadMoreBtn.textContent !== nextBtnText) {
          loadMoreBtn.textContent = nextBtnText;
        }
        orderedChildren.push(loadMoreBtn);
      }

      if (settled && closing) {
        const tail = (mounted.tail ??= createElement(
          doc,
          "footer",
          "aui-msg__footer aui-turn__tail",
        ));
        const label = controlled.length ? "" : duration;
        if (
          mounted.closingText !== closing.text ||
          mounted.tailTimestamp !== turn.completedAt ||
          mounted.tailLabel !== label
        ) {
          mounted.closingText = closing.text;
          mounted.tailTimestamp = turn.completedAt;
          mounted.tailLabel = label;
          const text = closing.text;
          tail.replaceChildren(buildCopyButton(() => text));
          if (turn.completedAt !== undefined)
            tail.append(createTimestampEl(turn.completedAt));
          if (label)
            tail.append(createElement(doc, "span", "aui-msg__duration", label));
        }
        orderedChildren.push(tail);
      }
      reconcileChildren(turnEl, orderedChildren);
      topColumnNodes.push(turnEl);
    }
    reconcileChildren(streamColumn, topColumnNodes);
    for (const [btn, dispose] of copyBindings) {
      if (!streamColumn.contains(btn)) {
        dispose();
        copyBindings.delete(btn);
      }
    }

    /**
     * @template V
     * @param {Map<string, V>} m
     * @param {Set<string>} keep
     * @param {(v: V) => void} rm
     */
    const pruneMap = (
      m,
      keep,
      rm,
    ) => {
      for (const [id, v] of m) {
        if (!keep.has(id)) {
          rm(v);
          m.delete(id);
        }
      }
    };
    pruneMap(plainEls, seenIds, (el) => el.remove());
    pruneMap(mdViews, seenIds, (e) => {
      e.view.destroy();
      e.root.remove();
    });
    pruneMap(toolViews, seenIds, (tc) => tc.destroy());
    pruneMap(groupDoms, seenGroupKeys, (g) => {
      g.scroller?.destroy();
      clearTimeout(g.titleTimer);
      g.details.remove();
    });
    pruneMap(settledEls, seenSettledIds, (el) => el.remove());
    pruneMap(turnEls, seenTurnKeys, (turn) => turn.root.remove());

    const hasRailStr = String(projection.railItems.length > 1);
    if (streamEl.dataset["hasRail"] !== hasRailStr) {
      streamEl.dataset["hasRail"] = hasRailStr;
    }
    const nextStreamHidden =
      presentation?.update(stageEl, session, projection) ?? false;
    if (streamEl.hidden !== nextStreamHidden) {
      streamEl.hidden = nextStreamHidden;
    }
    turnNavigator.update(
      streamEl.hidden ? [] : projection.railItems,
      session.activeTurnId,
    );

    const hadFocusInInteractions = interactionsHost.contains(doc.activeElement);
    /** @type {Set<string>} */
    const seenInteractionIds = new Set();
    /** @type {HTMLElement[]} */
    const orderedInteractionNodes = [];
    /** @type {{ readonly el: HTMLElement; readonly type: string; readonly title: string; readonly timed: boolean; } | null} */
    let newestInteraction = null;
    for (const interaction of session.pendingInteractions) {
      seenInteractionIds.add(interaction.id);
      const nextRegKey = interaction.registrationId ?? interaction;
      const existing = interactionEls.get(interaction.id);
      if (existing) {
        if (existing.registrationKey === nextRegKey) {
          existing.card.update(interaction);
          orderedInteractionNodes.push(existing.card.element);
          continue;
        }
        existing.card.destroy();
        interactionEls.delete(interaction.id);
      }
      const card = createSessionInteractionCard(
        { doc, interaction, ...(labels ? { labels } : {}) },
        store,
        session.sessionKey,
      );
      interactionEls.set(interaction.id, {
        registrationKey: nextRegKey,
        card,
      });
      const el = card.element;
      orderedInteractionNodes.push(el);
      newestInteraction = {
        el,
        type: interaction.type,
        timed: interaction.deadlineAtMs !== undefined,
        title:
          interaction.type === "elicitation"
            ? interaction.message
            : interaction.title,
      };
    }
    pruneMap(interactionEls, seenInteractionIds, (entry) =>
      entry.card.destroy(),
    );
    reconcileChildren(interactionsHost, orderedInteractionNodes);

    // Drain oldest queued prompt automatically ONLY when the active session transitions from an active turn to idle
    if (
      transitionedFromActiveTurnToIdle &&
      options.enablePromptQueue !== false &&
      connPhase === "connected" &&
      session.phase === "idle" &&
      !session.composer.recoverableSubmission &&
      !session.composer.pendingConfigIds.length &&
      session.composer.queuedPrompts.length > 0 &&
      !session.composer.locked &&
      session.composer.text.length === 0 &&
      session.composer.attachments.length === 0
    ) {
      const nextQueued = session.composer.queuedPrompts[0];
      if (
        nextQueued &&
        store.composer.restoreQueuedPrompt(session.sessionKey, nextQueued.id)
      ) {
        composer.textarea.value = nextQueued.text;
        options.onSend(session.sessionKey);
        return;
      }
    }

    const activeAgentOpt = session.configOptions.find(isAgentConfigOption);
    composer.sync(session.composer, session.phase, {
      hero: isHero,
      canSend: !connectionLost,
      canSteer: Boolean(session.canSteer),
      activeTurnId: session.activeTurnId,
      workspaceKey: session.cwd ?? "",
      agentId:
        activeAgentOpt !== undefined ? String(activeAgentOpt.currentValue) : "",
      commands: session.commands,
      planEntries: latestPlanEntries,
      ...(session.usage !== undefined ? { usage: session.usage } : {}),
      ...(session.contextOccupancy !== undefined
        ? { contextOccupancy: session.contextOccupancy }
        : {}),
    });

    const isPanelActiveForFocus = () => {
      if (container.closest("[hidden]") || doc.querySelector("dialog[open]")) {
        return false;
      }
      const active = doc.activeElement;
      return (
        !active ||
        active === doc.body ||
        active === doc.documentElement ||
        container.contains(active)
      );
    };
    if (newestInteraction) {
      const latestPendingId =
        session.pendingInteractions[session.pendingInteractions.length - 1]
          ?.id ?? null;
      const isNewlyAnnounced = latestPendingId !== lastAnnouncedInteractionId;
      if (isNewlyAnnounced) {
        lastAnnouncedInteractionId = latestPendingId;
        liveStatus.textContent =
          newestInteraction.title.length > 160
            ? newestInteraction.title.slice(0, 159) + "…"
            : newestInteraction.title;
      }
      if (
        (isNewlyAnnounced || prevInteractionCount === 0) &&
        !newestInteraction.timed &&
        isPanelActiveForFocus()
      ) {
        if (newestInteraction.type === "permission") {
          newestInteraction.el.focus();
        } else {
          const firstField = /** @type {HTMLElement | null} */ (newestInteraction.el.querySelector(
            "input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled)",
          ));
          (firstField ?? newestInteraction.el).focus();
        }
      }
    } else if (prevInteractionCount > 0 && seenInteractionIds.size === 0) {
      lastAnnouncedInteractionId = null;
      if (
        (hadFocusInInteractions || doc.activeElement === doc.body) &&
        isPanelActiveForFocus()
      ) {
        composer.textarea.focus();
      }
    }
    prevInteractionCount = seenInteractionIds.size;
    scroller.notifyContentGrew();
  };

  const refreshPresentation = (resetWork = false) => {
    lastTranscriptInputs = null;
    if (resetWork) {
      for (const t of turnEls.values())
        t.processButton?.setAttribute("aria-expanded", "false");
      for (const g of groupDoms.values()) g.userToggled = false;
    }
    if (store.activeSessionKey) {
      renderActiveSession(
        store.getSessionSnapshot(store.activeSessionKey),
        store.connectionPhase,
        store.getSessionSummaries(),
        store.activeSessionKey,
      );
    }
  };

  const viewHandle = store.attachView({
    scope: { kind: "active-session" },
    sink: {
      onHydrate(session, storeHeader) {
        const summaries = storeHeader.sessionSummaries;
        clearRenderedMaps();
        earlierNoticesDetails.open = false;
        prevInteractionCount = 0;
        currentSessionKey = null;
        streamColumn.replaceChildren();
        interactionsHost.replaceChildren();
        renderActiveSession(
          session,
          storeHeader.connectionPhase,
          summaries,
          storeHeader.activeSessionKey,
        );
        scroller.pinToBottom();
      },
      onFlush(batch) {
        const switched = currentSessionKey !== batch.activeSessionKey;
        renderActiveSession(
          batch.session,
          batch.connectionPhase,
          batch.sessionSummaries,
          batch.activeSessionKey,
          batch.dirtyItems,
          batch.sessionChromeDirty,
        );
        if (switched) scroller.pinToBottom();
      },
    },
  });
  bag.add(() => viewHandle.detach());

  return {
    root: container,
    topbar,
    actionsHost: composer.actionsHost,
    flushNow: () => viewHandle.flushNow(),
    focusComposer: () => composer.textarea.focus(),
    refreshPresentation,
    destroy: () => {
      bag.destroy();
      clearRenderedMaps();
      configControls.clear();
      noticeBanners.clear();
      container.replaceChildren();
    },
  };
}
