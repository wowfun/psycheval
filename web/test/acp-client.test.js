import assert from "node:assert/strict";
import test from "node:test";

import { installBrowserDom, nextFrame } from "./support/browser.js";

const calls = [];
const contextRequests = [];
const modelUpdates = [];
const prompts = [];
let referenceGate;
let earlyFinalGate;
const backgroundErrorPrefix = "background session failed ";
const oversizedBackgroundError = `${backgroundErrorPrefix}${"😀".repeat(
  8 * 1024,
)}tail`;
const response = payload => new Response(JSON.stringify(payload), { status: 200 });
const fetchStub = async (path, options = {}) => {
  const value = String(path);
  calls.push(value);
  if (value === "/api/acp/agents") {
    return response({
      cwd: "/workspace/project",
      max_message_bytes: 16 * 1024 * 1024,
      agents: [{ id: "opencode", title: "OpenCode", connected: false, connections: 0 }],
    });
  }
  if (value.endsWith("/organization")) return response([]);
  if (value === "/api/prompts") {
    return response([
      {
        id: "evaluation-review",
        title: "Evaluation review",
        content: "Review this evaluation.",
      },
      {
        id: "failure-diagnosis",
        title: "Failure diagnosis",
        content: "Trace the first mistake.",
      },
    ]);
  }
  if (value === "/api/acp/reference-candidates") {
    const body = JSON.parse(options.body);
    contextRequests.push(body);
    if (referenceGate) await referenceGate;
    return response({ items: [{ id: "source", label: "Source", selected: true, text: `source_ref: ${body.reference.source_key}\ntrajectory_id: ${body.reference.trajectory_id}\nstep_id: ${body.reference.step_id}` }] });
  }
  throw new Error(`unexpected request: ${value}`);
};

const browser = installBrowserDom(`
  <script type="application/json" id="peval-i18n">{}</script>
  <script type="application/json" id="peval-render-options">{"role":"admin","initial_page":"home","workspace_id":"workspace-test"}</script>
  <button data-acp-open aria-expanded="false" disabled>Copilot</button>
  <main class="workspace"></main>
  <div data-acp-backdrop hidden></div>
  <aside data-acp-drawer hidden>
    <button data-acp-close>Close</button>
    <select data-acp-agent></select><button data-acp-connect>Connect</button>
    <a href="/config#acp-agents-title" data-acp-configure hidden>Configure</a>
    <div data-acp-placeholder>Connect first</div><div data-acp-chat></div>
  </aside>
`, { fetch: fetchStub });

window.localStorage.setItem(
  "peval:workspace-test:acp-client",
  JSON.stringify({ models: { another: "another-model" }, contexts: [{ id: "old" }], prompt_asset_id: "old", prompt_asset_explicit: true }),
);

class SyntheticAcpSocket extends window.EventTarget {
  static instances = [];
  static newRequests = 0;

  constructor(url) {
    super();
    this.url = String(url);
    this.readyState = 0;
    this.ordinal = SyntheticAcpSocket.instances.push(this);
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.dispatchEvent(new window.Event("open"));
    });
  }

  send(raw) {
    const messages = JSON.parse(raw);
    for (const message of Array.isArray(messages) ? messages : [messages]) {
      this.#handle(message);
    }
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    queueMicrotask(() => this.dispatchEvent(new window.Event("close")));
  }

  #handle(message) {
    if (message.method === "initialize") {
      if (SyntheticAcpSocket.rejectConnection) {
        this.#message({jsonrpc:"2.0", id:message.id, error:{code:-32603, message:"fixture offline"}});
        return;
      }
      this.#result(message.id, {
        protocolVersion: 1,
        agentInfo: { name: "synthetic", title: "Synthetic Agent", version: "1.0" },
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { embeddedContext: true },
          sessionCapabilities: { list: {}, close: {} },
        },
        authMethods: [],
      });
      return;
    }
    if (message.method === "session/new") {
      const sessionId = `session-${++SyntheticAcpSocket.newRequests}`;
      this.#result(message.id, {
        sessionId,
        configOptions: [modelConfig("balanced")],
      });
      return;
    }
    if (message.method === "session/load") {
      this.#result(message.id, {configOptions: [modelConfig("balanced")]});
      return;
    }
    if (message.method === "session/set_config_option") {
      modelUpdates.push({
        sessionId: message.params.sessionId,
        id: message.params.configId,
        value: message.params.value,
      });
      if (message.params.value === "fixture/model-12") {
        this.#message({jsonrpc:"2.0", id:message.id, error:{code:-32603, message:"Model unavailable"}});
        return;
      }
      this.#result(message.id, {
        configOptions: [modelConfig(message.params.value)],
      });
      return;
    }
    if (message.method === "session/list") {
      this.#result(message.id, { sessions: [] });
      return;
    }
    if (message.method === "session/prompt") {
      prompts.push(message.params.prompt);
      if (JSON.stringify(message.params.prompt).includes("fail in background")) {
        setTimeout(() => {
          this.#message({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32603, message: oversizedBackgroundError },
          });
        }, 30);
        return;
      }
      this.#message({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: message.params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Synthetic response." },
          },
        },
      });
      const cancelled = JSON.stringify(message.params.prompt).includes("cancelled terminal");
      if (JSON.stringify(message.params.prompt).includes("early final") && earlyFinalGate) {
        void earlyFinalGate.then(() => this.#result(message.id, { stopReason: "end_turn" }));
        return;
      }
      this.#result(message.id, { stopReason: cancelled ? "cancelled" : "end_turn" });
    }
  }

  #result(id, result) {
    this.#message({ jsonrpc: "2.0", id, result });
  }

  #message(value) {
    queueMicrotask(() => {
      if (this.readyState !== 1) return;
      this.dispatchEvent(
        new window.MessageEvent("message", { data: JSON.stringify(value) }),
      );
    });
  }
}

