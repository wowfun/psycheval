import { esc, statusLabel, t } from "./shared.js";
import { bindToolbarMenus, createToolbarMenu } from "./toolbar-menu.js";

const number = value => typeof value === "number" && Number.isFinite(value);
const record = value => value && typeof value === "object" && !Array.isArray(value);
const literal = value => value === null || value === undefined ? "—" : typeof value === "object" ? JSON.stringify(value) : String(value);
const label = value => t(`verification_${value}`, value);

function renderVerificationSummary(meta) {
  const evidence = meta?.verifier_evidence || {};
  const tests = evidence.tests || {};
  const entries = [
    [t("verification_run_status", "Run status"), statusLabel(meta?.status)],
    [meta?.score == null && evidence.score != null ? t("verification_fallback_score", "Verifier score") : t("score", "Score"), meta?.score ?? evidence.score ?? (tests.status === "incomplete" ? t("verification_unscored", "Unscored") : null)],
  ];
  if (tests.passed !== undefined || tests.total !== undefined) entries.push([t("tests_passed_total", "Tests passed / total"), `${tests.passed ?? "—"} / ${tests.total ?? "—"}`]);
  if (evidence.status && evidence.status !== "present") entries.push([t("verification_evidence", "Evidence"), evidence.status === "missing" && ["running", "pending"].includes(meta?.status) ? t("verification_not_generated", "Not generated yet") : label(evidence.status)]);
  if (evidence.reward_consistency && evidence.reward_consistency !== "matched") entries.push([t("reward_consistency", "Reward consistency"), label(evidence.reward_consistency)]);
  if (evidence.llm_judge?.status) entries.push([t("llm_judge_status", "LLM judge status"), label(evidence.llm_judge.status)]);
  if (number(evidence.llm_judge?.score)) entries.push([t("llm_judge_score", "LLM judge score"), evidence.llm_judge.score]);
  const ruleScore = evidence.components?.rule_component_score;
  if (number(ruleScore)) entries.push([label("rule_component_score"), ruleScore]);
  return `<dl class="verification-summary">${entries.map(([name, value]) => `<div><dt>${esc(name)}</dt><dd>${esc(literal(value))}</dd></div>`).join("")}</dl>`;
}

function verdictRow(value, index, rubricOnly) {
  if (!record(value)) return null;
  const name = value.item_id ?? value.id ?? "—";
  const status = value.status ?? value.verdict;
  if (typeof name !== "string" || typeof status !== "string") return null;
  const isRubric = rubricOnly || value.judge_type === "llm_judge" || value.judge_name === "llm_judge"
    || record(value.metadata?.rubric) || typeof value.metadata?.rubric_id === "string"
    || (!value.judge_type && !value.judge_name && name.startsWith("llm:"));
  const description = isRubric ? value.metadata?.rubric?.question : value.metadata?.description;
  return { name, status, score: number(value.score) ? value.score : null,
    itemType: isRubric ? "rubric" : "rule",
    itemId: isRubric ? value.metadata?.rubric?.id ?? value.metadata?.rubric_id ?? name.replace(/^llm:/, "") : name,
    description: typeof description === "string" ? description.trim() : "",
    reason: typeof value.reason === "string" ? value.reason : "",
    evidence: Array.isArray(value.evidence_ids) ? value.evidence_ids.filter(id => typeof id === "string") : [], key: index,
    rubricId: value.judge_name === "llm_judge" && typeof value.metadata?.rubric?.id === "string" ? value.metadata.rubric.id : null };
}

