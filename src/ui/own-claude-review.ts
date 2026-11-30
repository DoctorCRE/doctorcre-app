import { z } from "zod";

// The app's Content Security Policy blocks dynamic code evaluation.
z.config({ jitless: true });

const sessionSchema = z.object({
  actor: z.object({
    slug: z.string().min(1),
    display: z.string().min(1),
  }),
  csrf_token: z.string().min(1),
});

const evidenceItemSchema = z.object({
  kind: z.enum(["deal", "step", "critical_date", "payment"]),
  id: z.string().min(1),
  label: z.string(),
  href: z.string().min(1),
});

const replaceProofSchema = z.object({
  next_step_id: z.string().min(1),
  change_id: z.number().int().nonnegative(),
});

const completeProofSchema = z.object({
  next_step_id: z.string().min(1),
  base_version: z.number().int().nonnegative(),
});

const proposalActionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("add_deal_note"),
    deal_id: z.string().min(1),
    text: z.string(),
  }),
  z.object({
    kind: z.literal("set_next_step"),
    deal_id: z.string().min(1),
    what: z.string(),
    due_on: z.string().nullable(),
    seen_current_step: replaceProofSchema.nullable(),
    seen_call_follow_up: replaceProofSchema.nullable(),
  }),
  z.object({
    kind: z.literal("complete_deal_actions"),
    deal_id: z.string().min(1),
    ordinary_step: completeProofSchema.nullable(),
    post_call_actions: z.array(completeProofSchema).max(1),
    outcome: z.string().optional(),
  }),
  z.object({
    kind: z.literal("add_critical_date"),
    deal_id: z.string().min(1),
    kind_label: z.string(),
    due_on: z.string(),
    source: z.string(),
    note: z.string().optional(),
  }),
  z.object({
    kind: z.literal("mark_paid"),
    deal_id: z.string().min(1),
    commission_id: z.string().min(1),
    base_version: z.number().int().positive().nullable(),
    received_on: z.string(),
  }),
]);

const paymentDetailsSchema = z.object({
  commission_id: z.string().min(1),
  invoiced_on: z.string().nullable(),
  amount: z.string().nullable(),
  href: z.string().min(1),
});

const savedResultSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum(["activity", "next_step", "critical_date", "payment"]),
    id: z.string().min(1),
    href: z.string().min(1),
  }),
  z.object({
    kind: z.literal("complete_deal_actions"),
    id: z.string().min(1),
    href: z.string().min(1),
    completed: z.array(
      z.object({
        next_step_id: z.string().min(1),
        change_id: z.number().int().positive(),
      }),
    ),
  }),
]);

const pendingReviewSchema = z.object({
  status: z.literal("pending"),
  proposal_id: z.string().min(1),
  can_decide: z.literal(true),
  record: evidenceItemSchema,
  action: proposalActionSchema,
  evidence: z.array(evidenceItemSchema).min(1),
  step_evidence: z.array(evidenceItemSchema),
  effects: z.array(z.string()),
  expires_at: z.string().min(1),
  save_key: z.string().min(1),
  payment: paymentDetailsSchema.optional(),
});

const savedStateSchema = z.object({
  status: z.literal("saved"),
  proposal_id: z.string().min(1),
  confirmed_at: z.string().optional(),
  result: savedResultSchema.optional(),
});

const terminalRefusalRecordSchema = z.object({
  kind: z.literal("deal"),
  id: z.string().min(1),
  href: z.string().min(1),
});

const terminalStateSchema = z.object({
  status: z.enum(["denied", "expired", "revoked", "stale", "refused", "unavailable"]),
  proposal_id: z.string().min(1),
  reason: z.string().optional(),
  record: terminalRefusalRecordSchema.optional(),
});

const reviewResponseSchema = z.discriminatedUnion("status", [
  pendingReviewSchema,
  savedStateSchema.extend({ can_decide: z.literal(false) }),
  terminalStateSchema.extend({ can_decide: z.literal(false) }),
]);

const decisionResponseSchema = z.discriminatedUnion("status", [savedStateSchema, terminalStateSchema]);

type Session = z.infer<typeof sessionSchema>;
type EvidenceItem = z.infer<typeof evidenceItemSchema>;
type ProposalAction = z.infer<typeof proposalActionSchema>;
type PendingReview = z.infer<typeof pendingReviewSchema>;
type SavedState = z.infer<typeof savedStateSchema>;
type TerminalState = z.infer<typeof terminalStateSchema>;

