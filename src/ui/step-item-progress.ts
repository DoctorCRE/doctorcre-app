type StepItem = { id: string; text: string; date: string | null; checked: boolean };
type Checklist = { items: StepItem[]; summary: string };
type Change = { base_version: number; completed: boolean };
type Sender = (path: string, init: RequestInit) => Promise<Response>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function stepChecklist(step: unknown): Checklist | null {
  if (!record(step) || !Array.isArray(step.step_items) || !step.step_items.length) return null;
  const items: StepItem[] = [];
  const ids = new Set<string>();
  for (const item of step.step_items) {
    if (!record(item) || typeof item.id !== "string" || !item.id || ids.has(item.id)) return null;
    const { bullet, completed_at } = item;
    const fact = record(bullet) ? bullet : null;
    const text = fact ? fact.text : bullet;
    if (typeof text !== "string" || (completed_at !== null && typeof completed_at !== "string")) return null;
    ids.add(item.id);
    items.push({
      id: item.id,
      text,
      date: typeof fact?.date === "string" ? fact.date : null,
      checked: completed_at !== null,
    });
  }
  const progress = step.item_progress;
  const completed = items.filter((item) => item.checked).length;
  const summary =
    record(progress) && progress.total === items.length && progress.completed === completed
      ? `${progress.completed} of ${progress.total} done`
      : `${completed} of ${items.length} done`;
  return { items, summary };
}

let commands = {};
const changed = new Set(["version_conflict", "step_ended", "not_found", "reload_deals"]);

export async function saveStepItemProgress(
  actor: string,
  stepId: string,
  itemId: string,
  change: Change,
  send: Sender,
): Promise<{ refresh: boolean; message: string }> {
  const { performCommand, pendingCommand, settleCommand } = await import(
    new URL("./command-feedback.mjs", import.meta.url).href
  );
  const operationKey = `step-item:${actor}:${stepId}:${itemId}`;
  const pending = pendingCommand(commands, operationKey);
  const retry = pending?.request.completed === change.completed ? pending.request : null;
  // A reverse click means the displayed item already matches the unanswered request.
  if (pending?.status === "unknown" && !retry) commands = settleCommand(commands, operationKey, { status: "ok" });
  const result = await performCommand({
    operationKey,
    args: retry ?? change,
    getState: () => commands,
    setState: (next: object) => {
      commands = next;
    },
    newKey: () => crypto.randomUUID(),
    call: async (body: Change & { idempotency_key: string }) => {
      const response = await send(
        `/api/engine/next-steps/${encodeURIComponent(stepId)}/items/${encodeURIComponent(itemId)}/progress`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        },
      );
      const receipt: unknown = await response.json().catch(() => null);
      if (!response.ok)
        throw Object.assign(Error("Item progress refused"), { status: response.status, payload: receipt });
      if (
        !record(receipt) ||
        receipt.next_step_id !== stepId ||
        receipt.item_id !== itemId ||
        typeof receipt.change_id !== "number" ||
        !Number.isSafeInteger(receipt.change_id) ||
        receipt.change_id < body.base_version
      )
        throw Error("Item progress receipt unavailable");
      return { ok: true };
    },
  });
  if (result.status === "ok") return { refresh: true, message: "" };
  if (changed.has(result.code)) return { refresh: true, message: "This step changed. Review the latest version." };
  return {
    refresh: false,
    message:
      result.status === "unknown"
        ? "Could not confirm this item changed. Try again."
        : "Could not save this item. Try again.",
  };
}
