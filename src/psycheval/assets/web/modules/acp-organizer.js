// @ts-check
import { serveApi } from "./http.js";
import { formatMessage, t } from "./shared.js";
import { createMenu } from "../ui/menu.js";

function button(label, onClick) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "aui-btn";
  el.textContent = label;
  el.addEventListener("click", onClick);
  return el;
}

export function mountSessionOrganizer(host, topbar, controller, agentId, cwd, activeKey) {
  const path = `/api/acp/agents/${encodeURIComponent(agentId)}/organization`;
  const title = t("acp_session", "Session");
  const dialog = document.createElement("dialog");
  dialog.className = "aui-root acp-sessions";
  dialog.setAttribute("aria-label", title);
  const header = document.createElement("header");
  const heading = document.createElement("strong");
  heading.textContent = title;
  const rows = document.createElement("div");
  rows.className = "acp-session-list";
  const notice = document.createElement("p");
  notice.setAttribute("role", "alert");
  notice.hidden = true;
  const sessions = new Map();
  const createdAt = new Map();
  let decorations = new Map();
  let cursor;
  let archived = false;
  let generation = 0;
  let busy = false;
  let menu;
  /** @type {string | null} */
  let menuRowId = null;
  /** @type {(() => void) | null} */
  let cancelRename = null;
  const trigger = button(title, open);
  trigger.setAttribute("aria-haspopup", "dialog");
  const toggle = button(t("acp_archived", "Archived"), () => { archived = !archived; render(); });
  const more = button(t("acp_load_more", "Load more"), () => act(loadPage, () => {
    (more.hidden ? rows.lastElementChild?.querySelector("button") : more)?.focus();
  }));
  const close = button(t("close", "Close"), () => dialog.close());
  close.autofocus = true;
  header.append(heading, toggle, close);
  dialog.append(header, notice, rows, more);
  topbar.prepend(trigger);
  host.append(dialog);

  function closeRowMenu() {
    menu?.destroy();
    menu = undefined;
    menuRowId = null;
  }

  async function act(operation, restoreFocus = null) {
    if (busy) return;
    const ticket = generation;
    busy = true;
    rows.inert = true;
    rows.setAttribute("aria-busy", "true");
    more.disabled = toggle.disabled = true;
    notice.textContent = "";
    notice.hidden = true;
    try { await operation(ticket); }
    catch (error) {
      if (ticket === generation) {
        notice.hidden = false;
        notice.textContent = formatMessage(
          "acp_session_action_failed",
          "Session request failed: {detail}",
          { detail: error.message },
        );
      }
    } finally {
      if (ticket === generation) {
        busy = false;
        rows.inert = false;
        rows.removeAttribute("aria-busy");
        more.disabled = toggle.disabled = false;
        if (dialog.open) restoreFocus?.();
      }
    }
  }
  async function loadPage(ticket) {
    const page = await controller.listSessions(cwd, cursor);
    if (ticket !== generation) return;
    for (const session of page.sessions) sessions.set(session.sessionId, session);
    cursor = page.nextCursor;
    render();
  }
  function open() {
    ++generation;
    busy = false;
    archived = false;
    render();
    dialog.showModal();
    act(async ticket => {
      const [stored, first] = await Promise.all([
        serveApi(path),
        controller.capabilities.listSessions ? controller.listSessions(cwd) : null,
      ]);
      if (ticket !== generation) return;
      decorations = new Map(stored.map(row => [row.sessionId, row]));
      const summaries = controller.store.getSessionSummaries();
      if (first) {
        // Keep off-page display hints only for histories that are still open locally.
        const loadedIds = new Set(summaries.map(s => s.remoteSessionId));
        for (const id of sessions.keys()) if (!loadedIds.has(id)) sessions.delete(id);
        for (const row of first.sessions) sessions.set(row.sessionId, row);
        cursor = first.nextCursor;
      }
      render(summaries);
    });
  }
  dialog.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (menu?.behavior.isOpen) {
      event.preventDefault();
      event.stopPropagation();
      menu.behavior.close({ restoreFocus: true });
      return;
    }
    if (cancelRename) {
      event.preventDefault();
      event.stopPropagation();
      const cancel = cancelRename;
      cancelRename = null;
      cancel();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    dialog.close();
  });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    generation++;
    busy = false;
    cancelRename = null;
    closeRowMenu();
    if (trigger.isConnected) trigger.focus();
  });
  async function patch(session, changes, ticket) {
    const { sessionId, title, updatedAt } = session;
    const row = await serveApi(path, { method: "PATCH", body: { sessionId, title, updatedAt, ...changes } });
    if (ticket !== generation) return;
    if (row) decorations.set(sessionId, row);
    else decorations.delete(sessionId);
    render();
  }
  function focusRow(id) {
    const row = Array.from(rows.children).find(el => el.getAttribute("data-session-id") === id);
    const target = row?.querySelector("form input") ?? row?.querySelector('[aria-haspopup="menu"]') ?? rows.querySelector(".acp-session-name");
    (target instanceof HTMLElement ? target : toggle).focus();
  }
  function render(summaries = controller.store.getSessionSummaries()) {
    const all = new Map(decorations);
    for (const [id, row] of sessions) all.set(id, row);
    const loaded = new Map(summaries.map(s => [s.remoteSessionId, s]));
    for (const [id, s] of loaded) if (!all.has(id)) all.set(id, { sessionId: id, title: s.title });
    toggle.setAttribute("aria-pressed", String(archived));
    more.hidden = !cursor || archived;
    cancelRename = null;
    closeRowMenu();
    rows.replaceChildren();
    const timeOf = s => {
      const reported = Date.parse(s.updatedAt);
      return Number.isFinite(reported) ? reported : createdAt.get(loaded.get(s.sessionId)?.sessionKey);
    };
    const sorted = [...all.values()]
      .filter(s => Boolean(decorations.get(s.sessionId)?.archived) === archived)
      .map(session => ({ session, pref: decorations.get(session.sessionId) ?? {}, timestamp: timeOf(session) }))
      .sort((a, b) => Number(Boolean(b.pref.pinned)) - Number(Boolean(a.pref.pinned))
        || (b.timestamp ?? -Number.MAX_VALUE) - (a.timestamp ?? -Number.MAX_VALUE));
    for (const { session, pref, timestamp } of sorted) {
      const id = session.sessionId;
      const label = pref.alias || session.title || id;
      const row = document.createElement("div");
      row.className = "acp-session-row";
      row.dataset.sessionId = id;
      if (loaded.get(id)?.sessionKey === activeKey()) row.setAttribute("aria-current", "true");
      const select = button(label, () => act(async ticket => {
        const local = loaded.get(id);
        if (local) controller.selectSession(local.sessionKey);
        else await controller.openSession(id);
        if (ticket === generation) dialog.close();
      }));
      row.append(select);
      select.classList.add("acp-session-name");
      select.title = label;
      if (timestamp !== undefined) {
        const time = document.createElement("time");
        time.dateTime = new Date(timestamp).toISOString();
        const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
        if (!minutes) time.textContent = t("acp_session_age_now", "now");
        else if (minutes < 60) time.textContent = formatMessage("acp_session_age_minute", "{count}min", { count: minutes });
        else if (minutes < 1440) time.textContent = formatMessage("acp_session_age_hour", "{count}h", { count: Math.floor(minutes / 60) });
        else {
          const days = Math.floor(minutes / 1440);
          if (days < 7) time.textContent = formatMessage("acp_session_age_day", "{count}d", { count: days });
          else if (days < 30) time.textContent = formatMessage("acp_session_age_week", "{count}w", { count: Math.floor(days / 7) });
          else if (days < 365) time.textContent = formatMessage("acp_session_age_month", "{count}m", { count: Math.floor(days / 30) });
          else time.textContent = formatMessage("acp_session_age_year", "{count}y", { count: Math.floor(days / 365) });
        }
        time.title = new Date(timestamp).toLocaleString();
        row.append(time);
      }
      const pending = loaded.get(id)?.pendingInteractionCount;
      if (pending) {
        const badge = document.createElement("span");
        badge.className = "aui-badge";
        badge.textContent = pending === 1
          ? t("acp_one_pending_interaction", "1 pending interaction")
          : formatMessage("acp_pending_interactions", "{count} pending interactions", { count: pending });
        row.append(badge);
      }
      const edit = changes => act(ticket => patch(session, changes, ticket), () => focusRow(id));
      const togglePin = () => edit({ pinned: !pref.pinned });
      const toggleArchive = () => edit({ archived: !archived });
      const pin = button(pref.pinned ? t("acp_unpin", "Unpin session") : t("acp_pin", "Pin session"), togglePin);
      const archive = button(archived ? t("acp_restore", "Restore session") : t("acp_archive", "Archive session"), toggleArchive);
      pin.setAttribute("aria-pressed", String(Boolean(pref.pinned)));
      const renameLabel = t("acp_rename", "Rename session");
      function rename() {
        const form = document.createElement("form");
        const input = document.createElement("input");
        input.setAttribute("aria-label", renameLabel);
        input.maxLength = 256;
        input.value = pref.alias || session.title || "";
        const save = document.createElement("button");
        save.textContent = t("save", "Save");
        const restoreRow = () => { render(); focusRow(id); };
        cancelRename = restoreRow;
        form.onsubmit = event => { event.preventDefault(); cancelRename = null; edit({ alias: input.value.trim() }); };
        form.append(input, save, button(t("cancel", "Cancel"), restoreRow));
        row.replaceChildren(form);
        input.focus();
        input.select();
      }
      function remove() {
        if (!window.confirm(formatMessage("acp_confirm_delete_session", "Delete “{title}”?", { title: label }))) return;
        act(async ticket => {
          await controller.deleteSession(id);
          sessions.delete(id);
          if (decorations.has(id)) await patch(session, { pinned: false, archived: false, alias: "" }, ticket);
          else if (ticket === generation) render();
        }, () => focusRow(id));
      }
      const items = [
        { id: "pin", label: pin.textContent, run: togglePin },
        { id: "archive", label: archive.textContent, run: toggleArchive },
        { id: "rename", label: renameLabel, run: rename },
      ];
      if (controller.capabilities.deleteSession) items.push({ id: "delete", label: t("acp_delete_session", "Delete session"), run: remove });
      const actions = button("⋯", openMenu);
      actions.setAttribute("aria-haspopup", "menu");
      actions.setAttribute("aria-label", formatMessage("acp_session_actions", "Actions for {title}", { title: label }));
      function openMenu() {
        if (menu?.behavior.isOpen && menuRowId === id) return;
        closeRowMenu();
        menuRowId = id;
        menu = createMenu({
          trigger: actions,
          items,
          onAction: action => {
            // Let the menu restore focus before the inline rename field takes it.
            queueMicrotask(() => items.find(item => item.id === action)?.run());
          },
        });
        menu.behavior.open();
      }
      row.oncontextmenu = event => { event.preventDefault(); openMenu(); };
      pin.classList.add("acp-quick");
      archive.classList.add("acp-quick");
      row.append(archive, pin, actions);
      rows.append(row);
    }
    if (!sorted.length) rows.textContent = t("acp_no_session", "No session yet");
  }
  return {
    rememberCreation(key) {
      const living = new Set(controller.store.getSessionSummaries().map(s => s.sessionKey));
      for (const id of createdAt.keys()) if (!living.has(id)) createdAt.delete(id);
      if (living.has(key)) createdAt.set(key, Date.now());
    },
    destroy() { generation++; cancelRename = null; closeRowMenu(); dialog.remove(); trigger.remove(); },
  };
}
