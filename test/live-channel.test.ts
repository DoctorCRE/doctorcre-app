import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { mountLiveChannel, mountLiveRefresh } from "../src/ui/live-channel.ts";

class FakeSocket {
  readyState = 0;
  sent: string[] = [];
  closeCode?: number;

  readonly url: string;
  onmessage?: (event: MessageEvent<unknown>) => void;
  onclose?: () => void;
  autoPong = false;

  constructor(url: string) {
    this.url = url;
  }

  open() {
    this.readyState = 1;
  }

  send(data: string) {
    assert.equal(this.readyState, 1);
    this.sent.push(data);
    if (data === "ping" && this.autoPong) this.receive("pong");
  }

  close(code: number) {
    this.closeCode = code;
    this.readyState = 2;
  }

  closed() {
    this.readyState = 3;
    this.onclose?.();
  }

  receive(frame: unknown) {
    this.onmessage?.(new MessageEvent("message", { data: typeof frame === "string" ? frame : JSON.stringify(frame) }));
  }
}

function tab(t: TestContext, random = 0, initiallyHidden = false) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(Math, "random", () => random);
  const { window } = new JSDOM('<div id="topbar"></div>', { url: "https://app.example.test/deals" });
  const { document } = window;
  const bar = document.getElementById("topbar");
  assert.ok(bar);
  const sockets: FakeSocket[] = [];
  let hidden = initiallyHidden;
  let online = true;

  Object.defineProperties(window, {
    WebSocket: {
      value: class extends FakeSocket {
        constructor(url: string) {
          super(url);
          sockets.push(this);
        }
      },
    },
    setTimeout: { value: setTimeout },
    clearTimeout: { value: clearTimeout },
  });
  Object.defineProperty(document, "hidden", { get: () => hidden });
  Object.defineProperty(window.navigator, "onLine", { get: () => online });

  t.after(() => window.close());
  return {
    document,
    bar,
    sockets,
    mount: () => mountLiveChannel(document, bar),
    latest: (): FakeSocket => {
      const socket = sockets.at(-1);
      assert.ok(socket);
      return socket;
    },
    tick: (ms: number) => t.mock.timers.tick(ms),
    visibility(value: boolean) {
      hidden = value;
      document.dispatchEvent(new window.Event("visibilitychange"));
    },
    network(value: boolean) {
      online = value;
      window.dispatchEvent(new window.Event(value ? "online" : "offline"));
    },
    event: (name: string) => window.dispatchEvent(new window.Event(name)),
  };
}

const hello = { type: "hello", epoch: "first", seq: 3 };
const deal = { type: "notice", seq: 5, topic: "deal", id: "synthetic-deal", version: 9 };

test("the tab owns one socket, including while its previous socket is closing", (t) => {
  const page = tab(t, 0, true);
  page.mount();
  assert.equal(page.sockets.length, 0);
  page.visibility(false);
  page.mount();
  page.event("focus");
  assert.equal(page.sockets.length, 1);
  const socket = page.latest();
  assert.equal(socket.url, "wss://app.example.test/api/engine/live");
  socket.open();
  socket.receive(hello);
  page.visibility(true);
  assert.equal(socket.closeCode, 1000);
  page.tick(60_000);
  assert.equal(page.sockets.length, 1);
  page.visibility(false);
  assert.equal(page.sockets.length, 1);
  socket.closed();
  assert.equal(new URL(page.latest().url).searchParams.get("after"), "first:3");
  assert.equal(page.sockets.length, 2);
});

test("idle input extends the 30-minute window and the next input wakes the tab", (t) => {
  const page = tab(t);
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  socket.autoPong = true;
  page.tick(1_799_999);
  assert.equal(socket.closeCode, undefined);
  page.event("pointerdown");
  page.tick(1_799_999);
  assert.equal(socket.closeCode, undefined);
  page.tick(1);
  assert.equal(socket.closeCode, 1000);
  socket.closed();
  page.tick(60_000);
  assert.equal(page.sockets.length, 1);
  page.event("keydown");
  assert.equal(page.sockets.length, 2);
  assert.equal(new URL(page.latest().url).searchParams.get("after"), "first:3");
});

test("only subscribed reconnect callbacks run when a socket resumes without replay", (t) => {
  const page = tab(t);
  const read = t.mock.fn();
  const onResume = t.mock.fn();
  const leave = mountLiveRefresh(page.document, ["doc-turn"], read, { onResume });
  const otherRead = t.mock.fn();
  mountLiveRefresh(page.document, ["deals-board"], otherRead);

  page.mount();
  const first = page.latest();
  first.open();
  first.receive(hello);
  assert.equal(onResume.mock.callCount(), 0);
  first.closed();
  page.tick(1000);

  const second = page.latest();
  assert.equal(new URL(second.url).searchParams.get("after"), "first:3");
  second.open();
  second.receive(hello);
  second.receive(hello);
  assert.equal(onResume.mock.callCount(), 1);
  assert.equal(read.mock.callCount(), 1);
  assert.equal(otherRead.mock.callCount(), 1);
  leave();
  second.closed();
  page.tick(2000);
  page.latest().open();
  page.latest().receive(hello);
  assert.equal(onResume.mock.callCount(), 1);
});

