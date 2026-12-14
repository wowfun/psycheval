import { formatMessage, t } from "./shared.js";

const pending = new Set();

function empty(value) {
  return value == null || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && !value.length);
}

export function canStartFill(edit, type) {
  return typeof edit?.commitFill === "function" && edit.fillSource !== false && !empty(edit.value)
    && (type !== "number" || Number.isFinite(Number(edit.value)));
}

function seriesValue(value, type, unique, offset) {
  if (type === "number") {
    const next = Number(value) + offset;
    if (!Number.isFinite(next) || Math.abs(next) > Number.MAX_SAFE_INTEGER) throw new Error(t("fill_number", "Number outside the supported range"));
    return next;
  }
  if (unique) {
    return String(value).replace(/\d+$/, digits => {
      const next = BigInt(digits) + BigInt(offset);
      if (next < 0n) throw new Error(t("fill_number", "Number outside the supported range"));
      return next.toString().padStart(digits.length, "0");
    });
  }
  return Array.isArray(value) ? [...value] : value;
}

function sameValue(a, b) {
  return a === b || (Array.isArray(a) && Array.isArray(b)
    && a.length === b.length && a.every((item, i) => item === b[i]));
}

// Each direction has its own sequence. Keep prefix counts so reversing the
// pointer needs no new validation, serialization, or row resolution.
export function createFillPlanner(rows, start, type) {
  const seed = rows[start];
  const directions = new Map();
  return end => {
    const direction = Math.sign(end - start);
    const distance = Math.abs(end - start);
    if (!directions.has(direction)) {
      directions.set(direction, {
        seen: new Set([seed.key]), owners: new Set(), occupied: new Map(), changes: [],
        prefixes: [{ count: 0, overwrite: 0, last: seed.value }],
      });
    }
    const branch = directions.get(direction);
    const { seen, owners, occupied, changes, prefixes } = branch;
    while (prefixes.length <= distance) {
      if (branch.error) throw branch.error;
      const entry = rows[start + direction * prefixes.length];
      const { edit, row, key, value: previous } = entry;
      const prefix = prefixes.at(-1);
      if (typeof edit?.commitFill !== "function" || seen.has(key)) {
        prefixes.push(prefix);
        continue;
      }
      try {
        const value = seriesValue(seed.value, type, seed.edit.unique, direction * seen.size);
        seen.add(key);
        const populated = !empty(previous);
        const equal = type === "number" ? populated && Number(previous) === value : sameValue(previous, value);
        if (equal) {
          prefixes.push({ ...prefix, last: value });
          continue;
        }
        owners.add(edit.ownerKey ?? key);
        if (owners.size > 128 || changes.length >= 1024) {
          throw new Error(t("fill_limit", "Select up to 128 records and 1,024 changed cells per fill."));
        }
        edit.validateFill?.(value, row);
        if (edit.unique) {
          const scope = edit.uniqueScope ?? "";
          if (!occupied.has(scope)) occupied.set(scope, new Set(edit.occupied(row)));
          const names = occupied.get(scope);
          if (names.has(value)) throw new Error(`${t("fill_duplicate", "Already in use")}: ${value}`);
          names.add(value);
        }
        changes.push({ ...entry, previous, value });
        prefixes.push({ count: changes.length, overwrite: prefix.overwrite + Number(populated), last: value });
      } catch (error) {
        branch.error = error;
        throw error;
      }
    }
    const { count, overwrite, last } = prefixes[distance];
    return { changes: changes.slice(0, count), skipped: distance - count, overwrite, last };
  };
}

/** @typedef {{saved: number, failed?: number, error?: string}} FillResult */

// A single configuration write accepts or rejects the whole selection.
export async function atomicFill(count, write) {
  try {
    await write();
    return { saved: count };
  } catch (error) {
    return { saved: 0, failed: count, error: error.message || String(error) };
  }
}

