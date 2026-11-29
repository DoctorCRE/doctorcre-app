import { z } from "zod";

// Link data is parsed on pages with a content security policy that blocks eval.
z.config({ jitless: true });

const path = "/api/engine/doc/link";

export const docLinkMessages = {
  not_set_up: "Doc isn't set up on your Mac yet.",
  mac_off: "Doc answers when your Mac is on.",
  signed_out: "On the Mac that runs Doc, sign in again to the AI app Doc was set up with.",
  unavailable: "Doc cannot start chat on your Mac right now.",
  plan_limited: "Doc is paused until your model's plan resets.",
  ready: "Doc is ready on your Mac.",
} as const;

export type DocLinkStatus = keyof typeof docLinkMessages;
export const docProvider = z.enum(["claude", "codex", "grok", "gemini"]);
export type DocProvider = z.infer<typeof docProvider>;
export const providerNames: Record<DocProvider, string> = {
  claude: "Claude Code",
  codex: "Codex",
  grok: "Grok",
  gemini: "Gemini",
};
export const docEffort = z.enum(["minimal", "low", "medium", "high", "xhigh", "max"]);
const docChoice = z.object({ provider: docProvider, model: z.string().nullable(), effort: docEffort.nullable() });
export const docChoices = z.object({ first: docChoice, second: docChoice.nullable() });
const docPicker = z.object({
  choice: docChoices,
  providers: z.array(
    z.object({
      provider: docProvider,
      readiness: z.enum(["ready", "signed_out", "plan_limited"]).nullable(),
      models: z.array(z.object({ id: z.string(), label: z.string(), efforts: z.array(docEffort) })),
    }),
  ),
});
export type DocChoice = z.infer<typeof docChoice>;
export type DocPicker = z.infer<typeof docPicker>;
export type DocLink = {
  status: DocLinkStatus;
  backend: DocProvider | null;
  resetsAt?: string;
  reason?: string;
  picker?: DocPicker;
};

const codeStatuses: Record<string, DocLinkStatus> = {
  doc_not_set_up: "not_set_up",
  doc_mac_off: "mac_off",
  doc_signed_out: "signed_out",
  doc_unavailable: "unavailable",
  doc_plan_limit: "plan_limited",
  doc_ready: "ready",
};

function statusForCode(code: unknown): DocLinkStatus | undefined {
  return typeof code === "string" && Object.hasOwn(codeStatuses, code) ? codeStatuses[code] : undefined;
}

export function docLinkMessage(status: DocLinkStatus, backend: DocProvider | null, resetsAt?: string | null) {
  const reset = resetsAt ? Date.parse(resetsAt) : NaN;
  const model = backend ? providerNames[backend] : null;
  if (status === "plan_limited" && Number.isFinite(reset)) {
    const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(reset);
    return `Doc is paused until your ${model ?? "model's"} plan resets at ${time}.`;
  }
  if (model && status === "signed_out") return `Sign in to ${model} on your Mac.`;
  if (model && status === "plan_limited") return `Doc is paused until your ${model} plan resets.`;
  return docLinkMessages[status];
}

export function waitingMessage(
  text: string | null,
  code: string | null | undefined,
  backend: DocProvider | null,
  resetsAt?: string | null,
) {
  const status = statusForCode(code);
  if (status === "ready") return text;
  if (status === "unavailable") return text || docLinkMessage(status, backend);
  if (status) return docLinkMessage(status, backend, resetsAt);
  if (text === "Sign in to Claude Code on your Mac.") return docLinkMessage("signed_out", backend);
  if (text === "Doc is paused until your Claude plan resets.") return docLinkMessage("plan_limited", backend, resetsAt);
  return text;
}

export type DocLinkRequest = (path: string, init: RequestInit) => Promise<Response>;

function isDocLinkStatus(value: unknown): value is DocLinkStatus {
  return typeof value === "string" && Object.hasOwn(docLinkMessages, value);
}

export async function requestDocLink(
  request: DocLinkRequest,
  method: "GET" | "POST",
  suffix = "",
  signal?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(10_000);
  const response = await request(path + suffix, {
    method,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw Error("Doc link unavailable");
  return response;
}

export async function readDocLinkStatus(request: DocLinkRequest, signal?: AbortSignal): Promise<DocLink | null> {
  try {
    const response = await requestDocLink(request, "GET", "", signal);
    const data: unknown = await response.json();
    if (!data || typeof data !== "object") return null;
    const status =
      statusForCode("readiness_code" in data ? data.readiness_code : null) ??
      ("status" in data && isDocLinkStatus(data.status) ? data.status : undefined);
    if (!status) return null;
    const backend =
      docProvider.safeParse("provider" in data ? data.provider : "backend" in data ? data.backend : null).data ?? null;
    const resetsAt = "resets_at" in data && typeof data.resets_at === "string" ? data.resets_at : null;
    const reason = status === "unavailable" && "reason" in data && typeof data.reason === "string" ? data.reason : null;
    const picker = docPicker.safeParse(data).data;
    return { status, backend, ...(reason && { reason }), ...(resetsAt && { resetsAt }), ...(picker && { picker }) };
  } catch {
    return null;
  }
}
