import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { z } from "zod";

import { type DocLink, type DocLinkRequest, docLinkMessage, readDocLinkStatus, requestDocLink } from "./doc-link";
import { DocActionPreferenceSettings, DocPreferenceSettings } from "./doc-preference-settings";
import { DocStandingJobSettings } from "./doc-standing-job-settings";

function DocLinkSettings({ request }: { request: DocLinkRequest }) {
  const [status, setStatus] = useState<DocLink | null>(null);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const [code, setCode] = useState("");
  const [copiedCode, setCopiedCode] = useState("");
  const codeView = useRef(0);
  const codeText = useRef<HTMLElement>(null);

  useEffect(() => {
    const lifetime = new AbortController();
    function clearCode() {
      codeView.current++;
      flushSync(() => {
        setCode("");
        setNotice("");
      });
    }
    addEventListener("hashchange", clearCode, { signal: lifetime.signal });
    addEventListener("pagehide", clearCode, { signal: lifetime.signal });
    addEventListener("doctorcre-session-invalidated", clearCode, { signal: lifetime.signal });
    return () => lifetime.abort();
  }, []);

  useEffect(() => {
    if (!copiedCode) return;
    // eslint-disable-next-line no-restricted-syntax -- Single 2 s Copied label, cleared on code change or unmount.
    const timer = setTimeout(() => setCopiedCode(""), 2000);
    return () => clearTimeout(timer);
  }, [copiedCode]);

  const refresh = useCallback(async () => {
    setBusy(true);
    setNotice("");
    setStatus(await readDocLinkStatus(request));
    setBusy(false);
  }, [request]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function change(action: "issue" | "revoke") {
    const view = codeView.current;
    setBusy(true);
    setNotice("");
    try {
      if (action === "revoke") {
        await requestDocLink(request, "POST", "/revoke");
        setStatus({ status: "not_set_up", backend: null });
      } else {
        const response = await requestDocLink(request, "POST");
        const data: unknown = await response.json();
        if (
          !data ||
          typeof data !== "object" ||
          !("credential" in data) ||
          typeof data.credential !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/.test(data.credential)
        )
          throw new Error("Doc link code unavailable");
        setStatus({ status: "mac_off", backend: null });
        if (view === codeView.current) setCode(data.credential);
      }
    } catch {
      const current = await readDocLinkStatus(request);
      setStatus(current);
      if (action === "issue" && current && current.status !== "not_set_up")
        setNotice("The code could not be shown. Replace it to get a new one.");
      else if (action === "issue" && current?.status === "not_set_up")
        setNotice("Couldn't make a link code. Try again.");
      else if (action !== "revoke" || current?.status !== "not_set_up")
        setNotice("Couldn't confirm the change. Refresh Doc status.");
    } finally {
      setBusy(false);
    }
  }

  async function copyCode() {
    setNotice("");
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
    } catch {
      if (codeText.current) getSelection()?.selectAllChildren(codeText.current);
      setNotice("Press Cmd+C to copy.");
    }
  }

  return (
    <section className="card glass" aria-labelledby="docLinkTitle">
      <div className="card-heading">
        <h2 id="docLinkTitle">Doc link</h2>
      </div>
      <p role="status">
        {status
          ? (status.reason ?? docLinkMessage(status.status, status.backend, status.resetsAt))
          : busy
            ? "Checking Doc status…"
            : "Couldn't load Doc status."}
      </p>
      {notice && <p role="status">{notice}</p>}
      {code ? (
        <>
          <p>Paste this code at the Doc setup prompt on your Mac. The app shows it once.</p>
          <p className="mono">
            <code ref={codeText}>{code}</code>
          </p>
          <div className="pref-act">
            <button className="btn doc-link-copy" type="button" onClick={() => void copyCode()}>
              {copiedCode === code ? "Copied" : "Copy"}
            </button>
            <button
              className="btn"
              type="button"
              onClick={() => {
                setCode("");
                setNotice("");
              }}
            >
              Done
            </button>
          </div>
        </>
      ) : (
        <div className="pref-act">
          {status && (
            <button className="btn" type="button" disabled={busy} onClick={() => void change("issue")}>
              {status.status === "not_set_up" ? "Make link code" : "Replace link code"}
            </button>
          )}
          {status && status.status !== "not_set_up" && (
            <button className="btn" type="button" disabled={busy} onClick={() => void change("revoke")}>
              Revoke link code
            </button>
          )}
          <button className="btn" type="button" disabled={busy} onClick={() => void refresh()}>
            Refresh Doc status
          </button>
        </div>
      )}
    </section>
  );
}