function modelConfig(currentValue) {
  return {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue,
    options: [
      { value: "fast", name: "Fast" },
      { value: "balanced", name: "Balanced" },
      ...Array.from({length:13}, (_, i) => ({value:`fixture/model-${i}`, name:`Model ${i}`})),
    ],
  };
}

const previousWebSocket = globalThis.WebSocket;
globalThis.WebSocket = SyntheticAcpSocket;
window.WebSocket = SyntheticAcpSocket;

const workspaceRuntime = await import("../../src/psycheval/assets/web/app/workspace-runtime.js");
const acp = await import("../../src/psycheval/assets/web/modules/acp-client.js");

function currentKey(controller) { return controller.store.getSnapshot().activeSessionKey; }
function snapshot(controller) { return controller.store.getSessionSnapshot(currentKey(controller)); }
function setDraft(controller, text) { controller.store.composer.setText(currentKey(controller), text); }
function runAction(runFn) {
  return acp.acpState.mounted.actions.run(runFn);
}
function sendText(controller, text) { return controller.send(currentKey(controller), [{type: "text", text}]).settled; }

test.after(async () => {
  await acp.disconnectAcpAgent();
  browser.cleanup();
  if (previousWebSocket === undefined) delete globalThis.WebSocket;
  else globalThis.WebSocket = previousWebSocket;
});

test("Psycheval appends references through the controller without touching other preferences", async () => {
  const workspaceRefreshes = [];
  workspaceRuntime.setWorkspaceApp({ invalidate(changes) { workspaceRefreshes.push(changes); }, async navigate() {} });
  workspaceRuntime.setWorkspaceSnapshotProvider(() => ({ context: { page: "home", source_key: "source-6", trajectory_id: "old", step_id: "1" }, dirty: false }));
  await acp.initializeAcp();
  await acp.connectAcpAgent();
  const opener = document.querySelector("[data-acp-open]");
  acp.openAcpDrawer(opener);
  const controller = acp.acpState.mounted.controller;
  const host = document.querySelector("[data-acp-chat]");
  await waitFor(() => host.querySelector("textarea"));
  assert.equal(host.querySelectorAll(".aui-composer textarea").length, 1);
  const saved = JSON.parse(window.localStorage.getItem("peval:workspace-test:acp-client"));
  assert.equal(saved.models.another, "another-model");
  setDraft(controller, "Analyze this.");
  workspaceRuntime.setWorkspaceSnapshotProvider(() => ({ context: { page: "home", source_key: "source-7", trajectory_id: "child", step_id: "4" }, dirty: false }));
  const pending = runAction(acp.loadWorkbenchReference);
  await waitFor(() => document.querySelector(".acp-reference-picker"));
  setDraft(controller, "Analyze this. Preserve my later edit.");
  document.querySelector('.acp-reference-picker button[type="submit"]').click();
  assert.equal(await pending, true);
  const text = snapshot(controller).composer.text;
  assert.equal(text, "Analyze this. Preserve my later edit.\n\nsource_ref: source-7\ntrajectory_id: child\nstep_id: 4");
  assert.equal(document.querySelector("[data-acp-drawer]").hidden, false);
  await controller.send(currentKey(controller)).settled;
  assert.deepEqual(prompts[0], [{ type: "text", text }]);
  assert.equal(snapshot(controller).composer.text, "");
  await sendText(controller, "No repeated references.");
  assert.deepEqual(prompts[1], [{ type: "text", text: "No repeated references." }]);
  assert.equal(contextRequests.length, 1);
  assert.ok(workspaceRefreshes.length >= 2);
  acp.closeAcpDrawer();
  assert.ok(acp.acpState.mounted);
});

