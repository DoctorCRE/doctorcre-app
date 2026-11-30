import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { DocLinkRequest } from "./doc-link";

const path = "/api/engine/doc/standing-jobs";
const chatPath = "/api/engine/doc/conversations";
const scheduleKind = z.enum(["once", "weekly"]);
const destinationKind = z.enum(["new_chat", "existing_chat"]);
const localTime = z.iso.time({ precision: -1 });
const destination = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("new_chat") }),
  z.object({ kind: z.literal("existing_chat"), conversation_id: z.guid() }),
]);
const input = z.object({
  instruction: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .refine((value) => !value.includes("\0") && !/[\uD800-\uDFFF]/u.test(value)),
  schedule: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("once"),
      start_on: z.iso.date().refine((value) => !value.startsWith("0000")),
      start_time: localTime,
    }),
    z.object({
      kind: z.literal("weekly"),
      weekdays: z
        .array(z.int().min(1).max(7))
        .min(1)
        .max(7)
        .refine((days) => new Set(days).size === days.length),
      time: localTime,
    }),
  ]),
  destination,
  paused: z.boolean(),
});
const occurrence = z.object({
  id: z.guid(),
  job_version: z.int().positive(),
  instruction: z.string(),
  destination,
  scheduled_for: z.iso.datetime({ offset: true }).nullable(),
  skipped: z.int().nonnegative(),
  queued_at: z.iso.datetime({ offset: true }),
  finished_at: z.iso.datetime({ offset: true }).nullable(),
  result_conversation_id: z.guid().nullable(),
  state: z.enum(["queued", "completed", "failed"]),
});
const job = input.extend({ id: z.guid(), version: z.int().positive(), last_run: occurrence.nullable() });
const chatPage = z.object({
  conversations: z.array(z.object({ id: z.guid(), title: z.string() })),
  next_before: z.guid().nullable(),
});
type Job = z.infer<typeof job>;
type JobInput = z.infer<typeof input>;
type Occurrence = z.infer<typeof occurrence>;
type ChatPage = z.infer<typeof chatPage>;
type Editor = { kind: "new" } | { kind: "edit" | "delete"; job: Job };
type View = { kind: "loading" | "error" } | { kind: "ready"; jobs: Job[] };

const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const central = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  dateStyle: "medium",
  timeStyle: "short",
});
const dateLabel = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "medium" });
const runState = { queued: "Queued", completed: "Completed", failed: "Failed" };

function jobInput({ instruction, schedule, destination, paused }: Job): JobInput {
  return { instruction, schedule, destination, paused };
}

function ScheduleSummary({ schedule }: { schedule: JobInput["schedule"] }) {
  if (schedule.kind === "once") {
    return (
      <>
        {dateLabel.format(new Date(schedule.start_on))} at {schedule.start_time} Central
      </>
    );
  }
  return (
    <>
      {schedule.weekdays.map((day) => days[day - 1]).join(", ")} at {schedule.time} Central
    </>
  );
}

function LastRun({ run }: { run: Occurrence | null }) {
  if (!run) return <span className="setting-hint">No runs yet</span>;
  return (
    <>
      <span className="setting-hint">
        Last run · {runState[run.state]} · {central.format(new Date(run.scheduled_for ?? run.queued_at))} Central
      </span>
      {run.skipped > 0 && (
        <span className="setting-hint">
          {run.skipped} missed {run.skipped === 1 ? "run" : "runs"} skipped
        </span>
      )}
      {run.result_conversation_id && <a href={`/doc-chats?chat=${run.result_conversation_id}`}>Open last result</a>}
    </>
  );
}