async function submit(tableId, plan, edit, onChange) {
  const { changes, overwrite } = plan;
  if (!changes.length || pending.has(tableId)) return;
  /** @type {FillResult} */
  let result = { saved: 0 };
  pending.add(tableId);
  try {
    if (overwrite && !window.confirm(formatMessage("fill_confirm", "Fill {total} cells and replace {overwrite} existing values?", { total: changes.length, overwrite }))) return;
    result = await edit.commitFill(changes) ?? result;
    if (result.error) throw new Error(result.error);
  } catch (error) {
    const { saved, failed = error.failedCells || 0 } = result;
    const summary = formatMessage("fill_failed", "{saved} saved, {failed} failed, {remaining} unattempted", {
      saved, failed, remaining: changes.length - saved - failed,
    });
    window.alert(`${error.message || error}\n${summary}`);
  } finally {
    try {
      if (result.saved) await onChange?.();
    } catch (error) {
      window.alert(error.message || String(error));
    } finally {
      pending.delete(tableId);
    }
  }
}

function arrowStep(event) {
  return event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
}

export function bindTableFill(table, { tableId, resolve, onChange }) {
  // Give pointer capture a short grace period if a catalog refresh is due.
  let hover;
  function releaseHover() {
    clearTimeout(hover);
    if (!table.classList.contains("table-filling")) delete table.dataset.tableFillActive;
  }
  table.addEventListener("pointerover", event => {
    if (event.pointerType === "mouse" && event.target.matches("[data-table-fill-handle]")) {
      clearTimeout(hover);
      table.dataset.tableFillActive = "";
      hover = setTimeout(releaseHover, 500);
    }
  });
  table.addEventListener("pointerout", event => {
    if (event.target.matches("[data-table-fill-handle]")) releaseHover();
  });
  table.addEventListener("pointerdown", event => {
    const handle = event.target.closest("[data-table-fill-handle]");
    if (handle && event.button === 0 && event.isPrimary) startFill(event, handle);
  });
  table.addEventListener("keydown", event => {
    if (!event.altKey || !arrowStep(event) || !event.target.matches("td")) return;
    const handle = event.target.querySelector("[data-table-fill-handle]");
    if (handle) startFill(event, handle);
  });
  function startFill(event, handle) {
    event.preventDefault();
    event.stopPropagation();
    if (pending.has(tableId) || table.querySelector("[data-table-cell-editor]") || table.classList.contains("table-filling")) return;
    const cell = handle.closest("td");
    const wrap = table.closest(".table-wrap");
    const rows = [];
    for (const tr of table.tBodies[0].rows) {
      if (!tr.getClientRects().length) continue;
      const td = tr.cells[cell.cellIndex];
      if (td?.dataset.tableColumnKey !== cell.dataset.tableColumnKey) continue;
      const { row, edit } = resolve(td);
      const key = typeof edit?.fillKey === "function" ? edit.fillKey(row) : edit?.fillKey ?? tr.dataset.tableRowKey;
      const value = Array.isArray(edit?.value) ? [...edit.value] : edit?.value;
      rows.push({ cell: td, key, row, edit, value });
    }
    const start = rows.findIndex(entry => entry.cell === cell);
    const type = cell.dataset.valueType;
    if (start < 0 || !canStartFill(rows[start].edit, type)) return;
    const abort = new window.AbortController();
    const options = { signal: abort.signal, capture: true };
    const pointer = event.pointerId;
    const keyboard = event.type === "keydown";
    const planFor = createFillPlanner(rows, start, type);
    clearTimeout(hover);
    if (!keyboard) handle.setPointerCapture(pointer);
    const hint = document.createElement("div");
    hint.className = "table-fill-preview";
    hint.setAttribute("role", "status");
    hint.hidden = true;
    (table.closest("dialog[open]") || document.body).append(hint);
    table.dataset.tableFillActive = "";
    table.classList.add("table-filling");
    cell.classList.add("table-fill-source");
    let y = event.clientY, x = event.clientX, end = start, plan, error, frame;
    let hintWidth = 0, hintHeight = 0;

    function preview(next) {
      if (end !== next) {
        const old = plan?.changes || [];
        end = next;
        plan = error = null;
        hint.hidden = end === start;
        try {
          plan = planFor(end);
          const text = String(plan.last);
          hint.textContent = formatMessage("fill_preview", "{last} · Fill {total} · Skip {skipped} · Replace {overwrite}", {
            last: text.length > 24 ? text.slice(0, 23) + "…" : text,
            total: plan.changes.length, skipped: plan.skipped, overwrite: plan.overwrite,
          });
        } catch (e) {
          error = e;
          hint.textContent = e.message;
        }
        const current = plan?.changes || [];
        const common = old[0] === current[0] ? Math.min(old.length, current.length) : 0;
        for (let i = common; i < old.length; i++) old[i].cell.classList.remove("table-fill-target");
        for (let i = common; i < current.length; i++) current[i].cell.classList.add("table-fill-target");
        hintWidth = hint.offsetWidth;
        hintHeight = hint.offsetHeight;
      }
      hint.style.left = `${Math.max(0, Math.min(x + 14, innerWidth - hintWidth - 6))}px`;
      hint.style.top = `${Math.max(0, Math.min(y + 16, innerHeight - hintHeight - 6))}px`;
    }
    function update() {
      if (!cell.isConnected || !table.getClientRects().length) return cancel();
      const rect = wrap.getBoundingClientRect();
      const top = Math.max(0, rect.top + (table.tHead?.offsetHeight || 0));
      const bottom = Math.min(innerHeight, rect.top + wrap.clientHeight);
      const target = Math.min(bottom - 1, Math.max(top, y));
      let lo = 0, hi = rows.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (rows[mid].cell.getBoundingClientRect().bottom <= target) lo = mid + 1;
        else hi = mid;
      }
      preview(lo);
      if (end === start && y >= top && y < bottom) return 0;
      return Math.max(-20, Math.min(20, y < top + 28 ? y - top - 28 : Math.max(0, y - bottom + 28)));
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(scroll);
    }
    function scroll() {
      frame = null;
      const speed = update();
      if (!speed) return;
      const before = wrap.scrollTop;
      wrap.scrollTop += speed;
      if (wrap.scrollTop !== before) schedule();
    }
    function cancel() {
      abort.abort();
      if (frame) cancelAnimationFrame(frame);
      if (!keyboard && handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      table.classList.remove("table-filling");
      delete table.dataset.tableFillActive;
      cell.classList.remove("table-fill-source");
      plan?.changes.forEach(item => item.cell.classList.remove("table-fill-target"));
      hint.remove();
    }
    function finish() {
      if (abort.signal.aborted) return;
      cancel();
      if (error) window.alert(error.message);
      else if (plan) void submit(tableId, plan, rows[start].edit, onChange);
    }
    function step(delta) {
      const next = Math.min(rows.length - 1, Math.max(0, end + delta));
      const target = rows[next].cell;
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
      const rect = target.getBoundingClientRect();
      x = rect.left;
      y = rect.bottom;
      preview(next);
    }
    window.addEventListener("blur", cancel, { signal: abort.signal });
    window.addEventListener("keydown", e => {
      if (e.key !== "Escape" && !(keyboard && (arrowStep(e) || e.key === "Enter"))) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape") cancel();
      else if (e.key === "Enter") finish();
      else step(arrowStep(e));
    }, options);
    if (keyboard) {
      cell.addEventListener("blur", cancel, { signal: abort.signal });
      step(arrowStep(event));
      return;
    }
    wrap.addEventListener("scroll", schedule, { signal: abort.signal });
    window.addEventListener("pointermove", e => {
      if (e.pointerId !== pointer) return;
      x = e.clientX;
      y = e.clientY;
      schedule();
    }, options);
    window.addEventListener("pointerup", e => {
      if (e.pointerId !== pointer) return;
      x = e.clientX;
      y = e.clientY;
      update();
      finish();
    }, options);
    for (const name of ["pointercancel", "lostpointercapture"]) {
      window.addEventListener(name, e => { if (e.pointerId === pointer) cancel(); }, options);
    }
  }
}