function rewardDetails(data) {
  const rows = [];
  function visit(name, value, depth = 0) {
    if (depth > 16) throw new Error("nested reward limit");
    if (Array.isArray(value)) { value.forEach((item, index) => visit(`${name} [${index + 1}]`, item, depth + 1)); return; }
    if (!record(value) || !number(value.score)) throw new Error("invalid reward detail");
    if (value.kind === "group" && Array.isArray(value.components)) {
      rows.push({ name, score: value.score, status: "group", reason: literal(value.aggregation), evidence: [] });
      for (const component of value.components) {
        if (!record(component) || typeof component.name !== "string" || !number(component.weight)) throw new Error("invalid reward component");
        visit(`${name} / ${component.name} (${t("verification_weight", "weight")} ${component.weight})`, component.detail, depth + 1);
      }
    } else if (["programmatic", "llm", "agent"].includes(value.kind) && Array.isArray(value.criteria)) {
      rows.push({ name, score: value.score, status: value.kind, reason: [value.judge_output, ...(Array.isArray(value.warnings) ? value.warnings : [])].filter(value => typeof value === "string").join("\n"), evidence: [] });
      for (const criterion of value.criteria) {
        if (!record(criterion) || typeof criterion.name !== "string" || !number(criterion.value) || !number(criterion.weight)) throw new Error("invalid criterion");
        rows.push({ name: `${name} / ${criterion.name}`, score: criterion.value, status: criterion.error ? "error" : "criterion",
          reason: [criterion.description, criterion.reasoning, criterion.error, `${t("verification_weight", "weight")}: ${criterion.weight}`].filter(value => typeof value === "string").join("\n"), evidence: [] });
      }
    } else throw new Error("unknown reward detail");
  }
  Object.entries(data).forEach(([name, value]) => visit(name, value));
  return rows;
}

function interpretVerificationFile(path, content, truncated = false) {
  if (truncated) return null;
  const filename = path.split("/").at(-1);
  try {
    if (filename === "reward.txt" && content.trim() && number(Number(content.trim()))) return { metrics: [["reward", Number(content.trim())]], rows: [] };
    if (filename.endsWith(".xml")) {
      if (/<!DOCTYPE|<!ENTITY/i.test(content)) return null;
      const xml = new window.DOMParser().parseFromString(content, "application/xml");
      if (xml.querySelector("parsererror") || !["testsuite", "testsuites"].includes(xml.documentElement.localName)) return null;
      const rows = [...xml.querySelectorAll("testcase")].map((item, index) => {
        const children = [...item.children];
        const detail = children.find(node => node.localName === "error") || children.find(node => node.localName === "failure") || children.find(node => node.localName === "skipped");
        return { key: index, name: [item.getAttribute("classname"), item.getAttribute("name")].filter(Boolean).join(" / "),
          status: detail?.localName === "failure" ? "fail" : detail?.localName || "pass",
          duration: item.getAttribute("time"), reason: detail ? [detail.getAttribute("message"), detail.textContent].filter(Boolean).join("\n") : "", evidence: [] };
      });
      return { metrics: ["pass", "fail", "error", "skipped"].map(status => [label(status), rows.filter(row => row.status === status).length]), rows };
    }
    if (!filename.endsWith(".json")) return null;
    const data = JSON.parse(content);
    if (filename === "reward.json" && number(data)) return { metrics: [["reward", data]], rows: [] };
    if (!record(data)) return null;
    if (filename === "reward.json" && Object.values(data).length && Object.values(data).every(number)) {
      const entries = Object.entries(data);
      return entries.length <= 50 ? { metrics: entries, rows: [] } : { metrics: [], rows: entries.map(([name, score]) => ({ name, score, status: "reward", reason: "", evidence: [] })) };
    }
    if (filename === "reward-details.json" && Object.keys(data).length) return { metrics: [], rows: rewardDetails(data) };
    if (!["score.json", "llm_judge.json"].includes(filename)) return null;
    const metrics = [];
    if (filename === "llm_judge.json") {
      for (const key of ["reward", "overall", "test_pass_rate", "rule_component_score", "llm_judge_component_score", "tests_passed", "tests_total", "llm_judge"]) {
        if (number(data[key])) metrics.push([key, data[key]]);
      }
      for (const key of ["test_status", "judge_status"]) if (typeof data[key] === "string") metrics.push([key, label(data[key])]);
    }
    const rubricOnly = !Array.isArray(data.verdicts) || !data.verdicts.length;
    const verdicts = rubricOnly ? data.rubrics : data.verdicts;
    const rows = Array.isArray(verdicts) ? verdicts.map((value, index) => verdictRow(value, index, rubricOnly)).filter(Boolean) : [];
    const merge = data.metadata?.score_merge || data.score_merge;
    if (merge?.method === "weighted_sum" && merge.applied !== false && ["rule_weight", "rule_score", "llm_weight", "llm_score", "overall"].every(key => number(merge[key]))) {
      const sum = merge.rule_weight + merge.llm_weight;
      const terms = `${merge.rule_weight} × ${merge.rule_score} + ${merge.llm_weight} × ${merge.llm_score}`;
      if (Number.isFinite(sum) && sum > 0) metrics.push([t("verification_formula", "Recorded formula"), `${sum === 1 ? terms : `(${terms}) / ${sum}`} = ${merge.overall}`]);
    }
    return metrics.length || rows.length ? { metrics, rows } : null;
  } catch { return null; }
}

