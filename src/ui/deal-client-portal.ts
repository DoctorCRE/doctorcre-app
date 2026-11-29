export type ClientPortalView = { deal: string; url: unknown; clientName: unknown };

const COPY_LABEL = "Copy client link";
const esc = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

/** The partners' view of the client's site. The share site refuses framing, so the site opens in its own tab. */
export function clientPortalHtml({ deal, url, clientName }: ClientPortalView): string {
  if (typeof url !== "string" || !/^https:\/\/[^/]/i.test(url))
    return '<p class="deal-client-portal-none">No client website yet.</p>';
  const title = typeof clientName === "string" && clientName ? `Website for ${esc(clientName)}` : "Client website";
  const open = `data-open-client-website="${esc(deal)}"`;
  const newTab = '<span class="sr-only"> (opens in a new tab)</span>';
  return `<section class="deal-client-portal" aria-labelledby="deal-client-portal-title">
  <div class="deal-client-portal-line"><h2 id="deal-client-portal-title">${title}</h2><button class="btn" type="button" data-copy-client-link="${esc(url)}">${COPY_LABEL}</button><button class="btn btn-primary" type="button" ${open}>Open as client${newTab}</button></div>
  <button class="deal-client-portal-preview" type="button" ${open}><span>${esc(url.replace(/^https:\/\//i, "").replace(/\/$/, ""))}</span><span aria-hidden="true">↗</span>${newTab}</button>
</section>`;
}

/** Copies the client's own link, the one that asks for their password, and says Copied on the button. */
export async function copyClientLink(button: HTMLButtonElement, clipboard: Pick<Clipboard, "writeText">) {
  const url = button.dataset.copyClientLink;
  if (!url) return;
  try {
    await clipboard.writeText(url);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Couldn't copy";
  }
  // eslint-disable-next-line no-restricted-syntax -- Single 2 s Copied label reset per click, owned by this button.
  setTimeout(() => {
    button.textContent = COPY_LABEL;
  }, 2000);
}

type ClientCopyPreview = { snapshot_id: string; content: string };
type ClientCopyClient = {
  prepareClientCopy(deal: string): Promise<ClientCopyPreview>;
  approveClientCopy(deal: string, snapshot: string): Promise<{ snapshot_id: string }>;
  downloadClientCopy(deal: string, snapshot: string): Promise<Blob>;
};

function previewChanged(error: unknown): boolean {
  return (
    error instanceof Error &&
    "status" in error &&
    error.status === 409 &&
    "payload" in error &&
    typeof error.payload === "object" &&
    error.payload !== null &&
    "error" in error.payload &&
    error.payload.error === "preview_changed"
  );
}

type ClientCopyView = { deal: string; canPrepare: boolean; latestReleased: string | null };

export function mountClientCopy(
  host: HTMLElement,
  { deal, canPrepare, latestReleased }: ClientCopyView,
  client: ClientCopyClient,
) {
  host.innerHTML = `<section aria-labelledby="deal-client-copy-title">
    <h2 id="deal-client-copy-title">Client copy</h2>
    <button class="btn" type="button" data-prepare>Prepare</button>
    <p role="status"></p>
    <div class="deal-document-text" hidden>
      <h3 id="deal-client-copy-preview">Client copy preview</h3>
      <pre aria-labelledby="deal-client-copy-preview"></pre>
    </div>
    <button class="btn btn-primary" type="button" data-approve hidden>Approve</button>
    <button class="btn" type="button" data-download hidden>Download approved copy</button>
  </section>`;
  const prepare = host.querySelector<HTMLButtonElement>("[data-prepare]");
  const approve = host.querySelector<HTMLButtonElement>("[data-approve]");
  const download = host.querySelector<HTMLButtonElement>("[data-download]");
  const status = host.querySelector<HTMLElement>('[role="status"]');
  const previewBox = host.querySelector<HTMLElement>(".deal-document-text");
  const content = host.querySelector("pre");
  if (!prepare || !approve || !download || !status || !previewBox || !content) return;

  let preview: ClientCopyPreview | null = null;
  let released = latestReleased;
  prepare.hidden = !canPrepare;
  download.hidden = released === null;
  const controls = [prepare, approve, download];

  const run = async (action: () => Promise<void>, fallback: string) => {
    for (const control of controls) control.disabled = true;
    status.textContent = "";
    try {
      await action();
    } catch {
      status.textContent = fallback;
    } finally {
      for (const control of controls) control.disabled = false;
      content.textContent = preview?.content ?? "";
      previewBox.hidden = approve.hidden = preview === null;
      download.hidden = released === null;
    }
  };

  prepare.addEventListener(
    "click",
    () =>
      void run(async () => {
        preview = await client.prepareClientCopy(deal);
      }, "Couldn’t prepare the client copy. Try again."),
  );

  approve.addEventListener("click", () => {
    if (!preview) return;
    const { snapshot_id } = preview;
    void run(async () => {
      try {
        const approved = await client.approveClientCopy(deal, snapshot_id);
        released = approved.snapshot_id;
        preview = null;
        status.textContent = "Client copy approved.";
      } catch (error) {
        if (!previewChanged(error)) throw error;
        preview = null;
        if (!host.isConnected) return;
        try {
          preview = await client.prepareClientCopy(deal);
          status.textContent = "The client copy changed. Review the new preview before approving.";
        } catch {
          status.textContent = "The client copy changed. Choose Prepare to see the new preview.";
        }
      }
    }, "Couldn’t confirm approval. Try again.");
  });

  download.addEventListener("click", () => {
    if (!released) return;
    const snapshot = released;
    void run(async () => {
      const blob = await client.downloadClientCopy(deal, snapshot);
      if (!host.isConnected) return;
      const link = document.createElement("a");
      const url = URL.createObjectURL(blob);
      try {
        link.href = url;
        link.download = "playbook.txt";
        link.click();
      } finally {
        URL.revokeObjectURL(url);
      }
    }, "Couldn’t download the client copy. Try again.");
  });
}
