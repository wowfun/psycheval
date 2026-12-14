import { canAnnotate, esc, listValue, localFileRevealEnabled, t } from "./shared.js";
import { bindFilePreviewToggle, createFileMarkdown, createFileRead, formatBytes, renderFileTree, selectFile, showFileText } from "./file-browser.js";
import { applyScoringCommentsToTask, createScoringCommentActions } from "./comments-ui.js";
import { createScoringPreview } from "./task-file-preview.js";
import { downloadAllowed, setDownloadAllowed, createFileDownloadButton } from "./download.js";
import { beginFeedback } from "./action-feedback.js";
import { serveApi } from "./http.js";
import {
  createExpandButton,
  createImagePreview,
  createWebPreview,
  encodePathSegments,
  filePreviewKind,
  openExpandedMediaModal,
  previewKindLabel,
} from "./media-preview.js";

function defaultRawFileUrl(taskRef, path) {
  if (!taskRef?.dataset_id || !taskRef?.task || !path) return "";
  return `/api/harbor/datasets/${encodeURIComponent(taskRef.dataset_id)}/tasks/${encodeURIComponent(taskRef.task)}/raw/${encodePathSegments(path)}`;
}

function createTaskBrowser(options = {}) {
  const fileRead = createFileRead();
  const collapsed = new Set();
  let activeMedia = null;
  function cleanupMedia() {
    if (activeMedia) { activeMedia.dispose?.(); activeMedia = null; }
  }
  const browser = {
    root: options.root || null,
    editable: Boolean(options.editable),
    canReveal: typeof options.canReveal === "function" ? options.canReveal : localFileRevealEnabled,
    revealFile: options.revealFile || null,
    readFile: options.readFile,
    loadTask: options.loadTask,
    onContextMenu: options.onContextMenu || null,
    onDirtyChange: options.onDirtyChange || null,
    onError: options.onError || null,
    onScoringCommentsChange: options.onScoringCommentsChange || null,
    detail: null,
    taskRef: null,
    contextKey: null,
    filePath: null,
    fileRevision: null,
    savedText: "",
    draftText: "",
    raw: false,
    dirty: false,
    busy: false,
    revealing: false,
    revealError: "",
    mediaReadError: "",
    taskRequestId: 0,
    taskRequestPromise: null,
    previewStatus: "empty",
    previewMessage: "",
    structured: null,
    structuredText: null,
    structuredError: "",
    structuredRequest: 0,
    structuredBusy: false,
    preferredStep: null,
    selectedCommentStep: null,
    focusItemKey: null,
  };

  function attach(root) {
    browser.root = root || null;
    bindEditor();
    render();
    return api;
  }

  function bindEditor() {
    const editor = node("[data-harbor-editor]");
    if (!editor || editor.dataset.taskBrowserBound === "true") return;
    editor.dataset.taskBrowserBound = "true";
    editor.dataset.downloadPolicyBrowser = "";
    editor.addEventListener("peval:download-policy", syncControls);
    editor.addEventListener("input", () => {
      if (!canEditFile()) return;
      browser.draftText = editor.value;
      setDirty(editor.value !== browser.savedText);
      syncControls();
    });
    const head = node(".harbor-editor-head");
    let actions = node(".harbor-editor-actions");
    if (!actions && head) {
      actions = document.createElement("div");
      actions.className = "harbor-editor-actions";
      head.append(actions);
    }
    const actionHost = actions || head || editor.parentElement;
    const downloadButton = (label, archive) => createFileDownloadButton(label, () => {
      if (!downloadAllowed(browser.detail?.can_download_files) || !browser.taskRef) return null;
      const { dataset_id, task } = browser.taskRef;
      const base = `/api/harbor/datasets/${encodeURIComponent(dataset_id)}/tasks/${encodeURIComponent(task)}`;
      if (archive) return `${base}/archive.zip`;
      return browser.filePath ? `${base}/files/${encodePathSegments(browser.filePath)}?download=true` : null;
    }, error => {
      if (error.status === 403 && browser.detail) {
        setDownloadAllowed(false);
        browser.detail.can_download_files = false;
        syncControls();
      }
      beginFeedback(actionHost.parentElement || actionHost, { key: "task-download" }).error(error);
    }, { archive });
    const fileDownload = downloadButton(t("download_file", "Download file"), false);
    fileDownload.dataset.fileDownload = "";
    fileDownload.hidden = true;
    actionHost.append(fileDownload);
    const zipDownload = downloadButton(t("download_task_zip", "Download Task ZIP"), true);
    zipDownload.dataset.taskZip = "";
    zipDownload.hidden = true;
    node("[data-harbor-file-tree]")?.before(zipDownload);
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "action-button compact";
    toggle.dataset.filePreviewToggle = "";
    toggle.hidden = true;
    actionHost.append(toggle);
    const expand = createExpandButton(() => {
      openCurrentMediaExpanded(expand);
    });
    expand.hidden = true;
    actionHost.append(expand);
    if (browser.canReveal?.()) {
      const reveal = document.createElement("button");
      reveal.type = "button";
      reveal.className = "action-button compact";
      reveal.dataset.fileReveal = "";
      reveal.textContent = t("reveal_in_file_manager", "Reveal in file manager");
      reveal.hidden = true;
      reveal.addEventListener("click", () => { void revealCurrentFile(); });
      actionHost.append(reveal);
    }
    const preview = document.createElement("div");
    preview.className = "harbor-markdown";
    preview.dataset.harborMarkdown = "";
    preview.hidden = true;
    editor.before(preview);
  }

  async function loadTask(taskRef, selection = {}) {
    const normalizedRef = normalizeTaskRef(taskRef);
    const contextKey = selection.contextKey || taskContextKey(normalizedRef, selection);
    if (browser.contextKey === contextKey && browser.detail) {
      render();
      return browser.detail;
    }
    if (browser.contextKey === contextKey && browser.taskRequestPromise) {
      render();
      return browser.taskRequestPromise;
    }
    resetState({ keepRoot: true });
    browser.taskRef = normalizedRef;
    browser.contextKey = contextKey;
    if (!normalizedRef || typeof browser.loadTask !== "function") {
      showUnavailable(selection.preferredPath, t("task_files_unavailable", "Task files unavailable"));
      return null;
    }
    const requestId = browser.taskRequestId + 1;
    browser.taskRequestId = requestId;
    browser.previewStatus = "loading";
    browser.previewMessage = t("loading", "Loading…");
    render();
    const operation = (async () => {
      try {
        const detail = await browser.loadTask(normalizedRef);
        if (requestId !== browser.taskRequestId || contextKey !== browser.contextKey) return null;
        await setTaskDetail(detail, { ...selection, taskRef: normalizedRef, contextKey });
        return detail;
      } catch (error) {
        if (requestId !== browser.taskRequestId || contextKey !== browser.contextKey) return null;
        showUnavailable(selection.preferredPath, error?.message || String(error));
        browser.onError?.(error);
        return null;
      }
    })();
    browser.taskRequestPromise = operation;
    try {
      return await operation;
    } finally {
      if (browser.taskRequestPromise === operation) {
        browser.taskRequestPromise = null;
      }
    }
  }

  async function setTaskDetail(detail, selection = {}) {
    const previousPath = browser.filePath;
    fileRead.invalidate();
    browser.detail = detail && typeof detail === "object" ? detail : null;
    browser.taskRef = normalizeTaskRef(selection.taskRef) || detailTaskRef(browser.detail);
    browser.contextKey = selection.contextKey || taskContextKey(browser.taskRef, selection);
    browser.preferredStep = selection.preferredStep ?? null;
    browser.selectedCommentStep = selection.preferredStep ?? null;
    browser.focusItemKey = selection.focusItemKey ?? null;
    browser.filePath = null;
    browser.fileRevision = null;
    browser.savedText = "";
    browser.draftText = "";
    browser.raw = false;
    browser.revealError = "";
    setDirty(false);
    browser.previewStatus = "empty";
    browser.previewMessage = "";
    render();

    if (selection.resource) {
      api.showResources(selection.resource, { notify: false });
      return browser.detail;
    }
    if (selection.scoringItem) {
      const { type, id } = selection.scoringItem;
      const unavailableMessage = `${t("task_scoring_item_unavailable", "Scoring item definition unavailable")} · ${id}`;
      const definition = listValue(browser.detail?.task?.scoring_items).find(entry =>
        entry.step === selection.preferredStep && entry.type === type && entry.id === id);
      if (!definition) {
        showUnavailable(null, unavailableMessage);
        return browser.detail;
      }
      selection = { ...selection, preferredPath: definition.path, focusItemKey: definition.key, strictPreferred: true, unavailableMessage };
    }
    const tree = listValue(browser.detail?.tree);
    const item = selectFile(tree, {
      preferredPath: selection.preferredPath,
      preservedPath: selection.preserveCurrent ? previousPath : null,
      defaultPath: browser.detail?.default_file_path,
      strictPreferred: selection.strictPreferred,
    });
    if (!item) {
      const unavailablePath = selection.preferredPath || browser.detail?.default_file_path || null;
      const message = selection.unavailableMessage || (selection.strictPreferred
        ? t("task_step_instruction_unavailable", "Current step instruction unavailable")
        : t("task_default_file_unavailable", "Default Task instruction unavailable"));
      showUnavailable(unavailablePath, message);
      return browser.detail;
    }
    if (selection.strictPosition && (selection.focusItemKey || selection.preferredStep)) {
      const entries = listValue(browser.detail?.task?.scoring_items).filter(entry => entry.path === item.path);
      const focused = entries.find(entry => entry.key === selection.focusItemKey);
      if (selection.focusItemKey && (!focused || selection.preferredStep && focused.step !== selection.preferredStep)
          || selection.preferredStep && !scoringStepsForPath(item.path).includes(selection.preferredStep)) {
        const missing = selection.focusItemKey || selection.preferredStep;
        showUnavailable(item.path, `${t("harbor_status_unavailable", "Unavailable")} · ${missing}`, item);
        return browser.detail;
      }
      if (focused) selection = { ...selection, preferredStep: focused.step };
    }
    await openItem(item, { ...selection, skipDiscard: true, notify: false, focus: Boolean(selection.focus) });
    return browser.detail;
  }

  async function openPath(path, options = {}) {
    const item = listValue(browser.detail?.tree).find(value => value?.path === path) || null;
    if (!item) {
      if (browser.dirty && !window.confirm(t("harbor_discard_changes", "Discard unsaved file changes?"))) return null;
      if (!setFilePosition(path, options.preferredStep ?? null, options.focusItemKey ?? null, true)) return null;
      showUnavailable(path, t("task_file_unavailable", "Task file unavailable"));
      return null;
    }
    return openItem(item, options);
  }

  async function openItem(item, options = {}) {
    if (!item || item.kind !== "file") return null;
    if (browser.dirty && browser.filePath === item.path && (options.preferredStep !== undefined || options.focusItemKey !== undefined)) {
      if (setFilePosition(item.path, options.preferredStep ?? browser.selectedCommentStep, options.focusItemKey ?? null, options.notify !== false)) renderPreview();
      return null;
    }
    if (!options.skipDiscard && browser.dirty && !window.confirm(t("harbor_discard_changes", "Discard unsaved file changes?"))) return null;
    if (!setFilePosition(item.path, options.preferredStep ?? browser.preferredStep, options.focusItemKey ?? null, options.notify !== false)) return null;
    const isCurrent = fileRead.begin();
    clearStructuredPreview();
    browser.revealError = "";
    browser.mediaReadError = "";
    browser.filePath = item.path;
    browser.fileRevision = null;
    browser.savedText = "";
    browser.draftText = "";
    browser.raw = false;
    setDirty(false);
    if (!item.previewable || !browser.taskRef) {
      showUnavailable(item.path, item.previewable
        ? t("task_file_unavailable", "Task file unavailable")
        : t("harbor_metadata_only", "metadata only"), item);
      return null;
    }
    const kind = filePreviewKind(item);
    if (kind === "image") {
      browser.previewStatus = "ready";
      browser.previewMessage = "";
      render(item);
      return { path: item.path, preview_kind: "image" };
    }
    if (typeof browser.readFile !== "function") {
      if (kind === "svg" || kind === "html") {
        browser.previewStatus = "ready";
        browser.previewMessage = "";
        render(item);
        return { path: item.path, preview_kind: kind };
      }
      showUnavailable(item.path, t("task_file_unavailable", "Task file unavailable"), item);
      return null;
    }
    browser.previewStatus = "loading";
    browser.previewMessage = t("loading", "Loading…");
    render();
    try {
      const payload = await browser.readFile(browser.taskRef, item.path);
      if (!isCurrent() || browser.filePath !== item.path) return null;
      if (options.scoringItem && !payload?.preview?.items?.some(entry => entry.id === options.scoringItem.id)) {
        showUnavailable(item.path, options.unavailableMessage, item);
        return null;
      }
      browser.fileRevision = payload?.revision || null;
      browser.savedText = String(payload?.content ?? "");
      browser.draftText = browser.savedText;
      browser.structured = payload?.preview || null;
      browser.structuredText = browser.savedText;
      browser.structuredError = payload?.preview_error || "";
      setDirty(false);
      browser.previewStatus = "ready";
      browser.previewMessage = "";
      render();
      if (options.scoringItem && !browser.root?.closest("[hidden]")) {
        node(".task-scoring-preview-item.is-focused")?.focus({ preventScroll: true });
      }
      const editor = node("[data-harbor-editor]");
      if (editor) {
        showFileText(editor, browser.savedText);
        if (options.focus && !editor.hidden) editor.focus();
      }
      return payload;
    } catch (error) {
      if (!isCurrent() || browser.filePath !== item.path) return null;
      if (kind === "svg" || kind === "html") {
        browser.previewStatus = "ready";
        browser.previewMessage = "";
        browser.mediaReadError = error?.message || String(error);
        render(item);
        return null;
      }
      showUnavailable(item.path, error?.message || String(error), item);
      browser.onError?.(error);
      return null;
    }
  }

  function showUnavailable(path, message, item = null) {
    fileRead.invalidate();
    browser.filePath = path || null;
    browser.fileRevision = null;
    browser.savedText = "";
    browser.draftText = "";
    setDirty(false);
    browser.previewStatus = "unavailable";
    browser.previewMessage = String(message || t("task_file_unavailable", "Task file unavailable"));
    render(item);
  }

  function replaceDetail(detail, options = {}) {
    return setTaskDetail(detail, {
      taskRef: options.taskRef || browser.taskRef,
      preferredPath: options.preferredPath,
      strictPreferred: options.strictPreferred,
      preserveCurrent: options.preserveCurrent !== false,
      contextKey: options.contextKey || browser.contextKey,
      focus: options.focus,
    });
  }

  function clear(message = null) {
    resetState({ keepRoot: true });
    if (message) {
      browser.previewStatus = "unavailable";
      browser.previewMessage = String(message);
    }
    render();
  }

  function resetState({ keepRoot = false } = {}) {
    cleanupMedia();
    clearStructuredPreview();
    fileRead.invalidate();
    browser.taskRequestId += 1;
    browser.taskRequestPromise = null;
    browser.detail = null;
    collapsed.clear();
    browser.taskRef = null;
    browser.contextKey = null;
    browser.filePath = null;
    browser.fileRevision = null;
    browser.savedText = "";
    browser.draftText = "";
    browser.raw = false;
    browser.dirty = false;
    browser.revealing = false;
    browser.revealError = "";
    browser.mediaReadError = "";
    browser.previewStatus = "empty";
    browser.previewMessage = "";
    browser.preferredStep = null;
    browser.selectedCommentStep = null;
    browser.focusItemKey = null;
    if (!keepRoot) browser.root = null;
  }

  function render(metadataItem = null) {
    renderTree();
    renderPreview(metadataItem);
    syncControls();
  }

  function renderTree() {
    renderFileTree(node("[data-harbor-file-tree]"), listValue(browser.detail?.tree), {
      selectedPath: browser.filePath,
      onOpen: item => openItem(item, { focus: true }),
      onContextMenu: browser.onContextMenu,
      collapsed,
    });
  }

  function scoringStepsForPath(filePath) {
    const pathText = String(filePath || "");
    const stepMatch = pathText.match(/^steps\/([^/]+)\/tests\/(?:grader\.json|judge\.yaml)$/);
    if (stepMatch) return [stepMatch[1]];
    const items = listValue(browser.detail?.task?.scoring_items);
    const matched = [];
    for (const item of items) {
      if (item?.path === pathText) {
        const step = String(item.step || "");
        if (!matched.includes(step)) matched.push(step);
      }
    }
    return matched.length ? matched : [""];
  }

  function setFilePosition(path, step, item, notify) {
    const position = filePosition({ file: path }, step, item);
    if (notify && options.onPositionChange?.(browser.taskRef, position) === false) return false;
    browser.selectedCommentStep = step;
    browser.focusItemKey = item;
    return true;
  }

  function filePosition(position, selected = browser.selectedCommentStep, item = browser.focusItemKey) {
    const scoring = /(?:^|\/)(?:grader\.json|judge\.yaml)$/.test(position.file || "");
    const steps = scoring ? scoringStepsForPath(position.file) : [];
    const step = activeScoringStep(steps, selected);
    return {
      ...position,
      ...(step ? { step } : {}),
      ...(scoring && item ? { item } : {}),
    };
  }

  function activeScoringStep(steps, selected = browser.selectedCommentStep) {
    if (steps.includes(selected)) return selected;
    if (steps.includes(browser.preferredStep)) return browser.preferredStep;
    return steps[0] ?? "";
  }

  function applyLocalScoringComments(ref, itemKey, comments) {
    if (browser.taskRef?.dataset_id === ref.dataset_id && browser.taskRef?.task === ref.task) applyScoringCommentsToTask(browser.detail?.task, itemKey, comments);
    browser.onScoringCommentsChange?.(ref, itemKey, comments);
  }

  function scoringCommentOptions() {
    if (!browser.taskRef || !browser.detail?.task) return null;
    const ref = browser.taskRef;
    const steps = scoringStepsForPath(browser.filePath);
    const actions = createScoringCommentActions(ref, {
      serveApi,
      onUpdated: (itemKey, next) => applyLocalScoringComments(ref, itemKey, next),
    });
    return {
      commentsByKey: browser.detail.task.scoring_comments || {},
      steps,
      activeStep: activeScoringStep(steps),
      focusItemKey: browser.focusItemKey,
      canCreate: canAnnotate(),
      isDraft: browser.dirty,
      onStepChange(step) {
        if (!setFilePosition(browser.filePath, step, null, true)) return;
        renderPreview();
      },
      ...actions,
    };
  }

  function currentMediaContext(metadataItem = null) {
    const item = metadataItem || listValue(browser.detail?.tree).find(value => value?.path === browser.filePath) || null;
    const kind = filePreviewKind(item);
    if (!item || !browser.taskRef || !browser.filePath || !["image", "svg", "html"].includes(kind)) return null;
    const src = kind === "html" && item.preview_url
      ? item.preview_url
      : defaultRawFileUrl(browser.taskRef, browser.filePath);
    const svgText = kind === "svg" && browser.dirty ? browser.draftText : null;
    const dirtyNotice = kind === "html" && browser.dirty
      ? t("media_html_dirty_notice", "Showing last saved version — save to update HTML preview")
      : "";
    return { item, kind, src, svgText, dirtyNotice };
  }

  function openCurrentMediaExpanded(opener = null) {
    const media = currentMediaContext();
    if (!media) return;
    openExpandedMediaModal({
      kind: media.kind,
      src: media.src,
      svgText: media.svgText,
      title: browser.filePath,
      subtitle: `${previewKindLabel(media.kind)} · ${formatBytes(media.item.size)}`,
      dirtyNotice: media.dirtyNotice,
      opener,
    });
  }

  function renderPreview(metadataItem = null) {
    const editor = node("[data-harbor-editor]");
    const path = node("[data-harbor-editor-path]");
    const meta = node("[data-harbor-editor-meta]");
    const item = metadataItem || listValue(browser.detail?.tree).find(value => value?.path === browser.filePath) || null;
    const kind = filePreviewKind(item);
    if (path) path.textContent = browser.filePath
      ? `${browser.filePath}${browser.dirty ? " •" : ""}`
      : t("harbor_editor_empty", "Select a text file");
    if (meta) {
      const kindLabel = !item?.previewable
        ? t("harbor_metadata_only", "metadata only")
        : previewKindLabel(kind);
      meta.textContent = item ? `${formatBytes(item.size)} · ${kindLabel}` : "";
    }
    if (!editor) { cleanupMedia(); return; }
    editor.readOnly = !canEditFile();
    editor.disabled = browser.previewStatus === "empty";
    if (browser.previewStatus === "ready") showFileText(editor, browser.draftText);
    else if (browser.previewStatus === "loading") showFileText(editor, browser.previewMessage);
    else if (browser.previewStatus === "unavailable") showFileText(editor, browser.previewMessage);
    else editor.value = "";
    const preview = node("[data-harbor-markdown]");
    const toggle = node("[data-file-preview-toggle]");
    const expand = node("[data-media-expand]");
    let resources = node("[data-task-resources]");
    if (!resources) { resources = document.createElement("section"); resources.dataset.taskResources = ""; resources.className = "task-resource-list"; editor.before(resources); }
    resources.hidden = browser.previewStatus !== "resources";
    if (!resources.hidden) {
      cleanupMedia();
      editor.hidden = true;
      if (preview) preview.hidden = true;
      if (toggle) toggle.hidden = true;
      if (expand) expand.hidden = true;
      const kind = browser.resourceKind;
      const entries = listValue(browser.detail?.task?.resources?.[kind]);
      if (path) path.textContent = t(`task_${kind}`, kind);
      resources.innerHTML = `<ul>${entries.map((entry, index) => `<li>${entry.path ? `<button type="button" class="action-button compact" data-resource-index="${index}">${esc(entry.name)}</button>` : `<span>${esc(entry.name)}</span>`}${entry.archive ? `<small>${esc(entry.archive)}</small>` : ""}</li>`).join("")}</ul>${!entries.length ? `<p>${esc(t("task_resources_empty", "No statically available resources"))}</p>` : ""}`;
      resources.querySelectorAll("[data-resource-index]").forEach(button => button.addEventListener("click", () => openPath(entries[Number(button.dataset.resourceIndex)].path)));
      const notice = node("[data-task-preview-error]"); if (notice) notice.hidden = true;
      renderRevealError();
      return;
    }
    const mediaContext = browser.previewStatus === "ready" ? currentMediaContext(item) : null;
    if (mediaContext) {
      const canShowRaw = mediaContext.kind !== "image" && Boolean(browser.savedText || browser.draftText || item?.editable) && !browser.mediaReadError;
      const showVisual = !browser.raw || !canShowRaw;
      const mediaKey = showVisual
        ? `${browser.taskRef?.dataset_id || ""}\0${browser.taskRef?.task || ""}\0${browser.filePath}\0${mediaContext.kind}\0${mediaContext.src}\0${mediaContext.svgText ?? ""}\0${mediaContext.dirtyNotice}`
        : null;
      if (showVisual) {
        if (!activeMedia || activeMedia.key !== mediaKey) {
          cleanupMedia();
          const media = mediaContext.kind === "html"
            ? createWebPreview({
              src: mediaContext.src,
              title: browser.filePath,
              dirtyNotice: mediaContext.dirtyNotice,
            })
            : createImagePreview({
              src: mediaContext.src,
              svgText: mediaContext.svgText,
              alt: browser.filePath,
              title: browser.filePath,
              onExpand: opener => openCurrentMediaExpanded(opener),
            });
          activeMedia = { key: mediaKey, element: media.element, dispose: media.dispose };
        }
        if (preview) {
          preview.hidden = false;
          if (preview.childNodes.length !== 1 || preview.firstChild !== activeMedia.element) {
            preview.replaceChildren(activeMedia.element);
          }
        }
      } else {
        cleanupMedia();
        if (preview) {
          preview.hidden = true;
          preview.replaceChildren();
        }
      }
      editor.hidden = showVisual;
      if (expand) expand.hidden = false;
      if (toggle) {
        toggle.hidden = !canShowRaw;
        toggle.disabled = false;
        bindFilePreviewToggle(toggle, !showVisual, raw => {
          browser.raw = raw;
          renderPreview();
        });
      }
      let notice = node("[data-task-preview-error]");
      if (!notice && browser.mediaReadError) {
        notice = document.createElement("p");
        notice.dataset.taskPreviewError = "";
        notice.className = "copy task-preview-error";
        notice.setAttribute("role", "status");
        editor.before(notice);
      }
      if (notice) {
        notice.hidden = !browser.mediaReadError;
        notice.textContent = browser.mediaReadError;
      }
      renderRevealError();
      return;
    }
    cleanupMedia();
    if (expand) expand.hidden = true;
    const markdown = browser.previewStatus === "ready" ? createFileMarkdown(browser.filePath, browser.draftText) : null;
    const scoring = browser.previewStatus === "ready" && isScoringFile();
    const structured = scoring && browser.structuredText === browser.draftText
      ? createScoringPreview(browser.structured, scoringCommentOptions())
      : null;
    const rendered = markdown || structured;
    editor.hidden = Boolean(rendered) && !browser.raw;
    if (preview) {
      preview.hidden = !editor.hidden;
      preview.replaceChildren(...(rendered ? [rendered] : []));
    }
    if (toggle) {
      toggle.hidden = !markdown && !scoring;
      toggle.disabled = browser.structuredBusy;
      bindFilePreviewToggle(toggle, !editor.hidden, async raw => {
        if (!raw && scoring && browser.structuredText !== browser.draftText) await previewDraft();
        else { browser.raw = raw; renderPreview(); }
      });
    }
    let notice = node("[data-task-preview-error]");
    if (!notice) { notice = document.createElement("p"); notice.dataset.taskPreviewError = ""; notice.className = "copy task-preview-error"; notice.setAttribute("role", "status"); editor.before(notice); }
    notice.hidden = !scoring || !browser.structuredError;
    notice.textContent = browser.structuredError;
    renderRevealError();
  }

  function renderRevealError() {
    const editor = node("[data-harbor-editor]");
    if (!editor) return;
    let notice = node("[data-task-reveal-error]");
    if (!notice && !browser.revealError) return;
    if (!notice) {
      notice = document.createElement("p");
      notice.dataset.taskRevealError = "";
      notice.className = "copy task-preview-error";
      notice.setAttribute("role", "status");
      editor.before(notice);
    }
    notice.hidden = browser.previewStatus === "resources" || !browser.revealError;
    notice.textContent = browser.revealError;
  }

  function canRevealCurrentFile() {
    return Boolean(
      browser.canReveal?.()
      && browser.taskRef
      && browser.previewStatus !== "resources"
      && browser.filePath
      && listValue(browser.detail?.tree).some(item => item.kind === "file" && item.path === browser.filePath),
    );
  }

  async function revealCurrentFile() {
    if (browser.revealing || !canRevealCurrentFile()) return;
    const ref = browser.taskRef;
    const path = browser.filePath;
    browser.revealing = true;
    browser.revealError = "";
    syncControls();
    renderRevealError();
    try {
      const invoke = browser.revealFile || ((taskRef, filePath) => serveApi(
        `/api/harbor/datasets/${encodeURIComponent(taskRef.dataset_id)}/tasks/${encodeURIComponent(taskRef.task)}/reveal`,
        { method: "POST", body: { path: filePath } },
      ));
      await invoke(ref, path);
    } catch (error) {
      if (browser.taskRef === ref && browser.filePath === path) {
        if (typeof browser.onError === "function") browser.onError(error);
        else {
          browser.revealError = error?.message || String(error);
          renderRevealError();
        }
      }
    } finally {
      browser.revealing = false;
      syncControls();
    }
  }

  function isScoringFile() { return /(?:^|\/)(grader\.json|judge\.yaml)$/.test(browser.filePath || ""); }

  function clearStructuredPreview() {
    browser.structuredRequest += 1;
    browser.structured = null; browser.structuredText = null; browser.structuredError = ""; browser.structuredBusy = false;
  }

  async function previewDraft() {
    const requestId = ++browser.structuredRequest, content = browser.draftText, path = browser.filePath;
    const ref = browser.taskRef;
    if (!ref) return;
    browser.structuredBusy = true;
    renderPreview();
    try {
      const payload = await (options.previewFile || ((ref, path, content) => serveApi(`/api/harbor/datasets/${encodeURIComponent(ref.dataset_id)}/tasks/${encodeURIComponent(ref.task)}/preview`, { method: "POST", body: { path, content } })))(ref, path, content);
      if (requestId !== browser.structuredRequest || content !== browser.draftText || path !== browser.filePath) return;
      browser.structured = payload.preview; browser.structuredText = content;
      browser.structuredError = payload.preview_error || ""; browser.raw = !payload.preview;
    } catch (error) {
      if (requestId === browser.structuredRequest) { browser.structuredError = error?.message || String(error); browser.raw = true; }
    } finally {
      if (requestId === browser.structuredRequest) { browser.structuredBusy = false; renderPreview(); }
    }
  }

  function canEditFile() {
    return browser.editable && browser.previewStatus === "ready"
      && listValue(browser.detail?.tree).some(item => item.path === browser.filePath && item.editable);
  }

  function syncControls() {
    const allowed = browser.detail && downloadAllowed(browser.detail.can_download_files) && browser.taskRef;
    const zip = node("[data-task-zip]");
    const savedTitle = browser.dirty ? t("download_saved_version", "Downloads the saved version") : "";
    if (zip) { zip.hidden = !allowed; zip.title = savedTitle; }
    const download = node("[data-file-download]");
    if (download) {
      const item = listValue(browser.detail?.tree).find(item => item.kind === "file" && item.path === browser.filePath);
      download.hidden = !allowed || browser.previewStatus === "resources" || !item;
      const oversized = item?.downloadable === false;
      download.disabled = oversized || download.hasAttribute("aria-busy");
      download.title = oversized ? t("download_size_limit", "File exceeds the 32 MiB download limit") : savedTitle;
    }
    const save = node("[data-harbor-save]");
    if (save) save.disabled = !canEditFile() || browser.busy || !browser.dirty;
    const reveal = node("[data-file-reveal]");
    if (reveal) {
      const available = canRevealCurrentFile();
      reveal.hidden = !available;
      reveal.disabled = !available || browser.revealing;
    }
    const path = node("[data-harbor-editor-path]");
    if (path && browser.filePath) path.textContent = `${browser.filePath}${browser.dirty ? " •" : ""}`;
  }

  function setBusy(value) {
    browser.busy = Boolean(value);
    syncControls();
  }

  function setEditable(value) {
    const next = Boolean(value);
    if (browser.editable === next) return;
    browser.editable = next;
    render();
  }

  function setContextMenu(handler) {
    const next = typeof handler === "function" ? handler : null;
    if (browser.onContextMenu === next) return;
    browser.onContextMenu = next;
    render();
  }

  function setDirty(value) {
    const next = Boolean(value);
    const changed = browser.dirty !== next;
    browser.dirty = next;
    if (changed) browser.onDirtyChange?.(next);
  }

  function currentFile() {
    const editor = node("[data-harbor-editor]");
    return {
      path: browser.filePath,
      revision: browser.fileRevision,
      content: editor ? editor.value : browser.savedText,
      savedText: browser.savedText,
      dirty: browser.dirty,
      status: browser.previewStatus,
    };
  }

  function node(selector) {
    return browser.root?.querySelector?.(selector) || null;
  }

  const api = {
    restoreFocus({ step, item }) {
      browser.preferredStep = step || null;
      browser.selectedCommentStep = step || null;
      browser.focusItemKey = item || null;
      renderPreview();
    },
    position() {
      if (browser.previewStatus === "resources") return { resource: browser.resourceKind };
      return browser.filePath ? filePosition({ file: browser.filePath }) : {};
    },
    showResources(kind, { notify = true } = {}) {
      if (browser.dirty && !window.confirm(t("harbor_discard_changes", "Discard unsaved file changes?"))) return;
      if (notify && options.onPositionChange?.(browser.taskRef, { resource: kind }) === false) return;
      fileRead.invalidate(); clearStructuredPreview();
      browser.revealError = "";
      browser.filePath = null; browser.fileRevision = null; browser.savedText = ""; browser.draftText = "";
      setDirty(false); browser.previewStatus = "resources"; browser.resourceKind = kind;
      render();
    },
    rebindTask(taskRef) {
      fileRead.invalidate();
      browser.structuredRequest += 1;
      browser.structuredBusy = false;
      browser.taskRef = normalizeTaskRef(taskRef);
      browser.contextKey = taskContextKey(browser.taskRef);
    },
    acceptRevision(path, revision) {
      if (browser.filePath === path) browser.fileRevision = revision;
    },
    acceptSave(path, content) {
      if (browser.filePath !== path) return;
      browser.savedText = content;
      setDirty(node("[data-harbor-editor]")?.value !== content);
    },
    syncScoringComments(taskRef, itemKey, comments) {
      if (!browser.taskRef || !taskRef) return;
      if (browser.taskRef.dataset_id !== taskRef.dataset_id || browser.taskRef.task !== taskRef.task) return;
      if (!browser.detail?.task || typeof browser.detail.task !== "object") return;
      applyScoringCommentsToTask(browser.detail.task, itemKey, comments);
      if (browser.previewStatus === "ready" && isScoringFile()) renderPreview();
    },
    syncTaskOverlay(taskSummary) {
      if (!browser.detail?.task || typeof browser.detail.task !== "object" || !taskSummary) return;
      const prevComments = JSON.stringify(browser.detail.task.scoring_comments || {});
      Object.assign(browser.detail.task, {
        status: taskSummary.status,
        diagnostics: listValue(taskSummary.diagnostics),
        scoring_diagnostics: listValue(taskSummary.scoring_diagnostics),
        metadata_diagnostics: listValue(taskSummary.metadata_diagnostics),
        resource_diagnostics: listValue(taskSummary.resource_diagnostics),
        rule_count: taskSummary.rule_count,
        rule_count_source: taskSummary.rule_count_source,
        rubric_count: taskSummary.rubric_count,
        scoring_item_count: taskSummary.scoring_item_count,
        task_comments: listValue(taskSummary.task_comments),
        scoring_comments: taskSummary.scoring_comments || {},
        scoring_comment_count: taskSummary.scoring_comment_count ?? 0,
      });
      const nextComments = JSON.stringify(browser.detail.task.scoring_comments || {});
      if (prevComments !== nextComments && browser.previewStatus === "ready" && isScoringFile()) {
        renderPreview();
      }
    },
    attach,
    clear,
    currentFile,
    isDirty: () => browser.dirty,
    loadTask,
    openPath,
    replaceDetail,
    setBusy,
    setContextMenu,
    setEditable,
    setTaskDetail,
    state: browser,
  };
  attach(browser.root);
  return api;
}

function normalizeTaskRef(value) {
  if (!value || typeof value !== "object") return null;
  const datasetId = String(value.dataset_id || "").trim();
  const task = String(value.task || "").trim();
  return datasetId && task ? { dataset_id: datasetId, task } : null;
}

function detailTaskRef(detail) {
  const datasetId = String(detail?.dataset_id || "").trim();
  const task = String(detail?.task?.directory || "").trim();
  return datasetId && task ? { dataset_id: datasetId, task } : null;
}

function taskContextKey(taskRef, selection = {}) {
  return [taskRef?.dataset_id || "", taskRef?.task || "", selection.preferredPath || "", selection.strictPreferred ? "strict" : "default"].join("\u0000");
}

export { createTaskBrowser, formatBytes };
