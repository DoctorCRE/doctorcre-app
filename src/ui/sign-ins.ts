import { z } from "zod";

const timestamp = z.iso.datetime({ offset: true });
const responseSchema = z.object({
  sessions: z.array(
    z.object({
      id: z.string().min(1),
      label: z.string().min(1),
      last_seen_at: timestamp.nullable(),
      signed_in_at: timestamp,
      current: z.boolean(),
    }),
  ),
});

type Session = z.infer<typeof responseSchema>["sessions"][number];
type Revocation = { kind: "one"; id: string; label: string } | { kind: "others"; count: number };
type SignInHost = { request: typeof fetch; signOutCurrent(event: MouseEvent): void };

const path = "/auth/sessions";
const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });
const lastUse = (row: Session) => (row.last_seen_at ? Date.parse(row.last_seen_at) : -Infinity);

export function mountSignIns(host: HTMLElement, options: SignInHost) {
  const document = host.ownerDocument;
  const abort = new AbortController();
  let sessions: Session[] = [];
  let busy = false;
  let confirmation: HTMLDialogElement | undefined;

  const makeButton = (text: string, action: (event: MouseEvent) => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn";
    button.textContent = text;
    button.addEventListener("click", action);
    return button;
  };
  const heading = document.createElement("h2");
  heading.textContent = "Sign-ins";
  heading.tabIndex = -1;
  const list = document.createElement("ul");
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", "Active sign-ins");
  const others = makeButton("Sign out everywhere else", () => {
    const count = sessions.filter(({ current }) => !current).length;
    if (count) ask({ kind: "others", count });
  });
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const refresh = makeButton("Refresh", () => {
    heading.focus();
    void read();
  });
  refresh.hidden = true;
  others.hidden = true;
  host.replaceChildren(heading, list, others, status, refresh);

  const setBusy = (value: boolean) => {
    busy = value;
    host.setAttribute("aria-busy", String(value));
    for (const button of host.querySelectorAll("button")) button.disabled = value;
  };

  function renderRows() {
    list.replaceChildren();
    for (const session of sessions) {
      const row = document.createElement("li");
      row.className = "setting-row";
      const details = document.createElement("div");
      const name = document.createElement("strong");
      name.className = "setting-name";
      name.textContent = session.label;
      const usage = document.createElement("div");
      usage.className = "setting-hint";
      const time = document.createElement("time");
      time.dateTime = session.last_seen_at ?? session.signed_in_at;
      time.textContent = dateTime.format(new Date(time.dateTime));
      usage.append(session.last_seen_at ? "Last used " : "Last used unknown · Signed in ", time);
      const signOut = makeButton("Sign out", (event) => {
        if (session.current) options.signOutCurrent(event);
        else ask({ kind: "one", id: session.id, label: session.label });
      });
      details.append(name);
      if (session.current) {
        const current = document.createElement("span");
        current.className = "sign-ins-current";
        current.textContent = "This device";
        details.append(current);
      }
      details.append(usage);
      row.append(details, signOut);
      list.append(row);
    }
    others.hidden = !sessions.some(({ current }) => !current);
  }

  async function read() {
    if (busy || abort.signal.aborted) return;
    setBusy(true);
    status.textContent = "Loading sign-ins…";
    refresh.hidden = true;
    try {
      const response = await options.request(path, { method: "GET", signal: abort.signal });
      if (!response.ok) throw Error("Session list unavailable");
      const json: unknown = await response.json();
      const result = responseSchema.parse(json);
      if (abort.signal.aborted) return;
      sessions = result.sessions.sort((a, b) => lastUse(b) - lastUse(a));
      renderRows();
      status.textContent = sessions.length ? "" : "No active sign-ins";
    } catch {
      if (!abort.signal.aborted) {
        status.textContent = "Couldn't load sign-ins.";
        refresh.hidden = false;
      }
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }

  async function revoke(target: Revocation) {
    if (busy || abort.signal.aborted) return;
    const endpoint =
      target.kind === "one" ? `${path}/${encodeURIComponent(target.id)}/revoke` : `${path}/revoke-others`;
    heading.focus();
    setBusy(true);
    status.textContent = "";
    refresh.hidden = true;
    try {
      const response = await options.request(endpoint, { method: "POST", signal: abort.signal });
      if (!response.ok) throw Error("Could not revoke");
      if (abort.signal.aborted) return;
      sessions = sessions.filter((row) => (target.kind === "one" ? row.id !== target.id : row.current));
      renderRows();
      status.textContent = "Signed out.";
    } catch {
      if (!abort.signal.aborted) {
        status.textContent = "Couldn't sign out.";
        refresh.hidden = false;
      }
    } finally {
      if (!abort.signal.aborted) {
        setBusy(false);
        if (!refresh.hidden) refresh.focus();
      }
    }
  }

  function ask(target: Revocation) {
    if (busy || confirmation || abort.signal.aborted) return;
    const dialog = document.createElement("dialog");
    dialog.className = "dialog sign-ins-confirm";
    const question =
      target.kind === "one"
        ? `Sign out of ${target.label}?`
        : `Sign out of ${target.count} other ${target.count === 1 ? "device" : "devices"}?`;
    dialog.setAttribute("aria-label", question);
    const prompt = document.createElement("h3");
    prompt.textContent = question;
    const cancel = makeButton("Cancel", () => dialog.close());
    const confirm = makeButton("Sign out", () => dialog.close("confirm"));
    confirm.classList.add("btn-danger");
    const actions = document.createElement("div");
    actions.className = "sign-ins-actions";
    actions.append(cancel, confirm);
    dialog.append(prompt, actions);
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (confirmation !== dialog) return;
      confirmation = undefined;
      if (dialog.returnValue === "confirm") void revoke(target);
    });
    confirmation = dialog;
    host.append(dialog);
    dialog.showModal();
    cancel.focus();
  }

  void read();
  return {
    dispose() {
      abort.abort();
      const dialog = confirmation;
      confirmation = undefined;
      dialog?.close();
      host.replaceChildren();
      host.removeAttribute("aria-busy");
    },
  };
}