test("prompt actions append without selecting or sending a default", async () => {
  const controller = acp.acpState.mounted.controller;
  setDraft(controller, "existing");
  const groups = acp.getPromptGroups();
  assert.deepEqual(groups.map(group => group.label), ["English", "中文"]);
  assert.equal(groups[0].children[0].description, "Review this evaluation.");
  await runAction(groups[0].children[0].run);
  assert.equal(snapshot(controller).composer.text, "existing\n\nReview this evaluation.");
  assert.equal(prompts.length, 2);
});

test("cancelled terminal turns refresh catalog without hidden context resolution", async () => {
  const refreshes = [];
  workspaceRuntime.setWorkspaceApp({ invalidate(changes) { refreshes.push(changes); }, async navigate() {} });
  const controller = acp.acpState.mounted.controller;
  await sendText(controller, "cancelled terminal");
  assert.ok(refreshes.length);
  assert.equal(contextRequests.length, 1);
});

test("background errors remain scoped and bounded", async () => {
  const controller = acp.acpState.mounted.controller;
  const first = snapshot(controller).remoteSessionId;
  const turn = sendText(controller, "fail in background");
  await controller.newSession();
  await assert.rejects(turn, /background session failed/);
  assert.equal(snapshot(controller).notices.some(item => item.tone === "error"), false);
  await controller.openSession(first);
  const notice = snapshot(controller).notices.find(item => item.tone === "error");
  assert.ok(notice);
  assert.equal(notice.turnId, undefined);
  await waitFor(() => document.querySelector('.aui-banner[role="alert"]:not([hidden])')?.textContent.startsWith(backgroundErrorPrefix));
  assert.ok(notice.text.length <= 16 * 1024);
  assert.ok(notice.text.startsWith(backgroundErrorPrefix));
  assert.equal(notice.text.endsWith("tail"), false);
  assert.ok(notice.text.isWellFormed());
  await controller.newSession();
});

test("prompt asset invalidation refreshes presets without replacing live chat", async () => {
  const mounted = acp.acpState.mounted;
  const socketCount = SyntheticAcpSocket.instances.length;
  const promptRequests = calls.filter(path => path === "/api/prompts").length;

  workspaceRuntime.invalidateWorkspace("prompt-assets");

  await waitFor(
    () => calls.filter(path => path === "/api/prompts").length === promptRequests + 1,
  );
  assert.equal(acp.acpState.mounted, mounted);
  assert.equal(SyntheticAcpSocket.instances.length, socketCount);
  assert.ok(document.querySelector("[data-acp-chat].aui-session"));
});

test("a failed post-turn workspace refresh is reported without an unhandled rejection", async () => {
  const errors = [];
  const unhandled = [];
  const previousConsoleError = console.error;
  const captureUnhandled = error => unhandled.push(error);
  console.error = (...values) => errors.push(values);
  process.on("unhandledRejection", captureUnhandled);
  workspaceRuntime.setWorkspaceApp({
    invalidate() {},
    async navigate() {
      throw new Error("injected workspace refresh failure");
    },
  });
  workspaceRuntime.setWorkspaceSnapshotProvider(() => ({
    context: { page: "home", source_key: "source-7", step_id: "4" },
    dirty: false,
  }));

  try {
    const controller = acp.acpState.mounted.controller;
    await controller.newSession();
    const turn = sendText(controller, "refresh failure");
    await turn;
    await waitFor(() => errors.length === 1);
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(unhandled.length, 0);
    assert.match(String(errors[0][0]), /workspace refresh.*failed/i);
    assert.match(String(errors[0][1]), /injected workspace refresh failure/);
  } finally {
    process.off("unhandledRejection", captureUnhandled);
    console.error = previousConsoleError;
    workspaceRuntime.setWorkspaceApp(null);
  }
});

