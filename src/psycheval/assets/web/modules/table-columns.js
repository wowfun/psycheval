const COLUMN_LAYOUT_VERSION = 2;

function normalizeColumnLayout(columnKeys, value, { retainUnknown = () => false } = {}) {
  const canonical = Array.from(new Set(columnKeys.map(String)));
  const known = new Set(canonical);
  const rawOrder = Array.isArray(value?.order) ? value.order : [];
  const order = [];
  rawOrder.forEach(raw => {
    const key = String(raw || "");
    if ((known.has(key) || retainUnknown(key)) && !order.includes(key)) order.push(key);
  });
  const canonicalIndexes = new Map(canonical.map((key, index) => [key, index]));
  canonical.forEach(key => {
    if (order.includes(key)) return;
    const keyIndex = canonicalIndexes.get(key);
    const nextIndex = order.findIndex(candidate => canonicalIndexes.get(candidate) > keyIndex);
    if (nextIndex >= 0) order.splice(nextIndex, 0, key);
    else order.push(key);
  });
  const visibility = {};
  if (value?.visibility && typeof value.visibility === "object") {
    Object.entries(value.visibility).forEach(([key, mode]) => {
      if ((known.has(key) || retainUnknown(key)) && ["show", "hide"].includes(mode)) visibility[key] = mode;
    });
  }
  return { version: COLUMN_LAYOUT_VERSION, order, visibility };
}

function layoutStorageKey(workspaceId, tableId = "leaderboard") {
  return `peval.${tableId}-columns.v${COLUMN_LAYOUT_VERSION}.${String(workspaceId || "default")}`;
}

function loadColumnLayout(columnKeys, { workspaceId, storage, tableId, retainUnknown } = {}) {
  if (!storage) return normalizeColumnLayout(columnKeys, null, { retainUnknown });
  try {
    return normalizeColumnLayout(columnKeys, JSON.parse(storage.getItem(layoutStorageKey(workspaceId, tableId)) || "null"), { retainUnknown });
  } catch {
    return normalizeColumnLayout(columnKeys, null, { retainUnknown });
  }
}

function saveColumnLayout(layout, { workspaceId, storage, tableId } = {}) {
  if (!storage) return;
  try {
    storage.setItem(layoutStorageKey(workspaceId, tableId), JSON.stringify(layout));
  } catch {
    // Browser storage is optional presentation state.
  }
}

function semanticValuePresent(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim() !== "" && value.trim() !== "-";
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function presenceForColumns(columns, rows, serverPresence = null, activeFilters = null) {
  const result = Object.fromEntries(columns.map(column => {
    if (serverPresence && Object.prototype.hasOwnProperty.call(serverPresence, column.key)) {
      return [column.key, Number(serverPresence[column.key]) > 0];
    }
    const present = rows.some(row => {
      const value = column.presence ? column.presence(row) : column.value ? column.value(row) : row?.[column.key];
      return column.presence && typeof value === "boolean" ? value : semanticValuePresent(value);
    });
    return [column.key, present];
  }));
  if (activeFilters) {
    for (const column of columns) {
      const active = typeof activeFilters === "function"
        ? activeFilters(column.key)
        : activeFilters[column.key];
      if (Array.isArray(active) ? active.length > 0 : Boolean(active)) {
        result[column.key] = true;
      }
    }
  }
  return result;
}

function columnVisibleForLayout(column, layout, presence) {
  const mode = layout?.visibility?.[column.key];
  if (mode === "show") return true;
  if (mode === "hide") return false;
  return column.defaultVisible !== false && Boolean(presence[column.key]);
}

function resolveColumns(columns, layout, presence) {
  const byKey = new Map(columns.map(column => [column.key, column]));
  const ordered = layout.order.flatMap(key => byKey.has(key) ? [byKey.get(key)] : []);
  const visible = ordered.filter(column => columnVisibleForLayout(column, layout, presence));
  return visible;
}

function moveColumn(order, key, direction) {
  const next = [...order];
  const index = next.indexOf(key);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= next.length) return next;
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export {
  COLUMN_LAYOUT_VERSION,
  columnVisibleForLayout,
  layoutStorageKey,
  loadColumnLayout,
  moveColumn,
  normalizeColumnLayout,
  presenceForColumns,
  resolveColumns,
  saveColumnLayout,
  semanticValuePresent,
};
