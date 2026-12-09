// @ts-check
/**
 * @typedef {import("../vendor/pretty-aui/core/dom.js").Destroyable} Destroyable
 * @typedef {import("../vendor/pretty-aui/session/composer.js").SessionKey} SessionKey
 * @typedef {import("../vendor/pretty-aui/session/store.js").ConversationStore} ConversationStore
 * @typedef {import("../vendor/pretty-aui/session/store.js").SessionSnapshot} SessionSnapshot
 * @typedef {import("../vendor/pretty-aui/session/store.js").StoreSnapshot} StoreSnapshot
 * @typedef {import("./code-block.js").MarkdownDomView} MarkdownDomView
 * @typedef {import("./tool-card.js").MountedToolCard} MountedToolCard
 */
import { DisposeBag, getOwnerDocument } from "../vendor/pretty-aui/core/dom.js";
import { createStreamScroller } from "../vendor/pretty-aui/core/scroll.js";
import { DirtyMask } from "../vendor/pretty-aui/session/store.js";
import { formatMessage, t } from "../modules/shared.js";
import { createMarkdownDomView } from "./code-block.js";
import { mountComposer } from "./composer.js";
import { bindCopyFeedback, createElement } from "./dom.js";
import { createInteractionCard } from "./interaction-card.js";
import { mountSessionConfig } from "./session-config.js";
import { createToolCard } from "./tool-card.js";

/**
 * @typedef {{ readonly container: HTMLElement; readonly store: ConversationStore; readonly theme?: "light" | "dark" | "system" | "host"; readonly allowImages?: boolean; readonly onSend: (sessionKey: SessionKey) => import("../vendor/pretty-aui/session/store.js").TurnSubmission; readonly onInterrupt?: (sessionKey: SessionKey) => void; readonly onNewSession?: () => void; readonly onResetSession?: (sessionKey: SessionKey) => void; readonly onReconnect?: () => void; readonly onSetConfigOption?: (sessionKey: SessionKey, configId: string, value: string | boolean) => Promise<void>; }} MountSessionPanelOptions
 */

/**
 * @typedef {Destroyable & { readonly topbar: HTMLElement; readonly actionsHost: HTMLElement; focusComposer(): void; }} MountedSessionPanel
 */

/**
 * @param {MountSessionPanelOptions} options
 * @returns {MountedSessionPanel}
 */
