import { z } from "zod";

// The app's Content Security Policy blocks dynamic code evaluation.
z.config({ jitless: true });

export const claudeScopeSchema = z.enum(["mcp:read", "mcp:propose", "offline_access"]);
export type ClaudeScope = z.infer<typeof claudeScopeSchema>;

const timestamp = z.iso.datetime({ offset: true });
const connectionSchema = z.object({
  id: z.string().min(1),
  client: z.string().min(1),
  scopes: z.array(claudeScopeSchema),
  connected_at: timestamp,
  expires_at: timestamp,
});
const connectionsResponseSchema = z.object({
  connections: z.array(connectionSchema),
});

type Connection = z.infer<typeof connectionSchema>;
type ConnectionsHost = { request: typeof fetch };

const path = "/auth/claude-connections";
const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

export function claudePermissionDescription(scope: ClaudeScope): string {
  switch (scope) {
    case "mcp:read":
      return "Read your deals, clients, leads, vendors, and recent activity";
    case "mcp:propose":
      return "Propose saves for you to confirm in DoctorCRE (nothing saves without your confirmation)";
    case "offline_access":
      return "Stay connected for up to 30 days until you disconnect it in Settings";
  }
}

export function claudeScopeSummary(scopes: readonly ClaudeScope[]): string {
  const canRead = scopes.includes("mcp:read");
  const canPropose = scopes.includes("mcp:propose");
  if (canRead && canPropose) return "Read and propose saves";
  if (canRead) return "Read only";
  if (canPropose) return "Propose saves";
  return "Connected";
}

export function mountClaudeConnections(host: HTMLElement, options: ConnectionsHost) {
  const document = host.ownerDocument;
  const abort = new AbortController();
  let connections: Connection[] = [];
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
  heading.textContent = "Claude connections";
  heading.tabIndex = -1;
  const list = document.createElement("ul");
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", "Active Claude connections");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const refresh = makeButton("Refresh", () => {
    heading.focus();
    void read();
  });
  refresh.hidden = true;
  host.replaceChildren(heading, list, status, refresh);

  const setBusy = (value: boolean) => {
    busy = value;
    host.setAttribute("aria-busy", String(value));
    for (const button of host.querySelectorAll("button")) button.disabled = value;
  };

  function renderRows() {
    list.replaceChildren();
    for (const connection of connections) {
      const row = document.createElement("li");
      row.className = "setting-row";
      const details = document.createElement("div");
      details.className = "setting-text";
      const name = document.createElement("strong");
      name.className = "setting-name";
      name.textContent = connection.client;
      const hint = document.createElement("div");
      hint.className = "setting-hint";
      const connectedTime = document.createElement("time");
      connectedTime.dateTime = connection.connected_at;
      connectedTime.textContent = dateTime.format(new Date(connection.connected_at));
      const expiresTime = document.createElement("time");
      expiresTime.dateTime = connection.expires_at;
      expiresTime.textContent = dateTime.format(new Date(connection.expires_at));
      hint.append(`${claudeScopeSummary(connection.scopes)} · Connected `, connectedTime, " · Expires ", expiresTime);
      const disconnect = makeButton("Disconnect", () => ask(connection));
      details.append(name, hint);
      row.append(details, disconnect);
      list.append(row);
    }
  }

  async function read() {
    if (busy || abort.signal.aborted) return;
    setBusy(true);
    status.textContent = "Loading Claude connections…";
    refresh.hidden = true;
    try {
      const response = await options.request(path, { method: "GET", signal: abort.signal });
      if (!response.ok) throw Error("Claude connections unavailable");
      const json: unknown = await response.json();
      const result = connectionsResponseSchema.parse(json);
      if (abort.signal.aborted) return;
      connections = result.connections;
      renderRows();
      status.textContent = connections.length ? "" : "No active Claude connections";
    } catch {
      if (!abort.signal.aborted) {
        status.textContent = "Couldn't load Claude connections.";
        refresh.hidden = false;
      }
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }

  async function revoke(target: Connection) {
    if (busy || abort.signal.aborted) return;
    const endpoint = `${path}/${encodeURIComponent(target.id)}/revoke`;
    heading.focus();
    setBusy(true);
    status.textContent = "";
    refresh.hidden = true;
    try {
      const response = await options.request(endpoint, { method: "POST", signal: abort.signal });
      if (response.status !== 204 && response.status !== 404) throw Error("Could not disconnect");
      if (abort.signal.aborted) return;
      connections = connections.filter((row) => row.id !== target.id);
      renderRows();
      status.textContent = response.status === 404 ? "Already disconnected." : "Disconnected.";
    } catch {
      if (!abort.signal.aborted) {
        status.textContent = "Couldn't disconnect.";
        refresh.hidden = false;
      }
    } finally {
      if (!abort.signal.aborted) {
        setBusy(false);
        if (!refresh.hidden) refresh.focus();
      }
    }
  }

  function ask(target: Connection) {
    if (busy || confirmation || abort.signal.aborted) return;
    const dialog = document.createElement("dialog");
    dialog.className = "dialog sign-ins-confirm";
    const question = `Disconnect ${target.client}?`;
    dialog.setAttribute("aria-label", question);
    const prompt = document.createElement("h3");
    prompt.textContent = question;
    const note = document.createElement("p");
    note.className = "setting-hint";
    note.textContent = "Claude will stop accessing DoctorCRE until you connect it again.";
    const cancel = makeButton("Cancel", () => dialog.close());
    const confirm = makeButton("Disconnect", () => dialog.close("confirm"));
    confirm.classList.add("btn-danger");
    const actions = document.createElement("div");
    actions.className = "sign-ins-actions";
    actions.append(cancel, confirm);
    dialog.append(prompt, note, actions);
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
