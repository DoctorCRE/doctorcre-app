import { type BusinessDateResult, businessDateChoices, parseBusinessDate } from "../../js/business-date.js";

type DateInputOptions = Readonly<{
  label: string;
  value?: string | null;
  now?: Date;
  allows?: (day: string, now: Date) => boolean;
  picker?: boolean;
  required?: boolean;
  onChange: (day: string | null | undefined) => void;
}>;

const dateLabel = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone: "UTC" });

// A date is ready as YYYY-MM-DD, cleared as null, or blocked as undefined.
export function mountDateInput(
  container: HTMLElement,
  { label, value = null, now, allows = () => true, picker = true, required = false, onChange }: DateInputOptions,
) {
  const instant = () => now ?? new Date();
  const doc = container.ownerDocument;
  const field = doc.createElement("input");
  field.type = "text";
  field.required = required;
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

  function show(result: BusinessDateResult, at: Date, notify = true) {
    let day: string | null | undefined;
    let message = "";
    switch (result.status) {
      case "empty":
        if (required && field.value) message = "Enter a date.";
        else day = null;
        break;
      case "ready":
        if (allows(result.day, at)) day = result.day;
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

  function read(notify = true, at = instant()) {
    show(parseBusinessDate(field.value, at), at, notify);
  }

  function select(day: string, at = instant()) {
    field.value = day;
    read(true, at);
  }

  const initial = instant();
  const buttons = businessDateChoices(initial).map(({ label }, index) => {
    const chip = doc.createElement("button");
    chip.type = "button";
    chip.className = "btn btn-secondary";
    chip.textContent = label;
    chip.addEventListener("click", () => {
      const at = instant();
      const choice = refresh(at)[index];
      if (choice && allows(choice.day, at)) select(choice.day, at);
    });
    chips.append(chip);
    return chip;
  });

  function refresh(at: Date) {
    const choices = businessDateChoices(at);
    buttons.forEach((button, index) => {
      const choice = choices[index];
      button.disabled = !choice || !allows(choice.day, at);
    });
    return choices;
  }

  field.addEventListener("input", () => read());
  calendar.addEventListener("input", () => select(calendar.value));
  const recheck = () => refresh(instant());
  chips.addEventListener("focusin", recheck);
  chips.addEventListener("pointerover", recheck);
  typed.addEventListener("focusin", recheck);
  picked.addEventListener("focusin", recheck);
  refresh(initial);

  container.replaceChildren(chips, typed);
  if (picker) container.append(picked);
  container.append(preview);
  read(false, initial);
}
