import assert from "node:assert/strict";
import test from "node:test";
import { installBrowserDom, pointerClick } from "./support/browser.js";

const dom = installBrowserDom('<script id="peval-i18n" type="application/json">{}</script>');
const {
  closeExpandedMediaModal,
  encodePathSegments,
  filePreviewKind,
  openExpandedMediaModal,
} = await import("../../src/psycheval/assets/web/modules/media-preview.js");
const { createVerificationBrowser } = await import("../../src/psycheval/assets/web/modules/verification-browser.js");
const { createTaskBrowser } = await import("../../src/psycheval/assets/web/modules/harbor-task-browser.js");
const { createJudgeWorkbench } = await import("../../src/psycheval/assets/web/modules/judge-workbench.js");

test.after(() => {
  closeExpandedMediaModal({ restoreFocus: false });
  dom.cleanup();
});

test("encodePathSegments preserves slashes and filePreviewKind trusts server preview_kind", () => {
  assert.equal(encodePathSegments("output/sub dir/my page#1.html"), "output/sub%20dir/my%20page%231.html");
  assert.equal(filePreviewKind({ path: "demo.webp", preview_kind: "image", previewable: true }), "image");
  assert.equal(filePreviewKind({ path: "scene.svg", preview_kind: "svg", previewable: true }), "svg");
  assert.equal(filePreviewKind({ path: "index.html", preview_kind: "html", previewable: true }), "html");
  assert.equal(filePreviewKind({ path: "notes.txt", previewable: true }), "text");
  assert.equal(filePreviewKind({ path: "archive.bin", previewable: false }), null);
});

test("expanded media modal supports image zoom, replay, Escape close, and focus restoration", () => {
  const opener = document.createElement("button");
  opener.textContent = "Open";
  document.body.append(opener);
  opener.focus();
  try {
    const modal = openExpandedMediaModal({
      kind: "image",
      src: "/api/test/anim.webp",
      title: "anim.webp",
      subtitle: "42 KiB",
      opener,
    });
    assert.equal(modal.hidden, false);
    const img = modal.querySelector(".media-modal-img");
    assert.ok(img);
    assert.match(img.src, /\/api\/test\/anim\.webp$/);

    const zoom = modal.querySelector("[data-media-zoom]");
    zoom.click();
    assert.equal(modal.querySelector(".media-modal-stage").classList.contains("is-actual-size"), true);
    zoom.click();
    assert.equal(modal.querySelector(".media-modal-stage").classList.contains("is-actual-size"), false);

    const replay = modal.querySelector("[data-media-replay]");
    replay.click();
    assert.match(img.src, /_r=\d+/);

    modal.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(document.querySelector("[data-media-modal]"), null);
    assert.equal(document.activeElement, opener);
  } finally {
    opener.remove();
  }
});

test("expanded web modal uses sandbox without allow-same-origin, shows dirty notice, and closes on backdrop click", () => {
  const modal = openExpandedMediaModal({
    kind: "html",
    src: "/api/media-preview/tok123456789012345678901234/index.html",
    title: "artifacts/index.html",
    dirtyNotice: "Showing last saved version",
  });
  const iframe = modal.querySelector("iframe.media-modal-frame");
  assert.ok(iframe);
  assert.equal(iframe.getAttribute("sandbox"), "allow-scripts");
  assert.equal(iframe.getAttribute("referrerpolicy"), "no-referrer");
  assert.equal(modal.querySelector("[data-media-dirty-banner]")?.textContent, "Showing last saved version");
  pointerClick(modal);
  assert.equal(document.querySelector("[data-media-modal]"), null);
});

