import { mountRecordPanel, type PanelRead, type PanelSelection } from "../../src/ui/record-panel.ts";

const host = document.querySelector<HTMLElement>("main");
const panel = document.querySelector<HTMLDialogElement>("#record");
const reopenButton = document.querySelector<HTMLButtonElement>("#reopen");
const modal = document.querySelector<HTMLDialogElement>("#other-dialog");
const list = document.querySelector<HTMLElement>("#rows");
const draft = document.querySelector<HTMLInputElement>("#draft");
const heading = document.querySelector<HTMLElement>("#host-title");
if (!host || !panel || !reopenButton || !modal || !list || !draft || !heading)
  throw new Error("Missing fixture controls");

let leadTitle: string | null = "Exact-only lead";
let hold = false;
let release: ((result: PanelRead) => void) | undefined;
let failed = false;
let keep = true;
let saving = false;
let leadVisits = 0;
let folds = ["Legal"];
let loadedExtent = 30;
let partner: string | null = "joe";

const lead = { kind: "lead", id: "lead-only" } as const;
const deal = { kind: "deal", id: "deal-one" } as const;
const another = { kind: "deal", id: "deal-two" } as const;
const linkedStep = { parent: deal, source: { kind: "next_step", id: "step-one" } } satisfies PanelSelection;

const card = (title: string): PanelRead => ({
  kind: "ready",
  title,
  render(body) {
    body.textContent = `${title} details`;
    const field = document.createElement("input");
    field.id = "record-draft";
    field.setAttribute("aria-label", "Record draft");
    const save = document.createElement("button");
    save.type = "button";
    save.textContent = "Save";
    const outcome = document.createElement("p");
    outcome.id = "save-outcome";
    save.addEventListener("click", () => {
      saving = true;
      outcome.textContent = "Saving";
      controller.refreshEditor();
    });
    body.append(field, save, outcome);
  },
});

const controller = mountRecordPanel({
  host,
  panel,
  reopenButton,
  partner,
  phone: matchMedia("(max-width: 760px)"),
  hostFor(url) {
    return url.pathname === "/leads"
      ? { key: "leads", nativeKind: "lead", besideKinds: ["lead"] }
      : { key: "board", nativeKind: "deal", besideKinds: ["deal"] };
  },
  renderHost(url) {
    heading.textContent = url.pathname === "/leads" ? "Leads" : "Deals";
  },
  capturePosition() {
    return { folds, loadedExtent, scroll: { rows: list.scrollTop } };
  },
  restorePosition(position) {
    folds = [...position.folds];
    loadedExtent = position.loadedExtent;
    list.scrollTop = position.scroll.rows ?? 0;
  },
  focusTargets(returnKey) {
    return {
      control: returnKey ? document.getElementById(returnKey) : null,
      row: returnKey ? document.getElementById(`${returnKey}-row`) : null,
      heading,
    };
  },
  editor() {
    if (saving) return { kind: "saving" };
    const recordDraft = document.querySelector<HTMLInputElement>("#record-draft");
    const field = recordDraft?.value ? recordDraft : draft;
    return field.value
      ? {
          kind: "dirty",
          focus: field,
          confirmDiscard() {
            if (!keep) field.value = "";
            return !keep;
          },
        }
      : { kind: "clean" };
  },
  async read(selection, context) {
    if (failed) {
      failed = false;
      throw new Error("Synthetic connection failure");
    }
    if (selection.parent.id === another.id && hold) {
      return new Promise<PanelRead>((resolve) => {
        release = resolve;
      });
    }
    if (selection.source && selection.source.id !== linkedStep.source.id) return { kind: "unavailable" };
    if (selection.item && selection.item.id !== "step-one") return { kind: "unavailable" };
    if (selection.parent.kind === "lead") {
      if (context.mode !== "beside") leadVisits++;
      if (selection.parent.id === "legacy-lead") return card("Original legacy lead");
      return leadTitle === null ? { kind: "unavailable" } : card(leadTitle);
    }
    return card(context.partner === "joe" ? "Example deal" : "Deal read by Dell");
  },
});

document.querySelector("#deal")?.addEventListener("click", () => {
  void controller.openBeside(linkedStep, "deal");
});
document.querySelector("#another")?.addEventListener("click", () => {
  void controller.openBeside({ parent: another }, "another");
});
document.querySelector("#lead")?.addEventListener("click", () => {
  void controller.openBeside({ parent: lead }, "lead");
});
document.querySelector("#board")?.addEventListener("click", () => {
  void controller.visitHost("/deals?view=board&owner=joe");
});
document.querySelector("#leads")?.addEventListener("click", () => {
  void controller.visitHost("/leads?view=map&sort=name");
});
document.querySelector("#modal")?.addEventListener("click", () => {
  modal.showModal();
  controller.refreshReopen();
});
document.querySelector("#dismiss")?.addEventListener("click", () => {
  modal.close();
  controller.refreshReopen();
});

const fixture = {
  leadTitle(value: string | null) {
    leadTitle = value;
  },
  hold() {
    hold = true;
  },
  release() {
    release?.(card("Late response"));
  },
  fail() {
    failed = true;
  },
  discard() {
    keep = false;
  },
  unmanageHost() {
    history.replaceState({ host: true }, "");
  },
  refuseSave() {
    saving = false;
    const outcome = document.querySelector("#save-outcome");
    if (outcome) outcome.textContent = "Save refused. Try again.";
  },
  partner(value: string | null) {
    partner = value;
    controller.setPartner(partner);
  },
  position() {
    return { folds, loadedExtent, scroll: list.scrollTop };
  },
  movePosition() {
    folds = [];
    loadedExtent = 5;
    list.scrollTop = 0;
  },
  visits() {
    return leadVisits;
  },
  step() {
    return controller.openBeside(linkedStep, "deal");
  },
  leaveForBoard() {
    return controller.visitHost("/deals?view=board&owner=joe");
  },
};
export type RecordPanelFixture = typeof fixture;
Object.assign(window, { recordPanelFixture: fixture });
