import { TOUCH_LAYOUT } from './touch-layout.js';
import { resolveDealroomBoot } from './boot-mode.js';
import { mountAutoRefresh } from './auto-refresh.mjs';

const waiting = '<span class="skeleton-line"></span><span class="skeleton-line short"></span>';
const time = value => { const date = new Date(value || ''); return Number.isFinite(date.valueOf()) ? date.toLocaleTimeString([], { hour:'numeric', minute:'2-digit', hour12:true }) : '—'; };
const DRAWN_NO_TODAY_PATHS = new Set([
  '/deals',
  '/clients',
  '/leads',
  '/vendors',
  '/updates',
  '/notifications',
  '/settings',
  '/doc-chats',
]);
function hasGenericToday(pathname, search, hasCalendarPanel) {
  if (hasCalendarPanel) return false;
  if (pathname === '/' && new URLSearchParams(search).get('view') !== 'charts') return false;
  return !DRAWN_NO_TODAY_PATHS.has(pathname) && !pathname.startsWith('/doc/conversations/');
}

function createAppLayout(root, title = '') {
  const todayContent = `<section class="calendar-panel" aria-label="Meetings"><h3>Meetings</h3><div id="appScheduleSlot" role="status" aria-busy="true">${waiting}</div><div id="appMeetingReviews" hidden></div></section>
      <section aria-labelledby="appRemindersTitle"><h3 id="appRemindersTitle">Dated reminders</h3><div id="appTodayOwners" hidden></div><div id="appTodayLate" hidden><h4>Late</h4><div id="appTodayNeeds"></div></div><div id="appTodayNext" role="status" aria-busy="true">${waiting}</div></section>
      <button type="button" id="appTodayRetry" class="app-layout-item" hidden>Retry Today</button>`;
  const layout = root.createElement('div');
  layout.id = 'appLayout';
  layout.className = 'app-layout';
  layout.innerHTML = `<aside id="appSidebar" class="app-layout-sidebar"><div class="app-layout-sidebar-head"><h2></h2><button type="button" data-layout-close="sidebar" aria-label="Close workspace">‹</button></div></aside>
    <div class="app-layout-center"><div id="appTopbar" class="app-layout-topbar" role="region" aria-label="App controls"><button type="button" id="appSidebarToggle" aria-label="Workspace sidebar" aria-controls="appSidebar" aria-expanded="false" title="Workspace sidebar">☷</button><span class="app-layout-title"></span><button type="button" id="appTodayToggle" aria-label="Today sidebar" aria-controls="appToday" aria-expanded="true" title="Today">◷</button></div><div class="app-layout-tabbar" role="navigation" aria-label="Page controls"><div id="appTabsSlot" class="app-layout-tabs" role="group"></div></div><div id="appToolsSlot" class="app-layout-tools"></div><div id="appMainSlot" class="app-layout-main"></div></div>
    <aside id="appToday" class="app-layout-today" aria-labelledby="appTodayTitle"><div class="app-layout-sidebar-head"><h2 id="appTodayTitle">Today</h2><time id="appSyncTime" hidden></time><button type="button" data-layout-close="today" aria-label="Close Today">›</button></div><p id="appConnection" role="status" hidden></p>${todayContent}</aside>
    <button class="app-layout-scrim" id="appDrawerScrim" type="button" aria-label="Close sidebar" hidden></button>`;
  layout.querySelector('#appSidebar').setAttribute('aria-label', `${title} workspace`);
  layout.querySelector('#appTabsSlot').setAttribute('aria-label', `${title} views`);
  layout.querySelector('#appSidebar h2').textContent = layout.querySelector('.app-layout-title').textContent = title;
  return layout;
}