async function waitFor(predicate) {
  const deadline = Date.now() + 2000;
  while (!predicate() && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(predicate(), "timed out waiting for ACP UI state");
}

for (const during of ["fetch", "picker"]) test(`navigating during reference ${during} never appends stale text`, async () => {
  const controller = acp.acpState.mounted.controller;
  let context = {page: "home", source_key: "source-old"};
  workspaceRuntime.setWorkspaceSnapshotProvider(() => ({context, dirty:false}));
  setDraft(controller, "keep navigation draft");
  let release;
  if (during === "fetch") referenceGate = new Promise(resolve => { release = resolve; });
  try {
    const pending = runAction(acp.loadWorkbenchReference);
    if (during === "picker") await waitFor(() => document.querySelector(".acp-reference-picker"));
    context = {page: "datasets", dataset_id: "new", task: "new"};
    if (during === "fetch") release();
    else document.querySelector('.acp-reference-picker button[type="submit"]').click();
    assert.equal(await pending, false);
    assert.equal(snapshot(controller).composer.text, "keep navigation draft");
    assert.equal(document.querySelector(".acp-reference-picker"), null);
  } finally { release?.(); referenceGate = undefined; }
});

test("session switch cancels a suspended picker without touching either draft", async () => {
  const {openModalSurface, closeModalSurface} = await import("../../src/psycheval/assets/web/modules/modal-surfaces.js");
  const controller = acp.acpState.mounted.controller;
  const oldSession = snapshot(controller).remoteSessionId;
  setDraft(controller, "old session draft");
  const pending = runAction(acp.loadWorkbenchReference);
  await waitFor(() => document.querySelector(".acp-reference-picker"));
  const newer = document.createElement("div");
  newer.setAttribute("aria-modal", "true"); newer.hidden = true; document.body.append(newer);
  openModalSurface(newer);
  try {
    await controller.newSession();
    setDraft(controller, "new session draft");
    assert.equal(document.querySelector(".acp-reference-picker"), null);
    assert.equal(await pending, false);
    assert.equal(snapshot(controller).composer.text, "new session draft");
    await controller.openSession(oldSession);
    assert.equal(snapshot(controller).composer.text, "old session draft");
  } finally { closeModalSurface(newer); newer.remove(); }
});

test("model search, focus and the acknowledged choice survive successful and rejected changes", async () => {
  const { controller } = acp.acpState.mounted;
  await controller.newSession();
  acp.openAcpDrawer();
  await nextFrame();
  const picker = document.querySelector(".aui-composer__model > button");
  picker.click();
  const field = () => document.querySelector('button[data-field="model"]');
  await waitFor(field);
  field().click();
  const search = () => document.querySelector('.aui-picker-search');
  const choice = value => document.querySelector(`button[data-value="${value}"]`);
  const filter = text => { search().value = text; search().dispatchEvent(new Event("input")); };
  assert.equal(choice("balanced").getAttribute("aria-selected"), "true");
  filter("model-12");
  assert.deepEqual([...document.querySelectorAll('.aui-picker-choices button')].map(o => o.dataset.value), ["fixture/model-12"]);
  choice("fixture/model-12").click();
  const alert = () => document.querySelector('.aui-banner[role="alert"]:not([hidden])');
  await waitFor(alert);
  const banner = alert();
  filter("");
  assert.equal(choice("balanced").getAttribute("aria-selected"), "true");
  choice("fast").click();
  await waitFor(() => snapshot(controller).configOptions[0].currentValue === "fast" && document.activeElement === picker);
  assert.equal(alert(), banner);
});

test("an observed turn retains both timestamps and duration when revisited; starting fresh asks first", async () => {
  const {controller} = acp.acpState.mounted;
  const key = await controller.newSession();
  const host = document.querySelector("[data-acp-chat]");
  const textarea = host.querySelector("textarea");
  await nextFrame();
  textarea.value = "Keep this turn";
  textarea.dispatchEvent(new Event("input"));
  host.querySelector(".aui-composer .aui-btn--primary").click();
  await waitFor(() => host.querySelectorAll(".aui-turn time").length === 2);
  const observed = () => [...host.querySelectorAll(".aui-turn time")].map(time => time.dateTime);
  const times = observed();
  await controller.newSession();
  await waitFor(() => host.querySelectorAll(".aui-msg").length === 0);
  controller.selectSession(key);
  await waitFor(() => host.querySelectorAll(".aui-msg").length === 2);
  assert.deepEqual(observed(), times);
  assert.match(host.querySelector(".aui-turn .aui-msg__duration").textContent, /Completed in/);
  setDraft(controller, "Keep this draft");
  controller.store.setSessionPhase(key, "error");
  const reset = [...host.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === "Start fresh…");
  await waitFor(() => !reset.hidden);
  const confirm = window.confirm;
  try {
    let question;
    window.confirm = message => { question = message; return false; };
    reset.click();
    assert.match(question, /discards.*transcript and draft/);
    assert.equal(snapshot(controller).composer.text, "Keep this draft");
    assert.deepEqual(observed(), times);
    window.confirm = () => true;
    reset.click();
    await waitFor(() => currentKey(controller) !== key && currentKey(controller) !== null);
    assert.equal(snapshot(controller).composer.text, "");
  } finally { window.confirm = confirm; }
});

test("refreshing the Agent catalog keeps the socket and network recovery retires stale permissions", async context => {
  const mounted = acp.acpState.mounted;
  const { controller } = mounted;
  const key = await controller.newSession();
  await sendText(controller, "Keep the observed transcript");
  const before = snapshot(controller).items;
  setDraft(controller, "Keep this unsent draft");
  const prior = calls.filter(path => path === "/api/acp/agents").length;
  const count = SyntheticAcpSocket.instances.length;
  workspaceRuntime.invalidateWorkspace("assistant-config");
  await waitFor(() => calls.filter(path => path === "/api/acp/agents").length > prior);
  assert.equal(SyntheticAcpSocket.instances.length, count);
  const started = context.mock.method(window, "setInterval");
  const cleared = context.mock.method(window, "clearInterval");
  const pending = controller.store.registerInteraction({ sessionKey: key, interaction: {
    id: "dropped-permission", sessionId: snapshot(controller).remoteSessionId, type:"permission", title:"Read fixture", options:[],
    deadlineAtMs: Date.now() + 60_000,
  }});
  await waitFor(() => document.querySelector('[data-interaction-id="dropped-permission"] .aui-interaction__timer'));
  const timer = started.mock.calls.find(call => call.arguments[1] === 500)?.result;
  assert.ok(timer);
  const sent = prompts.length;
  SyntheticAcpSocket.instances.at(-1).close();
  await waitFor(() => mounted.phase === "error");
  await pending.resolution;
  await waitFor(() => mounted.phase === "connected" && !acp.acpState.connecting);
  assert.ok(cleared.mock.calls.some(call => call.arguments[0] === timer));
  assert.equal(acp.acpState.mounted, mounted);
  assert.equal(mounted.recoveryAttempt, 1);
  assert.equal(currentKey(controller), key);
  assert.equal(snapshot(controller).composer.text, "Keep this unsent draft");
  assert.deepEqual(snapshot(controller).items, before);
  assert.equal(prompts.length, sent);
});

test("vendored Retry updates the host connection button and releases its subscription", async () => {
  const mounted = acp.acpState.mounted;
  const controller = mounted.controller;
  const connect = document.querySelector("[data-acp-connect]");
  SyntheticAcpSocket.instances.at(-1).close();
  await waitFor(() => controller.store.getSnapshot().connectionPhase === "error");
  assert.equal(connect.textContent, "Reconnect");
  const chat = document.querySelector("[data-acp-chat]");
  const retry = () => [...chat.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === "Retry");
  await waitFor(retry);
  await waitFor(() => !retry().hidden);
  SyntheticAcpSocket.rejectConnection = true;
  const before = snapshot(controller).notices.length;
  retry().click();
  await waitFor(() => snapshot(controller).notices.length > before && !acp.acpState.connecting);
  assert.equal(snapshot(controller).notices.length, before + 1);
  SyntheticAcpSocket.rejectConnection = false;
  retry().click();
  await waitFor(() => controller.store.getSnapshot().connectionPhase === "connected");
  assert.equal(connect.textContent, "Disconnect");
  assert.equal(connect.disabled, false);
  assert.equal(acp.acpState.mounted, mounted);
  connect.click();
  await waitFor(() => acp.acpState.mounted === null);
  assert.equal(controller.store.isDestroyed, true);
});

test("early final-chunk streaming=false still stamps completion time on settlement and permission cards announce and restore focus", async () => {
  await acp.connectAcpAgent();
  acp.openAcpDrawer();
  const { controller } = acp.acpState.mounted;
  const host = document.querySelector("[data-acp-chat]");
  const realKey = await controller.newSession();
  await nextFrame();
  let releaseFinal;
  earlyFinalGate = new Promise(resolve => { releaseFinal = resolve; });
  try {
    const realTextarea = host.querySelector("textarea");
    realTextarea.value = "Check early final";
    realTextarea.dispatchEvent(new Event("input"));
    host.querySelector(".aui-composer .aui-btn--primary").click();
    // Wait for the assistant message chunk to appear while the RPC is still unsettled.
    await waitFor(() => host.querySelector('.aui-msg[data-role="assistant"]'));
    const activeTurnId = snapshot(controller).activeTurnId;
    // Simulate an Agent flagging streaming: false on its final chunk before turn.settled resolves.
    controller.store.replaceTurnAssistantText({
      sessionKey: realKey,
      turnId: activeTurnId,
      text: "Synthetic response.",
      streaming: false,
    });
    await nextFrame();
    assert.equal(host.querySelector(".aui-turn__tail"), null);
    releaseFinal();
    await waitFor(() => host.querySelector(".aui-turn__tail time"));
    await nextFrame();
    assert.match(host.querySelector(".aui-turn .aui-msg__duration").textContent, /Completed in/);

    // Exercise permission interaction card announcement, focus, action styles, and focus return.
    controller.store.registerInteraction({
      sessionKey: realKey,
      interaction: {
        id: "perm-1",
        sessionId: snapshot(controller).remoteSessionId,
        type: "permission",
        title: "Run shell command: rm -rf build",
        options: [],
      },
    });
    await nextFrame();
    const card = host.querySelector('section.aui-interaction[data-interaction-id="perm-1"]');
    assert.ok(card);
    assert.equal(card.getAttribute("aria-labelledby"), card.querySelector("h3").id);
    const status = host.querySelector('.aui-sr-only[aria-live="polite"]');
    assert.equal(status.textContent, "Run shell command: rm -rf build");
    assert.equal(document.activeElement, card);
    const allowBtn = [...card.querySelectorAll("button")].find(b => b.textContent === "Allow");
    const denyBtn = [...card.querySelectorAll("button")].find(b => b.textContent === "Deny");
    assert.equal(allowBtn.classList.contains("aui-btn--primary"), false);
    assert.equal(denyBtn.classList.contains("aui-btn--danger"), false);
    assert.equal(denyBtn.classList.contains("aui-btn--primary"), false);
    denyBtn.focus();
    denyBtn.click();
    await nextFrame();
    assert.equal(host.querySelector('section.aui-interaction[data-interaction-id="perm-1"]'), null);
    assert.equal(host.querySelector(".aui-settled-qa__header .aui-badge").textContent, "Denied");
    assert.equal(document.activeElement, realTextarea);
  } finally {
    releaseFinal?.();
    earlyFinalGate = undefined;
    await acp.disconnectAcpAgent();
  }
});

test("settled permission choices preserve the Agent's option label", async () => {
  const { createSettledInteractionCard } = await import("../../src/psycheval/assets/web/ui/interaction-card.js");
  const card = createSettledInteractionCard({ record: {
    title: "Review request", outcome: "selected", selectedOption: { id: "once", name: "Allow for this step" },
  }});
  assert.equal(card.querySelector(".aui-badge").textContent, "Allow for this step");
});

test("tool blocks append split ANSI output in place, reset on replacement, and show generic input without output", async () => {
  const { createMutableToolRecord } = await import("../../src/psycheval/assets/web/vendor/pretty-aui/session/tools.js");
  const { createRichToolBlock } = await import("../../src/psycheval/assets/web/ui/tool-blocks.js");
  const tool = createMutableToolRecord("run", {
    toolCallId: "run", presentation: { kind: "terminal", command: "print" },
    outputText: "first\n\x1b[3",
  });
  const block = createRichToolBlock({ doc: document, item: tool.snapshot() });
  const output = block.element.querySelector(".aui-tool-block__viewport");
  const first = output.firstChild;
  tool.applyUpdate({ toolCallId: "run", outputMode: "append", outputText: "2mok\x1b[0m" });
  block.update(tool.snapshot());
  assert.equal(output.firstChild, first);
  assert.equal(output.textContent, "first\nok");
  assert.equal(output.querySelector('[data-fg-slot="success"]').textContent, "ok");
  tool.applyUpdate({ toolCallId: "run", outputMode: "replace", outputText: "replacement" });
  block.update(tool.snapshot());
  assert.equal(output.textContent, "replacement");
  const generic = createMutableToolRecord("lookup", { toolCallId: "lookup", inputText: '{"term":"example"}' });
  block.update(generic.snapshot());
  const inSection = block.element.querySelector('.aui-io-card__section[data-section="in"]');
  const outSection = block.element.querySelector('.aui-io-card__section[data-section="out"]');
  assert.equal(inSection.hidden, false);
  assert.equal(outSection.hidden, true);
  assert.deepEqual(JSON.parse(inSection.querySelector(".aui-io-card__text").textContent), { term: "example" });
  generic.applyUpdate({ toolCallId: "lookup", outputText: "found" });
  block.update(generic.snapshot());
  assert.equal(outSection.hidden, false);
  assert.equal(outSection.querySelector(".aui-io-card__text").textContent, "found");
});

test("a timed interaction updates in place and releases its timer on removal", async () => {
  const { createInteractionCard } = await import("../../src/psycheval/assets/web/ui/interaction-card.js");
  const originalSet = window.setInterval, originalClear = window.clearInterval;
  const timers = new Set();
  window.setInterval = callback => { timers.add(callback); return callback; };
  window.clearInterval = handle => timers.delete(handle);
  try {
    const interaction = { id: "timed", type: "permission", title: "Permission", options: [], pausedRemainingMs: 5000 };
    const card = createInteractionCard({ doc: document, interaction, onResolve() {} });
    document.body.append(card.element);
    assert.equal(timers.size, 1);
    card.update({ ...interaction, pausedRemainingMs: 2000 });
    assert.match(card.element.querySelector(".aui-interaction__timer").textContent, /2s/);
    card.destroy();
    assert.equal(timers.size, 0);
    assert.equal(card.element.isConnected, false);
  } finally { window.setInterval = originalSet; window.clearInterval = originalClear; }
});

test("composer suggests options without moving focus from the textarea", async () => {
  const { mountComposer } = await import("../../src/psycheval/assets/web/ui/composer.js");
  const host = document.body.appendChild(document.createElement("div"));
  const draft = { text: "", attachments: [], queuedPrompts: [], pendingConfigIds: [] };
  const store = { composer: { getSnapshot: () => draft, setText: (_key, text) => { draft.text = text; } } };
  const slashCommands = () => ["alpha", "beta"].map(id => ({ id, label: id, insertText: id }));
  const composer = mountComposer({ container: host, store, getSessionKey: () => "test", slashCommands, onSend() {} });
  const input = composer.textarea;
  try {
    input.focus();
    input.value = "/test";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await Promise.resolve();
    const popup = document.getElementById(input.getAttribute("aria-controls"));
    assert.equal(input.getAttribute("aria-expanded"), "true");
    for (const key of ["ArrowDown", "ArrowUp"]) {
      input.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }));
      assert.equal(document.activeElement, input);
      assert.equal(input.getAttribute("aria-activedescendant"), popup.querySelector('[aria-selected="true"]').id);
    }
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(input.getAttribute("aria-expanded"), "false");
    assert.equal(input.hasAttribute("aria-activedescendant"), false);
  } finally { composer.destroy(); host.remove(); }
});

test("Escape dismisses slash suggestions that are still loading", async () => {
  const { mountComposer } = await import("../../src/psycheval/assets/web/ui/composer.js");
  const host = document.createElement("div");
  document.body.append(host);
  const draft = { text: "", attachments: [], queuedPrompts: [], pendingConfigIds: [] };
  const store = { composer: { getSnapshot: () => draft, setText: (_key, text) => { draft.text = text; } } };
  const { promise, resolve } = Promise.withResolvers();
  const composer = mountComposer({ container: host, store, getSessionKey: () => "current", slashCommands: () => promise, onSend() {} });
  try {
    composer.textarea.value = "/a";
    composer.textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
    composer.textarea.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    resolve([{ id: "a", label: "Async action", insertText: "action" }]);
    await promise;
    assert.equal(host.querySelector(".aui-composer__popup").hidden, true);
  } finally { composer.destroy(); host.remove(); }
});
