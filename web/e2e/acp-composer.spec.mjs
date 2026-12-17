import { expect, test } from "@playwright/test";
import { startFixture, stopFixture } from "./fixture-process.mjs";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
let fixture;
test.beforeAll(async () => { fixture = await startFixture({PEVAL_E2E_IMAGES: "1", PEVAL_E2E_MODEL_OPTIONS: "1", PEVAL_E2E_PAGED_SESSIONS:"1"}); });
test.afterAll(async () => { await stopFixture(fixture); });

test("Copilot slows progress rotation and stops arc animation under reduced motion", async ({page}) => {
  await page.emulateMedia({reducedMotion: "no-preference"});
  await page.goto(fixture.origin);
  await page.getByRole("button", {name: "Copilot", exact: true}).click();
  await page.evaluate(async () => {
    const {createStateDot} = await import("/assets/peval/ui/state-dot.js");
    const host = document.querySelector("[data-acp-chat]");
    const spinner = document.createElement("span");
    spinner.className = "aui-icon aui-icon--spinner";
    const dot = createStateDot({state: "running", ariaLabel: "Working"}).element;
    host.append(spinner, dot);
  });
  const dot = page.getByRole("img", {name: "Working", exact: true});
  const rotor = dot.locator(".aui-state-dot__rotor");
  const spinner = page.locator("[data-acp-chat] > .aui-icon--spinner");
  await expect(rotor).toHaveCSS("animation-name", "aui-state-dot-rotate");
  await expect(spinner).toHaveCSS("animation-name", "aui-icon-spin");
  await page.emulateMedia({reducedMotion: "reduce"});
  await expect(rotor).toBeVisible();
  await expect(rotor).toHaveCSS("animation-duration", "3s");
  await expect(rotor.locator(".aui-state-dot__arc").first()).toHaveCSS("animation-name", "none");
  await expect(spinner).toHaveCSS("animation-duration", "2.4s");
});

test("an oversized Copilot draft stays editable and can be shortened before sending", async ({page}) => {
  await page.goto(fixture.origin);
  await page.getByRole("button", {name: "Copilot", exact: true}).click();
  await page.getByRole("button", {name: "Connect", exact: true}).click();
  const chat = page.locator("[data-acp-chat]");
  const composer = chat.locator("textarea");
  const send = chat.getByRole("button", {name: "Send", exact: true});
  await expect(composer).toBeEnabled();
  await composer.fill("x".repeat(262145));
  await expect(send).toBeDisabled();
  expect(await composer.evaluate(node => node.value.length)).toBe(262145);
  await expect(chat.getByText(/Shorten it before sending/)).toBeVisible();
  await composer.fill("Shortened");
  await expect(send).toBeEnabled();
  await expect(chat.getByText(/Shorten it before sending/)).toBeHidden();
});

test("Copilot sends queued prompts once in FIFO order and allows edits and removal", async ({page}) => {
  const sent = [];
  page.on("websocket", socket => socket.on("framesent", frame => {
    const message = JSON.parse(String(frame.payload));
    if (message.method === "session/prompt") sent.push(message.params.prompt[0].text);
  }));
  await page.goto(fixture.origin);
  await page.getByRole("button", {name: "Copilot", exact: true}).click();
  await page.getByRole("button", {name: "Connect", exact: true}).click();
  const chat = page.locator("[data-acp-chat]");
  const composer = chat.locator("textarea");
  const queue = chat.getByRole("button", {name: "Queue", exact: true});
  const rows = chat.locator(".aui-composer__dock-row").filter({
    has: page.getByRole("button", {name: "Remove queued prompt"}),
  });
  await composer.fill("Hold the running session");
  await composer.press("Enter");
  await expect(chat.getByRole("button", {name: "Stop", exact: true})).toBeEnabled();
  await composer.fill("First");
  await expect(queue).toBeEnabled();
  await composer.press("Enter");
  await composer.fill("Cancel me");
  await queue.click();
  await rows.last().getByRole("button", {name: "Remove queued prompt"}).click();
  await composer.fill("Second");
  await queue.click();
  await rows.last().getByRole("button", {name: "Edit"}).click();
  await expect(composer).toHaveValue("Second");
  await composer.fill("Revised");
  await queue.click();
  await expect(rows).toHaveCount(2);
  expect(sent).toEqual(["Hold the running session"]);
  await expect(rows).toHaveCount(0, {timeout: 10000});
  await expect(chat.getByRole("button", {name: "Send", exact: true})).toBeVisible();
  expect(sent).toEqual(["Hold the running session", "First", "Revised"]);
  await expect(composer).toHaveValue("");
});