export const approvalScope = z.object({
  id: z.guid(),
  capability: z.enum(["file_write", "command_execution", "external_change"]),
  target: z.string(),
  limits: z.string(),
  file_write: z
    .object({ byte_count: z.int().nonnegative(), sha256: z.string(), text: z.string().optional() })
    .optional(),
});
export type ApprovalScope = z.infer<typeof approvalScope>;
const capabilities: Record<ApprovalScope["capability"], string> = {
  file_write: "File write",
  command_execution: "Run a command",
  external_change: "Change data outside DoctorCRE",
};

export function ApprovalDetails({ scope }: { scope: ApprovalScope }) {
  return (
    <>
      <p>{capabilities[scope.capability]}</p>
      <p>{scope.target}</p>
      {scope.file_write && (
        <>
          <p>
            Write {scope.file_write.byte_count} {scope.file_write.byte_count === 1 ? "byte" : "bytes"} now.
          </p>
          {scope.file_write.text === undefined ? (
            <p>SHA-256 {scope.file_write.sha256}</p>
          ) : (
            <p className="doc-chat__reply">{scope.file_write.text}</p>
          )}
        </>
      )}
      <p>{scope.limits}</p>
    </>
  );
}

const grantPath = "/api/engine/doc/grants";
const grantList = z.object({ grants: z.array(approvalScope) });

function DocGrantSettings({ request }: { request: DocLinkRequest }) {
  const [grants, setGrants] = useState<ApprovalScope[] | null>(null);
  const [notice, setNotice] = useState("");
  const [revoking, setRevoking] = useState(false);
  const lifetime = useRef<AbortController | null>(null);

  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        const response = await request(grantPath, { signal });
        if (!response.ok) throw Error("Doc approvals unavailable");
        const { grants } = grantList.parse(await response.json());
        if (!signal.aborted) setGrants(grants);
      } catch {
        if (!signal.aborted) setNotice("Couldn’t load Doc approvals.");
      }
    },
    [request],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void load(controller.signal);
    addEventListener(
      "doctorcre-session-invalidated",
      () => {
        controller.abort();
        setGrants(null);
        setNotice("");
      },
      { once: true, signal: controller.signal },
    );
    return () => controller.abort();
  }, [load]);

  async function revoke(id: string) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || revoking) return;
    setRevoking(true);
    setNotice("");
    try {
      const response = await request(`${grantPath}/${encodeURIComponent(id)}/revoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idempotency_key: crypto.randomUUID() }),
        signal,
      });
      if (!response.ok) throw Error("Doc approval revocation failed");
      if (!signal.aborted) setGrants((saved) => saved?.filter((grant) => grant.id !== id) ?? null);
    } catch {
      if (!signal.aborted) setNotice("Couldn’t revoke the Doc approval. Try again.");
    } finally {
      if (!signal.aborted) setRevoking(false);
    }
  }

  return (
    <section className="card glass" aria-labelledby="docGrantsTitle">
      <h2 id="docGrantsTitle">Doc approvals</h2>
      {grants?.map((scope) => (
        <div key={scope.id}>
          <ApprovalDetails scope={scope} />
          <button className="btn" type="button" disabled={revoking} onClick={() => void revoke(scope.id)}>
            Revoke
          </button>
        </div>
      ))}
      {grants?.length === 0 && <p>No active approvals.</p>}
      {notice && <p role="status">{notice}</p>}
      {!grants && notice && (
        <button
          className="btn"
          type="button"
          onClick={() => {
            const signal = lifetime.current?.signal;
            if (signal && !signal.aborted) {
              setNotice("");
              void load(signal);
            }
          }}
        >
          Retry approvals
        </button>
      )}
    </section>
  );
}

export function mountDocLinkSettings(element: Element, request: DocLinkRequest) {
  createRoot(element).render(
    <>
      <DocLinkSettings request={request} />
      <DocStandingJobSettings request={request} />
      <DocActionPreferenceSettings request={request} />
      <DocPreferenceSettings request={request} />
      <DocGrantSettings request={request} />
    </>,
  );
}
