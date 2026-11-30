export const cadences = {
  every_week: "Every week",
  every_2_weeks: "Every 2 weeks",
  every_month: "Every month",
  every_quarter: "Every quarter",
  every_year: "Every year",
} as const;
export type Cadence = keyof typeof cadences;

export const isCadence = (value: unknown): value is Cadence =>
  typeof value === "string" && Object.hasOwn(cadences, value);
export const repeatMark = (value: unknown) => (isCadence(value) ? `Repeats · ${cadences[value]}` : "");
