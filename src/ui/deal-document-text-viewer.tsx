import { useCallback, useEffect, useId, useRef, useState } from "react";
import { DealClauseComments, readDomClauseSelection } from "./deal-clause-comments";
import type {
  ClauseAnchor,
  ClauseEmailDraftReceipt,
  DealClauseCommentsClient,
  DealNoteCitationReceipt,
  DocumentClauseContext,
  DocumentTextClient,
  EngineDocumentExtraction,
  ProducedDocumentExtraction,
  TextChunk,
  TextIdentity,
  TextPosition,
  TextRequest,
} from "./deal-document-text";
import { ClauseApiError, parseDocumentText, splitsSurrogatePair } from "./deal-document-text";
import { joinQuoteContinuation, type QuoteFragment } from "./document-quote";
import { QuoteLines } from "./document-quote-lines";

type Source = TextIdentity & { filename: string };
type State =
  | { kind: "loading" | "unavailable" | "source_changed" | "expired" | "no_text" | "not_ready" | "unsupported" }
  | { kind: "ready"; chunk: Extract<TextChunk, { status: "produced" }> };

type EngineDocumentTextViewerProps = {
  dealId: string;
  documentId: string;
  filename: string;
  initialExtraction?: EngineDocumentExtraction | undefined;
  initialExtractionId?: string | null | undefined;
  initialPage?: number | undefined;
  hideHeader?: boolean | undefined;
  client: DealClauseCommentsClient;
  onClose(): void;
  onNoteFiled?: ((receipt: DealNoteCitationReceipt) => void) | undefined;
  onAskDoc?: ((context: DocumentClauseContext, question: string) => void | Promise<void>) | undefined;
  onEmailDraftPrepared?: ((receipt: ClauseEmailDraftReceipt) => void) | undefined;
};

type EngineViewerState =
  | { kind: "loading" | "unavailable" | "no_text" | "expired" }
  | { kind: "ready"; extraction: ProducedDocumentExtraction };

function renderHighlightedPage(pageText: string, highlight: { start: number; end: number } | null) {
  if (
    !highlight ||
    highlight.start < 0 ||
    highlight.end <= highlight.start ||
    highlight.end > pageText.length ||
    splitsSurrogatePair(pageText, highlight.start) ||
    splitsSurrogatePair(pageText, highlight.end)
  ) {
    return pageText;
  }
  return (
    <>
      {pageText.slice(0, highlight.start)}
      <mark>{pageText.slice(highlight.start, highlight.end)}</mark>
      {pageText.slice(highlight.end)}
    </>
  );
}

