import { t } from "./shared.js";
import { closeModalSurface, openModalSurface } from "./modal-surfaces.js";

let activeModal = null;
let activeModalDispose = null;

function encodePathSegments(path) {
  return String(path || "")
    .split("/")
    .map(segment => encodeURIComponent(segment))
    .join("/");
}

function filePreviewKind(item) {
  if (!item) return null;
  if (item.preview_kind) return item.preview_kind;
  return item.previewable ? "text" : null;
}

function previewKindLabel(kind) {
  if (kind === "image") return t("harbor_image", "image");
  if (kind === "svg") return "SVG";
  if (kind === "html") return "HTML";
  return t("harbor_text", "text");
}

function withCacheBust(url) {
  const separator = String(url).includes("?") ? "&" : "?";
  return `${url}${separator}_r=${Date.now()}`;
}

function createExpandButton(onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "action-button compact";
  button.dataset.mediaExpand = "";
  button.textContent = t("media_expand", "Expand");
  button.addEventListener("click", () => onClick?.(button));
  return button;
}

function createImagePreview({ src = "", svgText = null, alt = "", title = "", onError = null, onExpand = null } = {}) {
  const isSvg = svgText !== null || /\.svg(?:[?#]|$)/i.test(String(src || ""));
  const stage = document.createElement("div");
  stage.className = `media-preview-stage media-preview-image${isSvg ? " media-preview-svg" : ""}`;
  let blobUrl = null;
  const resolvedSrc = svgText !== null
    ? (blobUrl = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" })))
    : src;

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "media-preview-trigger";
  trigger.setAttribute("aria-label", `${t("media_expand", "Expand")}: ${title || alt}`);
  trigger.title = t("media_expand_hint", "Click to expand preview");

  const img = document.createElement("img");
  img.className = "media-preview-img";
  img.alt = alt || title;
  img.src = resolvedSrc;
  img.onerror = () => {
    if (stage.isConnected) onError?.();
  };
  trigger.append(img);
  trigger.addEventListener("click", () => onExpand?.(trigger));
  stage.append(trigger);

  return {
    element: stage,
    dispose() {
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        blobUrl = null;
      }
    },
  };
}

function createWebPreview({ src, title = "", dirtyNotice = "" } = {}) {
  const stage = document.createElement("div");
  stage.className = "media-preview-stage media-preview-web";
  if (dirtyNotice) {
    const banner = document.createElement("p");
    banner.className = "media-dirty-banner";
    banner.dataset.mediaDirtyBanner = "";
    banner.textContent = dirtyNotice;
    stage.append(banner);
  }
  const frame = document.createElement("iframe");
  frame.className = "media-preview-frame";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.title = title || t("media_web_preview", "Web page preview");
  frame.src = src;
  stage.append(frame);
  return {
    element: stage,
    dispose() {
      frame.src = "about:blank";
    },
  };
}

function teardownActiveModal(modal) {
  if (activeModalDispose) {
    activeModalDispose();
    activeModalDispose = null;
  }
  if (activeModal === modal) activeModal = null;
  modal.remove();
}

function closeExpandedMediaModal(options = {}) {
  if (!activeModal) return false;
  const modal = activeModal;
  if (!closeModalSurface(modal, options)) teardownActiveModal(modal);
  return true;
}

function openExpandedMediaModal({
  kind,
  src = "",
  svgText = null,
  title = "",
  subtitle = "",
  dirtyNotice = "",
  opener = null,
} = {}) {
  closeExpandedMediaModal({ restoreFocus: false });

  const overlay = document.createElement("div");
  overlay.className = "media-modal";
  overlay.hidden = true;
  overlay.dataset.mediaModal = "";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", title || t("media_expand", "Expand"));

  const panel = document.createElement("section");
  panel.className = "media-modal-panel";

  const header = document.createElement("header");
  const titleBox = document.createElement("div");
  const heading = document.createElement("h2");
  heading.textContent = title || t("preview", "Preview");
  titleBox.append(heading);
  if (subtitle) {
    const meta = document.createElement("p");
    meta.className = "copy";
    meta.textContent = subtitle;
    titleBox.append(meta);
  }

  const actions = document.createElement("div");
  actions.className = "media-modal-actions";

  const isSvg = kind === "svg" || svgText !== null || /\.svg(?:[?#]|$)/i.test(String(src || ""));
  const stage = document.createElement("div");
  stage.className = `media-modal-stage${kind === "html" ? " is-web" : isSvg ? " is-svg" : ""}`;

  let blobUrl = null;
  const revokeBlob = () => {
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
      blobUrl = null;
    }
  };
  const nextImageSrc = (fresh = false) => {
    if (svgText !== null) {
      revokeBlob();
      blobUrl = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" }));
      return blobUrl;
    }
    return fresh ? withCacheBust(src) : src;
  };

  if (kind === "html") {
    if (dirtyNotice) {
      const banner = document.createElement("p");
      banner.className = "media-dirty-banner";
      banner.dataset.mediaDirtyBanner = "";
      banner.textContent = dirtyNotice;
      stage.append(banner);
    }
    const frame = document.createElement("iframe");
    frame.className = "media-modal-frame";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.title = title || t("media_web_preview", "Web page preview");
    frame.src = src;
    stage.append(frame);

    const reload = document.createElement("button");
    reload.type = "button";
    reload.className = "action-button";
    reload.dataset.mediaReplay = "";
    reload.textContent = t("media_reload", "Reload");
    reload.addEventListener("click", () => {
      frame.src = withCacheBust(src);
    });
    actions.append(reload);

    activeModalDispose = () => {
      frame.src = "about:blank";
    };
  } else {
    const img = document.createElement("img");
    img.className = "media-modal-img";
    img.alt = title;
    img.src = nextImageSrc(false);
    stage.append(img);

    let actualSize = false;
    const zoom = document.createElement("button");
    zoom.type = "button";
    zoom.className = "action-button";
    zoom.dataset.mediaZoom = "";
    const syncZoom = () => {
      zoom.textContent = actualSize ? t("media_zoom_fit", "Fit") : t("media_zoom_actual", "100%");
      zoom.setAttribute("aria-pressed", String(actualSize));
      stage.classList.toggle("is-actual-size", actualSize);
    };
    syncZoom();
    zoom.addEventListener("click", () => {
      actualSize = !actualSize;
      syncZoom();
    });

    const replay = document.createElement("button");
    replay.type = "button";
    replay.className = "action-button";
    replay.dataset.mediaReplay = "";
    replay.textContent = t("media_replay", "Replay");
    replay.addEventListener("click", () => {
      img.src = nextImageSrc(true);
    });
    actions.append(zoom, replay);

    activeModalDispose = revokeBlob;
  }

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "action-button";
  closeBtn.dataset.mediaClose = "";
  closeBtn.textContent = t("close", "Close");
  closeBtn.addEventListener("click", () => closeExpandedMediaModal());
  actions.append(closeBtn);

  header.append(titleBox, actions);
  panel.append(header, stage);
  overlay.append(panel);
  document.body.append(overlay);
  activeModal = overlay;

  overlay.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.stopPropagation();
      closeExpandedMediaModal();
    }
  });

  openModalSurface(overlay, {
    opener,
    focusTarget: closeBtn,
    bodyClass: "media-modal-open",
    onRequestClose: () => closeExpandedMediaModal(),
    onClose: () => teardownActiveModal(overlay),
  });

  return overlay;
}

export {
  closeExpandedMediaModal,
  createExpandButton,
  createImagePreview,
  createWebPreview,
  encodePathSegments,
  filePreviewKind,
  openExpandedMediaModal,
  previewKindLabel,
};
