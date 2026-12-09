// @ts-check
import { t } from "../modules/shared.js";
import { isModelConfig } from "./dom.js";

// Keep native controls mounted while the Agent acknowledges or replaces its options.
export function mountSessionConfig(host, store, setOption) {
  const doc = host.ownerDocument;
  const controls = new Map();
  const pending = new Set();
  let sessionKey = null;
  let previousOptions = [];
  let lastBusy = false;

  function fillChoices(select, config, query) {
    const groups = new Map();
    const fragment = doc.createDocumentFragment();
    const term = query.trim().toLowerCase();
    const model = isModelConfig(config);
    let matches = 0;
    for (const choice of config.options) {
      const match = !term || `${choice.id} ${choice.name}`.toLowerCase().includes(term);
      if (match) matches++;
      if (!match && choice.id !== config.currentValue) continue;
      const option = doc.createElement("option");
      option.value = choice.id;
      option.textContent = choice.name;
      const slash = model ? choice.id.indexOf("/") : -1;
      if (slash <= 0) {
        fragment.append(option);
        continue;
      }
      const provider = choice.id.slice(0, slash);
      if (!groups.has(provider)) {
        const group = doc.createElement("optgroup");
        group.label = provider;
        groups.set(provider, group);
        fragment.append(group);
      }
      if (choice.name.startsWith(`${provider}/`)) option.textContent = choice.name.slice(slash + 1);
      groups.get(provider).append(option);
    }
    if (!matches && term) {
      const empty = doc.createElement("option");
      empty.disabled = true;
      empty.textContent = t("acp_no_matching_models", "No matching models");
      fragment.append(empty);
    }
    select.replaceChildren(fragment);
    select.value = config.currentValue;
  }

  function create(config) {
    const select = config.type === "select";
    const input = doc.createElement(select ? "select" : "input");
    const root = select ? input : doc.createElement("label");
    const caption = doc.createTextNode("");
    if (select) input.className = "aui-select";
    else {
      input.type = "checkbox";
      root.className = "aui-session__controls";
      root.append(input, caption);
    }
    const field = { input, root, caption, config, search: null };
    input.onchange = async () => {
      if (!input.isConnected || controls.get(config.id) !== field) return;
      const key = sessionKey;
      const value = select ? input.value : input.checked;
      if (!key || pending.has(key)) {
        if (select) input.value = field.config.currentValue;
        else input.checked = field.config.currentValue;
        return;
      }
      pending.add(key);
      sync(store.getSessionSnapshot(key));
      try {
        await setOption(key, config.id, value);
      } finally {
        pending.delete(key);
        if (sessionKey === key && host.isConnected) {
          sync(store.getSessionSnapshot(key));
          // Reconcile the control with the Agent's acknowledged value (including on rejection).
          if (select) input.value = field.config.currentValue;
          else input.checked = field.config.currentValue;
        }
      }
    };
    return field;
  }

  function sync(session) {
    const key = session?.sessionKey ?? null;
    const options = session?.configOptions ?? [];
    const busy = pending.has(key);
    if (
      key === sessionKey &&
      busy === lastBusy &&
      options.length === previousOptions.length &&
      options.every((cfg, i) => cfg === previousOptions[i])
    ) {
      return;
    }
    previousOptions = options;
    lastBusy = busy;
    const focused = key === sessionKey && host.contains(doc.activeElement) ? doc.activeElement : null;
    if (sessionKey !== key) {
      host.replaceChildren();
      controls.clear();
      sessionKey = key;
    }
    const busyAttr = String(busy);
    host.setAttribute("aria-busy", busyAttr);
    const ordered = [];
    const live = new Set();
    for (const config of options) {
      if (config.type !== "boolean" && !(config.type === "select" && config.options?.length)) continue;
      let field = controls.get(config.id);
      const changed = field?.config !== config;
      if (field?.config.type !== config.type) {
        field?.root.remove();
        field?.search?.remove();
        field = create(config);
        controls.set(config.id, field);
      }
      live.add(config.id);
      field.config = config;
      const { input, root } = field;
      const model = isModelConfig(config);
      if (model && config.type === "select" && config.options.length > 12) {
        if (!field.search) {
          const search = doc.createElement("input");
          search.type = "search";
          search.className = "aui-input";
          search.placeholder = t("acp_search_models", "Search models");
          search.setAttribute("aria-label", search.placeholder);
          search.oninput = () => fillChoices(input, field.config, search.value);
          field.search = search;
        }
        ordered.push(field.search);
      } else if (field.search) {
        field.search.remove();
        field.search = null;
      }
      if (changed) {
        const label = model ? t("model", "Model") : config.id === "mode" ? t("acp_mode", "Mode") : config.name;
        input.setAttribute("aria-label", label);
        if (config.type === "select") fillChoices(input, config, field.search?.value ?? "");
        else {
          field.caption.data = label;
          input.checked = config.currentValue;
        }
      }
      input.setAttribute("aria-disabled", busyAttr);
      ordered.push(root);
    }
    for (const [id, field] of controls) {
      if (!live.has(id)) {
        field.search?.remove();
        field.root.remove();
        controls.delete(id);
      }
    }
    ordered.forEach((node, index) => {
      const current = host.children[index];
      if (node !== current) host.insertBefore(node, current ?? null);
    });
    if (focused?.isConnected && doc.activeElement !== focused) focused.focus({ preventScroll: true });
  }
  return sync;
}
