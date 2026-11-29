import { escapeText as esc } from './change-receipts.mjs';
import { sessionFetch } from './private-session.js';

export function renderClientPortalLink(url, grantDeal) {
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return '';
  const label = 'Client website<span class="sr-only"> (opens in a new tab)</span>';
  return grantDeal
    ? `<button class="client-portal-link" type="button" data-open-client-website="${esc(grantDeal)}">${label}</button>`
    : `<a class="client-portal-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
}

const websitePath = deal => `/api/engine/deals/${encodeURIComponent(deal)}/client-website`;
const requestWebsite = (path, body) => sessionFetch(path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(10_000),
});

export async function openEngineClientWebsite(deal) {
  const tab = window.open('', '_blank');
  if (!tab) return 'Allow pop-ups for DoctorCRE and try again.';
  tab.opener = null;
  tab.document.body.textContent = 'Opening client website…';
  try {
    const response = await requestWebsite(websitePath(deal) + '/open', {});
    const { url } = await response.json();
    const shareOrigin = response.headers.get('x-doctorcre-client-website-origin');
    if (response.ok && typeof url === 'string' && shareOrigin?.startsWith('https://')
        && url.startsWith(shareOrigin + '/')
        && /^\/[a-z0-9][a-z0-9-]{0,62}\/\?grant=[\da-f-]{36}$/.test(url.slice(shareOrigin.length))) {
      tab.location.replace(url);
      return null;
    }
  } catch { /* Close the waiting tab if it cannot open the site. */ }
  tab.close();
  return 'Could not open the client website. Refresh the deal and try again.';
}