test("the first hello reads active views once, notices target matching keys, and reset rereads once", (t) => {
  const page = tab(t);
  const board = t.mock.fn();
  const home = t.mock.fn();
  const doc = t.mock.fn();
  mountLiveRefresh(page.document, ["deals-board"], board);
  mountLiveRefresh(page.document, ["home-inbox", "home-deals"], home);
  const leaveDoc = mountLiveRefresh(page.document, ["doc-turn"], doc);

  page.mount();
  let socket = page.latest();
  socket.open();
  socket.receive(hello);
  assert.deepEqual([board.mock.callCount(), home.mock.callCount(), doc.mock.callCount()], [1, 1, 1]);
  socket.receive(deal);
  socket.receive(deal);
  socket.receive({ ...deal, topic: "reply_delivery", seq: 6 });
  assert.deepEqual([board.mock.callCount(), home.mock.callCount(), doc.mock.callCount()], [2, 2, 1]);
  assert.deepEqual(board.mock.calls.at(-1)?.arguments, [deal]);

  leaveDoc();
  socket.closed();
  page.tick(1000);
  socket = page.latest();
  assert.equal(new URL(socket.url).searchParams.get("after"), "first:6");
  socket.open();
  socket.receive({ ...deal, seq: 8 });
  socket.receive({ ...hello, seq: 9 });
  assert.deepEqual([board.mock.callCount(), home.mock.callCount(), doc.mock.callCount()], [3, 3, 1]);
  socket.closed();
  page.tick(2000);
  socket = page.latest();
  assert.equal(new URL(socket.url).searchParams.get("after"), "first:9");
  socket.open();
  socket.receive({ type: "reset", epoch: "second", seq: 1 });
  assert.deepEqual([board.mock.callCount(), home.mock.callCount(), doc.mock.callCount()], [4, 4, 1]);
  socket.receive({ ...deal, seq: 2, topic: "day" });
  assert.deepEqual([board.mock.callCount(), home.mock.callCount(), doc.mock.callCount()], [5, 5, 1]);
  socket.closed();
  page.tick(4000);
  assert.equal(new URL(page.latest().url).searchParams.get("after"), "second:2");
});

test("a reset on an open socket rereads the active view and replaces the cursor", (t) => {
  const page = tab(t);
  const read = t.mock.fn();
  mountLiveRefresh(page.document, ["home-inbox"], read);
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  socket.receive({ type: "reset", epoch: "second", seq: 1 });
  assert.equal(read.mock.callCount(), 2);
  socket.closed();
  page.tick(1000);
  assert.equal(new URL(page.latest().url).searchParams.get("after"), "second:1");
});

test("tab topics refresh the views that read their records", (t) => {
  const page = tab(t);
  const examples = [
    ["lead", "home-leads"],
    ["party", "relationships"],
    ["activity", "contact-reasons"],
    ["next_step", "calendar"],
    ["next_step", "home-deals"],
    ["email", "home-inbox"],
    ["meeting", "home-meetings"],
    ["calendar_review_dismissal", "home-meetings"],
    ["weekly_review", "home-deals"],
    ["partner_ask", "home-inbox"],
    ["partner_ask", "partner-ask"],
    ["critical_date", "home-coming-up"],
    ["invoice", "invoices"],
    ["home_mark", "covered-home"],
    ["user_preference", "calendar"],
    ["doc_turn", "doc-turn"],
    ["call_report", "call-report"],
    ["phone_transfer", "phone-transfer"],
  ] as const;
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  socket.receive({ ...deal, seq: 999, topic: "constructor", version: "invalid" });
  for (const [index, [topic, key]] of examples.entries()) {
    const read = t.mock.fn();
    const leave = mountLiveRefresh(page.document, [key], read);
    socket.receive({ ...deal, seq: index + 4, topic });
    assert.equal(read.mock.callCount(), 1, topic);
    leave();
  }
});

for (const topic of ["next_step", "critical_date"]) {
  test(`${topic} notices refresh the Deals board and List`, (t) => {
    const page = tab(t);
    page.mount();
    const socket = page.latest();
    socket.open();
    socket.receive(hello);

    const board = t.mock.fn();
    const list = t.mock.fn();
    mountLiveRefresh(page.document, ["deals-board"], board);
    mountLiveRefresh(page.document, ["pipeline"], list);

    const notice = { ...deal, topic, id: `synthetic-${topic}` };
    socket.receive(notice);
    assert.deepEqual(
      board.mock.calls.map((call) => call.arguments),
      [[notice]],
    );
    assert.deepEqual(
      list.mock.calls.map((call) => call.arguments),
      [[notice]],
    );
  });
}

