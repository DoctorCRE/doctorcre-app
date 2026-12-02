const IDLE_MS = 30 * 60_000;
const PING_MS = 30_000;
const MAX_TRIES = 8;
const MAX_DELAY_MS = 60_000;
const NOT_LIVE_HINT = "Changes show when you come back to this tab or reload";

const directory = ["clients", "vendors", "relationships", "contact-reasons", "search"] as const;
const dealViews = ["deals-board", "deal", "pipeline", "home-deals", "home-drop-reasons"] as const;
const invoiceViews = ["invoices", "deal"] as const;
const tours = ["calendar", "home-tours", "deal"] as const;

const topics = {
  deal: [...dealViews, "home-inbox", "search"],
  lead: ["leads", "home-leads", "home-inbox", "search", "contact-reasons"],
  candidate: ["leads", "home-leads", "search"],
  party: [...directory, "leads", "deals-board", "deal"],
  party_company: directory,
  party_email: directory,
  party_link: directory,
  party_phone: directory,
  client: ["clients", "deal", "search"],
  activity: ["home-inbox", "deal", "relationships", "contact-reasons", "search"],
  next_step: ["home-inbox", "home-deals", "calendar", "deals-board", "deal", "pipeline", "contact-reasons", "leads"],
  email: ["home-inbox", "deal", "search"],
  meeting: ["calendar", "home-meetings", "home-tours", "home-inbox", "deal"],
  critical_date: ["calendar", "home-coming-up", "deals-board", "deal", "pipeline"],
  invoice: invoiceViews,
  commission: invoiceViews,
  commission_payment: invoiceViews,
  tour_plan: tours,
  tour_stop: tours,
  introduction: ["clients", "vendors", "relationships", "contact-reasons"],
  calendar_agenda: ["calendar", "home-meetings", "home-inbox"],
  calendar_review_dismissal: ["calendar", "home-meetings", "home-inbox"],
  proposal: ["home-inbox", "home-linked-review", "deal"],
  reply_draft: ["home-inbox", "home-linked-review", "deal"],
  home_mark: ["home-inbox", "covered-home", "partner-ask"],
  home_update: ["home-inbox"],
  weekly_review: ["home-deals"],
  partner_ask: ["home-inbox", "partner-ask"],
  user_preference: ["home-inbox", "calendar"],
  doc_turn: ["doc-turn"],
  call_report: ["call-report"],
  phone_transfer: ["phone-transfer"],
  doc_work: [],
  partner_ping: [],
  reply_delivery: [],
  meeting_record: [],
  day: "all",
} as const satisfies Record<string, readonly string[] | "all">;

type Topic = keyof typeof topics;
type QueryKey = (typeof topics)[Exclude<Topic, "day">][number];
type Notice = {
  readonly type: "notice";
  readonly seq: number;
  readonly topic: string;
  readonly id: string;
  readonly version: number | null;
};
type Cursor = { epoch: string; seq: number };
type Frame = Notice | (Cursor & { type: "hello" | "reset" });
type Reader = (notice?: Notice) => void | Promise<void>;
type View = { keys: readonly QueryKey[]; read: Reader; onResume?: () => void | Promise<void> };

const tabs = new WeakMap<Document, { views: Set<View>; mounted: boolean }>();

function tabFor(root: Document) {
  const existing = tabs.get(root);
  if (existing) return existing;
  const tab = { views: new Set<View>(), mounted: false };
  tabs.set(root, tab);
  return tab;
}

export function mountLiveRefresh(
  root: Document,
  keys: readonly QueryKey[],
  read: Reader,
  { onResume }: Pick<View, "onResume"> = {},
) {
  const view: View = { keys, read, ...(onResume && { onResume }) };
  const { views } = tabFor(root);
  views.add(view);
  return () => {
    views.delete(view);
  };
}

function isTopic(topic: string): topic is Topic {
  return Object.hasOwn(topics, topic);
}

