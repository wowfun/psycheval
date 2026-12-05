import { adminMode, localFileRevealEnabled, t } from "./shared.js";
import { createJudgeWorkbench } from "./judge-workbench.js";
import { downloadAllowed, setDownloadAllowed, createFileDownloadButton } from "./download.js";
import { serveApi } from "./serve-effects.js";
import { bindCopyButton } from "./clipboard.js";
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
  const search = node("[data-verification-search]");
  search.placeholder = t("verification_search_files", "Search files"); search.setAttribute("aria-label", search.placeholder);
  const fileRead = createFileRead(); const treeRead = createFileRead();
  const collapsed = new Set();
  let sourceKey = null, contextKey = null, tree = [], selected = null, payload = null, loaded = false, loading = null;
  let activeMedia = null;
  let trialMeta = null, scoringItems = null;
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
  function notice(text) { const target = node("[data-verification-notice]"); target.textContent = text; target.hidden = !text; }
  const contentNode = () => node("[data-verification-content]");
  const url = item => `/api/verification-files/${encodeURIComponent(sourceKey)}/${encodeURIComponent(item.id)}`;
  const rawUrl = path => `/api/verification-files/${encodeURIComponent(sourceKey)}/raw/${encodePathSegments(path)}`;
  function syncDownloads() {
    const actions = node("[data-verification-actions]");
    archive.hidden = !downloadAllowed(canDownload) || !tree.some(item => item.kind === "file");
    actions.querySelector("[data-file-download]")?.remove();
    if (downloadAllowed(canDownload) && selected?.id) {
      const button = createFileDownloadButton(t("download_file", "Download file"),
        () => downloadAllowed(canDownload) && selected?.id ? `${url(selected)}?download=true` : null, downloadError);
      button.disabled = selected.downloadable === false;
      if (button.disabled) button.title = t("download_size_limit", "File exceeds the 32 MiB download limit");
      button.dataset.fileDownload = "";
      actions.append(button);
    }
  }
  function renderTree() {
    archive.hidden = !downloadAllowed(canDownload) || !tree.some(item => item.kind === "file");
    renderFileTree(node("[data-verification-tree]"), tree, { selectedPath: selected?.path, onOpen: open,
      collapsed, search: search.value, emptyMessage: t("verification_no_files", "No retained verification files") });
  }
  search.addEventListener("input", renderTree);
  async function evidence(id) {
    const current = sourceKey; const currentSelection = selected;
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
        if (current !== sourceKey || currentSelection !== selected) return;
      }
      const safe = path => typeof path === "string" && !/[\\:]/.test(path) && path.split("/").every(part => part && part !== "." && part !== "..");
      const linked = path => safe(path) ? tree.find(item => item.kind === "file" && item.path === `verifier/${path}`) : null;
      const retainedOriginal = linked(artifact?.verifier_raw_path);
      const declared = score?.diagnostics?.evidence?.records?.find(item => item?.id === id);
      const item = linked(artifact?.text_path) || linked(artifact?.image_path) || retainedOriginal || linked(declared?.uri);
      if (!item) notice(manifestError?.message || t("verification_evidence_missing", "Linked evidence is unavailable"));
      else await open(item);
    } catch (error) { if (current === sourceKey && currentSelection === selected) notice(error.message); }
  }
  function renderPreview() {
    const body = contentNode();
    const actions = node("[data-verification-actions]"); actions.replaceChildren();
    node("[data-verification-path]").textContent = selected?.path || "";
    node("[data-verification-size]").textContent = selected ? formatBytes(selected.size) : "";
    if (!selected) { cleanupMedia(); body.replaceChildren(); return; }
    syncDownloads();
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
      actions.append(reveal);
    }
    const kind = filePreviewKind(selected);
    const insertAction = btn => {
      if (reveal) actions.insertBefore(btn, reveal); else actions.append(btn);
    };
    if (kind === "image") {
      const src = url(selected);
      const subtitle = `${previewKindLabel("image")} · ${formatBytes(selected.size)}`;
      const openModal = opener => openExpandedMediaModal({
        kind: "image", src, title: selected.path, subtitle, opener,
      });
      insertAction(createExpandButton(openModal));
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
      insertAction(createExpandButton(openModal));
      if (!payload) {
        mountMedia(body, mediaKey, createMedia);
        return;
      }
      const raw = document.createElement("pre"); raw.className = "verification-raw"; showFileText(raw, payload.content);
      const copy = document.createElement("button"); copy.type = "button"; copy.className = "action-button compact"; copy.textContent = t("copy", "Copy");
      bindCopyButton(copy, () => payload?.content || "", selected.path);
      insertAction(copy);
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
      actions.prepend(toggle);
      return;
    }
    cleanupMedia();
    body.replaceChildren();
    if (!payload) return;
    const raw = document.createElement("pre"); raw.className = "verification-raw"; showFileText(raw, payload.content);
    const copy = document.createElement("button"); copy.className = "action-button compact"; copy.textContent = t("copy", "Copy");
    bindCopyButton(copy, () => payload?.content || "", selected.path);
    insertAction(copy);
    const model = payload.scorePreview || interpretVerificationFile(selected.path, payload.content, payload.truncated);
    const markdown = createFileMarkdown(selected.path, payload.content, payload.truncated);
    const documentView = markdown || (model ? renderVerificationDocument(model, evidence, {
      onPrompt: judge.prompt, onTry: canRunJudge() ? judge.draft : null, onResume: canRunJudge() ? judge.draft : null,
    }) : null);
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
      actions.prepend(jsonToggle);
    }
    changeMode(false);
    actions.prepend(toggle);
  }
  async function open(item) {
    const isCurrent = fileRead.begin();
    selected = item; payload = null; notice(""); renderTree(); renderPreview();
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
      payload = result; notice(""); renderPreview();
    } catch (error) {
      if (isCurrent() && kind !== "svg" && kind !== "html") notice(error.message);
    }
  }
  function setSource(key, revision = "") {
    const nextContext = `${key || ""}\0${revision || ""}`;
    if (nextContext === contextKey) return;
    cleanupMedia();
    contextKey = nextContext; sourceKey = key; loaded = false; loading = null;
    trialMeta = null; scoringItems = null;
    canDownload = false;
    judge.setSource(key);
    treeRead.invalidate(); fileRead.invalidate(); tree = []; selected = null; payload = null;
    collapsed.clear(); search.value = ""; notice(""); renderTree(); renderPreview();
  }
  async function load(meta, preferredPath = null) {
    trialMeta = meta;
    if (!sourceKey) { notice(t("verification_no_files", "No retained verification files")); return; }
    if (loaded) { syncDownloads(); return; }
    if (loading) return loading;
    const isCurrent = treeRead.begin();
    notice(t("loading", "Loading…"));
    const operation = (async () => {
      try {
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
        const selectedFile = selectFile(tree, { preferredPath, defaultPath: path });
        if (selectedFile) await open(selectedFile);
        else notice(meta?.adapter === "harbor" && meta.status === "running" ? t("verification_not_generated", "Not generated yet") : t("verification_no_files", "No retained verification files"));
      } catch (error) { if (isCurrent()) notice(error.message); }
    })();
    loading = operation;
    try { return await operation; }
    finally { if (loading === operation) loading = null; }
  }
  return { attach(root) { root?.replaceChildren(element); }, setSource, load,
    clear() { setSource(null); }, position: () => selected?.path, open, element };
}

export { createVerificationBrowser };
