const placeholderLines = '<span class="skeleton-line"></span><span class="skeleton-line short"></span>';

export function boardPlaceholderHtml(view: string | null) {
  if (view === "list")
    return `<div class="deal-list board-placeholder" aria-hidden="true">${`<div class="board-placeholder-row">${placeholderLines}</div>`.repeat(6)}</div>`;
  return [3, 2, 2, 1, 1, 1, 1]
    .map(
      (cards) =>
        `<div class="kanban-column board-placeholder" aria-hidden="true"><h3><span class="skeleton-line short"></span></h3>${`<div class="board-placeholder-card">${placeholderLines}</div>`.repeat(cards)}</div>`,
    )
    .join("");
}

export const dealPlaceholderHtml = `<p class="sr-only" role="status">Updating…</p><div class="deal-placeholder" aria-hidden="true">${`<section class="panel-section"><span class="skeleton-line short"></span><span class="skeleton-line"></span><span class="skeleton-line"></span>${placeholderLines}</section>`.repeat(2)}</div>`;

export function directoryTilePlaceholderHtml(count: number) {
  return `<ul class="directory-tile-grid" aria-hidden="true">${`<li><span class="directory-tile">${placeholderLines}</span></li>`.repeat(count)}</ul>`;
}

export const workspaceTabs = [
  { id: "overview", label: "Overview" },
  { id: "plan", label: "Plan" },
  { id: "activity", label: "Activity" },
  { id: "tours", label: "Tours" },
  { id: "documents", label: "Documents" },
  { id: "client-portal", label: "Client website" },
] as const;
type WorkspaceTab = (typeof workspaceTabs)[number]["id"];

export function requestedDealTab(params: URLSearchParams): WorkspaceTab {
  const tab = params.get("tab");
  if (params.has("property") || tab === "tours") return "tours";
  if (params.has("document") || tab === "documents") return "documents";
  if (tab === "timeline" || tab === "correspondence") return "activity";
  if (tab === "client-view") return "client-portal";
  return tab === "plan" || tab === "activity" || tab === "client-portal" ? tab : "overview";
}

export function dealTabsHtml(selected: WorkspaceTab) {
  const isHidden = (id: WorkspaceTab) => id === "plan" || id === "client-portal";
  const active = isHidden(selected) ? "overview" : selected;
  return workspaceTabs
    .map(({ id, label }) => {
      const hidden = isHidden(id);
      return `<button class="workspace-tab" type="button" role="tab" id="tab-${id}" aria-controls="workspace-${id}" aria-selected="${id === active}" tabindex="${id === active ? 0 : -1}" data-workspace-tab="${id}"${hidden ? " hidden" : ""}>${label}</button>`;
    })
    .join("");
}