test("Verification browser previews animated images, SVGs, and scoped HTML without remounting on text load", async () => {
  let resolveHtml;
  const browser = createVerificationBrowser({
    request: path => {
      if (path.endsWith("/svg-id")) return Promise.resolve({ content: "<svg viewBox='0 0 10 10'/>" });
      if (path.endsWith("/html-id")) return new Promise(resolve => { resolveHtml = resolve; });
      return Promise.resolve({ content: "" });
    },
  });
  browser.setSource("trial-1");

  await browser.open({ path: "artifacts/anim.webp", id: "webp-id", kind: "file", size: 2048, preview_kind: "image", previewable: true });
  assert.ok(browser.element.querySelector(".media-preview-img"));
  const expandImg = browser.element.querySelector("[data-media-expand]");
  assert.ok(expandImg);
  expandImg.click();
  assert.ok(document.querySelector("[data-media-modal] .media-modal-img"));
  closeExpandedMediaModal({ restoreFocus: false });

  await browser.open({ path: "artifacts/pelican.svg", id: "svg-id", kind: "file", size: 512, preview_kind: "svg", previewable: true });
  const svgImg = browser.element.querySelector(".media-preview-img");
  assert.ok(svgImg);
  assert.match(svgImg.src, /\/api\/verification-files\/trial-1\/raw\/artifacts\/pelican\.svg$/);
  browser.element.querySelector("[data-verification-raw]").click();
  assert.match(browser.element.querySelector(".verification-raw").textContent, /<svg/);
  browser.element.querySelector("[data-verification-raw]").click();
  assert.ok(browser.element.querySelector(".media-preview-img"));

  const scopedUrl = "/api/media-preview/tok123456789012345678901234/index.html";
  const openPromise = browser.open({
    path: "artifacts/solar/index.html",
    id: "html-id",
    kind: "file",
    size: 1024,
    preview_kind: "html",
    previewable: true,
    preview_url: scopedUrl,
  });
  const firstFrame = browser.element.querySelector("iframe.media-preview-frame");
  assert.ok(firstFrame);
  assert.equal(firstFrame.getAttribute("sandbox"), "allow-scripts");
  assert.match(firstFrame.src, /\/api\/media-preview\/tok123456789012345678901234\/index\.html$/);
  resolveHtml({ content: "<!doctype html><h1>3D</h1>" });
  await openPromise;
  // Iframe DOM node is preserved rather than torn down and reloaded after text fetch
  assert.equal(browser.element.querySelector("iframe.media-preview-frame"), firstFrame);
  browser.element.querySelector("[data-media-expand]").click();
  assert.ok(document.querySelector("[data-media-modal] iframe.media-modal-frame"));
  closeExpandedMediaModal({ restoreFocus: false });
});