test("image bytes, preview lifetime, mixed paste and page drop stay within the composer", async ({page}, testInfo) => {
  const sent = [];
  page.on("websocket", socket => socket.on("framesent", frame => {
    try { const message = JSON.parse(String(frame.payload)); if (message.method === "session/prompt") sent.push(message.params.prompt); } catch {}
  }));
  await page.addInitScript(() => {
    window.__previewURLs = new Set();
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = value => { const url = create(value); window.__previewURLs.add(url); return url; };
    URL.revokeObjectURL = url => { window.__previewURLs.delete(url); revoke(url); };
  });
  await page.goto(fixture.origin);
  await page.getByRole("button", {name: "Copilot", exact: true}).click();
  await page.getByRole("button", {name: "Connect", exact: true}).click();
  const chat = page.locator("[data-acp-chat]");
  const composer = chat.locator("textarea");
  await expect(composer).toBeEnabled();
  await chat.locator('input[type="file"]').setInputFiles({name: "pixel.png", mimeType: "image/png", buffer: Buffer.from(png, "base64")});
  await expect(chat.getByRole("img", {name: "pixel.png"})).toBeVisible();
  const draft = () => page.evaluate(async () => {
    const {controller, activeKey} = (await import("/assets/peval/modules/acp-client.js")).acpState.mounted;
    return controller.store.composer.getSnapshot(activeKey);
  });
  expect((await draft()).attachments[0].dataBase64).toBe(png);
  const previewURLs = await page.evaluate(() => [...window.__previewURLs]);
  await composer.fill("Typing preserves the decoded preview");
  await expect(composer).toHaveValue("Typing preserves the decoded preview");
  expect(await page.evaluate(() => [...window.__previewURLs])).toEqual(previewURLs);
  await composer.fill("");
  const firstSession = await page.evaluate(async () => { const {controller, activeKey} = (await import("/assets/peval/modules/acp-client.js")).acpState.mounted; return controller.store.getSessionSnapshot(activeKey).remoteSessionId; });
  await chat.getByRole("button", {name: "New session"}).click();
  await expect.poll(() => page.evaluate(() => window.__previewURLs.size)).toBe(1);
  await page.evaluate(async id => (await import("/assets/peval/modules/acp-client.js")).acpState.mounted.controller.openSession(id), firstSession);
  await expect(chat.getByRole("img", {name: "pixel.png"})).toBeVisible();
  const paste = await composer.evaluate((node, data) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], "paste.png", {type:"image/png"}));
    transfer.setData("text/plain", "text wins");
    const event = new ClipboardEvent("paste", {bubbles:true, cancelable:true, clipboardData:transfer});
    node.dispatchEvent(event);
    return event.defaultPrevented;
  }, png);
  expect(paste).toBe(false);
  expect((await draft()).attachments).toHaveLength(1);
  for (const type of ["drop", "paste"]) {
    await composer.evaluate((node, {data, type}) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], `${type}.png`, {type:"image/png"}));
      node.dispatchEvent(type === "drop"
        ? new DragEvent("drop", {bubbles:true,cancelable:true,dataTransfer:transfer})
        : new ClipboardEvent("paste", {bubbles:true,cancelable:true,clipboardData:transfer}));
    }, {data:png, type});
    await expect(chat.getByRole("img", {name:`${type}.png`})).toBeVisible();
    expect((await draft()).attachments).toHaveLength(2);
    await chat.getByRole("button", {name:`Remove image: ${type}.png`,exact:true}).click();
    await expect(chat.getByRole("img", {name:`${type}.png`})).toHaveCount(0);
  }
  const prevented = await page.evaluate(() => {
    const transfer = new DataTransfer(); transfer.items.add(new File(["unsupported"], "file.txt", {type: "text/plain"}));
    const event = new DragEvent("drop", {bubbles:true,cancelable:true,dataTransfer:transfer});
    document.body.dispatchEvent(event); return event.defaultPrevented;
  });
  expect(prevented).toBe(true);
  await testInfo.attach("composer", {body: await page.screenshot(), contentType:"image/png"});
  await chat.getByRole("button",{name:"Send",exact:true}).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toEqual([{type:"image",mimeType:"image/png",data:png}]);
  await expect(composer).toHaveValue("");
  await expect(chat.getByRole("img",{name:"pixel.png"})).toBeVisible();
  await page.getByRole("button",{name:"Disconnect",exact:true}).click();
  await expect.poll(() => page.evaluate(() => window.__previewURLs.size)).toBe(0);
});

