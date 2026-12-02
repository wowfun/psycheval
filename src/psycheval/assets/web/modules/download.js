// One permission per signed-in document. Notify mounted browsers without
// replacing their trees, editors or drafts.
const permissions = new WeakMap();

function downloadAllowed(fallback) {
  return permissions.get(document) ?? Boolean(fallback);
}

function setDownloadAllowed(allowed) {
  if (permissions.get(document) === allowed) return;
  permissions.set(document, allowed);
  for (const host of document.querySelectorAll("[data-download-policy-browser]")) {
    host.dispatchEvent(new window.Event("peval:download-policy"));
  }
}

function downloadBlob(filename, _mime, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  try {
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

// A browser navigation streams attachments to the download manager. A JSON
// problem response loads in the same-origin frame and leaves the workspace open.
function startArchiveDownload(button, url, onError) {
  let frame = button.querySelector("iframe");
  if (!frame) {
    frame = document.createElement("iframe");
    frame.hidden = true;
    frame.title = button.textContent;
    button.append(frame);
  }
  frame.onload = () => {
    const body = frame.contentDocument?.body?.textContent;
    if (!body) return;
    try {
      const problem = JSON.parse(body);
      onError(Object.assign(new Error(problem.detail || problem.title), { status: problem.status }));
    } catch {
      onError(new Error("Archive download failed"));
    }
  };
  frame.src = url;
}

function createFileDownloadButton(label, getUrl, onError, { archive = false } = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "action-button compact";
  button.textContent = label;
  button.addEventListener("click", async () => {
    const url = getUrl();
    if (!url || button.disabled) return;
    if (archive) {
      startArchiveDownload(button, url, error => { if (getUrl() === url) onError(error); });
      return;
    }
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    try {
      const response = await fetch(url, { credentials: "same-origin" });
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw Object.assign(new Error(problem?.detail || response.statusText || `HTTP ${response.status}`), { status: response.status });
      }
      const disposition = response.headers.get("Content-Disposition") || "";
      const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
      const filename = encoded ? decodeURIComponent(encoded) : disposition.match(/filename="([^"]+)"/)?.[1];
      if (!filename) throw new Error("Missing attachment filename");
      downloadBlob(filename, response.headers.get("Content-Type"), await response.blob());
    } catch (error) {
      if (getUrl() === url) onError(error);
    } finally {
      button.removeAttribute("aria-busy");
      button.disabled = false;
    }
  });
  return button;
}

export { downloadAllowed, setDownloadAllowed, createFileDownloadButton, downloadBlob };