function reread(views: Set<View>, notice?: Notice) {
  const keys: readonly QueryKey[] | "all" = notice ? (isTopic(notice.topic) ? topics[notice.topic] : []) : "all";
  notify(
    [...views].filter((view) => keys === "all" || view.keys.some((key) => keys.includes(key))).map((view) => view.read),
    notice,
  );
}

function notify(readers: readonly Reader[], notice?: Notice) {
  for (const read of new Set(readers)) {
    try {
      void Promise.resolve(notice ? read(notice) : read()).catch(() => {});
    } catch {
      // A view's own refresh failure cannot stop the channel or the other views.
    }
  }
}

function isSequence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseFrame(data: string): Frame | undefined {
  let frame: unknown;
  try {
    frame = JSON.parse(data);
  } catch {
    return;
  }
  if (!frame || typeof frame !== "object" || !("type" in frame) || !("seq" in frame) || !isSequence(frame.seq)) return;
  const { type, seq } = frame;
  if ((type === "hello" || type === "reset") && "epoch" in frame && typeof frame.epoch === "string" && frame.epoch) {
    return { type, seq, epoch: frame.epoch };
  }
  if (
    type === "notice" &&
    "topic" in frame &&
    typeof frame.topic === "string" &&
    "id" in frame &&
    typeof frame.id === "string" &&
    "version" in frame &&
    (frame.version === null || isSequence(frame.version))
  ) {
    return { type, seq, topic: frame.topic, id: frame.id, version: frame.version };
  }
}