function ChatPicker({ initial, request }: { initial: string; request: DocLinkRequest }) {
  const [page, setPage] = useState<ChatPage>({ conversations: [], next_before: null });
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [value, setValue] = useState(initial);
  const lifetime = useRef<AbortController | null>(null);
  const load = useCallback(
    async (signal: AbortSignal, before: string | null) => {
      setState("loading");
      try {
        const response = await request(before ? `${chatPath}?before=${before}` : chatPath, { signal });
        if (!response.ok) throw Error("Doc chats unavailable");
        const next = chatPage.parse(await response.json());
        if (!signal.aborted) {
          setPage(({ conversations }) => ({
            conversations: before ? [...conversations, ...next.conversations] : next.conversations,
            next_before: next.next_before,
          }));
          setState("ready");
        }
      } catch {
        if (!signal.aborted) setState("error");
      }
    },
    [request],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void load(controller.signal, null);
    return () => controller.abort();
  }, [load]);

  return (
    <>
      <label className="setting-row">
        <span className="setting-name">Choose a chat</span>
        <select required name="conversation" value={value} onChange={(event) => setValue(event.currentTarget.value)}>
          <option value="">Select a chat</option>
          {initial && !page.conversations.some((chat) => chat.id === initial) && (
            <option value={initial}>Saved chat</option>
          )}
          {page.conversations.map((chat) => (
            <option key={chat.id} value={chat.id}>
              {chat.title}
            </option>
          ))}
        </select>
      </label>
      {state === "loading" && <p className="setting-hint">Loading chats…</p>}
      {state === "ready" && page.conversations.length === 0 && <p className="setting-hint">No saved chats.</p>}
      {(state === "error" || (state === "ready" && page.next_before)) && (
        <button
          className="btn"
          type="button"
          onClick={() => {
            const signal = lifetime.current?.signal;
            if (signal && !signal.aborted) void load(signal, page.next_before);
          }}
        >
          {state === "error" ? "Retry loading chats" : "More chats"}
        </button>
      )}
    </>
  );
}

function JobEditor({
  original,
  request,
  busy,
  save,
  cancel,
}: {
  original: Job | null;
  request: DocLinkRequest;
  busy: boolean;
  save: (value: JobInput) => void;
  cancel: () => void;
}) {
  const initialSchedule = original?.schedule;
  const initialChat = original?.destination.kind === "existing_chat" ? original.destination.conversation_id : "";
  const [schedule, setSchedule] = useState(initialSchedule?.kind ?? "once");
  const [deliverTo, setDeliverTo] = useState(original?.destination.kind ?? "new_chat");
  const [error, setError] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const time = fields.get("time");
        const parsed = input.safeParse({
          instruction: fields.get("instruction"),
          schedule:
            schedule === "once"
              ? { kind: "once", start_on: fields.get("date"), start_time: time }
              : { kind: "weekly", weekdays: fields.getAll("weekday").map(Number), time },
          destination:
            deliverTo === "existing_chat"
              ? { kind: "existing_chat", conversation_id: fields.get("conversation") }
              : { kind: "new_chat" },
          paused: original?.paused ?? false,
        });
        if (!parsed.success) {
          setError(
            schedule === "weekly" && !fields.getAll("weekday").length
              ? "Choose at least one day."
              : "Check the instruction, schedule and chat.",
          );
          return;
        }
        setError("");
        save(parsed.data);
      }}
    >
      <fieldset className="standing-job-fields" disabled={busy}>
        <legend>{original ? "Edit standing job" : "New standing job"}</legend>
        <label className="setting-row">
          <span className="setting-name">Instruction</span>
          <textarea name="instruction" rows={3} maxLength={4000} required defaultValue={original?.instruction} />
        </label>
        <label className="setting-row">
          <span className="setting-name">Schedule</span>
          <select value={schedule} onChange={(event) => setSchedule(scheduleKind.parse(event.currentTarget.value))}>
            <option value="once">One time</option>
            <option value="weekly">Weekly</option>
          </select>
        </label>
        {schedule === "once" ? (
          <label className="setting-row">
            <span className="setting-name">Date (Central)</span>
            <input
              name="date"
              type="date"
              required
              defaultValue={initialSchedule?.kind === "once" ? initialSchedule.start_on : undefined}
            />
          </label>
        ) : (
          <fieldset className="standing-job-fields standing-job-days">
            <legend className="setting-name">Days</legend>
            {days.map((day, index) => (
              <label key={day}>
                <input
                  name="weekday"
                  type="checkbox"
                  value={index + 1}
                  defaultChecked={initialSchedule?.kind === "weekly" && initialSchedule.weekdays.includes(index + 1)}
                />
                {day}
              </label>
            ))}
          </fieldset>
        )}
        <label className="setting-row">
          <span className="setting-name">Time (Central)</span>
          <input
            name="time"
            type="time"
            required
            defaultValue={initialSchedule?.kind === "weekly" ? initialSchedule.time : initialSchedule?.start_time}
          />
        </label>
        <label className="setting-row">
          <span className="setting-name">Deliver to</span>
          <select
            value={deliverTo}
            onChange={(event) => setDeliverTo(destinationKind.parse(event.currentTarget.value))}
          >
            <option value="new_chat">New chat</option>
            <option value="existing_chat">Existing chat</option>
          </select>
        </label>
        {deliverTo === "existing_chat" && <ChatPicker initial={initialChat} request={request} />}
        {error && <p role="alert">{error}</p>}
        <div className="pref-act">
          <button className="btn btn-primary" type="submit">
            Save job
          </button>
          <button className="btn" type="button" onClick={cancel}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}