type ReviewOptions = {
  path: string;
  search: string;
  origin: string;
  request: typeof fetch;
};

type PillState = "healthy" | "attention" | "urgent" | "unknown" | "still";

const dateTimeFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });
const calendarDateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const currencyFormat = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function sameOriginHref(href: string, origin: string): string | null {
  const target = URL.parse(href, origin);
  if (!target || target.origin !== origin) return null;
  if (target.protocol !== "https:" && target.protocol !== "http:") return null;
  return target.pathname + target.search + target.hash;
}

function extractProposalId(path: string): string | null {
  const match = /^\/claude\/review\/([^/]+)$/.exec(path);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

function formatDateTime(iso: string): string {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? dateTimeFormat.format(new Date(parsed)) : iso;
}

function formatCalendarDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return value;
  }
  return calendarDateFormat.format(date);
}

function formatCurrency(value: string): string {
  if (!/^-?\d+(?:\.\d+)?$/.test(value.trim())) return value;
  const amount = Number(value);
  return Number.isFinite(amount) ? currencyFormat.format(amount) : value;
}

function actionHeading(kind: ProposalAction["kind"]): string {
  switch (kind) {
    case "add_deal_note":
      return "Add deal note";
    case "set_next_step":
      return "Update next step";
    case "complete_deal_actions":
      return "Complete deal actions";
    case "add_critical_date":
      return "Add critical date";
    case "mark_paid":
      return "Mark invoice paid";
  }
}

function evidenceKindLabel(kind: EvidenceItem["kind"]): string {
  switch (kind) {
    case "deal":
      return "Deal";
    case "step":
      return "Step";
    case "critical_date":
      return "Critical date";
    case "payment":
      return "Invoice";
  }
}

function refusalExplanation(reason: string | undefined): string {
  switch (reason) {
    case "version_conflict":
      return "The deal’s open steps changed after Claude prepared this update.";
    case "open_step_exists":
      return "Another open next step was added after Claude prepared this update.";
    case "invoice_not_unpaid":
      return "This invoice is no longer unpaid.";
    default:
      return "The record changed or could not accept this update as proposed.";
  }
}

function makeStatusPill(document: Document, label: string, state: PillState): HTMLElement {
  const pill = document.createElement("span");
  pill.className = "status";
  pill.dataset.state = state;
  const orb = document.createElement("span");
  orb.className = "orb";
  orb.dataset.state = state;
  orb.setAttribute("aria-hidden", "true");
  pill.append(orb, label);
  return pill;
}

function makeLinkOrText(
  document: Document,
  label: string,
  href: string | undefined,
  origin: string,
  className?: string,
): HTMLElement {
  const safe = href ? sameOriginHref(href, origin) : null;
  if (safe) {
    const link = document.createElement("a");
    if (className) link.className = className;
    link.href = safe;
    link.textContent = label;
    return link;
  }
  const span = document.createElement("span");
  span.textContent = label;
  return span;
}

function appendField(document: Document, list: HTMLDListElement, label: string, value: Node | string) {
  const wrapper = document.createElement("div");
  wrapper.className = "review-field";
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  if (typeof value === "string") dd.textContent = value;
  else dd.append(value);
  wrapper.append(dt, dd);
  list.append(wrapper);
}

function makeQuote(document: Document, text: string): HTMLElement {
  const quote = document.createElement("blockquote");
  quote.className = "review-quote";
  quote.textContent = text;
  return quote;
}

function makeStepRow(
  document: Document,
  slotLabel: string,
  proof: { id: string; version: number } | null,
  stepMap: Map<string, EvidenceItem>,
  origin: string,
): HTMLLIElement {
  const row = document.createElement("li");
  const main = document.createElement("div");
  main.className = "review-item-main";
  const tag = document.createElement("span");
  tag.className = "review-tag";
  tag.textContent = slotLabel;
  main.append(tag);

  if (!proof) {
    const empty = document.createElement("span");
    empty.textContent = "None open when reviewed";
    main.append(empty);
    row.append(main);
    return row;
  }

  const evidence = stepMap.get(proof.id);
  const label = evidence?.label || "Reviewed step";
  main.append(makeLinkOrText(document, label, evidence?.href, origin, "review-record-link"));

  const version = document.createElement("span");
  version.className = "review-version";
  version.textContent = `Version ${proof.version}`;
  row.append(main, version);
  return row;
}

