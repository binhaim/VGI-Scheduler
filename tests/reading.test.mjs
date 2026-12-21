/* 리딩 그룹 로테이션 — 학기별 발표 순서(누가 언제)를 검증한다.
   app.test.mjs와 같은 하네스를 쓰고, 날짜는 전부 오늘 기준 상대로 잡는다. */
import assert from "node:assert/strict";
import test from "node:test";
import { loadApp, ds, todayDs } from "./harness.mjs";

const app = await loadApp();
const { state } = app;

const A = app.addDays;
const D = (day, h, m = 0) =>
  new Date(`${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`).getTime();

const TODAY = todayDs();
const THIS_SUN = app.weekOf(TODAY)[0];
const SEM_START = A(THIS_SUN, 15);               // 2주 뒤 월요일 — '다음 학기'
const SEM_END = A(SEM_START, 16 * 7 - 3);        // 16주차 금요일
const TUE1 = A(SEM_START, 1);                    // 첫 회차 (화 10:30~12:00)

function reset(opts = {}) {
  Object.assign(state, {
    loading: false, tab: "reading", me: opts.me || "",
    settings: { activeSemester: "cur", slotMinutes: 30, dayStart: 9, dayEnd: 21, managers: opts.managers || {} },
    members: {
      m0: { name: "교수님", active: true, always: true, ts: 0 },
      m1: { name: "가윤", active: true, ts: 1 }, m2: { name: "나래", active: true, ts: 2 },
      m3: { name: "다솜", active: true, ts: 3 }, m4: { name: "라희", active: true, ts: 4 },
      m5: { name: "마루", active: true, ts: 5 }, m6: { name: "바다", active: true, ts: 6 },
      m7: { name: "사월", active: false, ts: 7 },
    },
    semesters: {
      cur: { name: "이번 학기", startDate: A(TODAY, -100), endDate: A(TODAY, -2), ts: 1 },
      ...(opts.noNext ? {} : { semN: { name: "다음 학기", startDate: SEM_START, endDate: SEM_END, ts: 2 } }),
    },
    projects: {}, events: {}, exceptions: {}, availability: {}, rotations: {},
    meetings: {
      rg1: { title: "Reading Group", type: "paper", durationMin: 90,
        participants: { m0: true, m1: true, m2: true, m3: true, m4: true, m5: true, m6: true, m7: true },
        recurrence: { freq: "weekly", interval: 1, until: null, open: true },
        status: "planning", location: "", projectId: "", description: "", ts: 1 },
      mt2: { title: "CE 위클리", type: "meeting", durationMin: 60, participants: { m1: true, m0: true },
        recurrence: { freq: "weekly", interval: 1, until: A(TODAY, 60) }, status: "planning", ts: 2 },
    },
    rgMt: "", rgSem: "", rgPick: null, rgSemDraft: null, rgRosterOpen: false,
    mtDraft: null, batch: null, calWeekend: false, mtListOpen: false, weekCancel: null,
    calMode: "week", calWeek: app.weekOf(TUE1)[0], calMonth: TUE1.slice(0, 7), calPick: null,
    calMember: "", calProject: "", calType: "", occPast: {}, occOpen: {},
    evEdit: null, xDraft: null, subscribeFor: null, showHelp: false,
  });
  app.confirmMeeting("rg1", D(TUE1, 10, 30), D(TUE1, 12), true);
}
const weeks = () => app.rgWeeks("rg1", "semN");
const seatsOf = (i) => weeks()[i].seats.filter(Boolean);

test("다음 학기를 기본으로 고르고, 학기마다 주 목록을 회차 시각과 함께 만든다", () => {
  reset();
  assert.equal(app.rgMtId(), "rg1", "논문 리딩 미팅이 기본");
  assert.deepEqual(app.rgCandidates(), ["rg1"], "일반 미팅은 후보가 아니다");
  assert.equal(app.rgSemId(), "semN", "오늘 뒤에 시작하는 학기가 기본");
  const w = weeks();
  assert.equal(w.length, 16);
  assert.equal(w[0].no, 1);
  assert.equal(ds(new Date(w[0].s)), TUE1);
  assert.equal(new Date(w[0].s).getHours() * 60 + new Date(w[0].s).getMinutes(), 10 * 60 + 30);
  assert.ok(w.every((x) => !x.off && x.seats.length === 2 && x.seats.every((m) => m === null)));
});

