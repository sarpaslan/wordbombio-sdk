import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { BOARD_TIMEOUT_MS, boardDefs, Boards } from "../src/boards.js";
import { WordBombError } from "../src/errors.js";
import { Http } from "../src/http.js";
import { fakeSession } from "./fakes.js";

const ALICE = "123456789012345678";
const BOB = "223456789012345678";

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
}

type Answer = (call: Call) => Response | Promise<Response>;

function serve(t: TestContext, answer: Answer): Call[] {
  const calls: Call[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init: RequestInit = {}) => {
    const at = new URL(String(url));
    const call = { method: init.method ?? "GET", path: at.pathname, query: at.searchParams, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return answer(call);
  });
  return calls;
}

function boards(failed: WordBombError[] = []): Boards {
  return new Boards(new Http(fakeSession(), BOARD_TIMEOUT_MS), fakeSession(), (e) => failed.push(e), { gapMs: 0, gatherMs: 5, retryMs: 5 });
}

const invalid = (pattern: RegExp) => (e: unknown) => e instanceof WordBombError && e.code === "INVALID" && pattern.test(e.message);

const FASTEST = { id: "fastest", name: "Fastest run", format: "time" as const, variants: [{ id: "course-1", name: "Course 1" }, { id: "course-2", name: "Course 2" }] };
const SCORE = { id: "score", name: "High score" };

describe("boardDefs", () => {
  it("fills in the defaults for each format", () => {
    const [time, score] = boardDefs([FASTEST, SCORE]);
    assert.deepEqual(time, { ...FASTEST, order: "asc", keep: "best", period: "all", decimals: 2, unit: "" });
    assert.deepEqual(score, { ...SCORE, format: "number", order: "desc", keep: "best", period: "all", decimals: 0, unit: "", variants: [] });
  });

  it("refuses what the server refuses", () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ id: `b${i}`, name: `Board ${i}` }));
    assert.throws(() => boardDefs(six), invalid(/limit is 5/));
    assert.throws(() => boardDefs([SCORE, SCORE]), invalid(/used twice/));
    assert.throws(() => boardDefs([{ id: "High Score", name: "x" }]), invalid(/lowercase/));
    assert.throws(() => boardDefs([{ id: "a", name: "x", format: "time", unit: "s" }]), invalid(/only goes with format number/));
    assert.throws(() => boardDefs([{ id: "a", name: "x", decimals: 4 }]), invalid(/0 to 3/));
    assert.throws(() => boardDefs([{ id: "a", name: "see wordbomb.io" }]), invalid(/links/));
    assert.throws(() => boardDefs([{ id: "a", name: "x", period: "year" as "day" }]), invalid(/all, day, week, month/));
    const variants = Array.from({ length: 21 }, (_, i) => ({ id: `v${i}`, name: `V${i}` }));
    assert.throws(() => boardDefs([{ id: "a", name: "x", variants }]), invalid(/1 to 20/));
  });
});