export function mountSessionPanel(options) {
  const { container, store } = options;
  const doc = getOwnerDocument(container);
  const bag = new DisposeBag();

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

  const topbar = createElement(doc, "header", "aui-session__topbar");
  const leftBar = createElement(doc, "div", "aui-session__controls");
  const phaseBadge = createElement(doc, "span", "aui-badge");
  leftBar.append(phaseBadge);

  const rightBar = createElement(doc, "div", "aui-session__controls");
  const configHost = createElement(doc, "div", "aui-session__controls");
  const resetBtn = createButton(t("acp_reset_session", "Start fresh…"), true);
  const reconnectBtn = createButton(t("acp_retry", "Retry"), true);
  const newBtn = createButton(
    t("acp_new_session", "New session"),
    !options.onNewSession,
  );

  rightBar.append(configHost, resetBtn, reconnectBtn, newBtn);
  topbar.append(leftBar, rightBar);

  const noticesHost = createElement(doc, "div");
  const empty = createElement(doc, "div", "acp-empty-session");
  empty.append(
    createElement(doc, "strong", undefined, t("acp_empty_title", "Start a conversation")),
    createElement(doc, "p", undefined, t("acp_empty_description", "Messages, tool activity, and plans will appear here.")),
  );
  const streamEl = createElement(doc, "div", "aui-stream");
  const interactionStatus = createElement(doc, "div", "aui-sr-only");
  interactionStatus.setAttribute("aria-live", "polite");
  interactionStatus.setAttribute("aria-atomic", "true");
  const interactionsHost = createElement(doc, "div");
  const composerHost = createElement(doc, "div");

  container.replaceChildren(
    topbar,
    noticesHost,
    empty,
    streamEl,
    interactionStatus,
    interactionsHost,
    composerHost,
  );

  const jump = createButton(t("acp_scroll_latest", "Scroll to latest message"), true);
  jump.classList.add("acp-jump");
  interactionsHost.before(jump);
  const scroller = createStreamScroller({
    viewport: streamEl,
    onPinChange: pinned => {
      jump.hidden = pinned;
    },
  });
  bag.add(scroller);
  bag.listen(jump, "click", () => scroller.pinToBottom());
  const timeFormat = new Intl.DateTimeFormat(doc.documentElement.lang || undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  /** @type {Map<string, { key: SessionKey; start: number; end: number; }>} */
  const times = new Map();
  const pruneClocks = (session, summaries) => {
    const living = new Set(summaries.map(s => s.sessionKey));
    const currentTurns = session ? new Set(session.turns.map(turn => turn.turnId)) : null;
    for (const [id, clock] of times) {
      if (!living.has(clock.key) || (session && clock.key === session.sessionKey && !currentTurns?.has(id))) {
        times.delete(id);
      }
    }
  };

  /** @type {SessionKey | null} */
  let currentSessionKey = null;

  /** @type {Map<string, { root: HTMLElement; view: MarkdownDomView; turnId?: string; footer?: HTMLElement; timeEl?: HTMLTimeElement; }>} */
  const mdViews = new Map();
  /** @type {Map<string, MountedToolCard>} */
  const toolViews = new Map();
  /** @type {Map<string, HTMLElement>} */
  const plainEls = new Map();
  const groups = new Map();
  let lastPhaseKey = "";
  let prevInteractionCount = 0;

  /**
   * @template V
   * @param {Map<string, V>} m
   * @param {Set<string>} keep
   * @param {(v: V) => void} rm
   */
  function pruneMap(m, keep, rm) {
    for (const [id, v] of m) {
      if (!keep.has(id)) {
        rm(v);
        m.delete(id);
      }
    }
  }

  /**
   * @param {number} when
   */
  function createTimestamp(when) {
    const date = new Date(when);
    const time = createElement(doc, "time", undefined, timeFormat.format(date));
    time.dateTime = date.toISOString();
    return time;
  }

  /**
   * @param {{ start: number; end: number }} clock
   */
  function formatTurnDuration(clock) {
    const seconds = Math.max(0, Math.round((clock.end - clock.start) / 1000));
    const duration = seconds < 60
      ? formatMessage("acp_duration_seconds", "{count}s", { count: seconds })
      : `${formatMessage("acp_duration_minutes", "{count}min", { count: Math.floor(seconds / 60) })} ${formatMessage("acp_duration_seconds", "{count}s", { count: seconds % 60 })}`;
    return formatMessage("acp_turn_duration", "Completed in {duration}", { duration });
  }

  /**
   * @param {string | undefined} turnId
   * @param {{ start: number; end: number } | undefined} clock
   */
  function stampCompletedTurn(turnId, clock) {
    if (!turnId || !clock?.end) return;
    for (const entry of mdViews.values()) {
      if (entry.turnId !== turnId || !entry.footer || entry.timeEl) continue;
      const timeEl = createTimestamp(clock.end);
      entry.footer.prepend(timeEl);
      entry.timeEl = timeEl;
    }
    const group = groups.get(turnId);
    if (group?.settled) {
      group.summary.textContent = formatTurnDuration(clock);
    }
  }

  const composer = mountComposer({
    container: composerHost,
    store,
    getSessionKey: () => currentSessionKey,
    onSend: key => {
      const turn = options.onSend(key);
      const clock = { key, start: Date.now(), end: 0 };
      times.set(turn.turnId, clock);
      const recordSettlement = () => {
        clock.end = Date.now();
        stampCompletedTurn(turn.turnId, clock);
      };
      void turn.settled.then(recordSettlement, recordSettlement);
    },
    ...(options.onInterrupt !== undefined ? { onInterrupt: options.onInterrupt } : {}),
    ...(options.allowImages !== undefined ? { allowImages: options.allowImages } : {}),
  });
  bag.add(composer);

  bag.listen(newBtn, "click", () => {
    options.onNewSession?.();
  });

  bag.listen(resetBtn, "click", () => {
    if (currentSessionKey) {
      options.onResetSession?.(currentSessionKey);
    }
  });

  bag.listen(reconnectBtn, "click", () => {
    options.onReconnect?.();
  });

  function turnGroup(id) {
    if (!id) return null;
    let group = groups.get(id);
    if (!group) {
      const element = createElement(doc, "article", "acp-turn");
      const user = createElement(doc, "div");
      const steps = createElement(doc, "details");
      steps.hidden = true;
      const summary = createElement(doc, "summary", undefined, t("acp_thinking", "Thinking"));
      steps.append(summary);
      const answer = createElement(doc, "div");
      element.append(user, steps, answer);
      streamEl.append(element);
      group = { element, user, steps, summary, answer, settled: false, initialized: false };
      groups.set(id, group);
    }
    return group;
  }

  function messageControls(item) {
    const bar = createElement(doc, "footer", "acp-message-actions");
    const clock = times.get(item.turnId);
    const when = item.role === "user" ? clock?.start : clock?.end;
    /** @type {HTMLTimeElement | undefined} */
    let timeEl;
    if (when) {
      timeEl = createTimestamp(when);
      bar.append(timeEl);
    }
    const copy = createButton(t("acp_copy", "Copy"));
    bindCopyFeedback(copy, () => item.text, doc, bag);
    bar.append(copy);
    return { bar, timeEl };
  }

  /** @type {Map<string, { el: HTMLElement; titleEl: HTMLElement; }>} */
  const interactionEls = new Map();
  const commandMenu = doc.createElement("select");
  commandMenu.className = "aui-select";
  commandMenu.setAttribute("aria-label", t("acp_commands", "Commands"));
  composer.actionsHost.append(commandMenu);
  /** @type {SessionSnapshot["commands"]} */
  let previousCommands = [];
  commandMenu.onchange = () => {
    if (!currentSessionKey || !commandMenu.value) return;
    const draft = store.composer.getSnapshot(currentSessionKey);
    if (draft.locked) return;
    const leading = /^\/(\S+)(?:\s|$)/.exec(draft.text);
    const body = leading && previousCommands.some(c => c.name === leading[1]) ? draft.text.slice(leading[0].length) : draft.text;
    store.composer.setText(currentSessionKey, `/${commandMenu.value} ${body}`);
    commandMenu.value = "";
    composer.textarea.focus();
  };
  const syncConfig = mountSessionConfig(configHost, store, options.onSetConfigOption);
  const banners = new Map();
  const earlier = createElement(doc, "details");
  const earlierTitle = createElement(doc, "summary");
  const earlierList = createElement(doc, "ul");
  earlier.hidden = true;
  earlier.append(earlierTitle, earlierList);
  noticesHost.append(earlier);
  let earlierNotices = [];
  /** @type {readonly unknown[] | null} */
  let lastNoticesRef = null;
  let lastNoticeHasTurns = false;

  function showEarlier() {
    earlierList.replaceChildren(...(earlier.open ? earlierNotices.map(n => createElement(doc, "li", undefined, n.text)) : []));
  }
  bag.listen(earlier, "toggle", showEarlier);

  function syncNotices(rawNotices, hasTurns) {
    if (rawNotices === lastNoticesRef && hasTurns === lastNoticeHasTurns) return;
    lastNoticesRef = rawNotices;
    lastNoticeHasTurns = hasTurns;
    const notices = hasTurns ? rawNotices.filter(n => n.tone !== "info") : rawNotices;
    const previous = notices.slice(0, -3);
    if (previous.length !== earlierNotices.length || previous.some((n, i) => n.id !== earlierNotices[i].id)) {
      earlierNotices = previous;
      earlier.hidden = !previous.length;
      earlierTitle.textContent = formatMessage("acp_earlier_notices", "Earlier notices ({count})", { count: previous.length });
      showEarlier();
    }
    const recent = notices.slice(-3);
    const visible = new Set(recent.map(n => n.id));
    for (const [id, element] of banners) {
      if (!visible.has(id)) {
        element.remove();
        banners.delete(id);
      }
    }
    for (const notice of recent) {
      if (banners.has(notice.id)) continue;
      const element = createElement(doc, "div", "aui-banner", notice.text);
      element.dataset.tone = notice.tone;
      element.setAttribute("role", notice.tone === "error" ? "alert" : "status");
      noticesHost.append(element);
      banners.set(notice.id, element);
    }
  }

  /**
   * @returns {void}
   */
  const clearRenderedMaps = () => {
    groups.clear();
    plainEls.clear();
    mdViews.clear();
    toolViews.clear();
    interactionEls.clear();
  };

  /**
   * @param {SessionSnapshot | null} session
   * @param {StoreSnapshot["connectionPhase"]} connPhase
   * @param {ReadonlyMap<string, number>} [dirtyItems]
   * @param {number} [sessionDirtyMask]
   * @returns {void}
   */
  const renderActiveSession = (
    session,
    connPhase,
    dirtyItems,
    sessionDirtyMask = ~0,
  ) => {
    const nextKey = session?.sessionKey ?? null;
    const switched = currentSessionKey !== nextKey;
    if (!dirtyItems || switched) {
      if (switched) earlier.open = false;
      clearRenderedMaps();
      streamEl.replaceChildren();
      interactionsHost.replaceChildren();
      dirtyItems = undefined;
      scroller.pinToBottom();
    }
    currentSessionKey = nextKey;
    empty.hidden = !session || session.items.length !== 0;
    const commands = session?.commands ?? [];
    commandMenu.hidden = !commands.length;
    if (previousCommands.length !== commands.length || previousCommands.some((c, i) => c !== commands[i])) {
      commandMenu.replaceChildren(new Option(t("acp_commands", "Commands"), ""), ...commands.map(c => new Option(`/${c.name}`, c.name)));
      previousCommands = commands;
    }

    reconnectBtn.hidden = !(options.onReconnect && connPhase === "error");

    if (!session) {
      const connKey = `conn:${connPhase}`;
      if (lastPhaseKey !== connKey) {
        lastPhaseKey = connKey;
        phaseBadge.hidden = false;
        phaseBadge.textContent = t(`acp_connection_${connPhase}`, connPhase);
        phaseBadge.dataset["status"] = connPhase;
      }
      resetBtn.hidden = true;
      clearRenderedMaps();
      syncConfig(null);
      syncNotices([], false);
      streamEl.replaceChildren();
      interactionsHost.replaceChildren();
      prevInteractionCount = 0;
      composer.sync(null, null);
      return;
    }

    const phaseKey = `sess:${session.phase}`;
    if (lastPhaseKey !== phaseKey) {
      lastPhaseKey = phaseKey;
      phaseBadge.hidden = session.phase === "idle";
      phaseBadge.textContent = t(
        `acp_phase_${session.phase === "requires_action" ? "awaiting_user" : session.phase}`,
        session.phase,
      );
      phaseBadge.dataset["status"] = session.phase;
    }
    resetBtn.hidden = !(
      options.onResetSession &&
      (session.phase === "cancelling" || session.phase === "error")
    );

    if (
      !dirtyItems ||
      (sessionDirtyMask & (DirtyMask.CHROME | DirtyMask.STRUCTURE)) !== 0
    ) {
      if (options.onSetConfigOption) syncConfig(session);
      syncNotices(session.notices, session.turns.length > 0);
    }

    const structureDirty =
      !dirtyItems || (sessionDirtyMask & DirtyMask.STRUCTURE) !== 0;
    /** @type {Set<string>} */
    const seenIds = new Set();
    for (const item of session.items) {
      if (structureDirty) seenIds.add(item.id);
      else if (!dirtyItems.has(item.id)) continue;
      const group = item.kind === "gap" ? null : turnGroup(item.turnId);
      const itemDirty = !dirtyItems || dirtyItems.has(item.id);
      if (item.kind === "gap") {
        let el = plainEls.get(item.id);
        if (!el) {
          el = createElement(doc, "div", "aui-banner");
          plainEls.set(item.id, el);
          streamEl.prepend(el);
        }
        el.textContent = formatMessage(
          "acp_history_gap",
          "{count} earlier items omitted.",
          { count: item.omittedItems || item.omittedEvents },
        );
      } else if (item.kind === "message") {
        if (item.role === "user") {
          let el = plainEls.get(item.id);
          const isNew = !el;
          if (!el) {
            el = createElement(doc, "div", "aui-msg aui-msg--user");
            plainEls.set(item.id, el);
            (group?.user ?? streamEl).appendChild(el);
          }
          if (isNew || itemDirty) {
            el.replaceChildren();
            el.dataset.role = "user";
            if (item.text.length > 0) {
              el.appendChild(createElement(doc, "div", undefined, item.text));
            }
            if (item.attachments && item.attachments.length > 0) {
              const strip = createElement(doc, "div", "aui-msg__attachments");
              for (const att of item.attachments) {
                if (att.previewUrl) {
                  const img = createElement(doc, "img", "aui-msg__thumb");
                  img.src = att.previewUrl;
                  img.alt = att.name;
                  strip.appendChild(img);
                } else {
                  const unavailable = createElement(
                    doc,
                    "span",
                    undefined,
                    `${att.name}: ${t("acp_image_unavailable", "Image unavailable")}`,
                  );
                  unavailable.title = t(
                    "acp_image_unavailable_details",
                    "Image preview released from local memory; Agent history is unchanged.",
                  );
                  strip.append(unavailable);
                }
              }
              if (strip.childElementCount > 0) el.appendChild(strip);
            }
            if (item.text) el.append(messageControls(item).bar);
          }
        } else {
          let entry = mdViews.get(item.id);
          const isNew = !entry;
          if (!entry) {
            const root = createElement(
              doc,
              "div",
              item.role === "thought" ? "aui-msg aui-msg--thought" : "aui-msg",
            );
            root.dataset.role = item.role;
            const body = createElement(doc, "div");
            root.append(body);
            const view = createMarkdownDomView({ container: body, bag });
            entry = { root, view, turnId: item.turnId };
            mdViews.set(item.id, entry);
            const parent = item.role === "thought" ? group?.steps : group?.answer;
            (parent ?? streamEl).appendChild(root);
          }
          if (isNew || itemDirty) {
            entry.view.updateText(
              item.text,
              !item.streaming,
              item.contentRevision,
            );
            if (!item.streaming && item.role === "assistant" && !entry.footer) {
              const controls = messageControls(item);
              entry.footer = controls.bar;
              entry.timeEl = controls.timeEl;
              entry.root.append(controls.bar);
            }
          }
        }
      } else if (item.kind === "tool") {
        let tc = toolViews.get(item.id);
        if (!tc) {
          tc = createToolCard({ doc, item, bag });
          toolViews.set(item.id, tc);
          (group?.steps ?? streamEl).appendChild(tc.element);
        } else if (itemDirty) {
          tc.update(item);
        }
      } else if (item.kind === "plan") {
        let el = plainEls.get(item.id);
        const isNew = !el;
        if (!el) {
          el = createElement(doc, "ul", "aui-banner");
          el.setAttribute("aria-label", t("acp_plan", "Plan"));
          plainEls.set(item.id, el);
          (group?.steps ?? streamEl).appendChild(el);
        }
        if (isNew || itemDirty) {
          el.replaceChildren(
            ...item.entries.map((e) =>
              createElement(doc, "li", undefined, `[${t(`acp_status_${e.status}`, e.status)}] ${e.content}`),
            ),
          );
        }
      }
    }

    if (structureDirty) {
      pruneMap(plainEls, seenIds, (el) => el.remove());
      pruneMap(mdViews, seenIds, (e) => e.root.remove());
      pruneMap(toolViews, seenIds, (tc) => tc.element.remove());
    }
    if (structureDirty || sessionDirtyMask & DirtyMask.STATUS) {
      for (const [id, group] of groups) {
        if (
          structureDirty &&
          group.user.childElementCount === 0 &&
          group.steps.childElementCount < 2 &&
          group.answer.childElementCount === 0
        ) {
          group.element.remove();
          groups.delete(id);
          continue;
        }
        group.steps.hidden = group.steps.childElementCount < 2;
        const settled = session.activeTurnId !== id;
        if (settled !== group.settled || !group.initialized) {
          group.initialized = true;
          group.settled = settled;
          group.steps.open = !settled;
          const clock = times.get(id);
          group.summary.textContent = settled
            ? t("acp_completed", "Completed")
            : t("acp_thinking", "Thinking");
          if (settled && clock?.end) {
            stampCompletedTurn(id, clock);
          }
        }
      }
    }

    const hadFocusInInteractions = interactionsHost.contains(doc.activeElement);
    /** @type {Set<string>} */
    const seenInteractionIds = new Set();
    /** @type {{ el: HTMLElement; type: string; title: string } | null} */
    let newestInteraction = null;
    for (const interaction of session.pendingInteractions) {
      seenInteractionIds.add(interaction.id);
      const existing = interactionEls.get(interaction.id);
      if (existing) {
        const nextTitle =
          interaction.type === "elicitation"
            ? interaction.message
            : interaction.title;
        if (existing.titleEl.textContent !== nextTitle) {
          existing.titleEl.textContent = nextTitle;
        }
        continue;
      }
      const targetSessionKey = session.sessionKey;
      const targetInteractionId = interaction.id;
      const mountedCard = createInteractionCard({
        doc,
        interaction,
        onResolve: (resolution) => {
          store.respondInteraction({
            sessionKey: targetSessionKey,
            interactionId: targetInteractionId,
            resolution,
          });
        },
      });
      interactionEls.set(interaction.id, {
        el: mountedCard.element,
        titleEl: mountedCard.titleEl,
      });
      interactionsHost.appendChild(mountedCard.element);
      newestInteraction = {
        el: mountedCard.element,
        type: interaction.type,
        title: mountedCard.titleEl.textContent || "",
      };
    }
    pruneMap(interactionEls, seenInteractionIds, (e) => e.el.remove());

    composer.sync(session.composer, session.phase);
    const hostDrawer = container.closest("[data-acp-drawer]");
    const canMoveFocus =
      (!hostDrawer || !hostDrawer.hasAttribute("hidden")) &&
      !doc.querySelector("dialog[open]");
    if (newestInteraction) {
      interactionStatus.textContent = newestInteraction.title;
      if (canMoveFocus) {
        if (newestInteraction.type === "permission") {
          newestInteraction.el.focus();
        } else {
          const firstField = /** @type {HTMLElement | null} */ (
            newestInteraction.el.querySelector("input:not(:disabled), select:not(:disabled), button:not(:disabled)")
          );
          (firstField ?? newestInteraction.el).focus();
        }
      }
    } else if (prevInteractionCount > 0 && seenInteractionIds.size === 0) {
      interactionStatus.textContent = "";
      if (canMoveFocus && (hadFocusInInteractions || doc.activeElement === doc.body)) {
        composer.textarea.focus();
      }
    }
    prevInteractionCount = seenInteractionIds.size;
    scroller.notifyContentGrew();
  };

  const viewHandle = store.attachView({
    scope: { kind: "active-session" },
    sink: {
      onHydrate(session, storeSnap) {
        pruneClocks(session, storeSnap.sessions);
        renderActiveSession(session, storeSnap.connectionPhase);
      },
      onFlush(batch) {
        if (batch.sessionDirtyMask & DirtyMask.STRUCTURE) {
          pruneClocks(batch.session, batch.sessionSummaries);
        }
        renderActiveSession(
          batch.session,
          batch.connectionPhase,
          batch.dirtyItems,
          batch.sessionDirtyMask,
        );
      },
    },
  });
  bag.add(() => viewHandle.detach());

  return {
    topbar,
    actionsHost: composer.actionsHost,
    focusComposer: () => composer.textarea.focus(),
    destroy: () => {
      bag.destroy();
      clearRenderedMaps();
      container.replaceChildren();
    },
  };
}