test("회차가 아직 없는 주는 반복 패턴으로 '예정', 취소된 회차의 주는 쉼으로 센다", () => {
  reset();
  /* 4개월 너머라 회차가 아직 없는 상황 — 12주차 이후 회차를 지운다 */
  for (const id of app.occurrencesOf("rg1")) if (ds(new Date(state.events[id].start)) >= A(SEM_START, 12 * 7)) delete state.events[id];
  const w5 = weeks()[4];
  app.setOccCancel(w5.live[0], true, true);
  const w = weeks();
  assert.equal(w[4].off, true);
  assert.equal(w[4].kind, "cancelled");
  assert.equal(w[5].n, 5, "쉬는 주는 회차 번호를 건너뛴다");
  const planned = w.filter((x) => x.kind === "planned");
  assert.equal(planned.length, 4);
  planned.forEach((x) => {
    const d = new Date(x.s);
    assert.equal(d.getDay(), 2, "화요일");
    assert.equal(d.getHours() * 60 + d.getMinutes(), 630, "10:30");
    assert.equal((x.e - x.s) / 60000, 90);
  });
});

test("명단 기본값은 참여자 중 '항상 참여'(교수님)·비활성을 뺀 사람, 이름순", () => {
  reset();
  assert.deepEqual(app.rgRoster("rg1"), ["m1", "m2", "m3", "m4", "m5", "m6"]);
  app.rgToggleRoster("rg1", "m0");
  assert.deepEqual(app.rgRoster("rg1"), ["m1", "m2", "m3", "m4", "m5", "m6", "m0"], "추가하면 맨 뒤");
  app.rgReorder("rg1", "m6", "m1");
  assert.deepEqual(app.rgRoster("rg1").slice(0, 2), ["m6", "m1"], "끌어 놓은 자리 앞으로");
  app.rgToggleRoster("rg1", "m0");
  assert.ok(!app.rgRoster("rg1").includes("m0"));
});

test("채우기는 매주 2명씩 명단 순서대로 돌고, 한 바퀴 돌기 전에 두 번 발표하는 사람이 없다", () => {
  reset();
  const made = app.rgFill("rg1", "semN");
  assert.equal(made, 32);
  assert.deepEqual(seatsOf(0), ["m1", "m2"]);
  assert.deepEqual(seatsOf(1), ["m3", "m4"]);
  assert.deepEqual(seatsOf(2), ["m5", "m6"]);
  assert.deepEqual(seatsOf(3), ["m1", "m2"]);
  const c = Object.values(app.rgCounts(weeks()));
  assert.ok(Math.max(...c) - Math.min(...c) <= 1, `횟수 차이는 1회 이하 (${c})`);
  assert.equal(app.rgFill("rg1", "semN"), 0, "빈 자리가 없으면 아무것도 안 한다");
});

test("로테이션은 학기를 넘어 이어진다 — 지난 학기 마지막 발표자 다음 사람부터", () => {
  reset();
  state.rotations = { rg1: { weeks: { [A(SEM_START, -70)]: { who: { m3: 1, m4: 2 } } } } };
  app.rgFill("rg1", "semN");
  assert.deepEqual(seatsOf(0), ["m5", "m6"]);
  assert.deepEqual(seatsOf(1), ["m1", "m2"]);
});

test("휴가·출장(✈)인 사람은 그 주를 건너뛰고 다음 주에 먼저 들어간다", () => {
  reset();
  state.exceptions = { x1: { mid: "m1", title: "CVPR", type: "conference", allDay: true, startDate: TUE1, endDate: TUE1, ts: 1 } };
  app.rgFill("rg1", "semN");
  assert.deepEqual(seatsOf(0), ["m2", "m3"]);
  assert.deepEqual(seatsOf(1), ["m1", "m4"]);
  assert.deepEqual(seatsOf(2), ["m5", "m6"]);
});