test("a missing pong closes the socket after two heartbeat ticks and resumes with its cursor", (t) => {
  const page = tab(t);
  page.mount();
  const socket = page.latest();
  socket.open();
  socket.receive(hello);
  page.tick(29_999);
  assert.deepEqual(socket.sent, []);
  page.tick(1);
  assert.deepEqual(socket.sent, ["ping"]);
  socket.receive("pong");
  page.tick(30_000);
  assert.deepEqual(socket.sent, ["ping", "ping"]);
  page.tick(30_000);
  assert.equal(socket.readyState, 2);
  socket.closed();
  page.tick(1000);
  assert.equal(new URL(page.latest().url).searchParams.get("after"), "first:3");
});

const delays = [1250, 2500, 5000, 10000, 20000, 40000, 54000, 54000];

test("sockets that drop after hello give up after eight retries and reread once", (t) => {
  const page = tab(t, 0.5);
  const read = t.mock.fn();
  mountLiveRefresh(page.document, ["home-inbox"], read);
  page.mount();

  for (const [index, delay] of [...delays, 60_000].entries()) {
    const socket = page.latest();
    socket.open();
    socket.receive(hello);
    socket.closed();
    page.tick(delay - 1);
    assert.equal(page.sockets.length, index + 1);
    page.tick(1);
  }

  assert.equal(page.bar.textContent, "Not live");
  assert.equal(page.sockets.length, 9);
  assert.equal(read.mock.callCount(), 2);
});

test("only a pong to the heartbeat restores all eight retries", (t) => {
  const page = tab(t, 0.5);
  page.mount();
  page.latest().closed();
  page.tick(1250);

  const unproven = page.latest();
  unproven.open();
  unproven.receive({ ...hello, type: "reset" });
  unproven.receive("pong");
  unproven.closed();
  page.tick(1250);
  assert.equal(page.sockets.length, 2);
  page.tick(1250);
  assert.equal(page.sockets.length, 3);

  const healthy = page.latest();
  healthy.open();
  healthy.receive(hello);
  page.tick(30_000);
  assert.deepEqual(healthy.sent, ["ping"]);
  healthy.receive("pong");

  for (const [index, delay] of delays.entries()) {
    page.latest().closed();
    page.tick(delay - 1);
    assert.equal(page.sockets.length, index + 3);
    page.tick(1);
    assert.equal(page.sockets.length, index + 4);
  }
  assert.equal(page.bar.textContent, "");
  page.latest().closed();
  assert.equal(page.bar.textContent, "Not live");
});

for (const recovery of ["focus", "visibilitychange", "online"]) {
  test(`eight jittered retries give up once and ${recovery} starts a fresh budget`, (t) => {
    const page = tab(t, 0.5);
    const read = t.mock.fn();
    mountLiveRefresh(page.document, ["home-inbox"], read);
    page.mount();
    let attempts = 1;
    for (const delay of delays) {
      page.latest().open();
      page.latest().closed();
      page.tick(delay - 1);
      assert.equal(page.sockets.length, attempts);
      page.tick(1);
      assert.equal(page.sockets.length, ++attempts);
    }
    page.latest().closed();
    assert.equal(read.mock.callCount(), 1);
    assert.equal(page.bar.textContent, "Not live");
    assert.equal(
      page.bar.querySelector('[role="status"]')?.getAttribute("title"),
      "Changes show when you come back to this tab or reload",
    );
    page.tick(60_000);
    assert.equal(read.mock.callCount(), 1);
    assert.equal(page.sockets.length, 9);

    if (recovery === "visibilitychange") {
      page.visibility(true);
      assert.equal(page.bar.textContent, "Not live");
      page.visibility(false);
    } else if (recovery === "online") {
      page.network(false);
      page.network(true);
    } else page.event(recovery);

    assert.equal(page.bar.textContent, "");
    assert.equal(page.sockets.length, 10);
    page.latest().closed();
    page.tick(delays[0] ?? 0);
    assert.equal(page.sockets.length, 11);
  });
}

test("a stalled handshake times out and sign-out retires the socket and its pending retries", (t) => {
  const page = tab(t);
  page.mount();
  page.tick(30_000);
  const stalled = page.latest();
  assert.equal(stalled.readyState, 2);
  stalled.closed();
  page.tick(1000);
  const socket = page.latest();
  page.event("doctorcre-session-invalidated");
  assert.equal(socket.closeCode, 1000);
  socket.closed();
  page.event("focus");
  page.tick(60_000);
  assert.equal(page.sockets.length, 2);
});
