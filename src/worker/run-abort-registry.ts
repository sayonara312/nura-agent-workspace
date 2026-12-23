const activeRunControllers = new Map<string, AbortController>();

export function registerLocalRun(runId: string): AbortController {
  const existing = activeRunControllers.get(runId);
  if (existing && !existing.signal.aborted) {
    existing.abort(new Error(`Run ${runId} superseded by a new execution`));
  }
  const controller = new AbortController();
  activeRunControllers.set(runId, controller);
  return controller;
}

export function abortLocalRun(runId: string, reason = "Run cancelled by operator"): boolean {
  const controller = activeRunControllers.get(runId);
  if (!controller) return false;
  if (!controller.signal.aborted) {
    controller.abort(new Error(reason));
  }
  return true;
}

export function clearLocalRun(runId: string, controller?: AbortController): void {
  if (!controller) {
    activeRunControllers.delete(runId);
    return;
  }
  if (activeRunControllers.get(runId) === controller) {
    activeRunControllers.delete(runId);
  }
}

export function hasLocalRun(runId: string): boolean {
  return activeRunControllers.has(runId);
}
