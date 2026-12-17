import { expect, test } from "@playwright/test";
import { startFixture, stopFixture } from "./fixture-process.mjs";

let fixture;

test.beforeAll(async () => {
  fixture = await startFixture({ PEVAL_E2E_LOCALE: "zh-CN" });
});

test.afterAll(async () => {
  await stopFixture(fixture);
});

test("Chinese workspace supplies complete visible ACP chat labels", async ({
  context,
  page,
}) => {
  await context.grantPermissions(["clipboard-write"]);
  await page.goto(fixture.origin);
  await page.getByRole("button", { name: "Copilot" }).click();

  const drawer = page.locator("[data-acp-drawer]");
  await expect(drawer.getByRole("button", { name: "关闭", exact: true })).toHaveText("×");
  await expect(drawer.getByRole("button", { name: "连接" })).toBeVisible();
  await expect(drawer.getByText("连接 Agent 并新建会话后开始协作。", { exact: true })).toBeVisible();
  await drawer.getByRole("button", { name: "连接" }).click();
  const chat = drawer.locator("[data-acp-chat]");
  await expect(chat.locator("textarea")).toHaveAttribute("placeholder", "询问这次评测…");
  await expect(chat.getByText("本地 Agent 已连接", { exact: true })).toBeVisible();
  await chat.getByRole("button", { name: "新建会话" }).click();
  await expect(chat.getByText("开始对话", { exact: true })).toBeVisible();
  await expect(chat.getByText("消息、工具活动和计划会显示在这里。", { exact: true })).toBeVisible();
  await expect(chat.getByRole("button", { name: "新建会话" })).toBeVisible();
  await expect(chat.getByRole("button", { name: /^模式:/ })).toBeVisible();
  await chat.locator("textarea").fill("文".repeat(262145));
  await expect(chat.getByText("草稿超出长度限制（262145 / 262144），请缩短后再发送。")).toBeVisible();
  await chat.locator("textarea").fill("");
  await chat.getByRole("button", { name: "提示词", exact:true }).click();
  await expect(chat.getByRole("menuitem").first()).toBeFocused();
  await expect(chat.getByRole("group", {name:"中文",exact:true}).getByRole("menuitem")).toHaveCount(4);
  await chat.getByRole("menuitem", { name: "评测复盘" }).click();
  await expect(chat.locator("textarea")).toHaveValue(/按需读取引用/);
  await chat.locator("textarea").fill("检查复制标签");
  await chat.getByRole("button",{name:"发送",exact:true}).click();
  await expect(chat).toContainText("Synthetic response");
  await expect(chat.getByRole("button", { name: "复制" })).toHaveCount(2);
  await chat.getByRole("button", { name: "复制" }).first().click();
  await expect(chat.getByRole("button", { name: "已复制" })).toBeVisible();

  await chat.locator("textarea").fill("Show structured tools");
  await chat.getByRole("button",{name:"发送",exact:true}).click();
  await expect(chat.locator(".aui-tool")).toHaveCount(3);
  const toolTurn = chat.locator(".aui-turn").filter({ has: page.locator(".aui-tool") });
  await toolTurn.getByRole("button", { name: /已完成，用时 (?:\d+ 分 ?)?\d+ 秒/ }).click();
  await toolTurn.locator(".aui-process-group > summary").filter({ hasText: "执行了命令" }).click();
  for (const tool of await chat.locator(".aui-tool").all()) {
    await tool.locator("summary").click();
  }
  const read = chat.locator('[data-tool-block="read"]');
  await expect(read).toHaveAttribute("data-status", "completed");
  await expect(toolTurn.locator(".aui-process-group > summary")).toContainText("已读取文件");
  await expect(read.getByRole("button", { name: "复制" })).toBeVisible();
  await read.getByRole("button", { name: "... 其余 2 行" }).click();
  await expect(read.getByRole("button", { name: "收起" })).toBeVisible();

  await chat.getByRole("button", { name: "会话历史", exact: true }).click();
  const dialog = chat.getByRole("dialog", { name: "会话" });
  await expect(
    dialog.getByRole("button", { name: "关闭会话" }),
  ).toHaveCount(0);
  const catalogSession = dialog
    .locator(".aui-organizer__row")
    .filter({ hasText: "Earlier session" });
  await expect(catalogSession.getByRole("button", {name:"Earlier session",exact:true})).toBeVisible();
  await catalogSession.hover();
  const actions = catalogSession.getByRole("button", {
    name: "Earlier session 的操作",
  });
  await expect(actions).toBeVisible();
  const actionBox = await actions.boundingBox();
  expect(actionBox?.width).toBeGreaterThanOrEqual(32);
  expect(actionBox?.height).toBeGreaterThanOrEqual(32);
  await actions.click();
  await expect(dialog.getByRole("menuitem", {name: "复制会话 ID"})).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    dialog.getByRole("menuitem", { name: "置顶会话" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(actions).toBeFocused();
});

test("permission defaults and form errors use the workspace language", async ({page}) => {
  await page.goto(fixture.origin);
  await page.getByRole("button", {name:"Copilot"}).click();
  await page.getByRole("button", {name:"连接", exact:true}).click();
  const chat = page.locator("[data-acp-chat]");
  await expect(chat.locator("textarea")).toBeEnabled();
  await page.evaluate(async () => {
    const {acpState} = await import("/assets/peval/modules/acp-client.js");
    const {controller, activeKey:sessionKey} = acpState.mounted;
    const sessionId = controller.store.getSessionSnapshot(sessionKey).remoteSessionId;
    controller.store.beginTurn({sessionKey, turnId:"cut"});
    controller.store.settleTurn({sessionKey, turnId:"cut", status:"completed", stopReason:"max_tokens"});
    controller.store.beginTurn({sessionKey, turnId:"permission-turn", userText:"确认"});
    controller.store.registerInteraction({sessionKey, interaction: {
      sessionId, turnId:"permission-turn", id:"review-permission", type:"permission", title:"读取笔记", options:[],
    }});
    controller.store.registerInteraction({sessionKey, interaction: {
      sessionId, id:"review form 2", type:"elicitation", mode:"form", message:"选择笔记",
      requestedSchema:{type:"object", required:["note"], properties:{note:{type:"string",title:"笔记"}}},
    }});
  });
  const permission = chat.getByRole("region").filter({has:page.getByRole("heading", {name:"读取笔记"})});
  const ticks = chat.locator(".aui-turn-rail__tick");
  await expect(ticks).toHaveCount(2);
  await expect(ticks.first()).toHaveAttribute("data-turn-id", "cut");
  await expect(ticks.last()).toHaveAttribute("data-status", "requires_action");
  await expect(ticks.last()).toHaveAccessibleName(/需要操作/);
  await expect(permission.getByRole("button", {name:"允许", exact:true})).toBeVisible();
  await expect(permission.getByRole("button", {name:"拒绝", exact:true})).toBeVisible();
  await chat.getByRole("button", {name:"继续", exact:true}).click();
  const field = chat.locator('.aui-interaction input[aria-invalid="true"]');
  await expect(field).toBeFocused();
  await expect(field).toHaveAccessibleDescription("必填");
  await permission.getByRole("button", {name:"拒绝", exact:true}).click();
  await expect(chat.locator(".aui-settled-qa__header .aui-badge")).toHaveText("已拒绝");
  await page.evaluate(async () => {
    const {acpState} = await import("/assets/peval/modules/acp-client.js");
    const {controller, activeKey:sessionKey} = acpState.mounted;
    const sessionId = controller.store.getSessionSnapshot(sessionKey).remoteSessionId;
    controller.store.registerInteraction({sessionKey, interaction: {
      sessionId, turnId:"permission-turn", id:"new-permission", type:"permission", title:"读取笔记", options:[],
    }});
  });
  await permission.getByRole("button", {name:"允许", exact:true}).press("Escape");
  await expect(chat).toBeVisible();
  await expect(chat.locator(".aui-settled-qa__header .aui-badge")).toHaveText(["已拒绝", "已取消"]);
});

test("unknown saved preference keys do not insert a draft or overwrite retained models", async ({ page }) => {
  await page.goto(fixture.origin);
  const workspaceId = await page.locator("#peval-render-options").evaluate(node => JSON.parse(node.textContent || "{}").workspace_id);
  await page.evaluate(id => window.localStorage.setItem(`peval:${id}:acp-client`, JSON.stringify({prompt_asset_id:"report-review",contexts:[{id:"old"}],models:{other:"retained"}})), workspaceId);
  await page.reload();
  await page.getByRole("button", { name: "Copilot" }).click();
  await page.getByRole("button", { name: "连接", exact: true }).click();
  await expect(page.locator("[data-acp-chat] textarea")).toHaveValue("");
  const saved = await page.evaluate(id => JSON.parse(window.localStorage.getItem(`peval:${id}:acp-client`)), workspaceId);
  expect(saved.models.other).toBe("retained");
});