test("끌어다 놓기: 다른 주와 맞바꾸고, 발표 제목은 사람을 따라가며, 같은 주 두 번은 막는다", () => {
  reset();
  app.rgFill("rg1", "semN");
  const [w0, w1] = weeks();
  state.rotations.rg1.weeks[w0.wk].papers = { m1: "Attention Is All You Need" };
  assert.ok(app.rgPlace("rg1", "m1", w0.wk, w1.wk, 1));           // 1주 가윤 → 2주 1번 자리(다솜)
  assert.deepEqual(seatsOf(0), ["m3", "m2"]);
  assert.deepEqual(seatsOf(1), ["m1", "m4"]);
  assert.equal(weeks()[1].papers.m1, "Attention Is All You Need");
  assert.equal(weeks()[0].papers.m1, undefined);
  assert.ok(app.rgPlace("rg1", "m6", null, w0.wk, 2), "명단에서 끌어오면 그 자리 사람을 밀어낸다");
  assert.deepEqual(seatsOf(0), ["m3", "m6"]);
  assert.equal(app.rgPlace("rg1", "m6", null, w0.wk, 1), false, "이미 그 주에 있으면 안 넣는다");
  assert.ok(app.rgPlace("rg1", "m3", w0.wk, w0.wk, 2), "같은 주 안에서는 자리만 바꾼다");
  assert.deepEqual(weeks()[0].seats, ["m6", "m3"]);
  assert.ok(app.rgPlace("rg1", "m3", w0.wk, null), "명단으로 끌면 그 주에서 빠진다");
  assert.deepEqual(weeks()[0].seats, ["m6", null]);
});

test("쉼: 회차를 취소하고 그 주부터 발표자를 한 주씩 민다 — 되돌리면 회차가 살아난다", () => {
  reset();
  app.rgFill("rg1", "semN");
  const before = weeks().map((w) => w.seats.slice());
  const w2 = weeks()[2];
  const evid = w2.live[0];
  const r = app.rgSkip("rg1", "semN", w2.wk);
  assert.equal(state.events[evid].status, "cancelled", "시간표 회차도 취소");
  const after = weeks();
  assert.equal(after[2].off, true);
  assert.deepEqual(after[3].seats, before[2], "3주 발표자가 4주로");
  assert.deepEqual(after[15].seats, before[14]);
  assert.deepEqual(r.dropped, before[15], "마지막 주 발표자는 자리가 없어 빠진다");
  assert.deepEqual(after[1].seats, before[1], "앞 주는 그대로");
  app.rgUnskip("rg1", "semN", w2.wk);
  assert.equal(state.events[evid].status, undefined, "취소한 회차가 되살아난다");
  assert.equal(weeks()[2].off, false);
  assert.deepEqual(weeks()[2].seats, [null, null], "다시 진행하는 주는 빈 자리");
});

test("회차가 없는 주의 쉼은 표시로 남고, 채우기는 쉬는 주를 건너뛴다", () => {
  reset();
  for (const id of app.occurrencesOf("rg1")) if (ds(new Date(state.events[id].start)) >= A(SEM_START, 12 * 7)) delete state.events[id];
  const w13 = weeks()[13];
  app.rgSkip("rg1", "semN", w13.wk);
  assert.equal(state.rotations.rg1.weeks[w13.wk].skip, true);
  app.rgFill("rg1", "semN");
  assert.deepEqual(weeks()[13].seats, [null, null]);
  assert.equal(weeks().filter((w) => !w.off && w.seats.every(Boolean)).length, 15);
});

test("처음부터 다시 짜도 지난 주는 그대로 둔다", () => {
  reset();
  /* 3주 전에 시작한 학기 — 지난 회차가 있다 */
  const pastMon = A(THIS_SUN, -20);
  state.semesters.semP = { name: "진행 중 학기", startDate: pastMon, endDate: A(pastMon, 16 * 7 - 3), ts: 3 };
  for (const id of app.occurrencesOf("rg1")) delete state.events[id];
  app.confirmMeeting("rg1", D(A(pastMon, 1), 10, 30), D(A(pastMon, 1), 12), true);
  const w0 = app.rgWeeks("rg1", "semP")[0];
  state.rotations = { rg1: { weeks: { [w0.wk]: { who: { m6: 1, m5: 2 } } } } };
  app.rgFill("rg1", "semP", { reset: true });
  const w = app.rgWeeks("rg1", "semP");
  const past = w.filter((x) => x.e < Date.now());
  assert.ok(past.length >= 3, "앞의 세 주는 이미 지났다");
  assert.deepEqual(w[0].seats, ["m6", "m5"], "지난 주 발표 기록은 남는다");
  assert.ok(past.slice(1).every((x) => x.seats.every((m) => m === null)), "지난 빈 주를 뒤늦게 채우지 않는다");
  assert.deepEqual(w[past.length].seats, ["m1", "m2"], "앞으로의 첫 주는 아직 발표 안 한 사람부터");
});