test("Chinese image validation uses localized labels and preserves the draft", async ({page}) => {
  const localized = await startFixture({PEVAL_E2E_IMAGES:"1",PEVAL_E2E_LOCALE:"zh-CN"});
  try {
    await page.goto(localized.origin);
    await page.locator('tr[data-source-key] [data-table-column-key="agent"]').first().click();
    await page.getByRole("button", {name:"Copilot",exact:true}).click();
    await page.getByRole("button", {name:"连接",exact:true}).click();
    const chat = page.locator("[data-acp-chat]");
    await chat.locator("textarea").fill("保留此草稿");
    await chat.locator('input[type="file"]').setInputFiles([
      {name:"mismatch.jpg",mimeType:"image/jpeg",buffer:Buffer.from(png,"base64")},
      {name:"valid.png",mimeType:"image/png",buffer:Buffer.from(png,"base64")},
    ]);
    await expect(chat.getByRole("alert")).toContainText("图片文件签名与 MIME 必须匹配");
    await expect(chat.locator("textarea")).toHaveValue("保留此草稿");
    await expect(chat.getByRole("img", {name:"valid.png"})).toBeVisible();
    const image = n => ({name:`${n}.png`,mimeType:"image/png",buffer:Buffer.from(png,"base64")});
    await chat.locator('input[type="file"]').setInputFiles([2,3,4,5].map(image));
    await expect(chat.locator(".aui-composer img")).toHaveCount(4);
    await expect(chat.getByRole("alert")).toContainText("5.png: 每条消息最多添加四张图片");
    await chat.getByRole("button", {name:"引用",exact:true}).click();
    await expect(page.locator(".acp-reference-picker").getByRole("checkbox", {name:"来源",exact:true})).toBeChecked();
    await page.locator(".acp-reference-picker").getByRole("button", {name:"取消",exact:true}).click();
    await expect(chat.locator("textarea")).toHaveValue("保留此草稿");
  } finally { await stopFixture(localized); }
});

test("Home reveals References after a Trial is selected from the search results", async ({page}) => {
  const sourcePage = await (await page.request.get(`${fixture.origin}/api/catalog`)).json();
  const source = sourcePage.items[0];
  await page.route("**/api/catalog?*", route => route.fulfill({json: {
    ...sourcePage,
    ...(!new URL(route.request().url()).searchParams.get("search")
      ? {items: [], total: 0}
      : {items: [source], total: 1}),
  }}));
  await page.goto(fixture.origin);
  await page.getByRole("button", {name:"Copilot",exact:true}).click();
  await page.getByRole("button", {name:"Connect",exact:true}).click();
  const chat = page.locator("[data-acp-chat]");
  const composer = chat.locator("textarea");
  await composer.fill("Review this.");
  const references = chat.getByRole("button", {name:"References",exact:true});
  await expect(references).toHaveCount(0);
  await page.locator("[data-leaderboard-search-input]").fill("e2e");
  const row = page.locator(`#leaderboard tr[data-source-key="${source.source_key}"]`);
  await expect(row).toBeVisible();
  await expect(references).toHaveCount(0);
  await row.locator('[data-table-column-key="agent"]').click();
  await expect(references).toBeVisible();
  await expect(chat.locator(".aui-composer__header-actions").getByRole("button")).toHaveText(["Prompts", "References"]);
  const request = page.waitForRequest("**/api/acp/reference-candidates");
  await references.click();
  expect((await request).postDataJSON().reference.source_key).toBe(source.source_key);
  await page.locator(".acp-reference-picker").getByRole("button", {name:"Insert references"}).click();
  await expect(composer).toHaveValue(/Review this\.\n\nsource_ref:/);
});