function EngineDocumentTextViewer({
  dealId,
  documentId,
  filename,
  initialExtraction,
  initialExtractionId = null,
  initialPage = 1,
  hideHeader = false,
  client,
  onClose,
  onNoteFiled,
  onAskDoc,
  onEmailDraftPrepared,
}: EngineDocumentTextViewerProps) {
  const [viewerState, setViewerState] = useState<EngineViewerState>(() => {
    if (!initialExtraction) return { kind: "loading" };
    if (initialExtraction.extraction_id === null || initialExtraction.pages.length === 0) return { kind: "no_text" };
    return {
      kind: "ready",
      extraction: {
        document_id: initialExtraction.document_id,
        content_hash: initialExtraction.content_hash,
        extraction_id: initialExtraction.extraction_id,
        pages: initialExtraction.pages,
      },
    };
  });
  const [latestExtractionId, setLatestExtractionId] = useState<string | null>(() =>
    initialExtraction && initialExtractionId === null ? initialExtraction.extraction_id : null,
  );
  const initialClampedPage =
    initialExtraction && initialExtraction.pages.length > 0
      ? Math.max(1, Math.min(initialExtraction.pages.length, initialPage))
      : Math.max(1, initialPage);
  const [pageNumber, setPageNumber] = useState(initialClampedPage);
  const [pageInput, setPageInput] = useState(String(initialClampedPage));
  const [selection, setSelection] = useState<ClauseAnchor | null>(null);
  const [highlight, setHighlight] = useState<{ page: number; start: number; end: number } | null>(null);
  const pageInputId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pageSurfaceRef = useRef<HTMLPreElement>(null);
  const requestRef = useRef<{ generation: number; controller: AbortController | null; retired: boolean }>({
    generation: 0,
    controller: null,
    retired: false,
  });
  const lastRequestedExtractionRef = useRef<string | null>(initialExtractionId);
  const preloadedExtractionRef = useRef(Boolean(initialExtraction));

  const clearViewer = useCallback((nextState: "expired" | "unavailable" | "loading") => {
    requestRef.current.generation += 1;
    requestRef.current.controller?.abort();
    requestRef.current.controller = null;
    setSelection(null);
    setHighlight(null);
    if (nextState === "expired") {
      requestRef.current.retired = true;
      setLatestExtractionId(null);
    }
    setViewerState({ kind: nextState });
  }, []);

  const loadExtraction = useCallback(
    async (
      extractionId: string | null,
      targetPage = 1,
      nextHighlight: { start: number; end: number } | null = null,
    ) => {
      const current = requestRef.current;
      if (current.retired) return;
      current.controller?.abort();
      const generation = ++current.generation;
      const controller = new AbortController();
      current.controller = controller;
      lastRequestedExtractionRef.current = extractionId;
      setSelection(null);
      setViewerState({ kind: "loading" });
      try {
        const result = await client.readExtraction(dealId, documentId, extractionId, { signal: controller.signal });
        if (current.retired || generation !== current.generation) return;
        if (result.extraction_id === null || result.pages.length === 0) {
          setHighlight(null);
          setViewerState({ kind: "no_text" });
          return;
        }
        const produced: ProducedDocumentExtraction = {
          document_id: result.document_id,
          content_hash: result.content_hash,
          extraction_id: result.extraction_id,
          pages: result.pages,
        };
        if (extractionId === null) {
          setLatestExtractionId(produced.extraction_id);
        }
        const clampedPage = Math.max(1, Math.min(produced.pages.length, targetPage));
        setPageNumber(clampedPage);
        setPageInput(String(clampedPage));
        setHighlight(nextHighlight ? { page: clampedPage, start: nextHighlight.start, end: nextHighlight.end } : null);
        setViewerState({ kind: "ready", extraction: produced });
      } catch (error) {
        if (current.retired || generation !== current.generation) return;
        const status =
          error instanceof ClauseApiError
            ? error.status
            : typeof error === "object" && error !== null && "status" in error && typeof error.status === "number"
              ? error.status
              : null;
        if (status === 401 || status === 403) {
          clearViewer("expired");
        } else {
          setHighlight(null);
          setViewerState({ kind: "unavailable" });
        }
      } finally {
        if (generation === current.generation) {
          current.controller = null;
        }
      }
    },
    [clearViewer, client, dealId, documentId],
  );

  useEffect(() => {
    if (!hideHeader) headingRef.current?.focus();
    const retire = () => clearViewer("expired");
    window.addEventListener("doctorcre-session-invalidated", retire);
    if (!preloadedExtractionRef.current) {
      void loadExtraction(initialExtractionId, initialPage, null);
    }
    return () => {
      requestRef.current.retired = true;
      requestRef.current.controller?.abort();
      window.removeEventListener("doctorcre-session-invalidated", retire);
    };
  }, [clearViewer, hideHeader, initialExtractionId, initialPage, loadExtraction]);

  const activeExtraction = viewerState.kind === "ready" ? viewerState.extraction : null;
  const activePageText = activeExtraction?.pages[pageNumber - 1] ?? "";
  const isViewingEarlierExtraction =
    activeExtraction !== null && latestExtractionId !== null && activeExtraction.extraction_id !== latestExtractionId;

  const captureSelection = useCallback(() => {
    if (!activeExtraction || !pageSurfaceRef.current) return;
    const anchor = readDomClauseSelection(pageSurfaceRef.current, activePageText, pageNumber, activeExtraction);
    if (anchor) {
      setSelection(anchor);
      setHighlight({ page: anchor.page, start: anchor.start, end: anchor.end });
    }
  }, [activeExtraction, activePageText, pageNumber]);

  const handleOpenExtraction = useCallback(
    (extractionId: string, page: number, nextHighlight?: { start: number; end: number }) => {
      if (activeExtraction && activeExtraction.extraction_id === extractionId.toLowerCase()) {
        const clamped = Math.max(1, Math.min(activeExtraction.pages.length, page));
        setPageNumber(clamped);
        setPageInput(String(clamped));
        setSelection(null);
        setHighlight(nextHighlight ? { page: clamped, start: nextHighlight.start, end: nextHighlight.end } : null);
        return;
      }
      void loadExtraction(extractionId, page, nextHighlight ?? null);
    },
    [activeExtraction, loadExtraction],
  );

  return (
    <section aria-label="Document text and clause comments" className="clause-viewer">
      {!hideHeader && (
        <header className="clause-viewer-head">
          <h2 ref={headingRef} tabIndex={-1}>
            {viewerState.kind === "expired" ? "Document text" : filename}
          </h2>
          <button
            type="button"
            className="clause-btn"
            onClick={() => {
              clearViewer("expired");
              onClose();
            }}
          >
            Close document text
          </button>
        </header>
      )}

      {isViewingEarlierExtraction && (
        <div className="clause-viewer-banner" role="status">
          <span>Viewing earlier extraction anchored to a saved comment.</span>
          <button type="button" className="clause-btn" onClick={() => void loadExtraction(null, 1, null)}>
            Return to latest extraction
          </button>
        </div>
      )}

      <div role="status" aria-live="polite">
        {viewerState.kind === "loading" && <p className="clause-status">Loading document text…</p>}
        {viewerState.kind === "expired" && (
          <p className="clause-status">Session expired. Sign in again to view document text.</p>
        )}
        {viewerState.kind === "no_text" && <p className="clause-status">This document has no extracted text yet.</p>}
        {viewerState.kind === "unavailable" && (
          <p className="clause-status clause-status-error">Document text could not be read.</p>
        )}
      </div>

      {viewerState.kind === "unavailable" && (
        <div className="clause-actions">
          <button
            type="button"
            className="clause-btn"
            onClick={() => void loadExtraction(lastRequestedExtractionRef.current, pageNumber, null)}
          >
            Reload document text
          </button>
        </div>
      )}

      {viewerState.kind !== "expired" && (
        <div className="clause-viewer-grid">
          <section className="clause-text-pane" aria-label="Extracted document text">
            {activeExtraction && (
              <>
                <form
                  className="clause-page-controls"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const nextPage = Number(pageInput);
                    if (Number.isInteger(nextPage) && nextPage >= 1 && nextPage <= activeExtraction.pages.length) {
                      setPageNumber(nextPage);
                      setSelection(null);
                    }
                  }}
                >
                  <label htmlFor={pageInputId}>
                    Page
                    <input
                      id={pageInputId}
                      type="number"
                      min={1}
                      max={activeExtraction.pages.length}
                      required
                      value={pageInput}
                      onChange={(event) => setPageInput(event.target.value)}
                    />
                  </label>
                  <span>of {activeExtraction.pages.length}</span>
                  <button type="submit" className="clause-btn">
                    Go to page
                  </button>
                </form>
                <p className="clause-page-hint">Highlight any clause below to comment, file a deal note, or ask Doc.</p>
                <pre
                  ref={pageSurfaceRef}
                  className="clause-page-surface"
                  data-clause-page-text=""
                  data-page={pageNumber}
                  data-extraction-id={activeExtraction.extraction_id}
                  onMouseUp={captureSelection}
                  onKeyUp={captureSelection}
                >
                  {renderHighlightedPage(
                    activePageText,
                    highlight && highlight.page === pageNumber ? { start: highlight.start, end: highlight.end } : null,
                  )}
                </pre>
              </>
            )}
          </section>

          <DealClauseComments
            dealId={dealId}
            documentId={documentId}
            documentName={filename}
            latestExtractionId={latestExtractionId}
            selection={selection}
            client={client}
            onClearSelection={() => {
              setSelection(null);
              setHighlight(null);
            }}
            onOpenExtraction={handleOpenExtraction}
            onNoteFiled={onNoteFiled}
            onAskDoc={onAskDoc}
            onEmailDraftPrepared={onEmailDraftPrepared}
            onSessionExpired={() => clearViewer("expired")}
          />
        </div>
      )}
    </section>
  );
}