test("다음 학기가 없으면 만들기를 제안하고, 만들면 바로 그 학기를 보여준다", () => {
  reset({ noNext: true });
  assert.equal(app.rgNextSemId(), "");
  const html = app.viewReading();
  assert.match(html, /다음 학기가 아직 등록되지 않았어요/);
  const d = app.rgNextSemDraft();
  assert.ok(d.startDate > TODAY);
  assert.ok(["03", "09"].includes(d.startDate.slice(5, 7)), d.startDate);
  const sw = new Date(d.startDate + "T00:00:00").getDay();
  assert.ok(sw >= 1 && sw <= 5, "개강은 평일");
  assert.equal(new Date(d.endDate + "T00:00:00").getDay(), 5, "16주차 금요일까지");
  const id = app.rgCreateSem(d);
  assert.ok(id && state.semesters[id]);
  assert.equal(app.rgSemId(), id);
  assert.equal(state.settings.activeSemester, "cur", "활성 학기는 바뀌지 않는다");
});

test("시간표 블록과 회차 줄에 그 주 발표자가 나온다", () => {
  reset();
  app.rgFill("rg1", "semN");
  const evid = weeks()[0].live[0];
  const ev = state.events[evid];
  assert.deepEqual(app.rgPresentersOf(ev), ["m1", "m2"]);
  const o = { kind: "ev", id: evid, ...ev };
  const html = app.weekBlockHtml(o, { items: [o], span: 3 });
  assert.match(html, /발표 가윤, 나래/);
  state.calPick = evid;
  assert.match(app.viewWeekSelBar(), /발표 <b>가윤, 나래<\/b>/);
});

test("조정자가 아니면 보기 전용 — 끌 수 없고, 발표 제목은 본인 칸만 적는다", () => {
  reset({ managers: { m0: true }, me: "m1" });
  app.rgFill("rg1", "semN");
  assert.equal(app.isManager(), false);
  const html = app.viewReading();
  assert.ok(!html.includes("data-rgchip"), "끌기 손잡이 없음");
  assert.ok(!html.includes('data-act="rgfill"'), "채우기 버튼 없음");
  assert.match(html, /내 발표/);
  assert.match(html, /data-act="rgpaper" data-wk="[^"]+" data-mid="m1"/);
  assert.ok(!/data-act="rgpaper" data-wk="[^"]+" data-mid="m2"/.test(html), "남의 칸은 못 적는다");
  assert.equal(app.canEditPaper("m1"), true);
  assert.equal(app.canEditPaper("m2"), false);
});

test("조정자 화면과 텍스트 복사", () => {
  reset();
  assert.doesNotThrow(() => app.doRender());
  let html = app.viewReading();
  assert.match(html, /빈 자리 채우기/);
  assert.match(html, /rg-next/, "빈 자리를 채우면 누가 먼저인지 '다음' 표시");
  app.rgFill("rg1", "semN");
  app.rgSkip("rg1", "semN", weeks()[1].wk);
  state.rgPick = { mid: "m1", wk: weeks()[0].wk };
  html = app.viewReading();
  assert.match(html, /data-rgchip/);
  assert.match(html, /가윤<\/b> 집음/);
  assert.doesNotThrow(() => app.doRender());
  const txt = app.rgText("rg1", "semN");
  assert.match(txt, /^\[Reading Group\] 다음 학기 발표 순서/);
  assert.match(txt, /1주 \d+\/\d+\(화\) 가윤 \/ 나래/);
  assert.match(txt, /2주 \d+\/\d+\(화\) — 쉼/);
});

test("명단 편집 칸은 사람을 켜고 꺼도 열린 채로 남는다", () => {
  reset();
  assert.ok(!/<details class="rg-fold" open/.test(app.viewReading()), "처음엔 접혀 있다");
  state.rgRosterOpen = true;                       // summary를 눌러 연 상태
  app.rgToggleRoster("rg1", "m0");                 // 편집 → 다시 그림
  assert.match(app.viewReading(), /<details class="rg-fold" open/);
});

/* ---------------- Senior / Junior ---------------- */
const seniorize = (...mids) => mids.forEach((m) => app.rgSetRank("rg1", m, "S"));