test("reference preview selection preserves checks and a cancelled suspended picker stays closed", async ({page}) => {
  await page.goto(fixture.origin);
  await page.locator('tr[data-source-key] [data-table-column-key="agent"]').first().click();
  await page.getByRole("button", {name:"Copilot",exact:true}).click();
  await page.getByRole("button", {name:"Connect",exact:true}).click();
  const chat = page.locator("[data-acp-chat]");
  const composer = chat.locator("textarea");
  await composer.fill("Keep this draft.");
  const openPicker = async () => {
    await chat.getByRole("button", {name:"References",exact:true}).click();
    await expect(page.locator(".acp-reference-picker")).toBeVisible();
  };
  await openPicker();
  const picker = page.locator(".acp-reference-picker");
  const checkbox = picker.getByRole("checkbox", {name:"Source",exact:true});
  const preview = picker.locator("pre").first();
  const box = await preview.boundingBox();
  await page.mouse.move(box.x + 4, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + Math.min(160, box.width - 6), box.y + 10, {steps:8});
  await page.mouse.up();
  expect(await page.evaluate(() => window.getSelection().toString())).not.toBe("");
  await expect(checkbox).toBeChecked();
  await picker.getByRole("button", {name:"Insert references",exact:true}).click();
  await expect(composer).toHaveValue(/Keep this draft\.\n\nsource_ref:/);
  const draft = await composer.inputValue();
  await openPicker();
  const oldSession = await page.evaluate(async () => {
    const {acpState} = await import("/assets/peval/modules/acp-client.js");
    const {openModalSurface} = await import("/assets/peval/modules/modal-surfaces.js");
    const root = document.createElement("div");
    root.id = "synthetic-newer-modal"; root.hidden = true; root.setAttribute("aria-modal", "true");
    document.body.append(root); openModalSurface(root);
    const controller = acpState.mounted.controller;
    const id = controller.store.getSessionSnapshot(acpState.mounted.activeKey).remoteSessionId;
    await controller.newSession();
    return id;
  });
  await expect(picker).toHaveCount(0);
  await page.evaluate(async id => {
    const {closeModalSurface} = await import("/assets/peval/modules/modal-surfaces.js");
    const root = document.querySelector("#synthetic-newer-modal");
    closeModalSurface(root); root.remove();
    const {acpState} = await import("/assets/peval/modules/acp-client.js");
    await acpState.mounted.controller.openSession(id);
  }, oldSession);
  await expect(picker).toHaveCount(0);
  await expect(composer).toHaveValue(draft);
});

test("Retry in the chat restores the host Disconnect action", async ({page}) => {
  await page.addInitScript(() => {
    const NativeSocket = window.WebSocket;
    window.__acpSockets = [];
    window.WebSocket = class extends NativeSocket {
      constructor(...args) { super(...args); window.__acpSockets.push(this); }
    };
  });
  await page.goto(fixture.origin);
  await page.getByRole("button", {name:"Copilot",exact:true}).click();
  const button = page.locator("[data-acp-connect]");
  await button.click();
  const chat = page.locator("[data-acp-chat]");
  await expect(chat.locator("textarea")).toBeEnabled();
  await page.evaluate(() => window.__acpSockets.at(-1).close());
  await expect(button).toHaveText("Reconnect");
  await chat.getByRole("button", {name:"Retry",exact:true}).click();
  await expect(button).toHaveText("Disconnect");
  await expect(button).toBeEnabled();
  await expect(chat.locator("textarea")).toBeEnabled();
  await button.click();
  await expect(button).toHaveText("Connect");
});

