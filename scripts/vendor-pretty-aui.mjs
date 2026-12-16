import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const [input, mode, ...extra] = process.argv.slice(2);
const web = fileURLToPath(new URL("../src/psycheval/assets/web", import.meta.url));
const managed = ["ui", "styles", "vendor/pretty-aui"];
const lockFile = new URL("./pretty-aui.lock.json", import.meta.url);
if (input === "--check-installed" && !mode) {
  const pin = JSON.parse(readFileSync(lockFile, "utf8"));
  if (syncDigest(web, pin) !== pin.syncSha256) {
    throw new Error("Installed pretty-aui files or CLI pin differ from the verified sync");
  }
  process.exit(0);
}
if (!input || input.startsWith("-") || extra.length || ![undefined, "--check", "--overwrite", "--print-pin"].includes(mode)) {
  throw new Error("usage: pnpm run vendor:pretty-aui --check-installed | <pretty-aui.mjs> [--check | --overwrite | --print-pin]");
}

function* files(root, name, exclude = []) {
  if (exclude.includes(name)) return;
  const stat = lstatSync(join(root, name));
  if (stat.isFile()) yield name;
  else if (stat.isDirectory()) {
    for (const child of readdirSync(join(root, name)).sort()) {
      yield* files(root, name ? name + "/" + child : child, exclude);
    }
  } else throw new Error("Unexpected file or symlink in " + join(root, name));
}

function digest(root, paths, prefix = "") {
  const hash = createHash("sha256").update(prefix);
  for (const path of paths) {
    const data = readFileSync(join(root, path));
    hash.update(JSON.stringify([path, data.length])).update(data);
  }
  return hash.digest("hex");
}

function syncDigest(base, { version, sha256 }) {
  return digest(base, managed.flatMap(path => [...files(base, path)]), JSON.stringify([version, sha256]));
}

const cli = realpathSync(input);
const root = dirname(dirname(cli));
if (cli !== join(root, "bin", "pretty-aui.mjs")) throw new Error("Expected bin/pretty-aui.mjs");
const packaged = ["package.json", "bin", "dist", "LICENSE", "THIRD_PARTY_NOTICES.md"];
const sha256 = digest(root, packaged.flatMap(path => [...files(root, path)]));
const { name, version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (name !== "pretty-aui" || !version) throw new Error("Expected a pretty-aui package");
if (mode === "--print-pin") {
  console.log(JSON.stringify({ version, sha256 }, null, 2));
  process.exit(0);
}
const pin = JSON.parse(readFileSync(lockFile, "utf8"));
if (version !== pin.version || sha256 !== pin.sha256) throw new Error("pretty-aui version or SHA-256 mismatch");

const scratch = mkdtempSync(join(mode === "--check" ? tmpdir() : dirname(web), "peval-pretty-aui-"));
const run = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd: scratch, stdio: "inherit" });

function collectEntries(entries, base, paths) {
  for (const path of paths) {
    if (!path.endsWith(".js")) continue;
    const source = readFileSync(join(base, path), "utf8");
    for (const [, specifier] of source.matchAll(/["'`](\.{1,2}\/[^"'`\s]+\.js)["'`]/g)) {
      const target = resolve(base, dirname(path), specifier);
      const entry = relative(join(base, "vendor/pretty-aui"), target).split(sep).join("/");
      if (/^[\w/-]+\.js$/.test(entry)) entries.add("@pretty-aui/" + entry.slice(0, -3));
    }
  }
}

function install() {
  const changed = managed.filter(path =>
    !existsSync(join(web, path)) || digest(web, files(web, path)) !== digest(scratch, files(scratch, path)),
  );
  if (!changed.length) return;
  if (mode === "--check" || (mode !== "--overwrite" && changed.some(path => existsSync(join(web, path))))) {
    throw new Error("pretty-aui differs in " + changed.join(", "));
  }
  const restore = [];
  try {
    for (const path of changed) {
      const target = join(web, path);
      const backup = join(scratch, "backup", path);
      mkdirSync(dirname(target), { recursive: true });
      if (existsSync(target)) {
        mkdirSync(dirname(backup), { recursive: true });
        renameSync(target, backup);
        restore.push(() => renameSync(backup, target));
      }
      renameSync(join(scratch, path), target);
      restore.push(() => renameSync(target, join(scratch, path)));
    }
  } catch (error) {
    for (const undo of restore.reverse()) undo();
    throw error;
  }
}

try {
  writeFileSync(join(scratch, "pretty-aui.json"), JSON.stringify({
    schemaVersion: 1, target: "web-dom", lang: "js", importMode: "vendor",
    uiDir: "ui", cssDir: "styles", vendorDir: "vendor/pretty-aui",
  }));
  run("add", "chat-panel", "session-organizer", "menu");
  rmSync(join(scratch, "styles/workbench.css"), { force: true });
  const entries = new Set();
  collectEntries(entries, scratch, files(scratch, "ui"));
  collectEntries(entries, web, files(web, "", managed));
  if (!entries.size) throw new Error("Missing pretty-aui entry points");
  run("vendor", "vendor/pretty-aui", "--entries", [...entries].sort().join(","));
  const syncSha256 = syncDigest(scratch, pin);
  install();
  if (syncSha256 !== pin.syncSha256) {
    if (mode === "--check") throw new Error("pretty-aui sync digest differs from the lock file");
    writeFileSync(lockFile, JSON.stringify({ ...pin, syncSha256 }, null, 2) + "\n");
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