test("Senior/Junior로 나누면 매주 1번 자리는 Senior, 2번은 Junior — 두 그룹이 각자 순서대로 돈다", () => {
  reset();
  app.rgSetSplit("rg1", { S: 1, J: 1 });
  seniorize("m1", "m2");                                      // Senior 2명, Junior 4명
  assert.equal(app.rgRankOf("rg1", "m3"), "J", "정하지 않은 사람은 Junior");
  app.rgFill("rg1", "semN");
  assert.deepEqual(seatsOf(0), ["m1", "m3"]);
  assert.deepEqual(seatsOf(1), ["m2", "m4"]);
  assert.deepEqual(seatsOf(2), ["m1", "m5"]);
  assert.deepEqual(seatsOf(3), ["m2", "m6"]);
  assert.deepEqual(seatsOf(4), ["m1", "m3"]);
  weeks().forEach((w) => {
    assert.equal(app.rgRankOf("rg1", w.seats[0]), "S");
    assert.equal(app.rgRankOf("rg1", w.seats[1]), "J");
  });
  const c = app.rgCounts(weeks());
  assert.equal(c.m1 + c.m2, 16, "Senior는 16주를 둘이 나눈다");
  assert.equal(c.m3 + c.m4 + c.m5 + c.m6, 16);
});

test("그룹별 순번도 학기를 넘어 이어진다", () => {
  reset();
  app.rgSetSplit("rg1", { S: 1, J: 1 });
  seniorize("m1", "m2", "m3");
  state.rotations.rg1.weeks = { [A(SEM_START, -70)]: { who: { m2: 1, m5: 2 } } };
  app.rgFill("rg1", "semN");
  assert.deepEqual(seatsOf(0), ["m3", "m6"], "Senior는 m2 다음 m3, Junior는 m5 다음 m6");
  assert.deepEqual(seatsOf(1), ["m1", "m4"]);
});

test("Senior 1명 + Junior 2명처럼 그룹 인원을 따로 정하고, 한 그룹이 비면 그 자리만 비운다", () => {
  reset();
  app.rgSetSplit("rg1", { S: 1, J: 2 });
  assert.equal(weeks()[0].seats.length, 3);
  app.rgFill("rg1", "semN");                                  // 아직 Senior가 없다
  assert.deepEqual(weeks()[0].seats, [null, "m1", "m2"]);
  seniorize("m6");
  app.rgFill("rg1", "semN");
  assert.equal(weeks()[0].seats[0], "m6", "Senior가 생기면 빈 Senior 자리만 채운다");
  assert.equal(app.rgSeatGroup("rg1", 0), "S");
  assert.equal(app.rgSeatGroup("rg1", 2), "J");
});

