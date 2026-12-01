import { deviceTextDraft } from "../device-text";
import type { DocLinkRequest } from "../doc-link";
import type { PrivateReplyDraft } from "./draft-edits.ts";
import { fixtureInboxRpc } from "./fixture.tsx";
import { inboxRefusal, markHomeReady, mountInbox } from "./home.tsx";
import { createInboxClient } from "./inbox.tsx";

type Rpc = (name: string, args: unknown, signal?: AbortSignal) => Promise<unknown>;
type McpResult = { kind: string; status?: number; isError?: boolean; payload?: unknown };
const sibling = (path: string) => import(/* runtime module beside ui-inbox.js */ new URL(path, import.meta.url).href);

export async function bootInbox(host: HTMLElement) {
  const legacy = new Set([
    "homeCallTasks",
    "homeEmailFollowups",
    "homeOverdueReviews",
    "homeBrief",
    "homeMeetingReviews",
    "homeMissingNextStep",
    "homeCalendar",
    "homeMeetings",
    "homeCallOutcomes",
    "homeInvoices",
    "homeIntroductions",
    "homeContactReasons",
    "homeLeads",
    "dealAttention",
    "dealFlags",
    "homeEmailActivity",
    "homeReplyOutcomes",
  ]);
  const migrate = () => {
    if (location.pathname !== "/" || !legacy.has(location.hash.slice(1))) return false;
    if (document.documentElement.hasAttribute("data-home-today-from-engine")) {
      history.replaceState(history.state, "", location.pathname + location.search);
      return false;
    }
    location.replace(`/review-workflows${location.search}${location.hash}`);
    return true;
  };
  if (migrate()) return;
  addEventListener("hashchange", migrate);
  try {
    const { resolveDealroomBoot } = await sibling("./boot-mode.js");
    let rpc: Rpc = fixtureInboxRpc();
    let privateDraft: PrivateReplyDraft | undefined;
    let docLinkRequest: DocLinkRequest | undefined;
    let badgeClient:
      | {
          updatesCount(): Promise<{ unread_count: number }>;
          notificationFeed(args?: unknown): Promise<unknown>;
        }
      | undefined;
    let isSessionRevoked = () => false;
    const boot = resolveDealroomBoot(location);
    let actor: "joe" | "dell" | null = null;
    if (boot.mode === "fixture") actor = boot.options?.selfActor === "dell" ? "dell" : "joe";
    if (boot.mode === "live") {
      const [{ privateSession }, { createMcpRequests }] = await Promise.all([
        sibling("./private-session.js"),
        sibling("./mcp-requests.mjs"),
      ]);
      const session = privateSession();
      const verified = await session.verify();
      isSessionRevoked = () => Boolean(session.revoked);
      const slug: unknown = verified?.actor?.slug;
      actor = slug === "joe" || slug === "dell" ? slug : null;
      privateDraft = (id) => deviceTextDraft(session.revoked || typeof slug !== "string" ? "" : slug, "home-reply", id);
      if (session.engineSignIn) docLinkRequest = session.fetch;
      const request = createMcpRequests();
      rpc = async (name, args, signal) => {
        const result: McpResult = await request(name, args, { signal, timeoutMs: 10000 });
        if (result.kind !== "payload") {
          const status = result.status;
          if (name === "decide-engine-home-proposal" && status !== undefined && status >= 400 && status < 500) {
            const payload = result.payload && typeof result.payload === "object" ? result.payload : {};
            throw Object.assign(Error("Suggestion refused."), { payload: { ...payload, http_status: status } });
          }
          throw Error("Server confirmation unavailable.");
        }
        if (result.isError) {
          const code =
            result.payload && typeof result.payload === "object" && "error" in result.payload
              ? result.payload.error
              : null;
          throw Object.assign(Error(inboxRefusal(code)), { payload: result.payload });
        }
        return result.payload;
      };
      if (!session.revoked) {
        badgeClient = {
          async updatesCount() {
            const response = await session.fetch("/api/engine/updates/count", {
              headers: { accept: "application/json" },
              signal: AbortSignal.timeout(10_000),
            });
            if (!response.ok) throw Error("Updates count unavailable.");
            const payload: unknown = await response.json();
            if (
              !payload ||
              typeof payload !== "object" ||
              !("unread_count" in payload) ||
              typeof payload.unread_count !== "number" ||
              !Number.isSafeInteger(payload.unread_count) ||
              payload.unread_count < 0
            )
              throw Error("Invalid update count.");
            return { unread_count: payload.unread_count };
          },
          notificationFeed: (args: unknown = {}) => rpc("notification-feed", args),
        };
      }
    }
    if (location.pathname === "/" && badgeClient && !isSessionRevoked()) {
      await sibling("./app-shell.js");
      void sibling("./shell.js")
        .then(({ mountNotificationBadge }) => (!isSessionRevoked() ? mountNotificationBadge(badgeClient) : undefined))
        .catch(() => {});
    }
    mountInbox(host, createInboxClient(rpc), docLinkRequest, privateDraft, actor);
  } catch {
    host.replaceChildren();
    const notice = document.createElement("p");
    notice.setAttribute("role", "alert");
    notice.textContent = "Inbox unavailable. Sign in or refresh to try again.";
    const link = document.createElement("a");
    link.href = "/auth/login";
    link.textContent = "Sign in";
    host.append(notice, link);
    if (location.pathname === "/") markHomeReady(host);
  }
}