type Change =
  | { kind: "save"; original: Job | null; value: JobInput }
  | { kind: "run"; job: Job }
  | { kind: "delete"; job: Job };

export function DocStandingJobSettings({ request }: { request: DocLinkRequest }) {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const lifetime = useRef<AbortController | null>(null);
  const runKeys = useRef(new Map<string, string>());
  const load = useCallback(
    async (signal: AbortSignal) => {
      setView({ kind: "loading" });
      try {
        const response = await request(path, { signal });
        if (!response.ok) throw Error("Standing jobs unavailable");
        const { jobs } = z.object({ jobs: z.array(job) }).parse(await response.json());
        if (!signal.aborted) setView({ kind: "ready", jobs });
      } catch {
        if (!signal.aborted) setView({ kind: "error" });
      }
    },
    [request],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void load(controller.signal);
    addEventListener(
      "doctorcre-session-invalidated",
      () => {
        controller.abort();
        runKeys.current.clear();
        setView({ kind: "loading" });
        setEditor(null);
        setNotice("");
      },
      { once: true, signal: controller.signal },
    );
    return () => controller.abort();
  }, [load]);

  async function change(action: Change) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const init = { method: "POST", headers: { "Content-Type": "application/json" }, signal };
      if (action.kind === "run") {
        const id = action.job.id;
        const idempotency_key = runKeys.current.get(id) ?? crypto.randomUUID();
        runKeys.current.set(id, idempotency_key);
        const response = await request(`${path}/${id}/run-now`, { ...init, body: JSON.stringify({ idempotency_key }) });
        if (signal.aborted) return;
        if (response.status === 409) {
          runKeys.current.delete(id);
          setNotice("A run is already queued.");
          await load(signal);
          return;
        }
        if (!response.ok) throw Error("Standing job run failed");
        z.object({ occurrence }).parse(await response.json());
        if (signal.aborted) return;
        runKeys.current.delete(id);
        await load(signal);
        return;
      }
      if (action.kind === "delete") {
        const { id, version } = action.job;
        const response = await request(`${path}/${id}`, {
          ...init,
          method: "DELETE",
          body: JSON.stringify({ version }),
        });
        if (signal.aborted) return;
        if (response.status === 409 || response.status === 404) {
          setEditor(null);
          setNotice("This job changed. Review the list before deleting it.");
          await load(signal);
          return;
        }
        if (response.status !== 204) throw Error("Standing job delete failed");
        runKeys.current.delete(id);
        setView((current) =>
          current.kind === "ready" ? { kind: "ready", jobs: current.jobs.filter((row) => row.id !== id) } : current,
        );
        setEditor(null);
        setNotice("Job deleted.");
        return;
      }
      const { original, value } = action;
      const response = await request(original ? `${path}/${original.id}` : path, {
        ...init,
        body: JSON.stringify(original ? { ...value, version: original.version } : value),
      });
      if (signal.aborted) return;
      if (response.status === 409 && original) {
        setEditor(null);
        setNotice("This job changed. Open it again to edit.");
        await load(signal);
        return;
      }
      if (!response.ok) throw Error("Standing job save failed");
      const { job: saved } = z.object({ job }).parse(await response.json());
      if (signal.aborted) return;
      setView((current) =>
        current.kind === "ready"
          ? {
              kind: "ready",
              jobs: original
                ? current.jobs.map((row) => (row.id === original.id ? saved : row))
                : [...current.jobs, saved],
            }
          : current,
      );
      setEditor(null);
      setNotice("Job saved.");
    } catch {
      if (!signal.aborted) {
        if (action.kind === "save" && !action.original) {
          setEditor(null);
          setNotice("Couldn’t confirm the new job. Check the list before adding it again.");
          await load(signal);
        } else {
          setNotice(
            {
              run: "Couldn’t confirm the run. Try again.",
              save: "Couldn’t save the job. Try again.",
              delete: "Couldn’t confirm deletion. Try again.",
            }[action.kind],
          );
        }
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function refresh() {
    const signal = lifetime.current?.signal;
    if (signal && !signal.aborted) {
      setNotice("");
      void load(signal);
    }
  }

  return (
    <section className="card glass standing-job-settings" aria-labelledby="standingJobTitle">
      <h2 id="standingJobTitle">Standing jobs</h2>
      {view.kind === "ready" && (
        <>
          {view.jobs.length === 0 && <p>No standing jobs.</p>}
          {view.jobs.map((row) => (
            <div className="setting-row" key={row.id}>
              <div className="setting-text">
                <span className="setting-name">{row.instruction}</span>
                <span className="setting-hint">
                  <ScheduleSummary schedule={row.schedule} />
                </span>
                <span className="setting-hint">
                  {row.paused ? "Paused" : "Scheduled"} ·{" "}
                  {row.destination.kind === "new_chat" ? (
                    "New chat"
                  ) : (
                    <a href={`/doc-chats?chat=${row.destination.conversation_id}`}>Existing chat</a>
                  )}
                </span>
                <LastRun run={row.last_run} />
              </div>
              <div className="pref-act">
                <button
                  className="btn"
                  type="button"
                  disabled={busy || !!editor}
                  onClick={() => setEditor({ kind: "edit", job: row })}
                >
                  Edit
                </button>
                <button
                  className="btn"
                  type="button"
                  disabled={busy || !!editor}
                  onClick={() =>
                    void change({ kind: "save", original: row, value: { ...jobInput(row), paused: !row.paused } })
                  }
                >
                  {row.paused ? "Resume" : "Pause"}
                </button>
                <button
                  className="btn"
                  type="button"
                  disabled={busy || !!editor || row.last_run?.state === "queued"}
                  onClick={() => void change({ kind: "run", job: row })}
                >
                  Run now
                </button>
                <button
                  className="btn"
                  type="button"
                  disabled={busy || !!editor}
                  onClick={() => setEditor({ kind: "delete", job: row })}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
          {editor?.kind === "delete" ? (
            <div className="setting-row">
              <p>Delete the standing job “{editor.job.instruction}”?</p>
              <div className="pref-act">
                <button className="btn" type="button" disabled={busy} onClick={() => setEditor(null)}>
                  Cancel
                </button>
                <button
                  className="btn"
                  type="button"
                  disabled={busy}
                  onClick={() => void change({ kind: "delete", job: editor.job })}
                >
                  Delete job
                </button>
              </div>
            </div>
          ) : editor ? (
            <JobEditor
              original={editor.kind === "edit" ? editor.job : null}
              request={request}
              busy={busy}
              save={(value) =>
                void change({ kind: "save", original: editor.kind === "edit" ? editor.job : null, value })
              }
              cancel={() => setEditor(null)}
            />
          ) : (
            <div className="pref-act">
              <button className="btn" type="button" disabled={busy} onClick={() => setEditor({ kind: "new" })}>
                Add standing job
              </button>
              {view.jobs.length > 0 && (
                <button className="btn" type="button" disabled={busy} onClick={refresh}>
                  Refresh jobs
                </button>
              )}
            </div>
          )}
        </>
      )}
      {view.kind === "error" && (
        <button className="btn" type="button" onClick={refresh}>
          Retry standing jobs
        </button>
      )}
      <p role="status">
        {view.kind === "loading"
          ? "Loading standing jobs…"
          : view.kind === "error"
            ? "Couldn’t load standing jobs."
            : notice}
      </p>
    </section>
  );
}
