// Read-only background updates. One refresh runs at a time; hidden and idle
// pages sleep (see visibility-poll.mjs). Current-read lifetimes own
// cancellation; page callbacks preserve their local drafts.
import { createCurrentRead } from "./current-read.mjs";
export { readWithDeadline, fetchRead } from "./current-read.mjs";
import { MIN_POLL_MS, mountVisibilityPoll } from "./visibility-poll.mjs";

export function mountAutoRefresh({ document, window, refresh, onResume, onWake, onError, intervalMs = MIN_POLL_MS, timeoutMs = 30_000, shouldRefresh = () => true, idleMs, now, periodic = true }) {
  if (!window?.addEventListener || !document?.addEventListener) return { refresh: () => {}, revalidate: () => {}, poll: () => {}, dispose: () => {} };
  const reads = createCurrentRead({ timeoutMs, clock: window });
  const invalidate = callback => { callback?.(); if (callback) reads.invalidate(); };
  const poller = mountVisibilityPoll({ document, window, intervalMs, idleMs, now, periodic, lifecycle: true, shouldPoll: shouldRefresh,
    onResume: () => invalidate(onResume), onWake: () => invalidate(onWake),
    poll: () => reads.run(({ signal }) => refresh({ signal }), { failure: error => { onError?.(error); return false; } }) });
  return { refresh: poller.refresh, poll: poller.poll,
    revalidate: poller.revalidate,
    dispose() { reads.dispose(); poller.dispose(); } };
}

export function mountLiveRefresh({ document, subscribe, keys, refresh, shouldRefresh = () => true }) {
  const window = document.defaultView;
  let disposed = false;
  let running;
  let pendingNotice = false;

  function read(signal) {
    if (disposed || signal?.aborted) return;
    if (running && !running.signal.aborted) return running.promise;

    const controller = new AbortController();
    const current = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    pendingNotice = false;
    const promise = (async () => refresh({ signal: current }))().finally(() => {
      if (running?.promise !== promise) return;
      running = undefined;
      if (pendingNotice) void onNotice();
    });
    running = { promise, signal: current, controller };
    return promise;
  }

  async function onNotice() {
    if (disposed || !shouldRefresh()) return;
    if (running && !running.signal.aborted) {
      pendingNotice = true;
      return;
    }
    try { await read(); } catch { /* Each page handles its own read errors. */ }
  }

  const unsubscribe = subscribe(document, keys, onNotice);
  function invalidate() {
    running?.controller.abort();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    invalidate();
    window?.removeEventListener("pagehide", leave);
    window?.removeEventListener("doctorcre-session-invalidated", dispose);
  }
  function leave(event) {
    if (!event.persisted) dispose();
  }
  window?.addEventListener("pagehide", leave);
  window?.addEventListener("doctorcre-session-invalidated", dispose);

  return {
    refresh({ signal } = {}) {
      // A fallback revalidation can require a read started after the caller's save.
      return running && !running.signal.aborted
        ? running.promise.catch(() => {}).then(() => read(signal))
        : read(signal);
    },
    invalidate,
    dispose,
  };
}

export function updatedLabel(value, timeZone) {
  if (!value) return "Updating…";
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) ? `Updated ${date.toLocaleTimeString(undefined, { timeZone, hour: "numeric", minute: "2-digit", hour12: true })}` : "Updating…";
}