test("Task browser previews media without remounting, uses Blob URL for dirty SVG, shows dirty banner in modal, and surfaces read errors", async () => {
  const root = document.createElement("div");
  root.innerHTML = `
    <div data-harbor-file-tree></div>
    <header class="harbor-editor-head"><div><strong data-harbor-editor-path></strong><span data-harbor-editor-meta></span></div></header>
    <button data-harbor-save disabled>Save</button>
    <textarea data-harbor-editor></textarea>
  `;
  const reads = [];
  const taskBrowser = createTaskBrowser({
    root,
    editable: true,
    readFile: async (_ref, path) => {
      reads.push(path);
      if (path === "assets/broken.svg") throw new Error("read failed");
      return { path, content: path.endsWith(".svg") ? "<svg/>" : "<html><body>hi</body></html>", revision: "r1" };
    },
  });
  const htmlPreviewUrl = "/api/media-preview/toktask12345678901234567890/page.html";
  await taskBrowser.setTaskDetail({
    dataset_id: "ds",
    task: { directory: "t1" },
    default_file_path: "assets/banner.png",
    tree: [
      { path: "assets/banner.png", kind: "file", size: 1234, preview_kind: "image", previewable: true, editable: false },
      { path: "assets/demo.svg", kind: "file", size: 320, preview_kind: "svg", previewable: true, editable: true },
      { path: "assets/broken.svg", kind: "file", size: 128, preview_kind: "svg", previewable: true, editable: true },
      { path: "assets/page.html", kind: "file", size: 640, preview_kind: "html", previewable: true, editable: true, preview_url: htmlPreviewUrl },
    ],
  }, { taskRef: { dataset_id: "ds", task: "t1" } });

  // Raster image never calls readFile (UTF-8 text route)
  assert.deepEqual(reads, []);
  assert.equal(root.querySelector("[data-harbor-editor]").hidden, true);
  assert.match(root.querySelector(".media-preview-img").src, /\/api\/harbor\/datasets\/ds\/tasks\/t1\/raw\/assets\/banner\.png$/);
  assert.equal(root.querySelector("[data-media-expand]").hidden, false);

  // HTML preview renders scoped iframe and survives unrelated setEditable/setContextMenu renders
  await taskBrowser.openPath("assets/page.html");
  const initialFrame = root.querySelector("iframe.media-preview-frame");
  assert.ok(initialFrame);
  assert.match(initialFrame.src, /\/api\/media-preview\/toktask12345678901234567890\/page\.html$/);
  taskBrowser.setContextMenu(() => {});
  assert.equal(root.querySelector("iframe.media-preview-frame"), initialFrame);

  // Dirty HTML shows banner both inline and inside Expand modal
  root.querySelector("[data-file-preview-toggle]").click();
  const editor = root.querySelector("[data-harbor-editor]");
  assert.equal(editor.hidden, false);
  editor.value = "<html><body>edited</body></html>";
  editor.dispatchEvent(new window.Event("input"));
  root.querySelector("[data-file-preview-toggle]").click();
  assert.ok(root.querySelector("[data-media-dirty-banner]"));
  root.querySelector("[data-media-expand]").click();
  assert.ok(document.querySelector("[data-media-modal] [data-media-dirty-banner]"));
  closeExpandedMediaModal({ restoreFocus: false });

  // SVG preview uses Blob URL when draft is edited
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  const created = [];
  const revoked = [];
  URL.createObjectURL = blob => {
    const id = `blob:mock-${created.length + 1}`;
    created.push({ id, blob });
    return id;
  };
  URL.revokeObjectURL = url => { revoked.push(url); };
  try {
    await taskBrowser.openPath("assets/demo.svg", { skipDiscard: true });
    assert.match(root.querySelector(".media-preview-img").src, /\/raw\/assets\/demo\.svg$/);
    root.querySelector("[data-file-preview-toggle]").click();
    editor.value = "<svg viewBox='0 0 10 10'><circle r='4'/></svg>";
    editor.dispatchEvent(new window.Event("input"));
    root.querySelector("[data-file-preview-toggle]").click();
    assert.equal(root.querySelector(".media-preview-img").src, "blob:mock-1");
    assert.equal(created.length, 1);

    // SVG readFile failure surfaces an error notice instead of swallowing it silently
    await taskBrowser.openPath("assets/broken.svg", { skipDiscard: true });
    assert.deepEqual(revoked, ["blob:mock-1"]);
    const notice = root.querySelector("[data-task-preview-error]");
    assert.ok(notice);
    assert.equal(notice.hidden, false);
    assert.match(notice.textContent, /read failed/);
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

test("Judge workbench renders multimodal image parts with click-to-expand modal", async () => {
  const workbench = createJudgeWorkbench({
    request: async () => ({
      status: "recorded",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Evaluate frame 0:" },
            {
              type: "image_url",
              image_url: { url: "data:image/png;base64,<omitted: 2048 bytes, sha256=abcdef123456>" },
              artifact_id: "frame_0",
              image_path: "artifact_images/frame_0.png",
              media_type: "image/png",
              byte_count: 2048,
              sha256: "abcdef1234567890",
            },
          ],
        },
      ],
      attempts: [],
      settings: null,
    }),
  });
  workbench.setSource("trial-mm");
  await workbench.prompt("visual");
  const img = document.querySelector(".judge-overlay:not([hidden]) .judge-image-part img");
  assert.ok(img);
  assert.match(img.src, /\/api\/verification-files\/trial-mm\/raw\/verifier\/artifact_images\/frame_0\.png$/);
  document.querySelector(".judge-overlay:not([hidden]) .judge-image-trigger").click();
  assert.ok(document.querySelector("[data-media-modal] .media-modal-img"));
  closeExpandedMediaModal({ restoreFocus: false });
  document.querySelector(".judge-overlay:not([hidden]) header button")?.click();
});