function renderActionSection(document: Document, review: PendingReview, origin: string): HTMLElement {
  const section = document.createElement("section");
  section.className = "review-section";
  const heading = document.createElement("h2");
  heading.textContent = "Proposed update";
  section.append(heading);

  const fields = document.createElement("dl");
  fields.className = "review-fields";
  const stepMap = new Map(review.step_evidence.map((item) => [item.id, item]));
  const { action } = review;

  switch (action.kind) {
    case "add_deal_note":
      appendField(document, fields, "Note", makeQuote(document, action.text));
      section.append(fields);
      break;

    case "set_next_step": {
      appendField(document, fields, "Next step", action.what);
      appendField(document, fields, "Due date", action.due_on ? formatCalendarDate(action.due_on) : "No due date");
      section.append(fields);

      const reviewedHeading = document.createElement("h2");
      reviewedHeading.textContent = "Reviewed steps";
      const list = document.createElement("ul");
      list.className = "review-list";
      list.setAttribute("role", "list");
      list.setAttribute("aria-label", "Reviewed steps");
      list.append(
        makeStepRow(
          document,
          "Current next step",
          action.seen_current_step
            ? { id: action.seen_current_step.next_step_id, version: action.seen_current_step.change_id }
            : null,
          stepMap,
          origin,
        ),
        makeStepRow(
          document,
          "Call follow-up",
          action.seen_call_follow_up
            ? { id: action.seen_call_follow_up.next_step_id, version: action.seen_call_follow_up.change_id }
            : null,
          stepMap,
          origin,
        ),
      );
      section.append(reviewedHeading, list);
      break;
    }

    case "complete_deal_actions": {
      const list = document.createElement("ul");
      list.className = "review-list";
      list.setAttribute("role", "list");
      list.setAttribute("aria-label", "Actions to complete");
      if (action.ordinary_step) {
        list.append(
          makeStepRow(
            document,
            "Current next step",
            { id: action.ordinary_step.next_step_id, version: action.ordinary_step.base_version },
            stepMap,
            origin,
          ),
        );
      }
      for (const followUp of action.post_call_actions) {
        list.append(
          makeStepRow(
            document,
            "Call follow-up",
            { id: followUp.next_step_id, version: followUp.base_version },
            stepMap,
            origin,
          ),
        );
      }
      section.append(list);
      if (action.outcome) {
        appendField(document, fields, "Completion outcome", makeQuote(document, action.outcome));
        section.append(fields);
      }
      break;
    }

    case "add_critical_date":
      appendField(document, fields, "Date type", action.kind_label);
      appendField(document, fields, "Due date", formatCalendarDate(action.due_on));
      appendField(document, fields, "Source", action.source);
      if (action.note) appendField(document, fields, "Note", makeQuote(document, action.note));
      section.append(fields);
      break;

    case "mark_paid": {
      const invoiceEvidence = review.evidence.find(
        (item) => item.kind === "payment" && item.id === action.commission_id,
      );
      const invoiceLabel = invoiceEvidence?.label || "Selected invoice";
      const invoiceHref = review.payment?.href ?? invoiceEvidence?.href;
      appendField(
        document,
        fields,
        "Selected invoice",
        makeLinkOrText(document, invoiceLabel, invoiceHref, origin, "review-record-link"),
      );
      appendField(
        document,
        fields,
        "Invoice amount",
        review.payment?.amount ? formatCurrency(review.payment.amount) : "Not listed",
      );
      appendField(
        document,
        fields,
        "Invoice date",
        review.payment?.invoiced_on ? formatCalendarDate(review.payment.invoiced_on) : "Not listed",
      );
      appendField(document, fields, "Received date", formatCalendarDate(action.received_on));
      appendField(
        document,
        fields,
        "Invoice version",
        action.base_version !== null ? `Version ${action.base_version}` : "Initial version",
      );
      section.append(fields);
      break;
    }
  }

  return section;
}

