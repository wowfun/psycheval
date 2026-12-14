// @ts-check

import { invalidateWorkspace } from "../app/workspace-runtime.js";
import { adminMode, annotatorMode, authenticationEnabled, t } from "./shared.js";

import { setDownloadAllowed } from "./download.js";

let policyGeneration = 0;
const responseEtags = new Map();
const representationEtags = new WeakMap();

function reloadExpiredAdminSession(response, problem = null) {
  if (response?.status !== 403 || !authenticationEnabled()) return false;
  const type = problem && typeof problem === "object" ? problem.type : null;
  const expired = type
    ? type === "urn:peval:problem:session-expired"
    : adminMode();
  if (!expired || (!adminMode() && !annotatorMode())) return false;
  if (window.location.pathname === "/config") window.location.assign("/");
  else window.location.reload();
  return true;
}

async function serveApi(path, options = {}) {
  const generation = policyGeneration;
  const headers = { ...(options.headers || {}) };
  const etagKey = options.etagKey || path;
  if (options.ifMatch !== undefined) {
    const revision = options.ifMatch === true ? responseEtags.get(etagKey) : options.ifMatch;
    if (!revision) throw new Error(t("serve_revision_missing", "Refresh this resource before saving"));
    headers["If-Match"] = String(revision).startsWith('"') ? String(revision) : `"${String(revision)}"`;
  }
  let body = options.body;
  if (body !== undefined && typeof body !== "string") {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  const method = String(options.method || "GET").toUpperCase();
  const response = await fetch(path, {
    method,
    headers,
    body,
    credentials: "same-origin",
    signal: options.signal,
  });
  const responseEtag = response.headers?.get?.("ETag");
  const text = await response.text();
  let payload = {};
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch (cause) {
      if (!response.ok) reloadExpiredAdminSession(response);
      const message = response.ok
        ? t("serve_invalid_json_response", "Server returned an invalid JSON response")
        : response.statusText || `HTTP ${response.status}`;
      const error = /** @type {Error & {status: number, problem?: unknown}} */ (
        new Error(message, { cause })
      );
      error.status = response.status;
      throw error;
    }
  }
  if (!response.ok) reloadExpiredAdminSession(response, payload);
  if (!response.ok) {
    if (payload?.committed === true) publishInvalidations(response, path, method, options.body);
    const error = /** @type {Error & {status: number, problem?: unknown, failedCells?: number}} */ (
      new Error(payload?.detail || payload?.title || response.statusText)
    );
    error.status = response.status;
    error.problem = payload;
    error.failedCells = Number(response.headers?.get?.("X-Peval-Failed-Cells") || 0);
    throw error;
  }
  if (responseEtag) {
    responseEtags.set(etagKey, responseEtag);
    if (payload && typeof payload === "object") representationEtags.set(payload, responseEtag);
  }
  if (path === "/api/config" && payload?.file_downloads && (method === "PATCH" || generation === policyGeneration)) {
    if (method === "PATCH") policyGeneration++;
    setDownloadAllowed(payload.file_downloads.admin);
  } else if (generation === policyGeneration && typeof payload?.can_download_files === "boolean") {
    setDownloadAllowed(payload.can_download_files);
  }
  publishInvalidations(response, path, method, options.body);
  return payload;
}

function serveEtag(key) {
  return (typeof key === "object" ? representationEtags.get(key) : responseEtags.get(key)) || null;
}

function publishInvalidations(response, path, method, body) {
  const declared = response.headers?.get?.("X-Peval-Invalidations");
  const changes = declared === null || declared === undefined
    ? requestInvalidations(path, method, body) : declared.split(",").map(value => value.trim()).filter(Boolean);
  for (const change of changes) invalidateWorkspace(change);
}

function requestInvalidations(path, method, body) {
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return [];
  if (/^\/api\/harbor\/(?:task-exports$|datasets\/[^/]+\/tasks\/[^/]+\/(?:preview|reveal)$)/.test(path)) return [];
  const changes = new Set();
  if (path !== "/api/source-key-resolutions" && /^\/api\/(?:sources|source-|analysis)/.test(path)) {
    changes.add("catalog");
  }
  if (/^\/api\/(?:reports|report-library)(?:\/|$)/.test(path)) changes.add("reports");
  if (
    /^\/api\/harbor\/(?:dataset-unregistration-operations|mounts|mount-deletion-operations)(?:\/|$)/.test(path)
    || /^\/api\/harbor\/datasets(?:\/[^/]+)?$/.test(path)
  ) changes.add("dataset-registry");
  else if (/^\/api\/harbor\//.test(path)) {
    changes.add("tasks");
    if (path.endsWith("/rule-count")) changes.add("dataset-registry");
  }
  if (/^\/api\/prompts(?:\/|$)/.test(path)) changes.add("prompt-assets");
  if (path === "/api/config") {
    const keys = new Set(Object.keys(body && typeof body === "object" ? body : {}));
    if (keys.has("datasets") || keys.has("mounts")) changes.add("dataset-registry");
    if (keys.has("acp_agents")) changes.add("assistant-config");
    if (keys.has("judge")) changes.add("judge-config");
  }
  return changes;
}

export { reloadExpiredAdminSession, requestInvalidations, serveApi, serveEtag };
