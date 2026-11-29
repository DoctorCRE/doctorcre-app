import { type BusinessDateResult, businessDateChoices, parseBusinessDate } from "../../js/business-date.js";

type DateInputOptions = Readonly<{
  label: string;
  value?: string | null;
  now?: Date;
  allows?: (day: string) => boolean;
  picker?: boolean;
  onChange: (day: string | null | undefined) => void;
}>;

const dateLabel = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone: "UTC" });

// A date is ready as YYYY-MM-DD, cleared as null, or blocked as undefined.
export function mountDateInput(
  container: HTMLElement,
  { label, value = null, now = new Date(), allows = () => true, picker = true, onChange }: DateInputOptions,
) {
  const doc = container.ownerDocument;
  const field = doc.createElement("input");
  field.type = "text";
  field.autocomplete = "off";
  field.value = value ?? "";
  const typed = doc.createElement("label");
  typed.className = "field";
  typed.append(label, field);

  const calendar = doc.createElement("input");
  calendar.type = "date";
  const picked = doc.createElement("label");
  picked.className = "field";
  picked.append("Choose a date", calendar);

  const chips = doc.createElement("div");
  chips.setAttribute("role", "group");
  chips.setAttribute("aria-label", "Quick dates");
  const preview = doc.createElement("output");

  function show(result: BusinessDateResult, notify = true) {
    let day: string | null | undefined;
    let message = "";
    switch (result.status) {
      case "empty":
        day = null;
        break;
      case "ready":
        if (allows(result.day)) day = result.day;
        else message = "Choose a date within the allowed range.";
        break;
      case "ambiguous":
        message = result.needs === "year" ? "Include the year." : "Choose or type a specific date.";
        break;
      case "invalid":
        message = "Enter a valid date, such as Dec 4, 2026.";
        break;
    }

    calendar.value = day ?? "";
    field.setCustomValidity(message);
    field.setAttribute("aria-invalid", String(Boolean(message)));
    preview.className = message ? "field-error" : "field-hint";
    preview.textContent = day ? dateLabel.format(new Date(`${day}T00:00:00Z`)) : message;
    if (notify) onChange(day);
  }

  function select(day: string) {
    field.value = day;
    show(parseBusinessDate(day, now));
  }

  field.addEventListener("input", () => show(parseBusinessDate(field.value, now)));
  calendar.addEventListener("input", () => select(calendar.value));
  for (const { label, day } of businessDateChoices(now)) {
    const chip = doc.createElement("button");
    chip.type = "button";
    chip.className = "btn btn-secondary";
    chip.textContent = label;
    chip.disabled = !allows(day);
    chip.addEventListener("click", () => select(day));
    chips.append(chip);
  }

  container.replaceChildren(chips, typed);
  if (picker) container.append(picked);
  container.append(preview);
  show(parseBusinessDate(field.value, now), false);
}