function renderVerificationDocument(model, { onEvidence, onOpenScoringItem, judge = {}, review } = {}) {
  const root = document.createElement("div");
  root.className = "verification-document";
  const metrics = document.createElement("dl");
  metrics.className = "verification-metrics";
  for (const [name, value] of model.metrics) {
    const pair = document.createElement("div");
    if (name === "reason" && typeof value === "string") pair.className = "verification-reason";
    const term = document.createElement("dt"); const description = document.createElement("dd");
    term.textContent = label(name); description.textContent = literal(value);
    pair.append(term, description); metrics.append(pair);
  }
  if (model.metrics.length) root.append(metrics);
  if (!model.rows.length) return root;
  const controls = document.createElement("div"); controls.className = "verification-filters";
  const selectedRubrics = new Set();
  let trySelected;
  if (judge.onTry && model.rows.some(row => row.rubricId)) {
    trySelected = document.createElement("button"); trySelected.className = "action-button";
    trySelected.textContent = t("judge_try_selected", "Try selected"); trySelected.disabled = true;
    trySelected.onclick = () => judge.onTry([...selectedRubrics]); controls.append(trySelected);
  }
  if (judge.onResume && model.rows.some(row => row.rubricId)) {
    const resume = document.createElement("button"); resume.className = "action-button";
    resume.textContent = t("judge_try_rubrics", "Try rubrics"); resume.onclick = () => judge.onResume(); controls.append(resume);
  }
  const search = document.createElement("input"); search.type = "search";
  search.placeholder = t("verification_search_results", "Search results"); search.setAttribute("aria-label", search.placeholder);
  const status = document.createElement("select"); status.setAttribute("aria-label", t("test_status", "Test status"));
  for (const value of ["all", ...new Set(model.rows.map(row => row.status))]) {
    const option = document.createElement("option"); option.value = value; option.textContent = label(value); status.append(option);
  }
  controls.append(search, status); root.append(controls);
  const list = document.createElement("div"); list.className = "verification-verdicts";
  const pager = document.createElement("div"); pager.className = "verification-pager";
  root.append(list, pager);
  let page = 0;
  const priority = value => ["error", "fail", "failed", "failure"].includes(value) ? 0 : 1;
  const rows = [...model.rows].sort((a, b) => priority(a.status) - priority(b.status));
  const mounted = new Map();
  function render() {
    mounted.clear();
    const query = search.value.toLocaleLowerCase();
    const filtered = rows.filter(row => (status.value === "all" || row.status === status.value) && [row.name, row.description, row.reason].join("\n").toLocaleLowerCase().includes(query));
    const pages = Math.max(1, Math.ceil(filtered.length / 50)); page = Math.min(page, pages - 1);
    list.replaceChildren();
    for (const row of filtered.slice(page * 50, (page + 1) * 50)) {
      const detail = document.createElement(row.itemType ? "article" : "details");
      detail.className = "verification-verdict"; detail.dataset.status = row.status;
      const heading = document.createElement(row.itemType ? "h3" : "summary");
      heading.className = "verification-verdict-heading";
      if (row.itemType) heading.tabIndex = -1;
      const name = document.createElement("span"); name.className = "verification-verdict-name";
      const title = document.createElement("span"); title.textContent = row.name; name.append(title);
      if (row.description) {
        const description = document.createElement("small");
        description.className = "verification-verdict-description";
        description.textContent = row.description;
        if (row.currentTaskText) description.prepend(`${t("verification_current_task", "Current Task definition")} · `);
        title.append(description);
      }
      const result = document.createElement("span"); result.className = "verification-verdict-result";
      result.textContent = [label(row.status), row.score !== null && row.score !== undefined ? literal(row.score) : null, row.duration ? `${row.duration}s` : null].filter(Boolean).join(" · ");
      heading.append(name, result); detail.append(heading);
      const reason = document.createElement("pre"); reason.textContent = row.reason || t("verification_no_reason", "No reason recorded"); detail.append(reason);
      const actions = document.createElement("div");
      actions.className = "judge-actions";
      if (row.rubricId && judge.onPrompt) {
        const prompt = document.createElement("button"); prompt.className = "action-button compact";
        prompt.textContent = t("judge_actual_prompt", "Actual prompt"); prompt.onclick = () => judge.onPrompt(row.rubricId); actions.append(prompt);
        if (judge.onTry) {
          const checkbox = document.createElement("input"); checkbox.type = "checkbox";
          checkbox.checked = selectedRubrics.has(row.rubricId); checkbox.setAttribute("aria-label", `${t("select", "Select")} ${row.rubricId}`);
          checkbox.onchange = () => { if (checkbox.checked) selectedRubrics.add(row.rubricId); else selectedRubrics.delete(row.rubricId); trySelected.disabled = selectedRubrics.size === 0; };
          name.prepend(checkbox);
          const run = document.createElement("button"); run.className = "action-button compact"; run.textContent = t("judge_try", "Try rubric");
          run.onclick = () => judge.onTry([row.rubricId]); actions.append(run);
        }
      }
      const canOpenDefinition = row.itemType && onOpenScoringItem;
      if (row.evidence?.length || canOpenDefinition) {
        const { menu, trigger, panel } = createToolbarMenu(t("verification_references", "References"));
        for (const id of row.evidence) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = id;
          button.addEventListener("click", () => onEvidence?.(id, trigger));
          panel.append(button);
        }
        if (canOpenDefinition) {
          if (panel.childElementCount) panel.append(document.createElement("hr"));
          const jump = document.createElement("button");
          jump.type = "button";
          jump.textContent = t("verification_go_to_scoring_item", "Go to scoring item");
          jump.onclick = () => onOpenScoringItem({ type: row.itemType, id: row.itemId }, trigger);
          panel.append(jump);
        }
        actions.append(menu);
      }
      if (actions.childElementCount) detail.append(actions);
      if (review && row.annotation) {
        const item = row.annotation;
        const sync = review.mount(item, detail);
        if (item.key) mounted.set(item.key, { heading, sync });
      }
      list.append(detail);
    }
    bindToolbarMenus(list);
    if (!filtered.length) list.textContent = t("verification_no_matches", "No matching results");
    pager.replaceChildren();
    const previous = document.createElement("button"); previous.textContent = "←"; previous.className = "action-button compact";
    previous.setAttribute("aria-label", t("previous", "Previous")); previous.disabled = page === 0;
    const next = document.createElement("button"); next.textContent = "→"; next.className = "action-button compact";
    next.setAttribute("aria-label", t("next", "Next")); next.disabled = page >= pages - 1;
    const count = document.createElement("span"); count.textContent = `${page + 1} / ${pages} · ${filtered.length}`;
    previous.onclick = () => { page -= 1; render(); }; next.onclick = () => { page += 1; render(); };
    pager.append(previous, count, next);
  }
  search.oninput = status.onchange = () => { page = 0; render(); };
  root.addEventListener("focus-verdict", event => {
    const index = rows.findIndex(row => row.annotation?.key === event.detail);
    if (index < 0) return;
    if (!mounted.has(event.detail)) {
      search.value = ""; status.value = "all"; page = Math.floor(index / 50); render();
    }
    const heading = mounted.get(event.detail)?.heading;
    if (heading) {
      heading.focus({ preventScroll: true });
      heading.scrollIntoView?.({ block: "nearest" });
    }
  });
  root.addEventListener("sync-verdict", event => {
    const { target, fields } = event.detail;
    mounted.get(target)?.sync?.(fields);
  });
  render();
  return root;
}

export { interpretVerificationFile, renderVerificationDocument, renderVerificationSummary };