test("the header edits the active session alias and keeps History beside New session", async ({page}) => {
  await page.goto(fixture.origin);
  await page.getByRole("button", {name:"Copilot",exact:true}).click();
  await page.getByRole("button", {name:"Connect",exact:true}).click();
  const chat = page.locator("[data-acp-chat]");
  await expect(chat.locator(".aui-session__topbar")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const title = chat.locator(".aui-organizer-identity__title");
  const history = chat.getByRole("button", {name:"Session history"});
  await expect(history.locator("svg")).toBeVisible();
  await expect(history.locator("+ button")).toHaveAccessibleName("New session");
  await expect(chat.locator(".aui-session__topbar > :first-child :is(button, select, .aui-badge)")).toHaveCount(1);
  await title.dblclick();
  const name = chat.getByRole("textbox", {name:"Rename session"});
  await name.fill("Evaluation review");
  await name.press("Enter");
  await expect(title).toHaveText("Evaluation review");
  await expect(title).toBeFocused();
  await title.press("F2");
  await name.fill("Discard me");
  await name.press("Escape");
  await expect(title).toHaveText("Evaluation review");
  await history.click();
  await expect(chat.locator('.aui-organizer__row[aria-current="true"] .aui-organizer__row-select')).toHaveText("Evaluation review");
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(title).toHaveText("Evaluation review");
  await title.dblclick();
  await name.fill("");
  await name.press("Enter");
  await expect(title).not.toHaveText("Evaluation review");
  await history.click();
  await chat.locator(".aui-organizer__row-select").filter({hasText:"Earlier session"}).click();
  await expect(title).toHaveText("Earlier session");
  await page.reload();
  await expect(title).toHaveText("Earlier session");
});

test("model and effort share the control immediately before Send", async ({page}) => {
  await page.setViewportSize({width:390, height:844});
  await page.goto(fixture.origin);
  await page.getByRole("button", {name:"Copilot",exact:true}).click();
  await page.getByRole("button", {name:"Connect",exact:true}).click();
  const chat = page.locator("[data-acp-chat]");
  const picker = chat.getByRole("button",{name:/Model settings/});
  await expect(picker).toHaveAccessibleName(/Balanced · Low/);
  const mode = chat.getByRole("button", { name: /^Mode:/ });
  await expect(mode).toHaveCSS("border-top-style", "none");
  const modeChevron = mode.locator("svg");
  const modelChevron = picker.locator("svg");
  await expect(modeChevron).toBeVisible();
  await expect(modelChevron).toHaveCSS("color", await modeChevron.evaluate(el => getComputedStyle(el).color));
  expect(await modelChevron.evaluate(el => getComputedStyle(el).color !== getComputedStyle(el.parentElement).color)).toBe(true);
  const send = chat.getByRole("button",{name:"Send",exact:true});
  const [pickerBox, sendBox] = await Promise.all([picker.boundingBox(), send.boundingBox()]);
  expect(pickerBox.x + pickerBox.width).toBeLessThanOrEqual(sendBox.x);
  expect(Math.abs(pickerBox.y - sendBox.y)).toBeLessThan(8);
  await picker.press("Enter");
  const dialog = chat.getByRole("dialog",{name:"Model settings"});
  await expect(dialog.getByRole("button", {name:/^Model/})).toBeFocused();
  await dialog.getByRole("button", {name:/Effort/}).click();
  await dialog.getByRole("option",{name:"High",exact:true}).click();
  await expect(picker).toBeFocused();
  await expect(picker).toHaveAccessibleName(/Balanced · High/);
  await picker.press("Enter");
  const initialWidth = (await picker.boundingBox()).width;
  await dialog.getByRole("button", {name:/^Model/}).click();
  const search = dialog.getByRole("searchbox");
  await expect(search).toBeFocused();
  await expect(search).toHaveCSS("outline-style", "none");
  await expect(search).toHaveCSS("border-top-width", "0px");
  await page.emulateMedia({forcedColors:"active"});
  await expect(search).toHaveCSS("outline-style", "none");
  await page.emulateMedia({forcedColors:"none"});
  await search.press("ArrowDown");
  const keyboardChoice = dialog.getByRole("option").first();
  await expect(keyboardChoice).toBeFocused();
  await expect(keyboardChoice).toHaveCSS("outline-style", "solid");
  await expect(keyboardChoice).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.emulateMedia({forcedColors:"active"});
  await expect(keyboardChoice).toHaveCSS("outline-style", "solid");
  await page.emulateMedia({forcedColors:"none"});
  await expect(dialog.getByRole("group", {name:"opencode"}).getByRole("option", {name:"Hy4 flash Free",exact:true})).toBeVisible();
  await dialog.getByRole("searchbox").fill("fast");
  await expect(dialog.getByRole("option")).toHaveCount(1);
  await dialog.getByRole("searchbox").fill("");
  await dialog.getByRole("option",{name:"Swift",exact:true}).click();
  await expect(picker).toBeFocused();
  await expect(picker).toHaveAccessibleName(/Swift · High/);
  expect((await picker.boundingBox()).width).toBeLessThan(initialWidth);
  await picker.click();
  await dialog.getByRole("button", {name:/^Model/}).click();
  await dialog.getByRole("option", {name:"Hy4 flash Free",exact:true}).click();
  await expect(picker).toHaveAccessibleName(/Hy4 flash Free · High/);
  await expect(picker).not.toContainText(/OpenCode/i);
});

test("flat template groups support keyboard navigation and focus restoration", async ({page}) => {
  await page.goto(fixture.origin);
  await page.getByRole("button", {name:"Copilot",exact:true}).click();
  await page.getByRole("button", {name:"Connect",exact:true}).click();
  const chat = page.locator("[data-acp-chat]");
  const mode = chat.getByRole("button", { name: /^Mode:/ });
  await expect(mode).toBeVisible();
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:850});
    const add = chat.getByRole("button", {name:"Add",exact:true});
    const tools = chat.locator(".aui-composer__footer");
    await expect(tools.getByRole("button", { name: /^Mode:/ })).toBeVisible();
    const [plus, selector] = await Promise.all([add.boundingBox(), mode.boundingBox()]);
    expect(selector.x).toBeGreaterThanOrEqual(plus.x + plus.width);
    expect(Math.abs(plus.y - selector.y)).toBeLessThan(8);
    const actions = chat.locator(".aui-composer__header-actions");
    await expect(actions.getByRole("button", {name:"Prompts"})).toBeVisible();
    const [bar, shell] = await Promise.all([actions.boundingBox(), chat.locator(".aui-composer__shell").boundingBox()]);
    expect(bar.y + bar.height).toBeLessThanOrEqual(shell.y);
    expect(Math.abs(bar.x - shell.x)).toBeLessThan(2);
    await add.click();
    const images = chat.getByRole("menuitem",{name:"Images",exact:true});
    await expect(images).toBeInViewport({ratio:1});
    await expect(mode).toBeInViewport({ratio:1});
    await images.press("Escape");
    await expect(add).toBeFocused();
    const [imagesBox, modeBox] = await Promise.all([add.boundingBox(), mode.boundingBox()]);
    expect(
      imagesBox.x + imagesBox.width <= modeBox.x ||
      modeBox.x + modeBox.width <= imagesBox.x ||
      imagesBox.y + imagesBox.height <= modeBox.y ||
      modeBox.y + modeBox.height <= imagesBox.y,
    ).toBe(true);
  }
  const trigger = chat.getByRole("button", {name:"Prompts",exact:true});
  await trigger.press("Enter");
  const english = chat.getByRole("group", {name:"English",exact:true});
  const first = english.getByRole("menuitem").first();
  await expect(first).toBeFocused();
  await expect(first).not.toHaveCSS("outline-style", "none");
  const titleEl = first.locator(".acp-prompt-title");
  const preview = first.locator("small");
  const text = await preview.textContent();
  expect(text.trim().length).toBeGreaterThan(40);
  await expect(first).toHaveAttribute("title", text);
  await expect(first).toHaveAccessibleName("Evaluation review");
  await expect(first).toHaveAccessibleDescription(text);
  await expect(preview).toHaveCSS("text-overflow", "ellipsis");
  expect(await preview.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
  // Prompt titles must stay single-line (not squeezed into vertical columns) in both English and Chinese.
  const zhTitle = chat.getByRole("group", { name: "中文", exact: true }).locator(".acp-prompt-title").first();
  for (const label of [titleEl, zhTitle]) {
    const box = await label.boundingBox();
    expect(box.height).toBeLessThanOrEqual(28);
  }
  const menu = chat.getByRole("menu", {name:"Prompts"});
  await expect(menu).toBeInViewport({ratio:1});
  const [menuBox, triggerBox] = await Promise.all([menu.boundingBox(), trigger.boundingBox()]);
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(triggerBox.y + 4);
  await page.keyboard.press("ArrowDown");
  await expect(english.getByRole("menuitem").nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(chat.getByRole("menu")).toHaveCount(0);
});