// Slots contain the page's original nodes, not copies. IDs, listeners, drafts and
// lazy tab reads therefore retain their existing owner across layout changes.
export function mountAppLayout(root, host, pathname) {
  if (root.getElementById('appLayout')) return;
  const win = root.defaultView || globalThis.window;
  const pageKey = pathname === '/deals' ? '/deals' : pathname;
  const calendarPanel = pathname === '/calendar' && root.getElementById('dayPanel');
  const genericToday = hasGenericToday(pathname, win.location.search, Boolean(calendarPanel));
  if (!genericToday) delete root.documentElement.dataset.firstToday;
  const title = pathname === '/' ? 'Home' : pathname === '/vendors' ? 'Vendors' : pathname === '/clients' ? 'Clients' : pathname === '/deals' ? 'Local Deals' : root.title.split('·')[0].trim() || root.querySelector('main h1, .page-kicker')?.textContent.trim();
  const engineToday = root.documentElement.hasAttribute('data-home-today-from-engine');
  const layout = createAppLayout(root, title);
  host.after(layout);
  const skip = root.querySelector('.skip');
  if (skip) host.querySelector('header')?.prepend(skip);
  const main = layout.querySelector('#appMainSlot');
  // Modals and fixed feedback belong to the viewport, outside page regions.
  root.querySelectorAll('.record-backdrop, aside.record-panel, .room-toast').forEach(node => root.body.append(node));
  // Lift declarative page slots before putting the remaining page into main.
  const pageViews = layout.querySelector('#appTabsSlot');
  const slots = {
    title: layout.querySelector('.app-layout-title'),
    tabs: pageViews,
    actions: pageViews,
    sidebar: layout.querySelector('#appToolsSlot'),
    moves: !engineToday && genericToday && layout.querySelector('#appToday'),
  };
  for (const node of [...root.querySelectorAll('[data-layout-slot]')]) {
    const slot = node.dataset.layoutSlot;
    const target = slots[slot];
    if (!target) continue;
    if (slot === 'title') { node.classList.add('app-layout-title'); target.replaceWith(node); slots.title = node; }
    else target.append(node);
  }
  // A page heading lifted into the toolbar row would repeat the top bar title, so it becomes that title.
  const toolsHeading = layout.querySelector('#appToolsSlot h1');
  if (toolsHeading && !root.querySelector('[data-layout-slot="title"]')) { toolsHeading.classList.add('app-layout-title'); slots.title.replaceWith(toolsHeading); slots.title = toolsHeading; }
  for (const node of [...root.body.children]) {
    if (node === host || node === layout || ['SCRIPT','DIALOG'].includes(node.tagName) || node.matches('.app-first-loading, .app-shell-account-menu, .skip, .toast, .receipt-dock, .record-backdrop, aside.record-panel, .room-toast')) continue;
    const focusedSearch = pathname === '/search' && node.contains(root.getElementById('searchQuery')) && node.contains(root.activeElement);
    if (focusedSearch && main.moveBefore) main.moveBefore(node, null);
    else if (focusedSearch) {
      let composing = root.getElementById('searchQuery').dataset.composing === 'true';
      const moveWhenReady = event => {
        if (composing || node.contains(event?.relatedTarget) || node.contains(root.activeElement)) return;
        node.removeEventListener('focusout', moveWhenReady);
        node.removeEventListener('compositionstart', startComposition);
        node.removeEventListener('compositionend', endComposition);
        main.append(node);
      };
      const startComposition = () => { composing = true; };
      const endComposition = () => { composing = false; moveWhenReady(); };
      node.addEventListener('compositionstart', startComposition);
      node.addEventListener('compositionend', endComposition);
      node.addEventListener('focusout', moveWhenReady);
    }
    else main.append(node);
  }
  root.body.classList.add('has-app-layout');
  const pageRefresh = layout.querySelector('[data-layout-slot="status"] [data-layout-refresh]');
  const pageMoves = layout.querySelector('[data-layout-slot="moves"]');
  const phone = win.matchMedia(pathname === "/leads" ? "(max-width:1023px)" : TOUCH_LAYOUT);
  // Desktop tabs share the top bar with the title until they would wrap or squeeze it; then, like the phone, they get their own row.
  const topbar = layout.querySelector('#appTopbar');
  const tabbar = layout.querySelector('.app-layout-tabbar');
  const crowded = node => node.scrollWidth > node.clientWidth + 1 || node.offsetHeight > topbar.clientHeight;
  // A page can hand its title links to the phone's tab row, leaving its heading as the title,
  // unless that heading only repeats the current link and is hidden.
  const phoneTabs = [...slots.title.querySelectorAll('[data-phone-slot="tabs"]')];
  const placeTabs = () => {
    const home = phone.matches && !slots.title.querySelector('h1.repeats-page') ? pageViews : slots.title;
    for (const node of phoneTabs) if (node.parentNode !== home) home.prepend(node);
    if (!phone.matches) {
      slots.title.after(pageViews);
      if (!crowded(slots.title) && !crowded(pageViews)) return;
    }
    tabbar.prepend(pageViews);
  };
  placeTabs();
  phone.addEventListener('change', placeTabs);
  // Moving the tabs never resizes the top bar, so watching it cannot loop; page scripts fill some tabs after mount.
  if (win.ResizeObserver) new win.ResizeObserver(placeTabs).observe(topbar);
  new win.MutationObserver(placeTabs).observe(pageViews, { childList: true, subtree: true, characterData: true });
  if (phoneTabs.length) new win.MutationObserver(() => phone.matches && placeTabs()).observe(slots.title, { attributeFilter: ['class'], subtree: true });
  // Today starts collapsed so each main view keeps the full width, and every page remembers its own choice.
  // National Accounts and Monday review share /deals with the board but are pages of their own.
  const view = pathname === '/deals' && { national: 'national', review: 'review', 'dropped-prospect': 'review' }[new URLSearchParams(win.location.search).get('view')];
  const todayKey = `doctorcre:today:${pathname}${view ? `?view=${view}` : ''}`;
  let sidebar = false, today = false, drawer = null;
  let drawerOpener = null;
  const background = new Map();
  try {
    const saved = win.localStorage.getItem(`doctorcre:sidebar:${pageKey}`);
    if (!engineToday && saved !== null) sidebar = saved === 'open';
    if (genericToday) {
      const savedToday = win.localStorage.getItem(todayKey);
      if (savedToday !== null) today = savedToday !== 'closed';
    }
  } catch {}
  const sidebarToggle = layout.querySelector('#appSidebarToggle'), todayToggle = layout.querySelector('#appTodayToggle');
  const todayPanel = layout.querySelector('#appToday');
  sidebarToggle.hidden = engineToday;
  if (!genericToday) {
    today = false;
    todayToggle.remove();
    // Keep the empty hidden host so the flagged desktop workspace still mounts without touching app-shell.js.
    todayPanel.replaceChildren();
    todayPanel.removeAttribute('aria-labelledby');
    todayPanel.hidden = true;
  }
  const paint = () => {
    layout.dataset.sidebar = sidebar ? 'open' : 'closed'; layout.dataset.today = today ? 'open' : 'closed'; layout.dataset.drawer = drawer || '';
    const leftOpen = phone.matches ? drawer === 'sidebar' : sidebar;
    const rightOpen = genericToday && (phone.matches ? drawer === 'today' : today);
    layout.querySelector('#appSidebar').inert = !leftOpen;
    todayPanel.inert = !rightOpen;
    sidebarToggle.setAttribute('aria-expanded', String(leftOpen));
    if (genericToday) todayToggle.setAttribute('aria-expanded', String(rightOpen));
    layout.querySelectorAll('[data-layout-close]').forEach(button => button.setAttribute('aria-expanded', String(button.dataset.layoutClose === 'sidebar' ? leftOpen : rightOpen)));
    layout.querySelector('#appDrawerScrim').hidden = !phone.matches || !drawer;
    if (phone.matches && drawer) {
      for (const node of [layout.querySelector('.app-layout-center'), ...root.body.children]) {
        if (node === layout || node.tagName === 'DIALOG') continue;
        if (!background.has(node)) background.set(node, node.inert);
        node.inert = true;
      }
    } else {
      for (const [node, inert] of background) node.inert = inert;
      background.clear();
    }
  };
  const openRegion = (region, opener = root.activeElement) => {
    if (region === 'today' && !genericToday) return;
    if (phone.matches) {
      drawerOpener = opener;
      drawer = region;
    } else if (region === 'sidebar') sidebar = true;
    else today = true;
    paint();
    if (phone.matches) layout.querySelector(`#${region === 'sidebar' ? 'appSidebar' : 'appToday'} button`).focus();
  };
  const toggle = region => {
    if (region === 'today' && !genericToday) return;
    if (phone.matches) { if (drawer === region) closeDrawer(); else openRegion(region); return; }
    else if (region === 'sidebar') { sidebar = !sidebar; try { win.localStorage.setItem(`doctorcre:sidebar:${pageKey}`, sidebar ? 'open' : 'closed'); } catch {} }
    else { today = !today; try { win.localStorage.setItem(todayKey, today ? 'open' : 'closed'); } catch {} }
    paint();
    if (region === 'sidebar' && !sidebar) sidebarToggle.focus();
    if (region === 'today' && !today) todayToggle.focus();
  };
  const closeDrawer = () => {
    const previous = drawer; drawer = null; paint();
    if (previous) (drawerOpener?.isConnected && !drawerOpener.closest("[inert]") ? drawerOpener : previous === 'sidebar' ? sidebarToggle : todayToggle).focus();
    drawerOpener = null;
  };
  layout.querySelector('#agendaButton')?.addEventListener('click', () => { if (phone.matches) closeDrawer(); });
  sidebarToggle.onclick = () => toggle('sidebar');
  if (genericToday) todayToggle.onclick = () => toggle('today');
  layout.querySelector('#appDrawerScrim').onclick = closeDrawer;
  layout.querySelectorAll('[data-layout-close]').forEach(button => button.onclick = () => phone.matches ? closeDrawer() : toggle(button.dataset.layoutClose));
  root.addEventListener('keydown', event => {
    if (!phone.matches || !drawer || root.querySelector('dialog:modal')) return;
    if (event.key === 'Escape') { event.preventDefault(); closeDrawer(); }
    if (event.key === 'Tab') {
      const panel = layout.querySelector(drawer === 'sidebar' ? '#appSidebar' : '#appToday');
      const focusable = [...panel.querySelectorAll(`a,button,input,select,textarea,[tabindex="0"]${drawer === 'today' ? ',summary' : ''}`)].filter(n => !n.disabled && n.getClientRects().length);
      const first = focusable[0], last = focusable.at(-1);
      if (!panel.contains(root.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
      else if (event.shiftKey && root.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && root.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  });
  phone.addEventListener('change', () => { drawer = null; paint(); });
  paint();
  root.addEventListener('doctorcre:open-today', () => {
    if ((engineToday || !genericToday) && pageMoves) pageMoves.scrollIntoView({ block: 'start' });
    else if (genericToday) openRegion('today');
  });
  // Page tab controllers retain selection and lazy reads. Give groups without
  // their own roving focus the same left/right keyboard affordance.
  const tabs = layout.querySelector('#appTabsSlot');
  const showSelectedTab = () => {
    const selected = tabs.querySelector('[aria-current="page"],[aria-selected="true"],[aria-pressed="true"]');
    if (!selected) return;
    const edge = selected.getBoundingClientRect(), viewport = tabs.getBoundingClientRect();
    if (edge.right > viewport.right) tabs.scrollLeft += edge.right - viewport.right;
    else if (edge.left < viewport.left) tabs.scrollLeft -= viewport.left - edge.left;
  };
  // eslint-disable-next-line no-restricted-syntax -- A single initial frame scrolls the selected tab into view; it performs no reads.
  win.requestAnimationFrame(showSelectedTab);
  phone.addEventListener('change', showSelectedTab);
  tabs.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.target.closest('[role="tablist"]') || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    const items = [...tabs.querySelectorAll('a,button')].filter(n => !n.disabled && n.getClientRects().length);
    const i = items.indexOf(root.activeElement); if (i < 0) return;
    event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (i + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  });
  if (calendarPanel && engineToday) tabbar.remove();
  let fanOut = false;
  let refreshToday = null;
  const refreshButton = root.createElement('button');
  refreshButton.id = 'appSyncRefresh';
  refreshButton.type = 'button';
  refreshButton.setAttribute('aria-label', 'Refresh workspace');
  refreshButton.textContent = '↻';
  (root.getElementById('accountWorkspaceControls') || layout.querySelector('.app-layout-sidebar-head')).append(refreshButton);
  refreshButton.onclick = () => {
    refreshToday?.();
    fanOut = true;
    try { root.querySelectorAll('[data-layout-refresh]').forEach(button => button.click()); } finally { fanOut = false; }
  };
  if (!genericToday) return;
  const boot = resolveDealroomBoot(globalThis.location);
  let client;
  const homeToday = import('./ui-home-today.generated.js')
    .then(module => module.mountHomeTodayPanel(layout.querySelector('#appToday'), async signal => {
      // Imported here so Home, which has no Today panel, never downloads them.
      const [{ createClient }, { scopedDeals }] = await Promise.all([import('./client.js'), import('./deal-review-model.js')]);
      client ??= await createClient(boot.mode, { ...boot.options, docContext: false });
      const deals = scopedDeals(await client.getBoard({ workspace: 'all', signal }), 'team');
      if (!deals) throw new Error('Could not load meeting deals');
      return deals;
    }, { waiting })).catch(() => {
      for (const [slot, message] of [['#appScheduleSlot', "Couldn't load meetings."], ['#appTodayNext', "Couldn't load dated reminders."]]) {
        layout.querySelector(slot).textContent = message;
        layout.querySelector(slot).setAttribute('aria-busy', 'false');
      }
      return null;
    });
  const connection = connected => {
    connected = connected && win.navigator.onLine !== false;
    const notice = layout.querySelector('#appConnection');
    notice.hidden = connected;
    const message = connected ? '' : 'Connection unavailable';
    if (notice.textContent !== message) notice.textContent = message;
  };
  const failedRead = () => {
    void homeToday.then(panel => panel?.clear(win.navigator.onLine === false ? 'offline' : 'unavailable'));
    connection(false);
  };
  const lifetime = new AbortController();
  const loadingRead = () => {
    connection(true);
    void homeToday.then(panel => panel?.clear('loading'));
  };
  const stampSyncTime = () => {
    const observed = new Date().toISOString();
    const stamp = layout.querySelector('#appSyncTime');
    stamp.textContent = `Updated ${time(observed)}`;
    stamp.dateTime = observed;
    stamp.hidden = false;
  };
  const refresh = async ({ signal } = {}) => {
    signal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    if (signal.aborted) return;
    if (win.navigator.onLine === false) { failedRead(); return; }
    const panel = await homeToday;
    if (signal.aborted) return;
    const connected = await panel?.refresh(signal);
    if (!signal.aborted) {
      connection(connected);
      if (connected) stampSyncTime();
    }
  };
  win.addEventListener('offline', failedRead);
  const auto = mountAutoRefresh({ document:root, window:win, refresh, onResume:loadingRead, onError:failedRead });
  refreshToday = () => auto.refresh();
  layout.querySelector('#appTodayRetry').onclick = refreshToday;
  pageRefresh?.addEventListener('click', () => { if (!fanOut) auto.refresh(); });
  void homeToday.then(() => auto.refresh());
  const invalidateSession = () => {
    lifetime.abort();
    auto.dispose();
    failedRead();
    void homeToday.then(panel => panel?.dispose());
  };
  win.addEventListener('doctorcre-session-invalidated', invalidateSession);
  win.addEventListener('pagehide', () => {
    lifetime.abort();
    win.removeEventListener('doctorcre-session-invalidated', invalidateSession);
    auto.dispose();
    win.removeEventListener('offline', failedRead);
  });
}
