import { adminMode, localFileRevealEnabled, t } from "./shared.js";
import { observeResults } from "./result-annotations.js";
import { createJudgeWorkbench } from "./judge-workbench.js";
import { downloadAllowed, setDownloadAllowed, createFileDownloadButton } from "./download.js";
import { serveApi } from "./serve-effects.js";
import { bindCopyButton } from "./clipboard.js";
import { bindToolbarMenus, createToolbarMenu } from "./toolbar-menu.js";
import { bindFilePreviewToggle, createFileMarkdown, createFileRead, formatBytes, renderFileTree, selectFile, showFileText } from "./file-browser.js";
import { interpretVerificationFile, renderVerificationDocument } from "./verification-formats.js";
import { createJsonView } from "./json-view.js";
import {
  createExpandButton,
  createImagePreview,
  createWebPreview,
  encodePathSegments,
  filePreviewKind,
  openExpandedMediaModal,
  previewKindLabel,
} from "./media-preview.js";

function createVerificationBrowser({ request = serveApi, canReveal = localFileRevealEnabled, canRunJudge = adminMode } = {}) {
  const judge = createJudgeWorkbench({ request, canRunJudge });
  const element = document.createElement("div"); element.className = "verification-browser";
  element.innerHTML = `<section class="verification-files"><input type="search" data-verification-search><div class="harbor-file-tree" data-verification-tree></div></section>
    <section class="verification-preview"><header class="verification-file-head"><strong data-verification-path></strong><span data-verification-size></span><div data-verification-actions></div></header><p class="verification-notice" data-verification-notice hidden></p><div class="verification-content" data-verification-content></div></section>`;
  const node = selector => element.querySelector(selector);
  const toolbar = node("[data-verification-actions]");
  const viewMenu = createToolbarMenu(t("view_options", "View"));
  const actionMenu = createToolbarMenu(t("actions", "Actions"));
  toolbar.append(viewMenu.menu, actionMenu.menu);
  bindToolbarMenus(toolbar);
  const search = node("[data-verification-search]");
  search.placeholder = t("verification_search_files", "Search files"); search.setAttribute("aria-label", search.placeholder);
  const fileRead = createFileRead(); const treeRead = createFileRead();
  const evidenceRead = createFileRead();
  let navigation = {};
  const collapsed = new Set();
  let sourceKey = null, contextKey = null, tree = [], selected = null, payload = null, loaded = false, loading = null;
  let activeMedia = null;
  let trialMeta = null, scoringItems = null;
  let reviews = null, reviewView = null, pendingResult = null;
  let canDownload = false;
  element.dataset.downloadPolicyBrowser = "";
  element.addEventListener("peval:download-policy", syncDownloads);
  const archive = createFileDownloadButton(t("download_verification_zip", "Download verification ZIP"),
    () => downloadAllowed(canDownload) && sourceKey ? `/api/verification-files/${encodeURIComponent(sourceKey)}/archive.zip` : null,
    downloadError, { archive: true });
  archive.hidden = true;
  search.before(archive);
  function downloadError(error) {
    if (error.status === 403) {
      canDownload = false;
      setDownloadAllowed(false);
      syncDownloads();
    }
    notice(error.message);
  }
  function cleanupMedia() {
    if (activeMedia) { activeMedia.dispose?.(); activeMedia = null; }
  }
  function mountMedia(body, key, createMedia) {
    if (activeMedia && activeMedia.key === key) {
      if (body.childNodes.length !== 1 || body.firstChild !== activeMedia.element) {
        body.replaceChildren(activeMedia.element);
      }
      return;
    }
    cleanupMedia();
    const media = createMedia();
    activeMedia = { key, element: media.element, dispose: media.dispose };
    body.replaceChildren(media.element);
  }
  function annotationError() {
    return t("result_annotation_error", "Review data could not be read. Check the Trial annotation file before editing.");
  }
  function notice(text) { const target = node("[data-verification-notice]"); target.textContent = text; target.hidden = !text; }
  const contentNode = () => node("[data-verification-content]");
  const url = item => `/api/verification-files/${encodeURIComponent(sourceKey)}/${encodeURIComponent(item.id)}`;
  const rawUrl = path => `/api/verification-files/${encodeURIComponent(sourceKey)}/raw/${encodePathSegments(path)}`;
  function syncDownloads() {
    archive.hidden = !downloadAllowed(canDownload) || !tree.some(item => item.kind === "file");
    actionMenu.panel.querySelector("[data-file-download]")?.remove();
    if (downloadAllowed(canDownload) && selected?.id) {
      const button = createFileDownloadButton(t("download_file", "Download file"),
        () => downloadAllowed(canDownload) && selected?.id ? `${url(selected)}?download=true` : null, downloadError);
      button.disabled = selected.downloadable === false;
      if (button.disabled) button.title = t("download_size_limit", "File exceeds the 32 MiB download limit");
      button.dataset.fileDownload = "";
      actionMenu.panel.prepend(button);
    }
    if (!actionMenu.panel.childElementCount) actionMenu.menu.open = false;
  }
  function renderTree() {
    archive.hidden = !downloadAllowed(canDownload) || !tree.some(item => item.kind === "file");
    renderFileTree(node("[data-verification-tree]"), tree, { selectedPath: selected?.path, onOpen: open,
      collapsed, search: search.value, emptyMessage: t("verification_no_files", "No retained verification files") });
  }
  search.addEventListener("input", renderTree);
  async function evidence(id, opener) {
    const isCurrent = evidenceRead.begin();
    const manifest = tree.find(item => item.path === "verifier/artifact_manifest.json");
    try {
      const score = selected?.path === "verifier/score.json" && !payload?.truncated ? JSON.parse(payload.content) : null;
      let artifact, manifestError;
      if (manifest) {
        try {
          const raw = await request(url(manifest));
          const data = raw.truncated ? null : JSON.parse(raw.content);
          artifact = Array.isArray(data?.artifacts) ? data.artifacts.find(item => item?.id === id) : null;
        } catch (error) { manifestError = error; }
        if (!isCurrent() || !element.contains(opener) || opener.closest("[hidden]")) return;
      }
      const safe = path => typeof path === "string" && !/[\\:]/.test(path) && path.split("/").every(part => part && part !== "." && part !== "..");
      const linked = path => safe(path) ? tree.find(item => item.kind === "file" && item.path === `verifier/${path}`) : null;
      const retainedOriginal = linked(artifact?.verifier_raw_path);
      const declared = score?.diagnostics?.evidence?.records?.find(item => item?.id === id);
      const item = linked(artifact?.text_path) || linked(artifact?.image_path) || retainedOriginal || linked(declared?.uri);
      if (!item) notice(manifestError?.message || t("verification_evidence_missing", "Linked evidence is unavailable"));
      else if (navigation.onOpenEvidence) {
        notice("");
        navigation.onOpenEvidence(item.path, opener);
      }
      else await open(item);
    } catch (error) { if (isCurrent()) notice(error.message); }
  }
  function renderImportedResults(body, evaluation) {
    if (reviews.failed) notice(annotationError());
    const rows = evaluation.results.map(item => ({
      ...item, itemType: "imported",
      name: [item.name, item.id !== item.name && item.id].filter(Boolean).join(" · ") || "—",
    }));
    const metrics = [];
    if (evaluation.reason) metrics.push(["reason", evaluation.reason]);
    const review = reviews.bind(rows);
    const view = renderVerificationDocument({ rows, metrics }, { review });
    reviewView = review ? view : null;
    body.replaceChildren(view);
    focusPendingResult();
  }
  function renderPreview({ fileChanged = false } = {}) {
    const body = contentNode();
    for (const { menu, trigger, panel } of [viewMenu, actionMenu]) {
      if (fileChanged) menu.open = false;
      else if (panel.contains(document.activeElement)) trigger.focus({ preventScroll: true });
      panel.replaceChildren();
    }
    node("[data-verification-path]").textContent = selected?.path || "";
    node("[data-verification-size]").textContent = selected ? formatBytes(selected.size) : "";
    if (trialMeta?.imported_evaluation && reviews) {
      renderImportedResults(body, trialMeta.imported_evaluation);
      return;
    }
    if (!selected) { cleanupMedia(); body.replaceChildren(); return; }
    let reveal = null;
    if (canReveal?.() && sourceKey && selected.id) {
      reveal = document.createElement("button");
      reveal.type = "button";
      reveal.className = "action-button compact";
      reveal.dataset.fileReveal = "";
      reveal.textContent = t("reveal_in_file_manager", "Reveal in file manager");
      reveal.onclick = async () => {
        if (reveal.disabled) return;
        const currentSource = sourceKey;
        const currentSelected = selected;
        reveal.disabled = true;
        try {
          await request(`${url(currentSelected)}/reveal`, { method: "POST", body: {} });
        } catch (error) {
          if (currentSource === sourceKey && currentSelected === selected) {
            notice(error?.message || String(error));
          }
        } finally {
          if (reveal.isConnected) reveal.disabled = false;
        }
      };
      actionMenu.panel.append(reveal);
    }
    syncDownloads();
    const kind = filePreviewKind(selected);
    if (kind === "image") {
      const src = url(selected);
      const subtitle = `${previewKindLabel("image")} · ${formatBytes(selected.size)}`;
      const openModal = opener => openExpandedMediaModal({
        kind: "image", src, title: selected.path, subtitle, opener,
      });
      viewMenu.panel.append(createExpandButton(() => openModal(viewMenu.trigger)));
      mountMedia(body, `${sourceKey || ""}\0${selected.path}\0image\0${src}`, () => createImagePreview({
        src,
        alt: selected.path,
        title: selected.path,
        onError: () => notice(t("verification_preview_failed", "File preview unavailable")),
        onExpand: openModal,
      }));
      return;
    }
    if (kind === "svg" || kind === "html") {
      const src = kind === "html" ? (selected.preview_url || rawUrl(selected.path)) : rawUrl(selected.path);
      const subtitle = `${previewKindLabel(kind)} · ${formatBytes(selected.size)}`;
      const openModal = opener => openExpandedMediaModal({
        kind, src, title: selected.path, subtitle, opener,
      });
      const mediaKey = `${sourceKey || ""}\0${selected.path}\0${kind}\0${src}`;
      const createMedia = () => kind === "html"
        ? createWebPreview({ src, title: selected.path })
        : createImagePreview({
          src,
          alt: selected.path,
          title: selected.path,
          onError: () => notice(t("verification_preview_failed", "File preview unavailable")),
          onExpand: openModal,
        });
      viewMenu.panel.append(createExpandButton(() => openModal(viewMenu.trigger)));
      if (!payload) {
        mountMedia(body, mediaKey, createMedia);
        return;
      }
      const raw = document.createElement("pre"); raw.className = "verification-raw"; showFileText(raw, payload.content);
      const copy = document.createElement("button"); copy.type = "button"; copy.className = "action-button compact"; copy.textContent = t("copy", "Copy");
      bindCopyButton(copy, () => payload?.content || "", selected.path);
      actionMenu.panel.insertBefore(copy, reveal);
      if (payload.truncated) notice(t("verification_truncated", "Preview truncated at 2 MiB."));
      const toggle = document.createElement("button"); toggle.type = "button"; toggle.className = "action-button compact";
      toggle.dataset.verificationRaw = "";
      const changeMode = showRaw => {
        if (showRaw) {
          cleanupMedia();
          body.replaceChildren(raw);
        } else {
          mountMedia(body, mediaKey, createMedia);
        }
        bindFilePreviewToggle(toggle, showRaw, changeMode, t("preview", "Preview"));
      };
      changeMode(false);
      viewMenu.panel.prepend(toggle);
      return;
    }
    cleanupMedia();
    body.replaceChildren();
    if (!payload) return;
    const raw = document.createElement("pre"); raw.className = "verification-raw"; showFileText(raw, payload.content);
    const copy = document.createElement("button"); copy.className = "action-button compact"; copy.textContent = t("copy", "Copy");
    bindCopyButton(copy, () => payload?.content || "", selected.path);
    actionMenu.panel.insertBefore(copy, reveal);
    const model = payload.scorePreview || interpretVerificationFile(selected.path, payload.content, payload.truncated);
    const markdown = createFileMarkdown(selected.path, payload.content, payload.truncated);
    if (reviews?.failed) notice(annotationError());
    const review = model && reviews?.bind(model.rows, payload.result_keys);
    const documentView = markdown || (model ? renderVerificationDocument(model, {
      onEvidence: evidence,
      onOpenScoringItem: navigation.onOpenScoringItem && ((item, opener) => {
        evidenceRead.invalidate();
        navigation.onOpenScoringItem(item, opener);
      }),
      judge: { onPrompt: judge.prompt, onTry: canRunJudge() ? judge.draft : null, onResume: canRunJudge() ? judge.draft : null },
      review,
    }) : null);
    reviewView = review ? documentView : null;
    const hasJson = !payload.truncated && /\.json$/i.test(selected.path);
    let json = null;
    if (payload.truncated) notice(t("verification_truncated", "Preview truncated at 2 MiB."));
    else if (hasJson && !documentView) {
      try { json = createJsonView(payload.content); }
      catch { notice(t("verification_malformed_preview", "Invalid structured data; showing raw text.")); }
    }
    let formatted = documentView || json;
    if (!formatted) { body.append(raw); return; }
    const toggle = document.createElement("button"); toggle.className = "action-button compact";
    toggle.dataset.verificationRaw = "";
    const changeMode = showRaw => {
      body.replaceChildren(showRaw ? raw : formatted);
      bindFilePreviewToggle(toggle, showRaw, changeMode, markdown ? t("preview", "Preview") : formatted === json ? "JSON" : t("verification_details", "Details"));
    };
    if (hasJson && documentView) {
      const jsonToggle = document.createElement("button"); jsonToggle.className = "action-button compact"; jsonToggle.textContent = "JSON";
      jsonToggle.onclick = () => {
        if (!json) {
          try { json = createJsonView(payload.content); }
          catch { notice(t("verification_malformed_preview", "Invalid structured data; showing raw text.")); changeMode(true); return; }
        }
        formatted = formatted === json ? documentView : json;
        jsonToggle.textContent = formatted === json ? t("verification_details", "Details") : "JSON";
        changeMode(false);
      };
      viewMenu.panel.prepend(jsonToggle);
    }
    changeMode(false);
    viewMenu.panel.prepend(toggle);
    focusPendingResult();
  }
  function focusPendingResult() {
    if (!pendingResult || !reviewView || !reviews) return;
    reviewView.dispatchEvent(new CustomEvent("focus-verdict", { detail: pendingResult }));
    pendingResult = null;
  }
  async function focusResult(key) {
    pendingResult = key;
    const file = tree.find(item => item.path === "verifier/score.json");
    if (file && (selected !== file || !reviewView?.isConnected)) await open(file);
    else focusPendingResult();
  }
  function loadReviews() {
    reviews = observeResults(sourceKey, request, {
      reset() { notice(""); renderPreview(); },
      sync(target, fields) {
        reviewView?.dispatchEvent(new CustomEvent("sync-verdict", { detail: { target, fields } }));
      },
      error: notice,
    });
    return reviews.ready;
  }
  async function open(item) {
    evidenceRead.invalidate();
    const isCurrent = fileRead.begin();
    reviews?.destroy(); reviews = null;
    reviewView = null; selected = item; payload = null; notice(""); renderTree(); renderPreview({ fileChanged: true });
    if (!item.previewable) { notice(t("harbor_metadata_only", "metadata only")); return; }
    const kind = filePreviewKind(item);
    if (kind === "image") return;
    if (kind !== "svg" && kind !== "html") notice(t("loading", "Loading…"));
    try {
      const result = await request(url(item));
      if (!isCurrent()) return;
      const ref = trialMeta?.task_metadata?.task_ref;
      if (item.path === "verifier/score.json" && ref?.dataset_id && ref.task) {
        const model = interpretVerificationFile(item.path, result.content, result.truncated);
        if (model?.rows.some(row => !row.description)) {
          scoringItems ||= request(`/api/harbor/datasets/${encodeURIComponent(ref.dataset_id)}/tasks/${encodeURIComponent(ref.task)}`)
            .then(detail => detail.task?.scoring_items || []).catch(() => []);
          const items = await scoringItems;
          if (!isCurrent()) return;
          const definitions = new Map(items.filter(def => def.step === (trialMeta.harbor_step?.name || ""))
            .map(def => [JSON.stringify([def.type, def.id]), def.question]));
          for (const row of model.rows) {
            const text = definitions.get(JSON.stringify([row.itemType, row.itemId]));
            if (!row.description && typeof text === "string" && text.trim()) {
              row.description = text;
              row.currentTaskText = true;
            }
          }
        }
        result.scorePreview = model;
      }
      if (result.result_keys && Object.keys(result.result_keys).length) {
        await loadReviews();
        if (!isCurrent()) return;
      }
      payload = result; notice(""); renderPreview();
    } catch (error) {
      if (isCurrent() && kind !== "svg" && kind !== "html") notice(error.message);
    }
  }
  function setSource(key, revision = "") {
    const nextContext = `${key || ""}\0${revision || ""}`;
    if (nextContext === contextKey) return;
    cleanupMedia();
    reviews?.destroy();
    reviews = reviewView = pendingResult = null;
    contextKey = nextContext; sourceKey = key; loaded = false; loading = null;
    trialMeta = null; scoringItems = null;
    canDownload = false;
    judge.setSource(key);
    evidenceRead.invalidate();
    treeRead.invalidate(); fileRead.invalidate(); tree = []; selected = null; payload = null;
    collapsed.clear(); search.value = ""; notice(""); renderTree(); renderPreview({ fileChanged: true });
  }
  async function load(meta, { preferredPath, strictPreferred = false } = {}) {
    trialMeta = meta;
    element.classList.toggle("imported-results", Boolean(meta?.imported_evaluation));
    if (!sourceKey) { notice(t("verification_no_files", "No retained verification files")); return; }
    if (loaded) { syncDownloads(); return; }
    if (loading) return loading;
    const isCurrent = treeRead.begin();
    notice(t("loading", "Loading…"));
    const operation = (async () => {
      try {
        if (meta?.imported_evaluation) {
          await loadReviews();
          if (!isCurrent()) return;
          notice("");
          renderPreview();
          loaded = true;
          return;
        }
        const result = await request(`/api/verification-files/${encodeURIComponent(sourceKey)}`);
        if (!isCurrent()) return;
        tree = Array.isArray(result.tree) ? result.tree : [];
        canDownload = result.can_download_files === true;
        // Retry empty manifests on activation so newly generated evidence can appear.
        loaded = tree.some(item => item.kind === "file"); notice(""); renderTree();
        const preferred = ["verifier/score.json", "verifier/reward.json", "verifier/reward.txt", "result.json"];
        const path = preferred.find(path => tree.some(item => item.path === path && item.previewable))
          || tree.find(item => item.kind === "file" && item.previewable)?.path
          || tree.find(item => item.kind === "file")?.path;
        const selectedFile = selectFile(tree, { preferredPath, strictPreferred, defaultPath: path });
        if (selectedFile) await open(selectedFile);
        else if (strictPreferred) notice(t("verification_evidence_missing", "Linked evidence is unavailable"));
        else notice(meta?.adapter === "harbor" && meta.status === "running" ? t("verification_not_generated", "Not generated yet") : t("verification_no_files", "No retained verification files"));
      } catch (error) { if (isCurrent()) notice(error.message); }
    })();
    loading = operation;
    try { return await operation; }
    finally { if (loading === operation) loading = null; }
  }
  return { attach(root, handlers = {}) { navigation = handlers; root?.replaceChildren(element); }, setSource, load,
    clear() { setSource(null); }, focusResult, position: () => selected?.path, open, element };
}

export { createVerificationBrowser };
