import { z } from "zod";
import { claudePermissionDescription, claudeScopeSchema } from "./own-claude";

// The app's Content Security Policy blocks dynamic code evaluation.
z.config({ jitless: true });

const detailsSchema = z.object({
  partner: z.string().min(1),
  client: z.string().min(1),
  scopes: z.array(claudeScopeSchema).min(1),
  csrf_token: z.string().min(1),
});

const decisionSchema = z.object({
  redirect_to: z.string().min(1),
});

type ConsentDetails = z.infer<typeof detailsSchema>;
type ConsentOptions = {
  path: string;
  origin: string;
  request: typeof fetch;
  navigate(url: string): void;
};

const CLAUDE_WEB_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

export function isValidatedClaudeCallback(href: string, origin: string, accepted: boolean): boolean {
  const target = URL.parse(href);
  if (!target) return false;
  const webCallback = target.origin + target.pathname === CLAUDE_WEB_CALLBACK;
  const loopbackCallback =
    target.protocol === "http:" &&
    (target.hostname === "localhost" || target.hostname === "127.0.0.1") &&
    target.pathname === "/callback";
  if (!webCallback && !loopbackCallback) return false;
  if (target.searchParams.get("iss") !== origin) return false;
  if (!target.searchParams.get("state")) return false;
  if (accepted) return Boolean(target.searchParams.get("code")) && !target.searchParams.has("error");
  return target.searchParams.get("error") === "access_denied" && !target.searchParams.has("code");
}

function restartCopy(status: number): { heading: string; message: string } {
  if (status === 401) {
    return {
      heading: "Sign in to connect Claude",
      message: "Sign in to DoctorCRE, then start again from Claude.",
    };
  }
  if (status === 403) {
    return {
      heading: "Couldn’t verify this request",
      message: "Start again from Claude to connect DoctorCRE.",
    };
  }
  return {
    heading: "Connection request ended",
    message: "This connection request expired or was already used. Start again from Claude.",
  };
}

export function mountClaudeConsent(host: HTMLElement, options: ConsentOptions) {
  const document = host.ownerDocument;
  const abort = new AbortController();
  let busy = false;

  function makeCard(titleText: string) {
    const card = document.createElement("section");
    card.className = "card glass consent-card";
    card.setAttribute("aria-labelledby", "consentTitle");
    const eyebrow = document.createElement("p");
    eyebrow.className = "eyebrow";
    eyebrow.textContent = "DoctorCRE";
    const heading = document.createElement("h1");
    heading.id = "consentTitle";
    heading.textContent = titleText;
    card.append(eyebrow, heading);
    return card;
  }

  function showMessage(titleText: string, text: string, allowRefresh = false) {
    const card = makeCard(titleText);
    const status = document.createElement("p");
    status.className = "consent-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.textContent = text;
    card.append(status);
    if (allowRefresh) {
      const actions = document.createElement("div");
      actions.className = "consent-actions";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn";
      button.textContent = "Refresh";
      button.addEventListener("click", () => {
        void load();
      });
      actions.append(button);
      card.append(actions);
    }
    host.replaceChildren(card);
  }

  function showConsent(details: ConsentDetails) {
    const card = makeCard(`Connect ${details.client} to DoctorCRE`);
    const partnerLine = document.createElement("p");
    partnerLine.className = "consent-partner";
    const partnerName = document.createElement("strong");
    partnerName.textContent = details.partner;
    partnerLine.append("Signed in as ", partnerName);

    const permissionsBlock = document.createElement("div");
    permissionsBlock.className = "consent-permissions";
    const permissionsHeading = document.createElement("h2");
    permissionsHeading.textContent = "Permissions";
    const list = document.createElement("ul");
    list.setAttribute("role", "list");
    list.setAttribute("aria-label", "Permissions");
    for (const scope of details.scopes) {
      const item = document.createElement("li");
      item.textContent = claudePermissionDescription(scope);
      list.append(item);
    }
    permissionsBlock.append(permissionsHeading, list);

    const status = document.createElement("p");
    status.className = "consent-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");

    const actions = document.createElement("div");
    actions.className = "consent-actions";
    const approve = document.createElement("button");
    approve.type = "button";
    approve.className = "btn btn-primary";
    approve.textContent = "Approve";
    const decline = document.createElement("button");
    decline.type = "button";
    decline.className = "btn";
    decline.textContent = "Decline";
    actions.append(approve, decline);

    const setButtonsDisabled = (disabled: boolean) => {
      approve.disabled = disabled;
      decline.disabled = disabled;
    };

    const submit = async (accept: boolean) => {
      if (busy || abort.signal.aborted) return;
      busy = true;
      setButtonsDisabled(true);
      status.textContent = accept ? `Returning to ${details.client}…` : "Canceling…";
      try {
        const response = await options.request(options.path, {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: abort.signal,
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "x-carr-csrf": details.csrf_token,
          },
          body: JSON.stringify({ accept }),
        });
        if (abort.signal.aborted) return;
        if (response.status === 400 || response.status === 401 || response.status === 403) {
          const copy = restartCopy(response.status);
          showMessage(copy.heading, copy.message);
          return;
        }
        if (!response.ok) {
          busy = false;
          setButtonsDisabled(false);
          status.textContent = "DoctorCRE is temporarily unavailable. Try again in a moment.";
          return;
        }
        const payload: unknown = await response.json();
        const parsed = decisionSchema.safeParse(payload);
        if (!parsed.success || !isValidatedClaudeCallback(parsed.data.redirect_to, options.origin, accept)) {
          showMessage("Couldn’t finish connecting", "Start again from Claude to connect DoctorCRE.");
          return;
        }
        options.navigate(parsed.data.redirect_to);
      } catch {
        if (!abort.signal.aborted) {
          busy = false;
          setButtonsDisabled(false);
          status.textContent = "DoctorCRE is temporarily unavailable. Try again in a moment.";
        }
      }
    };

    approve.addEventListener("click", () => {
      void submit(true);
    });
    decline.addEventListener("click", () => {
      void submit(false);
    });

    card.append(partnerLine, permissionsBlock, actions, status);
    host.replaceChildren(card);
  }

  async function load() {
    if (busy || abort.signal.aborted) return;
    busy = true;
    showMessage("Connect Claude", "Checking connection request…");
    try {
      const response = await options.request(options.path, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: abort.signal,
        headers: { accept: "application/json" },
      });
      if (abort.signal.aborted) return;
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        const copy = restartCopy(response.status);
        showMessage(copy.heading, copy.message);
        return;
      }
      if (!response.ok) {
        showMessage(
          "DoctorCRE unavailable",
          "DoctorCRE is temporarily unavailable. Try again in a moment, or start again from Claude.",
          true,
        );
        return;
      }
      const payload: unknown = await response.json();
      const parsed = detailsSchema.safeParse(payload);
      if (!parsed.success) {
        showMessage("Connection request ended", "Start again from Claude to connect DoctorCRE.");
        return;
      }
      showConsent(parsed.data);
    } catch {
      if (!abort.signal.aborted) {
        showMessage(
          "DoctorCRE unavailable",
          "DoctorCRE is temporarily unavailable. Try again in a moment, or start again from Claude.",
          true,
        );
      }
    } finally {
      busy = false;
    }
  }

  void load();
  return {
    dispose() {
      abort.abort();
      host.replaceChildren();
    },
  };
}

const root = document.querySelector("[data-claude-consent]");
if (root instanceof HTMLElement) {
  mountClaudeConsent(root, {
    path: location.pathname + location.search,
    origin: location.origin,
    request: (path, init) => fetch(path, init),
    navigate: (url) => location.replace(url),
  });
}
