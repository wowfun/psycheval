import { expect, test } from "@playwright/test";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const python = process.env.PEVAL_WHEEL_PYTHON;
const liveModel = process.env.PEVAL_WHEEL_LIVE_MODEL;
const root = fileURLToPath(new URL("../../", import.meta.url));
const run = promisify(execFile);
test.skip(!python, "Select an independently installed wheel with PEVAL_WHEEL_PYTHON");

test("installed wheel serves Copilot under its own CSP", async ({ browser }, testInfo) => {
  test.setTimeout(liveModel ? 180_000 : 90_000);
  const temp = await mkdtemp(join(tmpdir(), "peval-wheel-browser-"));
  const home = join(temp, "home");
  const workspace = join(temp, "workspace");
  await mkdir(home);
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: temp, TMP: temp,
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, "config"),
    XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"),
    XDG_STATE_HOME: join(home, "state"), HARBOR_TELEMETRY_ENABLED: "false", PEVAL_E2E_IMAGES: "1",
  };
  const executable = join(dirname(python), process.platform === "win32" ? "peval.exe" : "peval");
  const context = await browser.newContext();
  let server;
  try {
    const {stdout} = await run(python, ["-I", "-c", "import psycheval; print(psycheval.__file__)"], {cwd: temp, env});
    const installed = await realpath(stdout.trim());
    expect(installed).toMatch(/[/\\]site-packages[/\\]psycheval[/\\]/);
    await run(executable, ["init", "-r", workspace, "--json"], {cwd: temp, env});
    const command = liveModel ? (process.env.PEVAL_OPENCODE || "opencode") : python;
    const args = liveModel ? ["acp"] : [join(root, "web/e2e/synthetic_acp.py")];
    if (liveModel) {
      expect(process.env.DEEPSEEK_API_KEY, "DeepSeek credential supplied").toBeTruthy();
      env.DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;
      await writeFile(join(workspace, "opencode.json"), JSON.stringify({
        model: liveModel, permissions: [{action: "*", resource: "*", effect: "deny"}],
      }));
    }
    const config = `\n[[acp.agents]]\nid = "wheel"\ntitle = "Wheel ACP"\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n`;
    await appendFile(join(workspace, "peval.toml"), config);
    await run(python, ["-I", join(root, "web/e2e/seed_echarts.py"), workspace], {cwd: temp, env});
    server = spawn(executable, ["serve", "-r", workspace, "--host", "127.0.0.1", "--port", "0"], {
      cwd: temp, env, stdio: ["ignore", "pipe", "inherit"],
    });
    const lines = createInterface({input: server.stdout});
    let origin;
    for await (const line of lines) {
      const match = /^peval serve: (http:\/\/127\.0\.0\.1:\d+)\/?$/.exec(line);
      if (match) { origin = match[1]; break; }
    }
    expect(origin, "wheel CLI advertised its loopback listener").toBeTruthy();
    const page = await context.newPage();
    const errors = [];
    const failedAssets = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", response => {
      if (response.url().includes("/assets/") && response.status() >= 400) failedAssets.push(response.url());
    });
    await page.addInitScript(() => {
      window.cspViolations = [];
      document.addEventListener("securitypolicyviolation", event => window.cspViolations.push(event.effectiveDirective));
    });
    const response = await page.goto(origin);
    const csp = (await response.allHeaders())["content-security-policy"];
    expect(csp.split("; ")).toEqual(expect.arrayContaining(["script-src 'self'", "style-src-elem 'self'"]));
    expect(csp).not.toContain("'nonce-");
    await page.getByRole("button", {name: "Copilot", exact: true}).click();
    await page.locator("[data-acp-agent]").selectOption("wheel");
    await page.getByRole("button", {name: "Connect", exact: true}).click();
    const chat = page.locator("[data-acp-chat]");
    const composer = chat.getByRole("textbox").first();
    await expect(composer).toBeEnabled({timeout: 45_000});
    if (!liveModel) {
      await chat.locator('input[type="file"]').setInputFiles({
        name: "pixel.png", mimeType: "image/png",
        buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64"),
      });
      await expect(chat.getByRole("img", {name: "pixel.png"})).toHaveAttribute("src", /^blob:/);
    }
    await composer.fill(liveModel ? "Reply with exactly WHEEL_ACP_OK. Do not use tools." : "Show structured tools");
    await chat.getByRole("button", {name: "Send", exact: true}).click();
    const reply = chat.locator(".aui-msg:not(.aui-msg--user,.aui-msg--thought)").last();
    await expect(reply).toContainText(liveModel ? "WHEEL_ACP_OK" : "Synthetic response", {timeout: liveModel ? 120_000 : 15_000});
    if (!liveModel) await expect(chat.locator("details.aui-tool")).toHaveCount(3);
    await expect(composer).toHaveValue("");
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({width, height});
      await expect(chat.getByRole("button", {name: "Send", exact: true})).toBeInViewport();
      await page.screenshot({path: testInfo.outputPath(`wheel-${width}.png`)});
    }
    expect(errors).toEqual([]);
    expect(failedAssets).toEqual([]);
    expect(await page.evaluate(() => window.cspViolations)).toEqual([]);
  } finally {
    await context.close();
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill("SIGTERM");
      await exited;
    }
    await rm(temp, {recursive: true, force: true});
  }
});
