import { object } from "./inbox";

export type DraftEdit = { subject: string; body: string; baseVersion: string };
export type TextDraft = {
  read(): string;
  write(text: string, options?: { evictOnFailure: boolean }): void;
};
export type ReviewDraftStore = {
  deviceTextDraft(kind: string, ...scope: string[]): TextDraft;
  clearDeviceTextDrafts(kind: string, ...scope: string[]): void;
};
const filingReasonKind = "home-filing-reason";

function draftEdits(privateDraft?: (id: string) => TextDraft) {
  const edits = new Map<string, DraftEdit>();
  return {
    read(id: string): DraftEdit | undefined {
      const current = edits.get(id);
      if (current) return current;
      const stored = privateDraft?.(id).read();
      if (!stored) return;
      try {
        const value: unknown = JSON.parse(stored);
        if (!object(value)) return;
        const { subject, body, baseVersion } = value;
        if (typeof subject === "string" && typeof body === "string" && typeof baseVersion === "string")
          return { subject, body, baseVersion };
      } catch {
        // An unreadable local draft cannot be restored.
      }
    },
    write(id: string, edit: DraftEdit | null) {
      if (edit) edits.set(id, edit);
      else edits.delete(id);
      privateDraft?.(id).write(edit ? JSON.stringify(edit) : "", { evictOnFailure: true });
    },
  };
}

export function createDraftEdits(store?: ReviewDraftStore) {
  return {
    engine: draftEdits(store && ((id) => store.deviceTextDraft("home-reply", id))),
    legacy: draftEdits(),
    dropReason: (id: string) => store?.deviceTextDraft("home-drop-reason", id),
    filingReason: (proposalId: string, dealId: string) => store?.deviceTextDraft(filingReasonKind, proposalId, dealId),
    clearFilingReasons: (proposalId: string) => store?.clearDeviceTextDrafts(filingReasonKind, proposalId),
  };
}

export type DraftEdits = ReturnType<typeof createDraftEdits>;
