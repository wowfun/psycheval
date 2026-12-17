// @ts-check
import { mountSessionOrganizer as mountOrganizerRecipe } from "../ui/session-organizer.js";
import { serveApi } from "./http.js";
import { formatMessage, t } from "./shared.js";

/**
 * @typedef {{
 *   readonly sessionId: string;
 *   readonly title?: string;
 *   readonly updatedAt?: string;
 *   readonly alias?: string;
 *   readonly pinned?: boolean;
 *   readonly archived?: boolean;
 * }} StoredSessionDecoration
 */

/**
 * @param {HTMLElement} host
 * @param {HTMLElement} identity
 * @param {HTMLButtonElement} trigger
 * @param {import("../vendor/pretty-aui/acp/driver.js").AcpController} controller
 * @param {string} agentId
 * @param {string} cwd
 * @param {{
 *   readonly reportError: (message: string) => void;
 *   savedTitle?: { readonly sessionId?: string; readonly title?: string };
 *   readonly saveTitle: (hint: { readonly sessionId: string; readonly title: string }) => void;
 * }} options
 */
export function mountSessionOrganizer(
  host,
  identity,
  trigger,
  controller,
  agentId,
  cwd,
  { reportError, savedTitle, saveTitle },
) {
  const path = `/api/acp/agents/${encodeURIComponent(agentId)}/organization`;
  /** @type {Map<string, { readonly sessionId: string; readonly title?: string; readonly updatedAt?: string }>} */
  const sessions = new Map();
  /** @type {Map<string, number>} */
  const createdAt = new Map();
  /** @type {Map<string, StoredSessionDecoration>} */
  let decorations = new Map();
  /** @type {string | undefined} */
  let cursor;
  let openTicket = 0;
  let revision = 0;
  let disposed = false;
  /** @type {{ readonly sessionId: string; readonly title?: string } | null} */
  let selected = null;

  function currentSession() {
    if (!selected) return null;
    const id = selected.sessionId;
    const agentTitle =
      selected.title || sessions.get(id)?.title || decorations.get(id)?.title;
    const remembered =
      savedTitle?.sessionId === id && typeof savedTitle.title === "string"
        ? savedTitle.title
        : undefined;
    return {
      ...sessions.get(id),
      sessionId: id,
      title: agentTitle || remembered,
    };
  }

  /**
   * @param {string} id
   * @param {readonly import("../vendor/pretty-aui/session/store.js").SessionSummarySnapshot[]} [summaries]
   */
  function rawSessionForPatch(id, summaries = controller.store.getSessionSummaries()) {
    const remote = sessions.get(id);
    const local = summaries.find((s) => s.remoteSessionId === id);
    const stored = decorations.get(id);
    const remembered =
      savedTitle?.sessionId === id && typeof savedTitle.title === "string"
        ? savedTitle.title
        : undefined;
    return {
      sessionId: id,
      title:
        remote?.title ||
        local?.title ||
        (selected?.sessionId === id ? selected.title : undefined) ||
        stored?.title ||
        remembered,
      updatedAt: remote?.updatedAt ?? stored?.updatedAt,
    };
  }

  /**
   * @param {readonly import("../vendor/pretty-aui/session/store.js").SessionSummarySnapshot[]} [summaries]
   * @returns {import("../ui/session-organizer.js").SessionOrganizerData}
   */
  function buildData(summaries = controller.store.getSessionSummaries()) {
    const current = currentSession();
    if (
      current?.title &&
      (savedTitle?.sessionId !== current.sessionId ||
        savedTitle.title !== current.title)
    ) {
      const nextSaved = { sessionId: current.sessionId, title: current.title };
      savedTitle = nextSaved;
      saveTitle(nextSaved);
    }

    /** @type {Map<string, { readonly sessionId: string; readonly title?: string; readonly updatedAt?: string }>} */
    const all = new Map(decorations);
    for (const [id, row] of sessions) all.set(id, row);
    const loaded = new Map(summaries.map((s) => [s.remoteSessionId, s]));
    for (const [id, s] of loaded) {
      if (!all.has(id)) {
        all.set(id, {
          sessionId: id,
          ...(s.title !== undefined ? { title: s.title } : {}),
        });
      }
    }
    if (current && !all.has(current.sessionId)) {
      all.set(current.sessionId, {
        sessionId: current.sessionId,
        ...(current.title !== undefined ? { title: current.title } : {}),
      });
    }

    const activeSessionKey = controller.store.activeSessionKey;
    const canDelete = Boolean(controller.capabilities.deleteSession);
    /** @type {import("../ui/session-organizer.js").SessionOrganizerRow[]} */
    const rows = [];
    for (const session of all.values()) {
      const id = session.sessionId;
      const pref = decorations.get(id);
      const local = loaded.get(id);
      const reported = session.updatedAt ? Date.parse(session.updatedAt) : NaN;
      const updatedAt = Number.isFinite(reported)
        ? reported
        : local
          ? createdAt.get(local.sessionKey)
          : undefined;
      const title =
        pref?.alias ||
        local?.title ||
        session.title ||
        (current?.sessionId === id ? current.title : undefined);
      rows.push({
        id,
        ...(title ? { title } : {}),
        ...(local ? { phase: local.phase } : {}),
        ...(local
          ? { pendingInteractionCount: local.pendingInteractionCount }
          : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
        pinned: Boolean(pref?.pinned),
        archived: Boolean(pref?.archived),
        active: Boolean(local && local.sessionKey === activeSessionKey),
        deletable: canDelete,
        renamable: true,
      });
    }

    const activeTitle =
      (current &&
        (decorations.get(current.sessionId)?.alias || current.title)) ||
      undefined;

    return {
      activeId: current?.sessionId ?? null,
      ...(activeTitle ? { activeTitle } : {}),
      rows,
      hasMore: Boolean(cursor),
    };
  }

  /**
   * @param {readonly import("../vendor/pretty-aui/session/store.js").SessionSummarySnapshot[]} [summaries]
   */
  function sync(summaries) {
    if (!disposed) ui.update(buildData(summaries));
  }

  /**
   * @param {string} id
   * @param {{ readonly alias?: string; readonly pinned?: boolean; readonly archived?: boolean }} changes
   */
  async function writeChanges(id, changes) {
    const base = rawSessionForPatch(id);
    const row = /** @type {StoredSessionDecoration | null} */ (
      await serveApi(path, {
        method: "PATCH",
        body: {
          sessionId: base.sessionId,
          title: base.title,
          updatedAt: base.updatedAt,
          ...changes,
        },
      })
    );
    if (disposed) return;
    revision += 1;
    if (row) decorations.set(id, row);
    else decorations.delete(id);
    sync();
  }

  const ui = mountOrganizerRecipe({
    doc: host.ownerDocument,
    dialogHost: host,
    identityHost: identity,
    triggerHost: trigger,
    initialData: { rows: [] },
    labels: {
      dialogTitle: t("acp_session", "Session"),
      historyButton: t("acp_history", "Session history"),
      archivedToggle: t("acp_archived", "Archived"),
      closeDialog: t("close", "Close"),
      untitledSession: t("acp_untitled", "Untitled session"),
      renameSession: t("acp_rename", "Rename session"),
      renameTitleAria: (title) =>
        formatMessage("acp_rename_title", "Rename {title}", { title }),
      renameHintTitle: (title) =>
        formatMessage(
          "acp_title_rename_hint",
          "{title} — double-click to rename",
          { title },
        ),
      save: t("save", "Save"),
      cancel: t("cancel", "Cancel"),
      copySessionId: t("acp_copy_session_id", "Copy session ID"),
      copiedSessionId: t("acp_copied_session_id", "Session ID copied."),
      pinSession: t("acp_pin", "Pin session"),
      unpinSession: t("acp_unpin", "Unpin session"),
      pinnedBadge: t("acp_pinned", "Pinned"),
      archiveSession: t("acp_archive", "Archive session"),
      restoreSession: t("acp_restore", "Restore session"),
      deleteSession: t("acp_delete_session", "Delete session"),
      confirmDeleteAction: t("delete", "Delete"),
      confirmDelete: (title) =>
        formatMessage("acp_confirm_delete_session", "Delete “{title}”?", {
          title,
        }),
      rowActionsAria: (title) =>
        formatMessage("acp_session_actions", "Actions for {title}", { title }),
      loadMore: t("acp_load_more", "Load more"),
      emptyActive: t("acp_no_session", "No session yet"),
      emptyArchived: t("acp_no_session", "No session yet"),
      awaitingUser: t("acp_phase_awaiting_user", "Awaiting user"),
      pendingInteractions: (count) =>
        formatMessage(
          "acp_pending_interactions",
          "{count} pending interactions",
          { count },
        ),
      phaseLabel: (phase) =>
        t(
          `acp_phase_${phase === "requires_action" ? "awaiting_user" : phase}`,
          phase,
        ),
      ageNow: t("acp_session_age_now", "now"),
      ageMinute: (count) =>
        formatMessage("acp_session_age_minute", "{count}min", { count }),
      ageHour: (count) =>
        formatMessage("acp_session_age_hour", "{count}h", { count }),
      ageDay: (count) =>
        formatMessage("acp_session_age_day", "{count}d", { count }),
      ageMonth: (count) =>
        formatMessage("acp_session_age_month", "{count}mo", { count }),
      ageYear: (count) =>
        formatMessage("acp_session_age_year", "{count}y", { count }),
      actionFailed: (detail) =>
        formatMessage(
          "acp_session_action_failed",
          "Session request failed: {detail}",
          { detail },
        ),
    },
    onReportError: reportError,
    async onOpen() {
      const ticket = ++openTicket;
      const startRevision = revision;
      const [stored, first] = await Promise.all([
        serveApi(path),
        controller.capabilities.listSessions
          ? controller.listSessions(cwd)
          : null,
      ]);
      if (disposed || ticket !== openTicket) return;
      if (revision === startRevision) {
        decorations = new Map(
          stored.map((/** @type {StoredSessionDecoration} */ row) => [
            row.sessionId,
            row,
          ]),
        );
      }
      const summaries = controller.store.getSessionSummaries();
      if (first) {
        const loadedIds = new Set(summaries.map((s) => s.remoteSessionId));
        for (const id of sessions.keys()) {
          if (!loadedIds.has(id)) sessions.delete(id);
        }
        for (const row of first.sessions) sessions.set(row.sessionId, row);
        cursor = first.nextCursor ?? undefined;
      }
      sync(summaries);
    },
    async onLoadMore() {
      const ticket = openTicket;
      const page = await controller.listSessions(cwd, cursor);
      if (disposed || ticket !== openTicket) return;
      for (const session of page.sessions) {
        sessions.set(session.sessionId, session);
      }
      cursor = page.nextCursor ?? undefined;
      sync();
      if (!cursor && ui.dialog.open) {
        const fallback = /** @type {HTMLElement | null} */ (
          ui.dialog.querySelector(
            ".aui-organizer__list > :last-child .aui-organizer__row-select",
          )
        );
        fallback?.focus({ preventScroll: true });
      }
    },
    async onSelect(id) {
      const local = controller.store
        .getSessionSummaries()
        .find((s) => s.remoteSessionId === id);
      if (local) controller.selectSession(local.sessionKey);
      else await controller.openSession(id);
    },
    async onRename(id, alias) {
      await writeChanges(id, { alias });
    },
    async onTogglePin(id, pinned) {
      await writeChanges(id, { pinned });
    },
    async onToggleArchive(id, archived) {
      await writeChanges(id, { archived });
    },
    async onDelete(id) {
      await controller.deleteSession(id);
      sessions.delete(id);
      if (decorations.has(id)) {
        await writeChanges(id, { pinned: false, archived: false, alias: "" });
      } else {
        sync();
      }
    },
  });

  /**
   * @param {import("../vendor/pretty-aui/session/store.js").SessionSnapshot | null} session
   */
  function updateSelection(session) {
    if (
      session?.remoteSessionId === selected?.sessionId &&
      session?.title === selected?.title
    ) {
      return;
    }
    selected = session
      ? {
          sessionId: session.remoteSessionId,
          ...(session.title !== undefined ? { title: session.title } : {}),
        }
      : null;
    sync();
  }

  const titleView = controller.store.attachView({
    scope: { kind: "active-session" },
    sink: {
      onHydrate: updateSelection,
      onFlush: (batch) => updateSelection(batch.session),
    },
  });

  const initialRevision = revision;
  serveApi(path)
    .then((stored) => {
      if (disposed || openTicket !== 0 || revision !== initialRevision) return;
      decorations = new Map(
        stored.map((/** @type {StoredSessionDecoration} */ row) => [
          row.sessionId,
          row,
        ]),
      );
      sync();
    })
    .catch((error) => {
      if (!disposed) reportError(error.message);
    });

  const stopStatusUpdates = controller.store.onLifecycle((event) => {
    if (
      !ui.getState().dialogOpen ||
      ![
        "phase_changed",
        "interaction_added",
        "interaction_resolved",
        "session_selected",
      ].includes(event.type)
    ) {
      return;
    }
    sync();
  });

  return {
    /** @param {string} key */
    rememberCreation(key) {
      const summaries = controller.store.getSessionSummaries();
      const living = new Set(summaries.map((s) => s.sessionKey));
      for (const id of createdAt.keys()) {
        if (!living.has(id)) createdAt.delete(id);
      }
      if (living.has(key)) createdAt.set(key, Date.now());
      if (ui.getState().dialogOpen) sync(summaries);
    },
    destroy() {
      disposed = true;
      openTicket += 1;
      titleView.detach();
      stopStatusUpdates();
      ui.destroy();
    },
  };
}