export function DocumentTextViewer({
  source,
  client,
  onClose,
  clauseComments,
}: {
  source: Source;
  client: DocumentTextClient;
  onClose(): void;
  clauseComments?:
    | {
        client: DealClauseCommentsClient;
        initialExtraction?: EngineDocumentExtraction | undefined;
        initialExtractionId?: string | null | undefined;
        initialPage?: number | undefined;
        hideHeader?: boolean | undefined;
        onNoteFiled?: ((receipt: DealNoteCitationReceipt) => void) | undefined;
        onAskDoc?: ((context: DocumentClauseContext, question: string) => void | Promise<void>) | undefined;
        onEmailDraftPrepared?: ((receipt: ClauseEmailDraftReceipt) => void) | undefined;
      }
    | undefined;
}) {
  if (clauseComments) {
    return (
      <EngineDocumentTextViewer
        dealId={source.deal_id}
        documentId={source.attachment_id}
        filename={source.filename}
        initialExtraction={clauseComments.initialExtraction}
        initialExtractionId={clauseComments.initialExtractionId}
        initialPage={clauseComments.initialPage}
        hideHeader={clauseComments.hideHeader}
        client={clauseComments.client}
        onClose={onClose}
        onNoteFiled={clauseComments.onNoteFiled}
        onAskDoc={clauseComments.onAskDoc}
        onEmailDraftPrepared={clauseComments.onEmailDraftPrepared}
      />
    );
  }
  return <LegacyDocumentTextViewer source={source} client={client} onClose={onClose} />;
}