export function mountClaudeReview(host: HTMLElement, options: ReviewOptions) {
  const document = host.ownerDocument;
  const abort = new AbortController();
  let busy = false;

  function makeCard(titleText: string, pill?: { label: string; state: PillState }) {
    const card = document.createElement("section");
    card.className = "card glass review-card";
    card.setAttribute("aria-labelledby", "reviewTitle");

    const header = document.createElement("div");
    header.className = "review-header";
    const textWrap = document.createElement("div");
    textWrap.className = "review-header-text";
    const eyebrow = document.createElement("p");
    eyebrow.className = "eyebrow";
    eyebrow.textContent = "DoctorCRE";
    const heading = document.createElement("h1");
    heading.id = "reviewTitle";
    heading.textContent = titleText;
    textWrap.append(eyebrow, heading);
    header.append(textWrap);
    if (pill) header.append(makeStatusPill(document, pill.label, pill.state));
    card.append(header);
    return card;
  }

  function showMessage(
    titleText: string,
    message: string,
    extra: {
      pill?: { label: string; state: PillState };
      allowRefresh?: boolean;
      link?: { label: string; href: string };
    } = {},
  ) {
    const card = makeCard(titleText, extra.pill);
    const status = document.createElement("p");
    status.className = "review-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.textContent = message;
    card.append(status);

    const actions = document.createElement("div");
    actions.className = "review-actions";
    if (extra.link) {
      const safe = sameOriginHref(extra.link.href, options.origin);
      if (safe) {
        const anchor = document.createElement("a");
        anchor.className = "btn btn-primary";
        anchor.href = safe;
        anchor.textContent = extra.link.label;
        actions.append(anchor);
      }
    }
    if (extra.allowRefresh) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn";
      button.textContent = "Refresh";
      button.addEventListener("click", () => {
        void load();
      });
      actions.append(button);
    }
    if (actions.childElementCount > 0) card.append(actions);
    host.replaceChildren(card);
  }

  function showUnavailable() {
    showMessage("Update unavailable", "This proposed update is not available.", {
      pill: { label: "Unavailable", state: "unknown" },
    });
  }

  function showSignInRequired() {
    const loginHref = `/auth/login?return_to=${encodeURIComponent(options.path)}`;
    showMessage("Sign in to DoctorCRE", "Sign in to review or confirm this proposed update.", {
      pill: { label: "Sign in", state: "attention" },
      link: { label: "Sign in", href: loginHref },
    });
  }

  function showSaved(saved: SavedState) {
    const card = makeCard("Update saved", { label: "Saved", state: "healthy" });
    if (saved.confirmed_at) {
      const meta = document.createElement("p");
      meta.className = "review-meta";
      const time = document.createElement("time");
      time.dateTime = saved.confirmed_at;
      time.textContent = formatDateTime(saved.confirmed_at);
      meta.append("Confirmed ", time);
      card.append(meta);
    }

    const status = document.createElement("p");
    status.className = "review-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");

    const { result } = saved;
    if (!result) {
      status.textContent = "This update was saved, but its record details are no longer available to your account.";
      card.append(status);
      host.replaceChildren(card);
      return;
    }

    let linkLabel = "Open deal";
    switch (result.kind) {
      case "activity":
        status.textContent = "Saved note to deal activity.";
        break;
      case "next_step":
        status.textContent = "Saved the new next step on the deal.";
        break;
      case "complete_deal_actions":
        status.textContent = `Completed ${result.completed.length} ${result.completed.length === 1 ? "action" : "actions"} on the deal.`;
        break;
      case "critical_date":
        status.textContent = "Added the critical date on the deal.";
        break;
      case "payment":
        status.textContent = "Marked the invoice paid.";
        linkLabel = "Open invoices";
        break;
    }
    card.append(status);

    const safeHref = sameOriginHref(result.href, options.origin);
    if (safeHref) {
      const actions = document.createElement("div");
      actions.className = "review-actions";
      const link = document.createElement("a");
      link.className = "btn btn-primary";
      link.href = safeHref;
      link.textContent = linkLabel;
      actions.append(link);
      card.append(actions);
    }
    host.replaceChildren(card);
  }

  function showTerminal(terminal: TerminalState) {
    const dealLink = terminal.record ? { label: "Open deal", href: terminal.record.href } : undefined;
    switch (terminal.status) {
      case "denied":
        showMessage("Update declined", "You declined this proposed update. Nothing was changed in DoctorCRE.", {
          pill: { label: "Declined", state: "still" },
        });
        return;
      case "expired":
        showMessage(
          "Review link expired",
          "This proposed update expired before it was confirmed. Nothing was saved. Ask Claude to propose it again if you still want to make the change.",
          { pill: { label: "Expired", state: "attention" } },
        );
        return;
      case "revoked":
        showMessage(
          "Claude connection disconnected",
          "The Claude connection that prepared this update is no longer active. Nothing was saved.",
          { pill: { label: "Disconnected", state: "attention" } },
        );
        return;
      case "stale":
        showMessage(
          "Record changed before saving",
          `${refusalExplanation(terminal.reason)} Nothing was saved. Ask Claude to check the latest record and propose a fresh update.`,
          {
            pill: { label: "Changed", state: "attention" },
            ...(dealLink && { link: dealLink }),
          },
        );
        return;
      case "refused":
        showMessage("Update could not be saved", `${refusalExplanation(terminal.reason)} Nothing was saved.`, {
          pill: { label: "Not saved", state: "urgent" },
          ...(dealLink && { link: dealLink }),
        });
        return;
      case "unavailable":
        showUnavailable();
        return;
    }
  }

  function showPending(review: PendingReview, session: Session) {
    const card = makeCard(actionHeading(review.action.kind), { label: "Pending confirmation", state: "attention" });

    const meta = document.createElement("p");
    meta.className = "review-meta";
    const partnerName = document.createElement("strong");
    partnerName.textContent = session.actor.display;
    const expiresTime = document.createElement("time");
    expiresTime.dateTime = review.expires_at;
    expiresTime.textContent = formatDateTime(review.expires_at);
    meta.append("Signed in as ", partnerName, " · Expires ", expiresTime);

    const recordSection = document.createElement("section");
    recordSection.className = "review-section";
    const recordHeading = document.createElement("h2");
    recordHeading.textContent = "Record";
    const recordBox = document.createElement("div");
    recordBox.className = "review-record";
    const recordMain = document.createElement("div");
    recordMain.className = "review-item-main";
    const dealTag = document.createElement("span");
    dealTag.className = "review-tag";
    dealTag.textContent = "Deal";
    recordMain.append(
      dealTag,
      makeLinkOrText(document, review.record.label, review.record.href, options.origin, "review-record-link"),
    );
    recordBox.append(recordMain);
    recordSection.append(recordHeading, recordBox);

    const actionSection = renderActionSection(document, review, options.origin);

    const effectsSection = document.createElement("section");
    effectsSection.className = "review-section";
    const effectsHeading = document.createElement("h2");
    effectsHeading.textContent = "What will happen";
    const effectsList = document.createElement("ul");
    effectsList.className = "review-list";
    effectsList.setAttribute("role", "list");
    effectsList.setAttribute("aria-label", "What will happen");
    for (const effect of review.effects) {
      const item = document.createElement("li");
      item.textContent = effect;
      effectsList.append(item);
    }
    effectsSection.append(effectsHeading, effectsList);

    const evidenceSection = document.createElement("section");
    evidenceSection.className = "review-section";
    const evidenceHeading = document.createElement("h2");
    evidenceHeading.textContent = "Evidence checked";
    const evidenceList = document.createElement("ul");
    evidenceList.className = "review-list";
    evidenceList.setAttribute("role", "list");
    evidenceList.setAttribute("aria-label", "Evidence checked");
    for (const item of review.evidence) {
      const row = document.createElement("li");
      const main = document.createElement("div");
      main.className = "review-item-main";
      const tag = document.createElement("span");
      tag.className = "review-tag";
      tag.textContent = evidenceKindLabel(item.kind);
      main.append(tag, makeLinkOrText(document, item.label, item.href, options.origin, "review-record-link"));
      row.append(main);
      evidenceList.append(row);
    }
    evidenceSection.append(evidenceHeading, evidenceList);

    const status = document.createElement("p");
    status.className = "review-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");

    const actions = document.createElement("div");
    actions.className = "review-actions";
    const confirmButton = document.createElement("button");
    confirmButton.type = "button";
    confirmButton.className = "btn btn-primary";
    confirmButton.textContent = "Confirm and save";
    const declineButton = document.createElement("button");
    declineButton.type = "button";
    declineButton.className = "btn";
    declineButton.textContent = "Decline";
    actions.append(confirmButton, declineButton);

    const setBusy = (next: boolean, activeButton?: HTMLButtonElement) => {
      busy = next;
      confirmButton.disabled = next;
      declineButton.disabled = next;
      confirmButton.removeAttribute("aria-busy");
      declineButton.removeAttribute("aria-busy");
      if (next && activeButton) activeButton.setAttribute("aria-busy", "true");
    };

    const decide = async (decision: "confirm" | "decline", button: HTMLButtonElement) => {
      if (busy || abort.signal.aborted) return;
      setBusy(true, button);
      status.textContent = decision === "confirm" ? "Saving update…" : "Declining update…";
      let retryable = false;
      try {
        const response = await options.request("/api/engine/claude/decision", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: abort.signal,
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "x-carr-csrf": session.csrf_token,
          },
          // Never send client-editable action fields; the engine reads the stored proposal.
          body: JSON.stringify({
            proposal_id: review.proposal_id,
            decision,
            save_key: review.save_key,
          }),
        });
        if (abort.signal.aborted) return;
        if (response.status === 401) {
          showSignInRequired();
          return;
        }
        if (response.status === 403 || response.status === 409) {
          showMessage("Couldn’t verify this request", "Reload this review link and try again.", {
            pill: { label: "Check required", state: "attention" },
            allowRefresh: true,
          });
          return;
        }
        if (response.status === 404 || response.status === 400) {
          showUnavailable();
          return;
        }
        if (!response.ok) {
          retryable = true;
          status.textContent = "DoctorCRE is temporarily unavailable. Nothing was saved. Try again in a moment.";
          return;
        }
        const payload: unknown = await response.json();
        const parsed = decisionResponseSchema.safeParse(payload);
        if (!parsed.success) {
          showUnavailable();
          return;
        }
        if (parsed.data.status === "saved") showSaved(parsed.data);
        else showTerminal(parsed.data);
      } catch {
        if (!abort.signal.aborted) {
          retryable = true;
          status.textContent = "DoctorCRE is temporarily unavailable. Nothing was saved. Try again in a moment.";
        }
      } finally {
        if (!abort.signal.aborted) {
          if (retryable) setBusy(false);
          else busy = false;
        }
      }
    };

    confirmButton.addEventListener("click", () => {
      void decide("confirm", confirmButton);
    });
    declineButton.addEventListener("click", () => {
      void decide("decline", declineButton);
    });

    card.append(meta, recordSection, actionSection, effectsSection, evidenceSection, actions, status);
    host.replaceChildren(card);
  }

  async function load() {
    if (busy || abort.signal.aborted) return;
    if (options.search) {
      showMessage("Couldn’t open this review link", "Open the review link Claude gave you without changing it.", {
        pill: { label: "Invalid link", state: "urgent" },
      });
      return;
    }
    const proposalId = extractProposalId(options.path);
    if (!proposalId) {
      showUnavailable();
      return;
    }

    busy = true;
    showMessage("Review proposed update", "Loading proposed update…");
    try {
      const init: RequestInit = {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: abort.signal,
        headers: { accept: "application/json" },
      };
      const [sessionResponse, reviewResponse] = await Promise.all([
        options.request("/auth/session", init),
        options.request(`/api/engine/claude/review/${encodeURIComponent(proposalId)}`, init),
      ]);
      if (abort.signal.aborted) return;
      if (sessionResponse.status === 401 || reviewResponse.status === 401) {
        showSignInRequired();
        return;
      }
      if (reviewResponse.status === 404) {
        showUnavailable();
        return;
      }
      if (!sessionResponse.ok || !reviewResponse.ok) {
        showMessage("DoctorCRE unavailable", "DoctorCRE is temporarily unavailable. Try again in a moment.", {
          pill: { label: "Unavailable", state: "urgent" },
          allowRefresh: true,
        });
        return;
      }

      const [sessionPayload, reviewPayload]: [unknown, unknown] = await Promise.all([
        sessionResponse.json(),
        reviewResponse.json(),
      ]);
      if (abort.signal.aborted) return;
      const session = sessionSchema.safeParse(sessionPayload);
      const review = reviewResponseSchema.safeParse(reviewPayload);
      if (!session.success || !review.success) {
        showUnavailable();
        return;
      }
      if (review.data.status === "pending") showPending(review.data, session.data);
      else if (review.data.status === "saved") showSaved(review.data);
      else showTerminal(review.data);
    } catch {
      if (!abort.signal.aborted) {
        showMessage("DoctorCRE unavailable", "DoctorCRE is temporarily unavailable. Try again in a moment.", {
          pill: { label: "Unavailable", state: "urgent" },
          allowRefresh: true,
        });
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

const root = document.querySelector("[data-claude-review]");
if (root instanceof HTMLElement) {
  mountClaudeReview(root, {
    path: location.pathname,
    search: location.search,
    origin: location.origin,
    request: (path, init) => fetch(path, init),
  });
}