test("session organization is shared across browser contexts without writes on history open", async ({browser, page}) => {
  const other = await browser.newContext({hasTouch:true, viewport:{width:390,height:844}});
  const peer = await other.newPage();
  const alias = "Shared investigation of the oldest scored evaluation in the workspace";
  const connect = async view => {
    await view.goto(fixture.origin);
    await view.getByRole("button",{name:"Copilot",exact:true}).click();
    await view.getByRole("button",{name:"Connect",exact:true}).click();
    const chat = view.locator("[data-acp-chat]");
    await expect(chat.locator("textarea")).toBeEnabled();
    return chat;
  };
  const list = chat => chat.getByRole("button",{name:"Session history",exact:true}).click();
  const action = async (chat, title, name) => {
    const row = chat.locator(".aui-organizer__row").filter({has:chat.page().getByRole("button",{name:title,exact:true})});
    await row.hover();
    if (name !== "Rename session") { await row.getByRole("button",{name,exact:true}).click(); return; }
    await row.click({button:"right"});
    await chat.getByRole("menuitem",{name,exact:true}).click();
  };
  try {
    await page.emulateMedia({colorScheme:"dark"});
    const cursors = [], firstPages = [];
    page.on("websocket", socket => socket.on("framesent", frame => {
      const data = JSON.parse(String(frame.payload));
      if (data.method === "session/list" && !data.params.cursor) firstPages.push(data.id);
    }));
    peer.on("websocket", socket => socket.on("framesent", frame => {
      const data = JSON.parse(String(frame.payload));
      if (data.method === "session/list") cursors.push(data.params.cursor);
    }));
    const first = await connect(page);
    const second = await connect(peer);
    const writes = [];
    page.on("request", request => {if (request.url().endsWith("/organization") && request.method() === "PATCH") writes.push(request);});
    await list(first);
    const archivedToggle = first.getByRole("button", {name:"Archived",exact:true});
    await expect(archivedToggle.locator("svg")).toBeVisible();
    await expect(archivedToggle).toHaveCSS("border-top-width", "0px");
    const earlier = first.locator('[data-session-id="catalog-session"]');
    const historyDialog = first.locator("dialog.aui-organizer");
    const compactWidth = (await historyDialog.boundingBox()).width;
    const moreActions = earlier.getByRole("button",{name:"Actions for Earlier session"});
    const actionsBar = earlier.locator(".aui-organizer__actions");
    await expect(actionsBar).toHaveCSS("opacity","0");
    await expect(actionsBar).toHaveCSS("pointer-events","none");
    await expect(earlier.locator("time")).toBeVisible();
    await earlier.hover();
    await expect(actionsBar).toHaveCSS("opacity","1");
    await expect(earlier.locator("time")).toBeHidden();
    await expect(moreActions.locator("svg")).toBeVisible();
    expect((await historyDialog.boundingBox()).width).toBe(compactWidth);
    await moreActions.click();
    await historyDialog.getByRole("menuitem", {name:"Rename session"}).hover();
    await expect(actionsBar).toHaveCSS("opacity","0");
    await page.keyboard.press("Escape");
    await expect(moreActions).toBeFocused();
    await expect(actionsBar).toHaveCSS("opacity","1");
    await historyDialog.locator(".aui-dialog__title").click();
    await expect(actionsBar).toHaveCSS("opacity","0");
    await expect(first).toHaveCSS("color-scheme","light");
    const titles = first.locator(".aui-organizer__row-select");
    await first.getByRole("button",{name:/load more/i}).click();
    await expect(titles).toContainText(["Previous page"]);
    const order = await titles.allTextContents();
    await first.getByRole("button",{name:"Previous page",exact:true}).click();
    await list(first);
    await expect(titles).toHaveText(order);
    await expect.poll(() => firstPages.length).toBe(2);
    await expect(first.locator(".aui-organizer__row").filter({hasText:"Previous page"})).not.toContainText("Idle");
    expect(writes).toHaveLength(0);
    await action(first, "Previous page", "Rename session");
    const rename = first.getByRole("textbox",{name:"Rename session"});
    await expect(rename).toBeFocused();
    await rename.fill(alias);
    await rename.press("Enter");
    await expect(titles.filter({hasText:alias})).toHaveCount(1);
    expect((await historyDialog.boundingBox()).width).toBeGreaterThan(compactWidth);
    await expect(first.getByRole("button", {name:`Actions for ${alias}`,exact:true})).toBeFocused();
    await action(first, alias, "Pin session");
    await expect(first.locator(".aui-organizer__row").first()).toContainText(alias);
    await action(first, alias, "Archive session");
    await expect(titles).not.toContainText([alias]);
    await expect(titles.first()).toBeFocused();
    await list(second);
    await second.getByRole("button", {name:"Archived", exact:true}).click();
    await expect(second.locator(".aui-organizer__row-select")).toHaveText([alias]);
    expect(cursors).not.toContain("older");
    const archivedRow = second.locator(".aui-organizer__row");
    await expect(archivedRow.locator(".aui-organizer__quick").first()).toBeHidden();
    const more = archivedRow.getByRole("button",{name:`Actions for ${alias}`,exact:true});
    await expect(archivedRow.locator(".aui-organizer__actions")).toHaveCSS("opacity","1");
    const time = archivedRow.locator("time");
    await expect(time).toBeVisible();
    const timeBox = await time.boundingBox();
    expect(timeBox.x + timeBox.width).toBeLessThanOrEqual((await more.boundingBox()).x);
    const narrowDialog = second.locator("dialog.aui-organizer");
    expect((await narrowDialog.boundingBox()).width).toBeLessThanOrEqual(390 - 32);
    expect(await narrowDialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const restore = second.getByRole("menuitem",{name:"Restore session",exact:true});
    await more.tap();
    await expect(restore).toBeVisible();
    await peer.keyboard.press("Escape");
    await expect(restore).toBeHidden();
    const touch = await other.newCDPSession(peer);
    const nameBox = await archivedRow.locator(".aui-organizer__row-select").boundingBox();
    await touch.send("Input.dispatchTouchEvent", {type:"touchStart", touchPoints:[
      {x:nameBox.x + nameBox.width / 2, y:nameBox.y + nameBox.height / 2},
    ]});
    await expect(restore).toBeVisible();
    await touch.send("Input.dispatchTouchEvent", {type:"touchEnd", touchPoints:[]});
    await restore.tap();
    await second.getByRole("button",{name:"Archived",exact:true}).tap();
    await expect(second.locator(".aui-organizer__row-select").first()).toHaveText(alias);
  } finally { await other.close(); }
});

test.describe("chat presentation", () => {
  test.use({ hasTouch: true });
  test("touch controls, Markdown and keyboard navigation keep their own styles", async ({page}) => {
    await page.goto(fixture.origin);
    await page.getByRole("button", { name: "Copilot", exact: true }).click();
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const chat = page.locator("[data-acp-chat]");
    const input = chat.locator(".aui-composer__textarea");
    await expect(input).toBeEnabled();
    expect(await input.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    const mode = chat.getByRole("button", { name: /^Mode:/ });
    await expect(mode).toBeVisible();
    expect((await mode.boundingBox()).height).toBeGreaterThanOrEqual(32);
    await page.evaluate(async () => {
      const { acpState } = await import("/assets/peval/modules/acp-client.js");
      const { controller: { store }, activeKey: sessionKey } = acpState.mounted;
      store.beginTurn({ sessionKey, turnId: "first", userText: "Review" });
      store.appendMessageDelta({ sessionKey, role: "assistant", delta: "# Result\n\n~~~js\n" + "x".repeat(200) + "\n~~~" });
      store.settleTurn({ sessionKey, turnId: "first", status: "completed" });
      store.beginTurn({ sessionKey, turnId: "second", userText: "Continue" });
      store.settleTurn({ sessionKey, turnId: "second", status: "cancelled", stopReason: "Interrupted" });
    });
    const heading = chat.locator(".aui-md h1");
    await expect(heading).toBeVisible();
    expect(await heading.evaluate(el => parseFloat(getComputedStyle(el).fontSize) / parseFloat(getComputedStyle(el.parentElement).fontSize))).toBeCloseTo(1.35);
    const code = chat.locator(".aui-code-block pre");
    await expect(code).toHaveCSS("white-space", "pre");
    await expect(code).toHaveCSS("max-height", "none");
    expect(await code.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(chat.locator(".aui-turn__outcome")).toContainText("Interrupted");
    const ticks = chat.locator(".aui-turn-rail__tick");
    await expect(ticks.first()).toHaveAccessibleName(/^Turn 1/);
    await expect(ticks.last()).toHaveAttribute("tabindex", "-1");
    await ticks.first().press("ArrowDown");
    await expect(ticks.last()).toBeFocused();
    await expect(ticks.first()).toHaveAttribute("tabindex", "-1");
  });
});
