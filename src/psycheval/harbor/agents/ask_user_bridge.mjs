import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_TIMEOUT_MS = 30_000;

export function invokeAskUserPolicy(
  {
    python,
    moduleName,
    eventsPath,
    statePath,
    source,
    policy,
    cwd,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  },
  payload,
  { signal, onAbortError } = {},
) {
  return new Promise((resolve, reject) => {
    const args = ['-B', '-P', '-m', moduleName, '--events', eventsPath, '--source', source];
    if (statePath) {
      args.push('--state', statePath);
    }
    const safeCwd = cwd || dirname(fileURLToPath(import.meta.url));
    const child = spawn(python, args, {
      cwd: safeCwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    let settled = false;

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      clearTimeout(timer);
    };
    const finishResolve = value => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const finishReject = err => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const killChild = () => {
      try { child.kill(); } catch { /* ignore */ }
    };
    const onAbort = () => {
      killChild();
      finishReject(
        typeof onAbortError === 'function'
          ? onAbortError()
          : new Error('Ask-user evaluation aborted'),
      );
    };
    const timer = setTimeout(() => {
      killChild();
      finishReject(new Error(`Ask-user evaluator timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdin.on('error', () => { /* ignore EPIPE if child exits early */ });
    child.stdout.on('data', chunk => stdout.push(chunk));
    child.stderr.on('data', chunk => stderr.push(chunk));
    child.on('error', err => finishReject(err));
    child.on('close', code => {
      if (code !== 0) {
        const detail = Buffer.concat(stderr).toString('utf-8').trim();
        finishReject(new Error(`Ask-user evaluator failed (${code}): ${detail || 'no stderr'}`));
        return;
      }
      try {
        finishResolve(JSON.parse(Buffer.concat(stdout).toString('utf-8')));
      } catch (err) {
        finishReject(err);
      }
    });
    const requestPayload = { ...payload, policy };
    child.stdin.end(Buffer.from(JSON.stringify(requestPayload), 'utf-8'));
  });
}