function LegacyDocumentTextViewer({
  source,
  client,
  onClose,
}: {
  source: Source;
  client: DocumentTextClient;
  onClose(): void;
}) {
  const initial = useRef({ source, client });
  const [state, setState] = useState<State>({ kind: "loading" });
  const [pageInput, setPageInput] = useState("1");
  const request = useRef<{ generation: number; controller: AbortController | null; retired: boolean; busy: boolean }>({
    generation: 0,
    controller: null,
    retired: false,
    busy: false,
  });
  const retry = useRef<TextRequest>(source);
  const tail = useRef<QuoteFragment | null>(null);
  const textHash = useRef<string | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const invalidate = useCallback(() => {
    request.current.generation++;
    request.current.controller?.abort();
    request.current.controller = null;
    request.current.busy = false;
    textHash.current = undefined;
    tail.current = null;
  }, []);
  const load = useCallback(
    async (position?: TextPosition) => {
      const { source, client } = initial.current;
      const current = request.current;
      if (current.retired || current.busy) return;
      const args: TextRequest = {
        deal_id: source.deal_id,
        attachment_id: source.attachment_id,
        content_hash: source.content_hash,
        ...position,
      };
      retry.current = args;
      const generation = ++current.generation;
      const controller = new AbortController();
      current.controller = controller;
      current.busy = true;
      setState({ kind: "loading" });
      try {
        const value = await client.readDealDocumentText(args, { signal: controller.signal });
        if (current.retired || generation !== current.generation) return;
        if (typeof value === "object" && value !== null && "error" in value && value.error === "source_changed") {
          invalidate();
          setState({ kind: "source_changed" });
          return;
        }
        const chunk = parseDocumentText(value, args, textHash.current);
        if (chunk.status === "produced") {
          textHash.current = chunk.text_hash;
          setPageInput(String(chunk.lines.at(0)?.page ?? 1));
          const lines = joinQuoteContinuation(tail.current, chunk.lines);
          tail.current = lines.at(-1) ?? null;
          setState({ kind: "ready", chunk: { ...chunk, lines } });
        } else
          setState({
            kind:
              chunk.status === "no_text" ? "no_text" : chunk.reason === "not_produced" ? "not_ready" : "unsupported",
          });
      } catch (error) {
        if (current.retired || generation !== current.generation) return;
        if (
          typeof error === "object" &&
          error !== null &&
          "status" in error &&
          (error.status === 401 || error.status === 403)
        ) {
          current.retired = true;
          invalidate();
          setState({ kind: "expired" });
        } else if (
          typeof error === "object" &&
          error !== null &&
          (("error" in error && error.error === "source_changed") ||
            ("payload" in error &&
              typeof error.payload === "object" &&
              error.payload !== null &&
              "error" in error.payload &&
              error.payload.error === "source_changed"))
        ) {
          invalidate();
          setState({ kind: "source_changed" });
        } else setState({ kind: "unavailable" });
      } finally {
        if (generation === current.generation) {
          current.busy = false;
          current.controller = null;
        }
      }
    },
    [invalidate],
  );
  useEffect(() => {
    heading.current?.focus();
    const retire = () => {
      request.current.retired = true;
      invalidate();
      setState({ kind: "expired" });
    };
    window.addEventListener("doctorcre-session-invalidated", retire);
    void load();
    return () => {
      request.current.retired = true;
      invalidate();
      window.removeEventListener("doctorcre-session-invalidated", retire);
    };
  }, [invalidate, load]);
  const chunk = state.kind === "ready" ? state.chunk : null;
  return (
    <section aria-label="Document text" className="document-text-viewer">
      <h3 ref={heading} tabIndex={-1} style={{ overflowWrap: "anywhere" }}>
        {state.kind === "expired" ? "Document text" : source.filename}
      </h3>
      <button
        type="button"
        className="btn"
        onClick={() => {
          invalidate();
          onClose();
        }}
      >
        Close document text
      </button>
      <p>
        Extracted text may differ from the original layout. Line numbers refer to extracted lines, including blank
        lines.
      </p>
      <div role="status" aria-live="polite">
        {state.kind === "loading" && <p>Loading document text…</p>}
        {state.kind === "expired" && <p>Session expired. Sign in again to view document text.</p>}
        {state.kind === "source_changed" && (
          <p>The original document changed. Close this viewer, refresh documents and reopen the current file.</p>
        )}
        {state.kind === "unavailable" && <p>Document text could not be read.</p>}
        {state.kind === "not_ready" && <p>Retained text is not ready for this document.</p>}
        {state.kind === "no_text" && <p>This document has no text layer.</p>}
        {state.kind === "unsupported" && <p>Text is unavailable for this file type or extraction limits.</p>}
      </div>
      {["unavailable", "not_ready", "no_text", "unsupported"].includes(state.kind) && (
        <button
          type="button"
          className="btn"
          onClick={() =>
            void load(
              retry.current.page === undefined
                ? undefined
                : { page: retry.current.page, line: retry.current.line ?? 1, offset: retry.current.offset ?? 0 },
            )
          }
        >
          Retry document text
        </button>
      )}
      {chunk && (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const page = Number(pageInput);
              if (Number.isInteger(page) && page >= 1 && page <= chunk.page_count)
                void load({ page, line: 1, offset: 0 });
            }}
          >
            <label>
              Page{" "}
              <input
                type="number"
                min={1}
                max={chunk.page_count}
                required
                value={pageInput}
                onChange={(event) => setPageInput(event.target.value)}
              />
            </label>
            <span> of {chunk.page_count}</span>{" "}
            <button className="btn" type="submit">
              Read page
            </button>
          </form>
          <QuoteLines
            key={request.current.generation}
            source={{ ...source, text_hash: chunk.text_hash, text_format_version: chunk.text_format_version }}
            fragments={chunk.lines}
          />
          {chunk.next && (
            <button
              className="btn"
              type="button"
              onClick={() => {
                if (chunk.next) void load(chunk.next);
              }}
            >
              Read next chunk
            </button>
          )}
        </>
      )}
    </section>
  );
}
