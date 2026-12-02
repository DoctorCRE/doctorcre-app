import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import {
  type AvailableDealClauseComment,
  buildClauseAnchor,
  buildDocumentClauseContext,
  type ClauseAnchor,
  ClauseApiError,
  type ClauseEmailDraftReceipt,
  type DealClauseComment,
  type DealClauseCommentsClient,
  type DealNoteCitationReceipt,
  type DocClauseTurnReceipt,
  type DocumentClauseContext,
  docReviewHref,
  isWellFormedUtf16,
  type ProducedDocumentExtraction,
  parseEmailRecipientList,
  type SuggestedRecipient,
} from "./deal-document-text";

function utf16OffsetInContainer(container: HTMLElement, node: Node, offset: number): number | null {
  if (!container.contains(node)) return null;
  const prefix = container.ownerDocument.createRange();
  prefix.selectNodeContents(container);
  prefix.setEnd(node, offset);
  return prefix.toString().length;
}

export function readDomClauseSelection(
  container: HTMLElement,
  pageText: string,
  pageNumber: number,
  extraction: ProducedDocumentExtraction,
): ClauseAnchor | null {
  const selection = container.ownerDocument.defaultView?.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const start = utf16OffsetInContainer(container, range.startContainer, range.startOffset);
  const end = utf16OffsetInContainer(container, range.endContainer, range.endOffset);
  if (start === null || end === null || start === end) return null;
  if (container.textContent !== pageText) return null;
  return buildClauseAnchor(extraction, pageNumber, start, end);
}

function isSessionExpiredError(error: unknown): boolean {
  if (error instanceof ClauseApiError) {
    return error.status === 401 || (error.status === 403 && error.code !== "AUTHORIZATION_REFUSED");
  }
  return (
    typeof error === "object" && error !== null && "status" in error && (error.status === 401 || error.status === 403)
  );
}

function describeClauseError(error: unknown): string {
  if (error instanceof ClauseApiError) {
    if (error.status === 403 && error.code === "AUTHORIZATION_REFUSED") {
      return "Only the comment author can change or delete this comment.";
    }
    if (error.status === 409 && error.code === "version_conflict") {
      return "A comment changed while it was open. Review the updated list and try again.";
    }
    if (error.status === 409 && error.code === "target_changed") {
      return "A selected comment refers to text that is no longer available.";
    }
    if (error.status === 409 && error.code === "draft_changed" && error.reason === "recipient_blocked") {
      return error.hold_reason
        ? `Cannot prepare email for this recipient: ${error.hold_reason}.`
        : "This recipient has a do-not-contact hold and cannot receive email.";
    }
    if (error.status === 400 && error.code === "missing_required") {
      return "Enter at least one recipient email address.";
    }
    if (error.status === 422 && error.code === "invalid_field_value") {
      return "The selected text could not be matched to this extraction. Select the clause again.";
    }
    if (error.status === 404) {
      return "That document or comment is no longer available.";
    }
  }
  return "Could not complete that request. Try again.";
}

function validCommentText(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0") || !isWellFormedUtf16(trimmed) || Array.from(trimmed).length > 4000) {
    return null;
  }
  return trimmed;
}

type KeyedAttempt = { signature: string; key: string };

function stableKey(ref: { current: KeyedAttempt | null }, signature: string): string {
  if (ref.current && ref.current.signature === signature) return ref.current.key;
  const key = crypto.randomUUID();
  ref.current = { signature, key };
  return key;
}

export type DealClauseCommentsProps = {
  dealId: string;
  documentId: string;
  documentName: string;
  latestExtractionId: string | null;
  selection: ClauseAnchor | null;
  client: DealClauseCommentsClient;
  onClearSelection(): void;
  onOpenExtraction(extractionId: string, page: number, highlight?: { start: number; end: number }): void;
  onNoteFiled?: ((receipt: DealNoteCitationReceipt) => void) | undefined;
  onAskDoc?: ((context: DocumentClauseContext, question: string) => void | Promise<void>) | undefined;
  onEmailDraftPrepared?: ((receipt: ClauseEmailDraftReceipt) => void) | undefined;
  onSessionExpired?: (() => void) | undefined;
};

type LoadState = "loading" | "ready" | "error" | "expired";

