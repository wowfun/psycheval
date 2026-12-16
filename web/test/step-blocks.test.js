import assert from "node:assert/strict";
import test from "node:test";
import { installBrowserDom } from "./support/browser.js";

const browser = installBrowserDom('<script type="application/json" id="peval-i18n">{}</script>');
const steps = await import("../../src/psycheval/assets/web/modules/steps.js");
test.after(() => browser.cleanup());

function mount(trajectorySteps, meta = {}, selectedStepId = null) {
  const target = document.createElement("div");
  const trajectory = { steps: trajectorySteps };
  target.innerHTML = steps.renderStepsHeader(trajectory) + "<div data-detail-sidebar-step-list></div>";
  steps.mountSteps(target, trajectory, meta, { selectedStepId });
  return target;
}

function toggle(row) {
  return new Promise(resolve => {
    row.addEventListener("toggle", resolve, { once: true });
    row.open = !row.open;
  });
}

test("long histories render only the selected step and reuse each body after its first expansion", async () => {
  const message = "- first\n  - inner\n- last\n1. check\n2. next  \n    if x:\n        print(x)";
  const history = Array.from({ length: 100 }, (_, i) => ({
    step_id: i + 1, source: "agent", message: i === 4 ? message : "**content**\n".repeat(500),
    reasoning_content: " \n ",
  }));
  const target = mount(history, {}, "5");
  assert.equal(target.querySelectorAll(".step-body").length, 1);
  assert.equal(target.querySelector(".reasoning-block"), null);
  const body = target.querySelector(".message-block .note-body");
  assert.deepEqual([...body.children].map(node => node.textContent),
    ["first", "  - inner", "last", "1. check\n2. next  \n    if x:\n        print(x)"]);
  const row = target.querySelector(".step");
  await toggle(row);
  const expanded = row.querySelector(".step-body");
  assert.equal(expanded.querySelectorAll("strong").length, 500);
  await toggle(row);
  await toggle(row);
  assert.equal(row.querySelector(".step-body"), expanded);
  assert.equal(target.querySelectorAll(".step-body").length, 2);
});

test("trajectory blocks render text as safe Markdown and copy the original bodies without closing the step", async () => {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const copied = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => copied.push(text) } });
  const argumentsValue = { command: "echo '<answer>'", multiline: "a\nb" };
  const result = { error: "**Failure** <details>", retry: false };
  const agent = {
    step_id: 2, source: "agent", message: "  **Agent message**\n```text\n  <answer>\n```\n\n<script>unsafe</script>\n",
    reasoning_content: "# First check\r\n\r\n- Reasoning & `rationale`\r\n- Second line  \r\n",
    tool_calls: [{ tool_call_id: "call-1", function_name: "Run", arguments: argumentsValue }],
    observation: { results: [
      { source_call_id: "call-1", content: result, subagent_trajectory_ref: [{ trajectory_id: "child" }] },
      { source_call_id: "call-2", content: 0 },
      { source_call_id: "call-3", content: false },
      { source_call_id: "call-4", content: "\r\n**raw**\r\n" },
    ] },
  };
  const meta = { steps: [{ step_id: 2, observations: [{ source_call_id: "call-1", tool_error: true, status: "error" }] }] };
  const multimodal = [{ type: "text", text: "**User caption**" }, { type: "image", source: { path: "fixture.png" } },
    { type: "audio", source: { media_type: "audio/wav", path: "voice.wav", duration_sec: 1.5 } }];
  const trajectorySteps = [
    { step_id: 1, source: "system", message: "*System instruction*" },
    agent,
    { step_id: 3, source: "user", message: multimodal },
  ];
  const target = mount(trajectorySteps, meta);
  document.body.append(target);
  try {
    const expanded = [...target.querySelectorAll(".step")].map(row =>
      new Promise(resolve => row.addEventListener("toggle", resolve, { once: true })));
    target.querySelector("[data-step-action]").click();
    await Promise.all(expanded);
    const cards = [...target.querySelectorAll(".block")];
    assert.equal(cards.length, 9);
    assert.equal(target.querySelector(".message-block em").textContent, "System instruction");
    assert.equal(target.querySelector(".reasoning-block h5").textContent, "First check");
    assert.equal(target.querySelector(".reasoning-block li code").textContent, "rationale");
    assert.equal(target.querySelector(".message-block strong").textContent, "Agent message");
    assert.equal(target.querySelector(".message-block .note-code").textContent, "  <answer>");
    assert.ok(target.querySelector('[data-step="2"] .message-block').textContent.includes("<script>unsafe</script>"));
    assert.equal(target.querySelector(".block :is(script, answer, details)"), null);
    assert.equal(target.querySelector('[data-step="3"] .message-block > pre').textContent, JSON.stringify(multimodal, null, 2));
    assert.equal(target.querySelector(".tool-block > pre").textContent, JSON.stringify(argumentsValue, null, 2));
    assert.equal(target.querySelector(".observation-block > pre").textContent, JSON.stringify(result, null, 2));
    assert.equal(target.querySelectorAll("audio, source").length, 0);
    assert.ok(target.textContent.includes("voice.wav"));
    assert.equal(target.querySelectorAll("h4.danger").length, 1);
    const expected = [
      trajectorySteps[0].message, agent.reasoning_content, agent.message,
      JSON.stringify(argumentsValue, null, 2), JSON.stringify(result, null, 2),
      "0", "false", "\r\n**raw**\r\n", JSON.stringify(multimodal, null, 2),
    ];
    agent.message = agent.reasoning_content = "changed after display";
    multimodal[0].text = "modified caption";
    target.querySelector(".observation-block > pre").textContent = "modified display";
    for (const card of cards) {
      const button = card.querySelector("[data-block-copy]");
      button.click();
      button.click();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(button.textContent, "Copied");
      assert.equal(card.closest(".step").open, true);
    }
    assert.deepEqual(copied, expected);
  } finally {
    target.remove();
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else delete navigator.clipboard;
  }
});

test("empty observation bodies keep a disabled Copy action", () => {
  for (const content of ["", " \n", null, undefined]) {
    const target = steps.createObservationBlock({ source_call_id: "call", content }, {});
    const button = target.querySelector("[data-block-copy]");
    assert.equal(button.disabled, true);
    assert.equal(button.title, "No block content to copy");
  }
});


test("observation links resolve embedded identities even with external paths", () => {
  const target = steps.createObservationBlock({
    content: "Done", subagent_trajectory_ref: [
      { trajectory_id: "child", trajectory_path: "child.json" },
      { trajectory_id: "external", trajectory_path: "external.json" },
      { trajectory_id: "missing" },
    ],
  }, {}, new Set(["child"]));
  assert.deepEqual([...target.querySelectorAll("[data-trajectory-id]")].map(node => node.dataset.trajectoryId), ["child"]);
});