export function mountLiveChannel(root: Document, topbar: HTMLElement) {
  if (!root.defaultView) return;
  const win = root.defaultView;
  const tab = tabFor(root);
  if (tab.mounted) return;
  tab.mounted = true;

  const status = root.createElement("span");
  status.className = "app-live-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-description", NOT_LIVE_HINT);
  status.title = NOT_LIVE_HINT;
  topbar.insertBefore(status, topbar.querySelector("#appTodayToggle"));

  const listeners = new win.AbortController();
  const options = { signal: listeners.signal };
  let connection: { socket: WebSocket; closing?: "paused" | "failed" } | undefined;
  let cursor: Cursor | undefined;
  let failures = 0;
  let lastInput = Date.now();
  let active = true;
  let away = false;
  let idleTimer: number | undefined;
  let attemptTimer: number | undefined;
  let socketTimer: number | undefined;

  const canConnect = () => !listeners.signal.aborted && !away && !root.hidden && active && win.navigator.onLine;

  function close(reason: "paused" | "failed") {
    win.clearTimeout(socketTimer);
    if (!connection || connection.closing) return;
    connection.closing = reason;
    connection.socket.close(reason === "paused" ? 1000 : 4000);
  }

  function pause() {
    win.clearTimeout(attemptTimer);
    attemptTimer = undefined;
    close("paused");
  }

  function scheduleAttempt() {
    if (!canConnect()) return;
    if (++failures > MAX_TRIES) {
      status.textContent = "Not live";
      reread(tab.views);
      return;
    }
    const base = 1000 * 2 ** (failures - 1);
    const min = Math.min(base, MAX_DELAY_MS * 0.8);
    const max = Math.min(base * 1.5, MAX_DELAY_MS);
    const delay = min + (max - min) * Math.random();
    // eslint-disable-next-line no-restricted-syntax -- One pending connection attempt, cleared when the tab pauses.
    attemptTimer = win.setTimeout(() => {
      attemptTimer = undefined;
      connect();
    }, delay);
  }

  function connect() {
    if (connection || attemptTimer !== undefined || failures > MAX_TRIES || !canConnect()) return;
    const url = new URL("/api/engine/live", win.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (cursor) url.searchParams.set("after", `${cursor.epoch}:${cursor.seq}`);

    let socket: WebSocket;
    try {
      socket = new win.WebSocket(url.href);
    } catch {
      scheduleAttempt();
      return;
    }
    connection = { socket };
    let ready = false;
    let awaitingPong = false;
    const current = () => connection?.socket === socket && !connection.closing;

    // eslint-disable-next-line no-restricted-syntax -- A missing handshake closes the socket after one deadline.
    socketTimer = win.setTimeout(() => close("failed"), PING_MS);

    function beat() {
      if (!current()) return;
      if (awaitingPong || socket.readyState !== 1) {
        close("failed");
        return;
      }
      awaitingPong = true;
      socket.send("ping");
      // eslint-disable-next-line no-restricted-syntax -- Only this socket owns its heartbeat, cleared when it closes.
      socketTimer = win.setTimeout(beat, PING_MS);
    }

    socket.onmessage = (event: MessageEvent<unknown>) => {
      if (!current() || typeof event.data !== "string") return;
      if (event.data === "pong") {
        if (awaitingPong) failures = 0;
        awaitingPong = false;
        return;
      }
      const frame = parseFrame(event.data);
      if (!frame) return;
      if (frame.type === "notice") {
        if (cursor && frame.seq > cursor.seq) {
          cursor.seq = frame.seq;
          reread(tab.views, frame);
        }
        return;
      }
      if (ready && frame.type === "hello") return;
      if (!ready) {
        ready = true;
        win.clearTimeout(socketTimer);
        // eslint-disable-next-line no-restricted-syntax -- One heartbeat starts after the server handshake, cleared on close.
        socketTimer = win.setTimeout(beat, PING_MS);
      }
      const refresh = !cursor || frame.type === "reset";
      cursor = { epoch: frame.epoch, seq: frame.seq };
      if (refresh) reread(tab.views);
      else notify([...tab.views].flatMap(({ onResume }) => (onResume ? [onResume] : [])));
    };

    socket.onclose = () => {
      const paused = connection?.closing === "paused";
      connection = undefined;
      win.clearTimeout(socketTimer);
      if (paused) connect();
      else scheduleAttempt();
    };
  }

  function checkIdle() {
    idleTimer = undefined;
    const remaining = IDLE_MS - (Date.now() - lastInput);
    if (remaining <= 0) {
      active = false;
      pause();
      return;
    }
    // eslint-disable-next-line no-restricted-syntax -- Only one idle alarm, cleared when the tab leaves view.
    idleTimer = win.setTimeout(checkIdle, remaining);
  }

  function activity() {
    if (root.hidden || away) return;
    active = true;
    lastInput = Date.now();
    if (idleTimer === undefined) checkIdle();
    connect();
  }

  function wake() {
    if (failures > MAX_TRIES) {
      failures = 0;
      status.textContent = "";
    }
    activity();
  }

  function leave() {
    win.clearTimeout(idleTimer);
    idleTimer = undefined;
    pause();
  }

  // eslint-disable-next-line no-restricted-syntax -- The tab owns these socket listeners until sign-out.
  root.addEventListener(
    "visibilitychange",
    () => {
      if (root.hidden) leave();
      else wake();
    },
    options,
  );
  // eslint-disable-next-line no-restricted-syntax -- A return to the tab can clear the connection warning once.
  win.addEventListener("focus", wake, options);
  // eslint-disable-next-line no-restricted-syntax -- Only online recovery can wake one paused connection.
  win.addEventListener("online", wake, options);
  win.addEventListener("offline", pause, options);
  win.addEventListener(
    "pagehide",
    () => {
      away = true;
      leave();
    },
    options,
  );
  // eslint-disable-next-line no-restricted-syntax -- Back-forward restoration wakes the socket only after the tab was parked.
  win.addEventListener(
    "pageshow",
    () => {
      if (away) {
        away = false;
        wake();
      }
    },
    options,
  );
  win.addEventListener(
    "doctorcre-session-invalidated",
    () => {
      listeners.abort();
      leave();
      tab.views.clear();
      status.textContent = "";
    },
    options,
  );
  for (const event of ["pointerdown", "pointermove", "keydown", "wheel"]) {
    // eslint-disable-next-line no-restricted-syntax -- Input renews one tab idle deadline until sign-out.
    win.addEventListener(event, activity, { ...options, passive: true });
  }
  activity();
}