export function DealClauseComments({
  dealId,
  documentId,
  documentName,
  latestExtractionId,
  selection,
  client,
  onClearSelection,
  onOpenExtraction,
  onNoteFiled,
  onAskDoc,
  onEmailDraftPrepared,
  onSessionExpired,
}: DealClauseCommentsProps) {
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [comments, setComments] = useState<DealClauseComment[]>([]);
  const [suggestedRecipients, setSuggestedRecipients] = useState<SuggestedRecipient[]>([]);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [newCommentText, setNewCommentText] = useState("");
  const [noteSummary, setNoteSummary] = useState("");
  const [docQuestion, setDocQuestion] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [recipientsInput, setRecipientsInput] = useState("");
  const [recipientsTouched, setRecipientsTouched] = useState(false);
  const [emailSubject, setEmailSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const [preparedDraft, setPreparedDraft] = useState<ClauseEmailDraftReceipt | null>(null);
  const [docTurn, setDocTurn] = useState<DocClauseTurnReceipt | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ kind: "info" | "ok" | "error"; text: string } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const ids = {
    commentInput: useId(),
    noteInput: useId(),
    docInput: useId(),
    editInput: useId(),
    recipientsInput: useId(),
    subjectInput: useId(),
    bodyInput: useId(),
  };

  const loadController = useRef<AbortController | null>(null);
  const writeController = useRef<AbortController | null>(null);
  const retired = useRef(false);
  const addAttempt = useRef<KeyedAttempt | null>(null);
  const editAttempt = useRef<KeyedAttempt | null>(null);
  const deleteAttempt = useRef<KeyedAttempt | null>(null);
  const noteAttempt = useRef<KeyedAttempt | null>(null);
  const docAttempt = useRef<KeyedAttempt | null>(null);
  const draftAttempt = useRef<KeyedAttempt | null>(null);

  const clearPrivateState = useCallback(() => {
    retired.current = true;
    loadController.current?.abort();
    loadController.current = null;
    writeController.current?.abort();
    writeController.current = null;
    setComments([]);
    setSuggestedRecipients([]);
    setCheckedIds([]);
    setNewCommentText("");
    setNoteSummary("");
    setDocQuestion("");
    setEditingId(null);
    setEditDraft("");
    setConfirmDeleteId(null);
    setRecipientsInput("");
    setEmailSubject("");
    setEmailBody("");
    setPreparedDraft(null);
    setDocTurn(null);
    setBusyAction(null);
    setLoadState("expired");
  }, []);

  const expireSession = useCallback(() => {
    clearPrivateState();
    onSessionExpired?.();
  }, [clearPrivateState, onSessionExpired]);

  const loadComments = useCallback(async () => {
    if (retired.current) return;
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    setLoadState((previous) => (previous === "ready" ? "ready" : "loading"));
    try {
      const response = await client.listComments(dealId, documentId, { signal: controller.signal });
      if (retired.current || controller.signal.aborted) return;
      setComments(response.comments);
      setSuggestedRecipients(response.suggested_recipients);
      setCheckedIds((previous) =>
        previous.filter((id) => response.comments.some((item) => item.id === id && item.available)),
      );
      if (!recipientsTouched && response.suggested_recipients.length > 0) {
        setRecipientsInput(response.suggested_recipients.map((item) => item.email).join(", "));
      }
      setLoadState("ready");
    } catch (error) {
      if (retired.current || controller.signal.aborted) return;
      if (isSessionExpiredError(error)) {
        expireSession();
        return;
      }
      setLoadState("error");
      setStatusMessage({ kind: "error", text: describeClauseError(error) });
    }
  }, [client, dealId, documentId, expireSession, recipientsTouched]);

  useEffect(() => {
    retired.current = false;
    void loadComments();
    const onInvalidated = () => clearPrivateState();
    window.addEventListener("doctorcre-session-invalidated", onInvalidated);
    return () => {
      retired.current = true;
      loadController.current?.abort();
      writeController.current?.abort();
      window.removeEventListener("doctorcre-session-invalidated", onInvalidated);
    };
  }, [clearPrivateState, loadComments]);

  async function runWrite<T>(label: string, work: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
    if (retired.current || busyAction !== null) return null;
    writeController.current?.abort();
    const controller = new AbortController();
    writeController.current = controller;
    setBusyAction(label);
    try {
      const result = await work(controller.signal);
      if (retired.current || controller.signal.aborted) return null;
      return result;
    } catch (error) {
      if (retired.current || controller.signal.aborted) return null;
      if (isSessionExpiredError(error)) {
        expireSession();
        return null;
      }
      setStatusMessage({ kind: "error", text: describeClauseError(error) });
      if (error instanceof ClauseApiError && error.status === 409 && error.code === "version_conflict") {
        void loadComments();
      }
      return null;
    } finally {
      if (writeController.current === controller) {
        writeController.current = null;
        if (!retired.current) setBusyAction(null);
      }
    }
  }

  async function submitNewComment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selection) return;
    const text = validCommentText(newCommentText);
    if (!text) {
      setStatusMessage({ kind: "error", text: "Write a comment of 1 to 4,000 characters." });
      return;
    }
    const key = stableKey(
      addAttempt,
      JSON.stringify([selection.extraction_id, selection.page, selection.start, selection.end, selection.quote, text]),
    );
    const created = await runWrite("add-comment", (signal) =>
      client.createComment(
        dealId,
        documentId,
        {
          idempotency_key: key,
          content_hash: selection.content_hash,
          extraction_id: selection.extraction_id,
          page: selection.page,
          start: selection.start,
          end: selection.end,
          quote: selection.quote,
          comment: text,
        },
        { signal },
      ),
    );
    if (!created) return;
    addAttempt.current = null;
    setComments((previous) =>
      previous.some((item) => item.id === created.id)
        ? previous.map((item) => (item.id === created.id ? created : item))
        : [...previous, created],
    );
    setNewCommentText("");
    setStatusMessage({ kind: "ok", text: "Comment added." });
    onClearSelection();
  }

  async function submitSelectionNote() {
    if (!selection) return;
    const trimmed = noteSummary.trim();
    if (trimmed && !validCommentText(trimmed)) {
      setStatusMessage({ kind: "error", text: "Write a note summary of up to 4,000 characters." });
      return;
    }
    const key = stableKey(
      noteAttempt,
      JSON.stringify(["selection", selection.extraction_id, selection.page, selection.start, selection.end, trimmed]),
    );
    const receipt = await runWrite("file-note", (signal) =>
      client.fileNote(
        dealId,
        documentId,
        {
          idempotency_key: key,
          content_hash: selection.content_hash,
          extraction_id: selection.extraction_id,
          page: selection.page,
          start: selection.start,
          end: selection.end,
          quote: selection.quote,
          ...(trimmed ? { text: trimmed } : {}),
        },
        { signal },
      ),
    );
    if (!receipt) return;
    noteAttempt.current = null;
    setNoteSummary("");
    setStatusMessage({ kind: "ok", text: "Filed as deal note." });
    onNoteFiled?.(receipt);
  }

  async function submitCommentNote(comment: AvailableDealClauseComment) {
    const key = stableKey(noteAttempt, JSON.stringify(["comment", comment.id, comment.revision]));
    const receipt = await runWrite(`note-${comment.id}`, (signal) =>
      client.fileNote(
        dealId,
        documentId,
        { idempotency_key: key, comment_id: comment.id, revision: comment.revision },
        { signal },
      ),
    );
    if (!receipt) return;
    noteAttempt.current = null;
    setStatusMessage({ kind: "ok", text: "Filed as deal note." });
    onNoteFiled?.(receipt);
  }

  async function submitAskDoc(anchor: ClauseAnchor, customQuestion: string) {
    const question = customQuestion.trim() || `Review this clause from ${documentName} (page ${anchor.page}).`;
    if (!validCommentText(question)) {
      setStatusMessage({ kind: "error", text: "Write a question of up to 4,000 characters." });
      return;
    }
    const context = buildDocumentClauseContext(dealId, anchor);
    if (onAskDoc) {
      await runWrite("ask-doc", async () => {
        await onAskDoc(context, question);
      });
      setStatusMessage({ kind: "ok", text: "Sent clause to Doc." });
      return;
    }
    const key = stableKey(
      docAttempt,
      JSON.stringify([anchor.extraction_id, anchor.page, anchor.start, anchor.end, question]),
    );
    const receipt = await runWrite("ask-doc", (signal) =>
      client.askDocClause({ idempotency_key: key, question, context }, { signal }),
    );
    if (!receipt) return;
    docAttempt.current = null;
    setDocTurn(receipt);
    setDocQuestion("");
    setStatusMessage({ kind: "ok", text: "Started Doc question for this clause." });
  }

  async function submitEditComment(event: FormEvent<HTMLFormElement>, comment: DealClauseComment) {
    event.preventDefault();
    const text = validCommentText(editDraft);
    if (!text) {
      setStatusMessage({ kind: "error", text: "Write a comment of 1 to 4,000 characters." });
      return;
    }
    const key = stableKey(editAttempt, JSON.stringify([comment.id, comment.revision, text]));
    const updated = await runWrite(`edit-${comment.id}`, (signal) =>
      client.editComment(
        dealId,
        documentId,
        comment.id,
        { idempotency_key: key, revision: comment.revision, comment: text },
        { signal },
      ),
    );
    if (!updated) return;
    editAttempt.current = null;
    setComments((previous) => previous.map((item) => (item.id === updated.id ? updated : item)));
    setEditingId(null);
    setEditDraft("");
    setStatusMessage({ kind: "ok", text: "Comment updated." });
  }

  async function submitDeleteComment(comment: DealClauseComment) {
    const key = stableKey(deleteAttempt, JSON.stringify([comment.id, comment.revision]));
    const receipt = await runWrite(`delete-${comment.id}`, (signal) =>
      client.deleteComment(
        dealId,
        documentId,
        comment.id,
        { idempotency_key: key, revision: comment.revision },
        { signal },
      ),
    );
    if (!receipt) return;
    deleteAttempt.current = null;
    setComments((previous) => previous.filter((item) => item.id !== comment.id));
    setCheckedIds((previous) => previous.filter((id) => id !== comment.id));
    setConfirmDeleteId(null);
    setStatusMessage({ kind: "ok", text: "Comment deleted." });
  }

  function toggleChecked(commentId: string) {
    setCheckedIds((previous) =>
      previous.includes(commentId) ? previous.filter((id) => id !== commentId) : [...previous, commentId],
    );
  }

  const selectedComments = comments.filter(
    (item): item is AvailableDealClauseComment => item.available && checkedIds.includes(item.id),
  );

  async function submitPrepareEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedComments.length) {
      setStatusMessage({ kind: "error", text: "Check at least one comment to prepare an email draft." });
      return;
    }
    const parsedRecipients = parseEmailRecipientList(recipientsInput);
    if (parsedRecipients.invalid.length > 0) {
      setStatusMessage({
        kind: "error",
        text: `Check recipient email format: ${parsedRecipients.invalid.join(", ")}.`,
      });
      return;
    }
    const recipients = parsedRecipients.valid;
    if (recipients.length === 0 && suggestedRecipients.length === 0) {
      setStatusMessage({ kind: "error", text: "Enter at least one recipient email address." });
      return;
    }
    const trimmedSubject = emailSubject.trim();
    const trimmedBody = emailBody.trim();
    const commentRefs = selectedComments.map((item) => ({ id: item.id, revision: item.revision }));
    const key = stableKey(draftAttempt, JSON.stringify([commentRefs, recipients, trimmedSubject, trimmedBody]));
    const receipt = await runWrite("prepare-email", (signal) =>
      client.prepareEmailDraft(
        dealId,
        {
          idempotency_key: key,
          comments: commentRefs,
          ...(recipients.length > 0 ? { recipients } : {}),
          ...(trimmedSubject ? { subject: trimmedSubject } : {}),
          ...(trimmedBody ? { body: trimmedBody } : {}),
        },
        { signal },
      ),
    );
    if (!receipt) return;
    draftAttempt.current = null;
    setPreparedDraft(receipt);
    setStatusMessage({
      kind: "ok",
      text: "Pending email draft prepared in your mailbox. Comments remain on the document.",
    });
    onEmailDraftPrepared?.(receipt);
  }

  if (loadState === "expired") {
    return null;
  }

  return (
    <section className="clause-comments-pane" aria-label="Clause comments and actions">
      {selection && (
        <section className="clause-panel-section" aria-label="Selected clause">
          <h3>Selected clause (Page {selection.page})</h3>
          <blockquote className="clause-quote-box">{selection.quote}</blockquote>
          <form onSubmit={(event) => void submitNewComment(event)}>
            <div className="clause-field">
              <label htmlFor={ids.commentInput}>Comment on selected clause</label>
              <textarea
                id={ids.commentInput}
                rows={3}
                value={newCommentText}
                onChange={(event) => setNewCommentText(event.target.value)}
                disabled={busyAction !== null}
              />
            </div>
            <div className="clause-actions">
              <button type="submit" className="clause-btn clause-btn-primary" disabled={busyAction !== null}>
                Add to comments
              </button>
              <button type="button" className="clause-btn" disabled={busyAction !== null} onClick={onClearSelection}>
                Clear selection
              </button>
            </div>
          </form>
          <div className="clause-field">
            <label htmlFor={ids.noteInput}>Note summary (optional)</label>
            <input
              id={ids.noteInput}
              type="text"
              value={noteSummary}
              onChange={(event) => setNoteSummary(event.target.value)}
              disabled={busyAction !== null}
            />
          </div>
          <div className="clause-actions">
            <button
              type="button"
              className="clause-btn"
              disabled={busyAction !== null}
              onClick={() => void submitSelectionNote()}
            >
              File as deal note
            </button>
          </div>
          <div className="clause-field">
            <label htmlFor={ids.docInput}>Question for Doc (optional)</label>
            <input
              id={ids.docInput}
              type="text"
              value={docQuestion}
              onChange={(event) => setDocQuestion(event.target.value)}
              disabled={busyAction !== null}
            />
          </div>
          <div className="clause-actions">
            <button
              type="button"
              className="clause-btn"
              disabled={busyAction !== null}
              onClick={() => void submitAskDoc(selection, docQuestion)}
            >
              Ask Doc about this clause
            </button>
          </div>
        </section>
      )}

      <div role="status" aria-live="polite">
        {loadState === "loading" && <p className="clause-status">Loading comments…</p>}
        {statusMessage && (
          <p
            className={`clause-status ${
              statusMessage.kind === "error"
                ? "clause-status-error"
                : statusMessage.kind === "ok"
                  ? "clause-status-ok"
                  : ""
            }`}
          >
            {statusMessage.text}
          </p>
        )}
        {docTurn && (
          <p className="clause-status">
            <a className="clause-review-link" href={docTurn.chat_href}>
              Open clause question in Doc
            </a>
          </p>
        )}
      </div>

      {loadState === "error" && (
        <div className="clause-actions">
          <button type="button" className="clause-btn" onClick={() => void loadComments()}>
            Reload comments
          </button>
        </div>
      )}

      <section className="clause-panel-section" aria-label="Shared clause comments">
        <h3>Shared comments ({comments.length})</h3>
        {comments.length === 0 && loadState === "ready" && (
          <p className="clause-status">Select text in the document to add a shared comment for Joe and Dell.</p>
        )}
        {comments.length > 0 && (
          <ul className="clause-comment-list">
            {comments.map((comment) => {
              const isEditing = editingId === comment.id;
              const isConfirmingDelete = confirmDeleteId === comment.id;
              const isEarlierExtraction = latestExtractionId !== null && comment.extraction_id !== latestExtractionId;
              const isChecked = checkedIds.includes(comment.id);
              return (
                <li
                  key={comment.id}
                  className="clause-comment-card"
                  data-comment-id={comment.id}
                  data-comment-revision={comment.revision}
                  data-extraction-id={comment.extraction_id}
                >
                  <div className="clause-comment-meta">
                    <label className="clause-comment-select">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={!comment.available || busyAction !== null}
                        onChange={() => toggleChecked(comment.id)}
                      />
                      <span>{comment.author_label}</span>
                    </label>
                    {comment.available ? (
                      <span className="clause-comment-badge">Page {comment.page}</span>
                    ) : (
                      <span className="clause-comment-badge clause-comment-badge-warn">Original text unavailable</span>
                    )}
                    {isEarlierExtraction && (
                      <span className="clause-comment-badge clause-comment-badge-warn">Earlier extraction</span>
                    )}
                  </div>

                  {comment.available ? (
                    <button
                      type="button"
                      className="clause-quote-open"
                      onClick={() =>
                        onOpenExtraction(comment.extraction_id, comment.page, {
                          start: comment.start,
                          end: comment.end,
                        })
                      }
                    >
                      Open clause (Page {comment.page}): &ldquo;{comment.quote}&rdquo;
                    </button>
                  ) : (
                    <p className="clause-status">Original quote withheld because its extraction is unavailable.</p>
                  )}

                  {isEditing ? (
                    <form onSubmit={(event) => void submitEditComment(event, comment)}>
                      <div className="clause-field">
                        <label htmlFor={`${ids.editInput}-${comment.id}`}>Edit comment</label>
                        <textarea
                          id={`${ids.editInput}-${comment.id}`}
                          rows={3}
                          value={editDraft}
                          onChange={(event) => setEditDraft(event.target.value)}
                          disabled={busyAction !== null}
                        />
                      </div>
                      <div className="clause-actions">
                        <button type="submit" className="clause-btn clause-btn-primary" disabled={busyAction !== null}>
                          Save edit
                        </button>
                        <button
                          type="button"
                          className="clause-btn"
                          disabled={busyAction !== null}
                          onClick={() => {
                            setEditingId(null);
                            setEditDraft("");
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
                    <p className="clause-comment-body">{comment.comment}</p>
                  )}

                  <div className="clause-actions">
                    {comment.available && (
                      <>
                        <button
                          type="button"
                          className="clause-btn"
                          disabled={busyAction !== null}
                          onClick={() => void submitCommentNote(comment)}
                        >
                          File note
                        </button>
                        <button
                          type="button"
                          className="clause-btn"
                          disabled={busyAction !== null}
                          onClick={() =>
                            void submitAskDoc(
                              {
                                document_id: comment.document_id,
                                content_hash: comment.content_hash,
                                extraction_id: comment.extraction_id,
                                page: comment.page,
                                start: comment.start,
                                end: comment.end,
                                quote: comment.quote,
                              },
                              "",
                            )
                          }
                        >
                          Ask Doc
                        </button>
                      </>
                    )}
                    {comment.can_edit && !isEditing && (
                      <button
                        type="button"
                        className="clause-btn"
                        disabled={busyAction !== null}
                        onClick={() => {
                          setEditingId(comment.id);
                          setEditDraft(comment.comment);
                          setConfirmDeleteId(null);
                        }}
                      >
                        Edit
                      </button>
                    )}
                    {comment.can_delete && !isConfirmingDelete && (
                      <button
                        type="button"
                        className="clause-btn clause-btn-danger"
                        disabled={busyAction !== null}
                        onClick={() => {
                          setConfirmDeleteId(comment.id);
                          setEditingId(null);
                        }}
                      >
                        Delete
                      </button>
                    )}
                    {comment.can_delete && isConfirmingDelete && (
                      <>
                        <button
                          type="button"
                          className="clause-btn clause-btn-danger"
                          disabled={busyAction !== null}
                          onClick={() => void submitDeleteComment(comment)}
                        >
                          Confirm delete
                        </button>
                        <button
                          type="button"
                          className="clause-btn"
                          disabled={busyAction !== null}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Keep comment
                        </button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="clause-panel-section" aria-label="Prepare one email">
        <h3>Prepare one email ({selectedComments.length} selected)</h3>
        <p className="clause-status">
          Prepares one pending draft in your mailbox for review. Nothing is sent automatically, and comments stay on the
          document.
        </p>
        {suggestedRecipients.length > 0 && (
          <ul className="clause-recipient-chips" aria-label="Suggested deal attorneys">
            {suggestedRecipients.map((recipient) => (
              <li key={recipient.email} className="clause-comment-badge">
                Attorney: {recipient.name} ({recipient.email})
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={(event) => void submitPrepareEmail(event)}>
          <div className="clause-field">
            <label htmlFor={ids.recipientsInput}>Recipients (comma-separated emails)</label>
            <input
              id={ids.recipientsInput}
              type="text"
              value={recipientsInput}
              onChange={(event) => {
                setRecipientsTouched(true);
                setRecipientsInput(event.target.value);
              }}
              disabled={busyAction !== null}
            />
          </div>
          <div className="clause-field">
            <label htmlFor={ids.subjectInput}>Subject (optional)</label>
            <input
              id={ids.subjectInput}
              type="text"
              value={emailSubject}
              onChange={(event) => setEmailSubject(event.target.value)}
              disabled={busyAction !== null}
            />
          </div>
          <div className="clause-field">
            <label htmlFor={ids.bodyInput}>Intro or custom message (optional)</label>
            <textarea
              id={ids.bodyInput}
              rows={2}
              value={emailBody}
              onChange={(event) => setEmailBody(event.target.value)}
              disabled={busyAction !== null}
            />
          </div>
          <div className="clause-actions">
            <button
              type="submit"
              className="clause-btn clause-btn-primary"
              disabled={busyAction !== null || selectedComments.length === 0}
            >
              Prepare email draft
            </button>
          </div>
        </form>
      </section>

      {preparedDraft && (
        <section
          className="clause-draft-card"
          aria-label="Prepared email draft"
          data-draft-id={preparedDraft.draft_id}
          data-review-href={preparedDraft.review_href}
        >
          <h4>Pending review</h4>
          <p className="clause-status">
            Draft prepared in your mailbox (not sent). To: {preparedDraft.recipients.join(", ")}
          </p>
          <p className="clause-comment-body">{preparedDraft.subject}</p>
          <pre>{preparedDraft.body}</pre>
          <a className="clause-review-link" href={docReviewHref(preparedDraft.conversation_id, preparedDraft.turn_id)}>
            Review draft in Doc
          </a>
        </section>
      )}
    </section>
  );
}