describe("Boards", () => {
  it("sets the boards and checks scores against them", async (t) => {
    const calls = serve(t, (call) => Response.json({ boards: (call.body as { boards: unknown[] }).boards }));
    const b = boards();
    const set = await b.set([FASTEST, { ...SCORE, unit: "pts" }]);
    assert.equal(calls[0]?.method, "PUT");
    assert.equal(calls[0]?.path, "/apps/me/boards");
    assert.deepEqual(calls[0]?.body, {
      boards: [
        { id: "fastest", name: "Fastest run", format: "time", order: "asc", keep: "best", period: "all", decimals: 2, variants: FASTEST.variants },
        { id: "score", name: "High score", format: "number", order: "desc", keep: "best", period: "all", decimals: 0, unit: "pts" },
      ],
    });
    assert.equal(set[1]?.unit, "pts");
    assert.throws(() => b.submit("laps", ALICE, 1), invalid(/isn't one of this application's boards/));
    assert.throws(() => b.submit("fastest", ALICE, 1000), invalid(/course-1, course-2/));
    assert.throws(() => b.submit("fastest", ALICE, -1, { variant: "course-1" }), invalid(/0 or more/));
    assert.throws(() => b.submit("score", ALICE, 1, { variant: "course-1" }), invalid(/no variants/));
    assert.throws(() => b.submit("score", ALICE, Number.NaN), invalid(/finite/));
  });

  it("sends scores in one batch and skips guests without asking", async (t) => {
    const calls = serve(t, (call) => {
      const scores = (call.body as { scores: unknown[] }).scores;
      return Response.json({ results: scores.map((_, i) => (i === 1 ? "kept" : "saved")) });
    });
    const b = boards();
    const results = await Promise.all([
      b.submit("fastest", { userId: ALICE }, 61_234, { variant: "course-1" }),
      b.submit("fastest", BOB, 70_000, { variant: "course-2" }),
      b.submit("fastest", { userId: "guest1", guest: true }, 50_000, { variant: "course-1" }),
      b.submit("fastest", "not-an-id", 50_000, { variant: "course-1" }),
    ]);
    assert.deepEqual(results, ["saved", "kept", "skipped", "skipped"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.path, "/apps/me/scores");
    const body = calls[0]?.body as { batch: string; scores: unknown[] };
    assert.match(body.batch, /^[A-Za-z0-9_-]{8,64}$/);
    assert.deepEqual(body.scores, [
      { board: "fastest", variant: "course-1", user: ALICE, value: 61_234 },
      { board: "fastest", variant: "course-2", user: BOB, value: 70_000 },
    ]);
  });

  it("splits more than 100 scores over several requests and flush waits for all of them", async (t) => {
    const calls = serve(t, (call) => Response.json({ results: (call.body as { scores: unknown[] }).scores.map(() => "saved") }));
    const b = boards();
    const pending = Array.from({ length: 150 }, (_, i) => b.submit("score", ALICE, i));
    await b.flush();
    assert.deepEqual(
      calls.map((c) => (c.body as { scores: unknown[] }).scores.length),
      [100, 50],
    );
    assert.ok((await Promise.all(pending)).every((r) => r === "saved"));
    await b.flush();
  });

  it("retries a server error, and fails a refused batch without throwing", async (t) => {
    let n = 0;
    const calls = serve(t, (call) => {
      n++;
      if (n === 1) return new Response("down", { status: 503, headers: { "Retry-After": "0.01" } });
      if ((call.body as { scores: Array<{ board: string }> }).scores[0]?.board === "gone") return Response.json({ error: "scores[0].board gone isn't defined" }, { status: 400 });
      return Response.json({ results: ["saved"] });
    });
    const failed: WordBombError[] = [];
    const b = boards(failed);
    assert.equal(await b.submit("score", ALICE, 10), "saved");
    assert.equal(calls.length, 2);
    assert.equal(await b.submit("gone", ALICE, 10), "failed");
    assert.equal(failed.length, 1);
    assert.equal(failed[0]?.code, "INVALID");
  });

  it("reads a page, keeps it for a moment and drops it after a submit to that board", async (t) => {
    const page = {
      board: { id: "fastest", name: "Fastest run", format: "time", order: "asc", keep: "best", period: "week", decimals: 2, variants: FASTEST.variants },
      variant: "course-1",
      period: { start: 1, end: 2 },
      entries: [
        { rank: 1, id: ALICE, name: "Alice", avatar: "a.png", look: "3.2.1.0", value: 61234, text: "1:01.23" },
        { rank: 2, hidden: true, value: 70000, text: "1:10.00" },
      ],
      hasMore: true,
    };
    const calls = serve(t, (call) => (call.method === "GET" ? Response.json(page) : Response.json({ results: ["saved"] })));
    const b = boards();
    const top = await b.top("fastest", { variant: "course-1", limit: 5 });
    assert.equal(calls[0]?.path, "/apps/12345678901234567/boards/fastest");
    assert.equal(calls[0]?.query.get("variant"), "course-1");
    assert.equal(calls[0]?.query.get("limit"), "5");
    assert.equal(calls[0]?.query.get("period"), null);
    assert.equal(top.entries[0]?.look, "3.2.1.0");
    assert.deepEqual(top.entries[1], { rank: 2, id: null, name: "", avatar: "", look: "", hidden: true, value: 70000, text: "1:10.00" });
    assert.deepEqual(top.period, { start: 1, end: 2 });
    assert.equal(top.board.unit, "");
    await b.top("fastest", { variant: "course-1", limit: 5 });
    assert.equal(calls.length, 1);
    await b.submit("fastest", ALICE, 60_000, { variant: "course-1" });
    await b.top("fastest", { variant: "course-1", limit: 5 });
    assert.equal(calls.length, 3);
    await b.top("fastest", { variant: "course-1", limit: 5, period: "previous", app: "98765432109876543" });
    assert.equal(calls[3]?.path, "/apps/98765432109876543/boards/fastest");
    assert.equal(calls[3]?.query.get("period"), "previous");
    await assert.rejects(b.top("fastest", { limit: 51 }), invalid(/1 to 50/));
    await assert.rejects(b.top("fastest", { app: "me" }), invalid(/application id/));
  });

  it("reads ranks and removes entries", async (t) => {
    const calls = serve(t, (call) => {
      if (call.method === "DELETE") return Response.json({ removed: 3 });
      return call.path.endsWith(ALICE) ? Response.json({ rank: 10001, capped: true, value: 1.5, text: "1.50 m" }) : Response.json(null);
    });
    const b = boards();
    assert.deepEqual(await b.rank("distance", ALICE), { rank: 10001, capped: true, value: 1.5, text: "1.50 m" });
    assert.equal(await b.rank("distance", BOB, { period: "previous" }), null);
    assert.equal(calls[1]?.query.get("period"), "previous");
    assert.equal(await b.rank("distance", { userId: "g1", guest: true }), null);
    assert.equal(await b.remove("distance", BOB), 3);
    assert.equal(calls[2]?.method, "DELETE");
    assert.equal(calls[2]?.path, `/apps/12345678901234567/boards/distance/users/${BOB}`);
    assert.equal(calls.length, 3);
  });

  it("sends what is queued when it closes", async (t) => {
    const calls = serve(t, () => new Response("down", { status: 503 }));
    const failed: WordBombError[] = [];
    const b = new Boards(new Http(fakeSession()), fakeSession(), (e) => failed.push(e), { gapMs: 0, gatherMs: 60_000, retryMs: 5 });
    const result = b.submit("score", ALICE, 1);
    await b.close();
    assert.equal(await result, "failed");
    assert.equal(calls.length, 1);
    assert.equal(failed[0]?.code, "HTTP");
  });

  it("tries a batch that waits for its retry at once when it closes, and again at its own time", async (t) => {
    const at: number[] = [];
    const calls = serve(t, (call) => {
      if (at.push(performance.now()) < 3) return new Response("down", { status: 503 });
      return Response.json({ results: (call.body as { scores: unknown[] }).scores.map(() => "saved") });
    });
    const failed: WordBombError[] = [];
    const b = new Boards(new Http(fakeSession()), fakeSession(), (e) => failed.push(e), { gapMs: 60_000, gatherMs: 5, retryMs: 300 });
    const first = b.submit("wins", ALICE, 1);
    while (!calls.length) await new Promise((resolve) => setTimeout(resolve, 5));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = b.submit("wins", BOB, 2);
    await b.close();
    assert.deepEqual(await Promise.all([first, second]), ["saved", "saved"]);
    const bodies = calls.map((c) => c.body as { batch: string; scores: Array<{ value: number }> });
    assert.deepEqual(bodies.map((x) => x.scores.map((s) => s.value)), [[1], [1], [1], [2]]);
    assert.equal(new Set(bodies.slice(0, 3).map((x) => x.batch)).size, 1);
    assert.ok((at[2] ?? 0) - (at[0] ?? 0) >= 290, `${at}`);
    assert.deepEqual(failed, []);
  });

  it("retries the same batch with the same id and nothing new in it", async (t) => {
    let n = 0;
    const calls = serve(t, (call) => {
      n++;
      if (n === 1) return new Response("down", { status: 502 });
      return Response.json({ results: (call.body as { scores: unknown[] }).scores.map(() => "saved") });
    });
    const b = boards();
    const first = b.submit("wins", ALICE, 1);
    await new Promise((resolve) => setTimeout(resolve, 8));
    const second = b.submit("wins", BOB, 1);
    assert.deepEqual(await Promise.all([first, second]), ["saved", "saved"]);
    const bodies = calls.map((c) => c.body as { batch: string; scores: Array<{ user: string }> });
    assert.equal(bodies.length, 3);
    assert.equal(bodies[0]?.batch, bodies[1]?.batch);
    assert.deepEqual(bodies[1]?.scores.map((x) => x.user), [ALICE]);
    assert.notEqual(bodies[2]?.batch, bodies[0]?.batch);
    assert.deepEqual(bodies[2]?.scores.map((x) => x.user), [BOB]);
  });

  it("reports a score the server refused without failing the others", async (t) => {
    serve(t, () => Response.json({ results: ["saved", "invalid"], errors: [{ index: 1, error: "scores[1].board gone isn't defined" }] }));
    const failed: WordBombError[] = [];
    const b = boards(failed);
    assert.deepEqual(await Promise.all([b.submit("wins", ALICE, 1), b.submit("gone", BOB, 1)]), ["saved", "invalid"]);
    assert.equal(failed[0]?.code, "INVALID");
    assert.match(failed[0]?.message ?? "", /gone/);
  });

  it("sends reset only when asked", async (t) => {
    const calls = serve(t, (call) => Response.json({ boards: (call.body as { boards: unknown[] }).boards }));
    const b = boards();
    await b.set([SCORE]);
    await b.set([SCORE], { reset: true });
    assert.equal((calls[0]?.body as { reset?: boolean }).reset, undefined);
    assert.equal((calls[1]?.body as { reset?: boolean }).reset, true);
  });
});

describe("Http", () => {
  it("times out only where a timeout is set, like the board calls", async (t) => {
    const signals: Array<AbortSignal | null | undefined> = [];
    t.mock.method(globalThis, "fetch", async (_url: string | URL | Request, init: RequestInit = {}) => {
      signals.push(init.signal);
      if (init.signal) throw new DOMException("The operation timed out.", "TimeoutError");
      return Response.json({ ok: true });
    });
    await assert.rejects(new Http(fakeSession(), BOARD_TIMEOUT_MS).get("player", "/apps/1234567890/boards"), (e: unknown) => e instanceof WordBombError && e.code === "TIMEOUT");
    assert.deepEqual(await new Http(fakeSession()).post("player", "/inbox/a_b/send", { text: "hi" }), { ok: true });
    assert.equal(signals.length, 2);
    assert.ok(signals[0]);
    assert.equal(signals[1], undefined);
  });
});
