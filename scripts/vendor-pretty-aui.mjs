import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [cli, ...flags] = process.argv.slice(2);
if (!cli || cli.startsWith("-") || flags.some(flag => flag !== "--check")) {
  throw new Error("usage: pnpm run vendor:pretty-aui <pretty-aui.mjs> [--check]");
}
execFileSync(process.execPath, [
  resolve(cli), "vendor", "src/psycheval/assets/web/vendor/pretty-aui", "--packages", "acp", ...flags,
], { cwd: fileURLToPath(new URL("../", import.meta.url)), stdio: "inherit" });
