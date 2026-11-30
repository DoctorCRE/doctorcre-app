type StepItem = { id: string; text: string; date: string | null; checked: boolean };
type Checklist = { items: StepItem[]; summary: string };

export function record(value: unknown): value is Record<string, unknown> {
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