test("나누기 화면 — 발표 칸은 Senior/Junior 구분 없이, 명단은 그룹별, 해제하면 원래대로", () => {
  reset();
  app.rgSetSplit("rg1", { S: 1, J: 1 });
  seniorize("m1");
  app.rgFill("rg1", "semN");
  let html = app.viewReading();
  assert.ok(!/rg-gh|rg-seat[^"]*g-[SJ]|rg-odd/.test(html), "발표 칸에는 그룹 표시가 없다");
  assert.match(html, /<th colspan="2">발표<\/th>/);
  assert.match(html, /data-rggroup="S"[\s\S]*Senior · 1명/);
  assert.match(html, /data-act="rgrank" data-mid="m1" data-g="J"/, "Senior 칸 사람은 →J 버튼");
  assert.match(html, /Senior 1명 \+ Junior 1명/);
  assert.ok(!/Senior|Junior/.test(app.rgText("rg1", "semN")), "복사 텍스트에도 구분 없음");
  app.rgSetSplit("rg1", null);
  html = app.viewReading();
  assert.ok(!html.includes("data-rggroup"), "해제하면 한 명단");
  assert.equal(app.rgRankOf("rg1", "m1"), "S", "소속은 기억해 둔다");
  assert.doesNotThrow(() => app.doRender());
});

/* ---- 함께 발표 — 발표 하나를 두 명이 ---- */
test("＋함께 — 명단·다른 주에서 같은 자리로 들어가고, 제목을 같이 쓰고, 두 명까지", () => {
  reset();
  app.rgFill("rg1", "semN");                                  // [m1,m2] [m3,m4] [m5,m6] ...
  const [w0, w1] = [weeks()[0].wk, weeks()[1].wk];
  /* 명단에서: 아무도 밀려나지 않는다 */
  assert.equal(app.rgPlace("rg1", "m5", null, w0, 1, { join: true }), true);
  assert.deepEqual(weeks()[0].slots, [["m1", "m5"], ["m2"]]);
  assert.deepEqual(weeks()[0].seats, ["m1", "m2"], "seats는 자리마다 첫 사람");
  assert.deepEqual(weeks()[0].all, ["m1", "m5", "m2"]);
  /* 세 번째는 안 된다 */
  assert.equal(app.rgPlace("rg1", "m6", null, w0, 1, { join: true }), false);
  /* 이미 그 주 발표자면 안 된다 (다른 자리여도) */
  assert.equal(app.rgPlace("rg1", "m2", null, w0, 1, { join: true }), false);
  /* 다른 주에서: 원래 주에서 빠지고 제목을 들고 와 자리 제목이 된다 */
  state.rotations.rg1.weeks[w1].papers = { m3: "Attention" };
  assert.equal(app.rgPlace("rg1", "m3", w1, w0, 2, { join: true }), true);
  assert.deepEqual(weeks()[0].slots, [["m1", "m5"], ["m2", "m3"]]);
  assert.deepEqual(weeks()[1].all, ["m4"]);
  assert.equal(weeks()[0].papers.m2, "Attention", "함께하는 사람도 같은 제목");
  assert.match(app.rgText("rg1", "semN"), /가윤 & 마루 \/ 나래 & 다솜 — Attention/);
  assert.deepEqual(app.rgPresentersOf(state.events[weeks()[0].live[0]]), ["m1", "m5", "m2", "m3"]);
});

test("함께 발표 — 채우기·횟수·쉼·빼기·맞바꾸기와 어울린다", () => {
  reset();
  const w0 = weeks()[0].wk;
  app.rgPlace("rg1", "m1", null, w0, 1);
  app.rgPlace("rg1", "m2", null, w0, 1, { join: true });
  app.rgFill("rg1", "semN");
  assert.deepEqual(weeks()[0].slots, [["m1", "m2"], ["m3"]], "채우기는 함께 발표를 건드리지 않고 빈 자리만");
  const c = app.rgCounts(weeks()), total = weeks().filter((x) => !x.off).reduce((n, x) => n + x.all.length, 0);
  assert.equal(Object.values(c).reduce((a, v) => a + v, 0), total, "함께 발표도 사람마다 1회로 센다");
  assert.ok(Math.max(...Object.values(c)) - Math.min(...Object.values(c)) <= 1, "그래도 고르게");
  /* 화면 — 두 이름과 제목 칸 하나, ＋함께는 꽉 찬 자리엔 없다 */
  state.settings.managers = { m0: true }; state.me = "m0";
  const html = app.viewReading();
  assert.match(html, /data-act="rgpaper" data-wk="[^"]+" data-mid="m1,m2"/);
  assert.match(html, /rg-amp/);
  const w0row = html.split('<td class="rg-no">1주</td>')[1].split("</tr>")[0];
  assert.equal((w0row.match(/data-rgjoin/g) || []).length, 1, "한 명뿐인 자리에만 ＋함께");
  /* 맞바꾸기 — 누구와 바꿀지 고를 수 있다 */
  const w1 = weeks()[1].wk, other = weeks()[1].seats[0];
  app.rgPlace("rg1", other, w1, w0, 1, { occ: "m2" });
  assert.deepEqual(weeks()[0].slots[0], ["m1", other].sort());
  assert.ok(weeks()[1].all.includes("m2"), "바뀐 사람은 원래 주로");
  /* 빼기 — 한 사람만 빠지고 짝은 남는다 */
  app.rgPlace("rg1", "m1", w0, null);
  assert.deepEqual(weeks()[0].slots[0], [other]);
  /* 쉼 — 함께 발표째로 한 주 밀린다 */
  app.rgPlace("rg1", "m6", null, w0, 2, { join: true });
  const before = weeks()[0].slots.map((x) => x.slice());
  app.rgSkip("rg1", "semN", w0);
  const nextLive = weeks().find((x) => !x.off && x.wk > w0);
  assert.deepEqual(nextLive.slots, before);
  assert.doesNotThrow(() => app.doRender());
});
