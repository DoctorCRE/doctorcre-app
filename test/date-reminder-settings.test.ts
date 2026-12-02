import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import type {
  formatClock12Hour as FormatClock12HourType,
  formatOffsetInput as FormatOffsetInputType,
  formatQuietHoursWindow as FormatQuietHoursWindowType,
  isValidDeliveryTime as IsValidDeliveryTimeType,
  isValidMorningDeliveryTime as IsValidMorningDeliveryTimeType,
  MORNING_SUMMARY_PREFERENCES_PATH as MorningPathType,
  nextIdempotencyKey as NextIdempotencyKeyType,
  parseMorningSummaryPreferences as ParseMorningSummaryPreferencesType,
  parseOffsetInput as ParseOffsetInputType,
  parseWarningPreferences as ParseWarningPreferencesType,
  Q23_FUTURE_ONLY_NOTICE as Q23NoticeType,
  validateMorningDeliveryTime as ValidateMorningDeliveryTimeType,
  WARNING_GROUPS as WarningGroupsType,
  WARNING_PREFERENCES_PATH as WarningPathType,
} from "../src/ui/date-reminder-settings.tsx";

const result = await build({
  entryPoints: ["src/ui/date-reminder-settings.tsx"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  jsx: "automatic",
});
const { createRequire } = await import("node:module");
const mod = { exports: {} };
function required<T>(value: T): NonNullable<T> {
  assert.ok(value !== null && value !== undefined);
  return value;
}
new Function("require", "module", "exports", required(result.outputFiles[0]).text)(
  createRequire(import.meta.url),
  mod,
  mod.exports,
);
type ReminderModule = {
  MORNING_SUMMARY_PREFERENCES_PATH: typeof MorningPathType;
  Q23_FUTURE_ONLY_NOTICE: typeof Q23NoticeType;
  WARNING_GROUPS: typeof WarningGroupsType;
  WARNING_PREFERENCES_PATH: typeof WarningPathType;
  formatClock12Hour: typeof FormatClock12HourType;
  formatOffsetInput: typeof FormatOffsetInputType;
  formatQuietHoursWindow: typeof FormatQuietHoursWindowType;
  isValidDeliveryTime: typeof IsValidDeliveryTimeType;
  isValidMorningDeliveryTime: typeof IsValidMorningDeliveryTimeType;
  nextIdempotencyKey: typeof NextIdempotencyKeyType;
  parseMorningSummaryPreferences: typeof ParseMorningSummaryPreferencesType;
  parseOffsetInput: typeof ParseOffsetInputType;
  parseWarningPreferences: typeof ParseWarningPreferencesType;
  validateMorningDeliveryTime: typeof ValidateMorningDeliveryTimeType;
};
// The compiled module comes directly from src/ui/date-reminder-settings.tsx in this checkout.
const reminderModule = mod.exports as ReminderModule;
const {
  MORNING_SUMMARY_PREFERENCES_PATH,
  Q23_FUTURE_ONLY_NOTICE,
  WARNING_GROUPS,
  WARNING_PREFERENCES_PATH,
  formatClock12Hour,
  formatOffsetInput,
  formatQuietHoursWindow,
  isValidDeliveryTime,
  isValidMorningDeliveryTime,
  nextIdempotencyKey,
  parseMorningSummaryPreferences,
  parseOffsetInput,
  parseWarningPreferences,
  validateMorningDeliveryTime,
} = reminderModule;

test("contract constants match Engine #1815 preferences route and plain-English group labels", () => {
  assert.equal(WARNING_PREFERENCES_PATH, "/api/engine/preferences/contract-date-warnings");
  assert.deepEqual(
    WARNING_GROUPS.map((group) => group.key),
    ["option_notice", "lease_end", "loi_expiry", "other"],
  );
  for (const group of WARNING_GROUPS) {
    assert.ok(!group.label.includes("_"), `label must not expose slug: ${group.label}`);
    assert.ok(!group.hint.includes("_"), `hint must not expose slug: ${group.hint}`);
  }
  assert.match(Q23_FUTURE_ONLY_NOTICE, /future/i);
  assert.match(Q23_FUTURE_ONLY_NOTICE, /past|missed|retroactive/i);
});

test("parseOffsetInput accepts comma, slash, whitespace, and empty values and sorts descending", () => {
  assert.deepEqual(parseOffsetInput("180, 90, 30"), { ok: true, offsets: [180, 90, 30] });
  assert.deepEqual(parseOffsetInput("30/180/90"), { ok: true, offsets: [180, 90, 30] });
  assert.deepEqual(parseOffsetInput("1 3"), { ok: true, offsets: [3, 1] });
  assert.deepEqual(parseOffsetInput("  7  "), { ok: true, offsets: [7] });
  assert.deepEqual(parseOffsetInput("   "), { ok: true, offsets: [] });
  assert.deepEqual(parseOffsetInput("1, 3650"), { ok: true, offsets: [3650, 1] });
  assert.equal(formatOffsetInput([180, 90, 30]), "180, 90, 30");
  assert.equal(formatOffsetInput([]), "");
});

test("parseOffsetInput rejects invalid offsets matching Engine isOffsetList rules", () => {
  for (const bad of [
    "0",
    "-5",
    "3651",
    "3.5",
    "abc",
    "90, 90",
    "180,,90",
    "180/",
    "/90",
    "1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11",
  ]) {
    const parsed = parseOffsetInput(bad);
    assert.equal(parsed.ok, false, `expected invalid offset input: ${bad}`);
    if (!parsed.ok) assert.ok(parsed.error.length > 0);
  }
});

test("isValidDeliveryTime enforces strict 24-hour HH:MM Central clock", () => {
  for (const good of ["00:00", "08:00", "09:45", "17:30", "23:59"]) {
    assert.equal(isValidDeliveryTime(good), true, `expected valid clock: ${good}`);
  }
  for (const bad of ["", "8:00", "24:00", "12:60", "08:00:00", "9am", "-01:00"]) {
    assert.equal(isValidDeliveryTime(bad), false, `expected invalid clock: ${bad}`);
  }
});

test("parseWarningPreferences validates exact Engine response shape", () => {
  const valid = parseWarningPreferences({
    offsets: {
      option_notice: [180, 90, 30],
      lease_end: [365, 180, 90],
      loi_expiry: [3, 1],
      other: [7],
    },
    delivery_time: "08:00",
    push_enabled: true,
    push_to_device: false,
    effective_from: "2026-12-01T14:00:00.000Z",
    base_version: 2,
  });
  assert.deepEqual(valid.offsets.option_notice, [180, 90, 30]);
  assert.equal(valid.delivery_time, "08:00");
  assert.equal(valid.push_enabled, true);
  assert.equal(valid.push_to_device, false);
  assert.equal(valid.base_version, 2);

  assert.throws(() =>
    parseWarningPreferences({
      offsets: { option_notice: [0], lease_end: [90], loi_expiry: [1], other: [7] },
      delivery_time: "08:00",
      push_enabled: true,
      push_to_device: false,
      effective_from: null,
      base_version: 0,
    }),
  );
  assert.throws(() =>
    parseWarningPreferences({
      offsets: { option_notice: [90, 90], lease_end: [90], loi_expiry: [1], other: [7] },
      delivery_time: "08:00",
      push_enabled: true,
      push_to_device: false,
      effective_from: null,
      base_version: 0,
    }),
  );
  assert.throws(() =>
    parseWarningPreferences({
      offsets: { option_notice: [90], lease_end: [90], loi_expiry: [1], other: [7] },
      delivery_time: "25:00",
      push_enabled: true,
      push_to_device: false,
      effective_from: null,
      base_version: 0,
    }),
  );
  assert.throws(() =>
    parseWarningPreferences({
      offsets: { option_notice: [90], lease_end: [90], loi_expiry: [1], other: [7] },
      delivery_time: "08:00",
      push_enabled: true,
      push_to_device: false,
      effective_from: null,
      base_version: -1,
    }),
  );
});

test("nextIdempotencyKey reuses the key for identical retries and rotates on any change", () => {
  const first = nextIdempotencyKey(null, '{"a":1}', () => "11111111-1111-4111-8111-111111111111");
  const same = nextIdempotencyKey(first, '{"a":1}', () => "22222222-2222-4222-8222-222222222222");
  const changed = nextIdempotencyKey(first, '{"a":2}', () => "22222222-2222-4222-8222-222222222222");
  assert.equal(same.key, "11111111-1111-4111-8111-111111111111");
  assert.equal(changed.key, "22222222-2222-4222-8222-222222222222");
});

test("morning summary contract path and strict before-noon delivery time validation", () => {
  assert.equal(MORNING_SUMMARY_PREFERENCES_PATH, "/api/engine/preferences/morning-summary");
  for (const good of ["00:00", "06:15", "07:30", "11:59"]) {
    assert.equal(isValidMorningDeliveryTime(good), true, `expected valid morning clock: ${good}`);
    assert.deepEqual(validateMorningDeliveryTime(good), { ok: true, delivery_time: good });
  }
  for (const afternoon of ["12:00", "12:01", "13:15", "23:59"]) {
    assert.equal(isValidMorningDeliveryTime(afternoon), false, `expected rejected afternoon clock: ${afternoon}`);
    const checked = validateMorningDeliveryTime(afternoon);
    assert.equal(checked.ok, false);
    if (!checked.ok) {
      assert.match(checked.error, /12:00 PM|noon/i);
      assert.match(checked.error, /afternoon/i);
    }
  }
  for (const malformed of ["", "7:30", "24:00", "07:60", "7am", "07:30:00"]) {
    assert.equal(isValidMorningDeliveryTime(malformed), false, `expected rejected malformed clock: ${malformed}`);
    const checked = validateMorningDeliveryTime(malformed);
    assert.equal(checked.ok, false);
    if (!checked.ok) assert.ok(checked.error.length > 0);
  }
});

test("parseMorningSummaryPreferences validates exact Engine response shape", () => {
  const valid = parseMorningSummaryPreferences({
    enabled: false,
    delivery_time: "07:30",
    cutoff_time: "12:00",
    effective_from: "2026-12-01T13:30:00.000Z",
    revision: 3,
    push_to_device: true,
    quiet_from: "22:00",
    quiet_until: "07:00",
    time_zone: "America/Chicago",
  });
  assert.equal(valid.enabled, false);
  assert.equal(valid.delivery_time, "07:30");
  assert.equal(valid.cutoff_time, "12:00");
  assert.equal(valid.effective_from, "2026-12-01T13:30:00.000Z");
  assert.equal(valid.revision, 3);
  assert.equal(valid.push_to_device, true);
  assert.equal(valid.quiet_from, "22:00");
  assert.equal(valid.quiet_until, "07:00");
  assert.equal(valid.time_zone, "America/Chicago");

  assert.throws(() =>
    parseMorningSummaryPreferences({
      enabled: true,
      delivery_time: "12:00",
      cutoff_time: "12:00",
      effective_from: null,
      revision: 0,
      push_to_device: false,
      quiet_from: null,
      quiet_until: null,
      time_zone: "America/Chicago",
    }),
  );
  assert.throws(() =>
    parseMorningSummaryPreferences({
      enabled: false,
      delivery_time: "07:30",
      cutoff_time: "12:00",
      effective_from: null,
      revision: -1,
      push_to_device: false,
      quiet_from: null,
      quiet_until: null,
      time_zone: "America/Chicago",
    }),
  );
  assert.throws(() =>
    parseMorningSummaryPreferences({
      enabled: false,
      delivery_time: "07:30",
      cutoff_time: "12:00",
      effective_from: null,
      revision: 0,
      push_to_device: false,
      quiet_from: "25:00",
      quiet_until: "07:00",
      time_zone: "America/Chicago",
    }),
  );
});

test("formatClock12Hour and formatQuietHoursWindow render plain 12-hour labels", () => {
  assert.equal(formatClock12Hour("00:00"), "12:00 AM");
  assert.equal(formatClock12Hour("07:30"), "7:30 AM");
  assert.equal(formatClock12Hour("11:59"), "11:59 AM");
  assert.equal(formatClock12Hour("12:00"), "12:00 PM");
  assert.equal(formatClock12Hour("22:00"), "10:00 PM");
  assert.equal(formatQuietHoursWindow("22:00", "07:00"), "10:00 PM to 7:00 AM");
  assert.equal(formatQuietHoursWindow(null, "07:00"), null);
  assert.equal(formatQuietHoursWindow("22:00", null), null);
});
