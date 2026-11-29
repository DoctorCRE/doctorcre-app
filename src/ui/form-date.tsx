import { useLayoutEffect, useRef } from "react";
import { mountDateInput } from "./date-input.ts";

type FormDateOptions = {
  name: string;
  label: string;
  value?: string | null | undefined;
  min?: string | undefined;
  required?: boolean | undefined;
  description?: string | undefined;
};

export function mountFormDate(
  host: HTMLElement,
  { name, label, value = null, min, required, description }: FormDateOptions,
) {
  const resolved = host.ownerDocument.createElement("input");
  resolved.type = "hidden";
  resolved.name = name;
  const allows = (day: string) => !min || day >= min;
  resolved.value = value && allows(value) ? value : "";
  mountDateInput(host, {
    label,
    value,
    allows,
    onChange(day) {
      resolved.value = day ?? "";
      resolved.dispatchEvent(new Event("input", { bubbles: true }));
    },
  });
  const text = host.querySelector<HTMLInputElement>('input[type="text"]');
  if (!text) throw new Error("Date input unavailable");
  text.required = required ?? false;
  if (description) text.setAttribute("aria-describedby", description);
  const picker = host.querySelector<HTMLInputElement>('input[type="date"]');
  if (picker && min) picker.min = min;
  host.querySelector('[role="group"]')?.classList.add("field-row");
  host.append(resolved);
  return text;
}

export function FormDate({
  name,
  label,
  value,
  min,
  required,
  description,
  disabled,
}: FormDateOptions & { disabled?: boolean }) {
  const host = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    if (host.current) mountFormDate(host.current, { name, label, value, min, required, description });
  }, [name, label, value, min, required, description]);
  return <fieldset className="deal-date-input field" ref={host} disabled={disabled} />;
}
