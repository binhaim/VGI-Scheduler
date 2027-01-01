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
    rgMt: "", rgSem: "", rgPick: null, rgView: "map", rgSemDraft: null, rgRosterOpen: false,
    mtDraft: null, batch: null, calWeekend: false, mtView: "board", mtSel: "", mtQ: "", weekCancel: null, menu: null, semDraft: null,
    calMode: "week", calWeek: app.weekOf(TUE1)[0], calMonth: TUE1.slice(0, 7), calPick: null,
    calMember: "", calProject: "", calType: "", occPast: {},
    evEdit: null, xDraft: null, subscribeFor: null, showHelp: false,
  });
  app.confirmMeeting("rg1", D(TUE1, 10, 30), D(TUE1, 12), true);
}
/* 태그를 뺀 글자만 */
const textOf = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
/* 노선도에서 한 주 */
const weekOfMap = (html, wk) => html.split('<div class="rg-w').find((x) => x.includes(`data-wk="${wk}"`));
const weeks = () => app.rgWeeks("rg1", "semN");
/* 회차를 n주차까지만 만들어 둔 상태로 */
const fillOnlyTo = (n) => {
  for (const id of app.occurrencesOf("rg1")) if (ds(new Date(state.events[id].start)) >= A(SEM_START, n * 7)) delete state.events[id];
  state.meetings.rg1.recurrence.filledUntil = A(SEM_START, n * 7 - 1);
};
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
  /* 4개월 너머라 회차가 아직 없는 상황 */
  fillOnlyTo(12);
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
  assert.deepEqual(weeks().map((w) => w.seats), before, "미뤘던 발표자가 한 주씩 돌아오고, 밀려난 마지막 주도 되살아난다");
});

test("쉬는 동안 뒤 주를 바꿨으면 다시 진행할 때 바뀐 순서대로 당겨진다", () => {
  reset();
  app.rgFill("rg1", "semN");
  const before = weeks().map((w) => w.seats.slice()), wk = weeks()[2].wk;
  app.rgSkip("rg1", "semN", wk);
  app.rgPlace("rg1", weeks()[3].seats[0], weeks()[3].wk, null);          // 밀린 4주 1번을 뺐다
  app.rgUnskip("rg1", "semN", wk);
  assert.deepEqual(weeks()[2].seats, [null, before[2][1]]);
  assert.deepEqual(weeks().slice(3).map((w) => w.seats), before.slice(3));
});

test("처음 한 일을 되돌리면 빈 발표 순서도 남기지 않는다", () => {
  reset(); delete state.rotations.rg1;
  app.rgUpdate("rg1", { perWeek: 1 }); assert.ok(state.rotations.rg1.ts);
  app.rgUpdate("rg1", { perWeek: null }); assert.deepEqual({ ...state.rotations.rg1 }, {}, "ts도 남지 않는다");
});

test("쉼·다시 진행은 되돌리기 한 번으로 발표자·회차가 함께 돌아온다", () => {
  reset();
  app.rgFill("rg1", "semN");
  const snap = () => JSON.stringify([weeks().map((w) => [w.wk, w.off, w.seats, w.papers]), Object.values(state.events).map((e) => e.status || "")]);
  const s0 = snap(), wk = weeks()[4].wk;
  app.rgSkip("rg1", "semN", wk);
  const s1 = snap();
  assert.notEqual(s1, s0);
  app.runUndo();
  assert.equal(snap(), s0);
  app.rgSkip("rg1", "semN", wk);
  app.rgUnskip("rg1", "semN", wk);
  assert.equal(snap(), s0);
  app.runUndo();
  assert.equal(snap(), s1, "다시 진행한 것도 되돌리면 쉬는 상태로");
});

test("시간표에서 회차를 쉬어도 발표자가 함께 밀린다 — 리딩 그룹 탭에서 쉰 것과 같다", () => {
  reset();
  app.rgFill("rg1", "semN");
  const before = weeks().map((w) => w.seats.slice()), evid = weeks()[1].live[0];
  const r = app.toggleOcc(evid, true, true);
  assert.equal(state.events[evid].status, "cancelled");
  assert.deepEqual(weeks()[2].seats, before[1]);
  assert.match(r.note, /발표자를 한 주씩 미뤘습니다/);
  app.toggleOcc(evid, false, true);
  assert.deepEqual(weeks().map((w) => w.seats), before);
});

test("학기 사이 방학에 모이는 주도 발표 순서에 나온다 — 회차 번호는 세지 않는다", () => {
  reset({ noNext: true });
  /* 이번 학기 끝 → 6주 뒤 다음 학기. 그 사이 매주 화요일 회차가 이어진다 */
  const cur = state.semesters.cur;
  state.semesters.semN = { name: "다음 학기", startDate: SEM_START, endDate: SEM_END, ts: 2 };
  cur.endDate = A(TODAY, -2);
  const all = app.rgWeeks("rg1", "semN"), brk = all.filter((w) => w.brk);
  assert.equal(all.filter((w) => !w.brk).length, 16, "학기 주 수는 그대로");
  assert.ok(brk.every((w) => w.wk < app.mondayOf(SEM_START) && w.n === 0));
  /* 방학 회차를 하나 더하면 그 주가 표 앞에 붙는다 */
  const d = A(SEM_START, -6);
  state.events.brk1 = { ...state.events[app.occurrencesOf("rg1")[0]], start: D(d, 10, 30), end: D(d, 12) };
  const w = app.rgWeeks("rg1", "semN").find((x) => x.evs.includes("brk1"));
  assert.ok(w?.brk, "방학 주로 표시");
  assert.ok(app.rgPlace("rg1", "m1", null, w.wk, 1), "방학에도 발표자를 넣을 수 있다");
  assert.deepEqual(app.rgPresentersOf(state.events.brk1), ["m1"]);
  assert.doesNotThrow(() => app.viewReading());
});

test("노선도는 달마다 한 줄 — 다섯 주까지, 한 주만 남는 달은 옆 달에 붙인다", () => {
  reset();
  const g = app.rgMonths(weeks());
  assert.equal(g.reduce((n, x) => n + x.w.length, 0), weeks().length, "빠지는 주가 없다");
  assert.ok(g.every((x) => x.w.length <= 5));
  assert.ok(g.every((x) => x.w.length > 1), "한 주짜리 줄이 없다");
  assert.deepEqual(g.flatMap((x) => x.w.map((w) => w.wk)), weeks().map((w) => w.wk), "순서 그대로");
});

test("회차가 없는 주의 쉼은 표시로 남고, 채우기는 쉬는 주를 건너뛴다", () => {
  reset();
  fillOnlyTo(12);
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
  assert.match(html, /다음 학기가 아직 등록되지 않았습니다/);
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
  assert.match(textOf(html), /가윤, 나래/);
  state.calPick = evid;
  assert.match(textOf(app.viewEvPop()), /발표.*가윤, 나래/, "눌러서 여는 창에도");
  state.calPick = null;
  assert.equal(app.presentersLabel(ev), "가윤, 나래");
  app.rgPlace("rg1", "m5", null, weeks()[0].wk, 1);
  assert.equal(app.presentersLabel(ev), "마루, 나래");
  assert.equal(app.presentersLabel({ start: ev.start }), "", "미팅이 아닌 일정엔 없다");
});

test("조정자가 아니면 보기 전용 — 끌 수 없고, 발표 제목은 본인 칸만 적는다", () => {
  reset({ managers: { m0: true }, me: "m1" });
  app.rgFill("rg1", "semN");
  assert.equal(app.isManager(), false);
  const html = app.viewReading();
  assert.ok(!html.includes("data-rgchip"), "끌기 손잡이 없음");
  for (const act of ["rgfill", "rgtake", "rgskip", "rgreset", "rgclear", "rgroster", "rgnote", "rgsplit"])
    assert.ok(!html.includes(`data-act="${act}"`), `${act} 버튼 없음`);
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
  assert.match(html, /<em class="rg-nx"[^>]*>다음<\/em>/, "빈 자리를 채우면 누가 먼저인지 '다음' 표시");
  assert.match(html, new RegExp(`data-act="rgtake" data-wk="${weeks()[0].wk}" data-seat="1" data-mid="m1"`), "빈 자리마다 차례인 사람");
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
  const map = html.slice(html.indexOf('id="rg-export"'), html.indexOf('data-rgside="1"'));
  assert.ok(map.includes("rg-seat") && !/Senior|Junior|g-[SJ]\b|data-g=/.test(map), "발표 칸에는 그룹 표시가 없다");
  assert.match(html, /data-rggroup="S"[\s\S]*Senior · 1명/);
  assert.match(html, /data-act="rgrank" data-mid="m1" data-g="J"/, "Senior 칸 사람은 →J 버튼");
  assert.match(html, /Senior 1 \+ Junior 1/);
  assert.ok(!/Senior|Junior/.test(app.rgText("rg1", "semN")), "복사 텍스트에도 구분 없음");
  app.rgSetSplit("rg1", null);
  html = app.viewReading();
  assert.ok(!html.includes("data-rggroup"), "해제하면 한 명단");
  assert.equal(app.rgRankOf("rg1", "m1"), "S", "소속은 기억해 둔다");
  assert.doesNotThrow(() => app.doRender());
});

/* 기존 공동 발표 기록은 별도 자리로 읽고, 각자 제목을 유지한다. */
test("발표자는 한 자리씩 차지하고, 예전 같은 자리의 두 사람도 각각 표시한다", () => {
  reset(); const wk = weeks()[0].wk;
  state.rotations.rg1 = { weeks: { [wk]: { who: { m1: 1, m2: 1 }, papers: { m1: "논문 A", m2: "논문 B" } } } };
  assert.deepEqual(weeks()[0].seats, ["m1", "m2"]);
  assert.equal(app.rgFill("rg1", "semN"), 30, "이미 두 사람이 있는 주에 한 사람을 더 채우지 않는다");
  const html = app.viewReading();
  assert.ok(!/data-rgjoin|rg-amp|＋함께/.test(html));
  assert.match(weekOfMap(html, wk), /value="논문 A"[^>]*data-mid="m1"/);
  assert.match(weekOfMap(html, wk), /value="논문 B"[^>]*data-mid="m2"/);
  assert.match(app.rgText("rg1", "semN"), /가윤 — 논문 A \/ 나래 — 논문 B/);
  assert.equal(app.presentersLabel(state.events[weeks()[0].live[0]]), "가윤, 나래");
  state.settings.managers = { m0: true }; state.me = "m1";
  const own = weekOfMap(app.viewReading(), wk);
  assert.match(own, /data-act="rgpaper"[^>]*data-mid="m1"/);
  assert.ok(!/data-act="rgpaper"[^>]*data-mid="m2"/.test(own));
});

test("기존 인원 초과 기록도 보존하고, 자리를 옮길 때 사람별 번호와 제목을 저장한다", () => {
  reset(); app.rgFill("rg1", "semN");
  const [w0, w1] = weeks().map(w => w.wk);
  state.rotations.rg1.weeks[w0] = { who: { m1: 1, m2: 2, m5: 1 }, papers: { m1: "A", m2: "B", m5: "C" } };
  state.rotations.rg1.weeks[w1].papers = { m3: "D" };
  assert.deepEqual(weeks()[0].seats, ["m1", "m2", "m5"]);
  assert.equal(app.rgPlace("rg1", "m5", w0, w1, 1), true);
  assert.deepEqual(weeks()[0].seats, ["m1", "m2", "m3"]);
  assert.deepEqual(state.rotations.rg1.weeks[w0].who, { m1: 1, m2: 2, m3: 3 });
  assert.deepEqual(weeks()[0].papers, { m1: "A", m2: "B", m3: "D" });
  assert.equal(weeks()[1].papers.m5, "C");
  assert.ok(app.rgPlace("rg1", "m3", w0, null));
  assert.deepEqual(weeks()[0].seats, ["m1", "m2"]);
  assert.equal(app.rgPlace("rg1", "m6", null, w0, 3), false, "새 발표 자리를 임의로 늘리지 않는다");
});

test("이전 중복 자리 번호를 이동하거나 자동으로 채울 때도 개인별 번호로 저장한다", () => {
  reset(); const w0 = weeks()[0].wk;
  state.rotations.rg1 = { perWeek: 3, weeks: { [w0]: { who: { m1: 1, m2: 1 } } } };
  app.rgFill("rg1", "semN");
  assert.deepEqual(weeks()[0].seats.slice(0, 2), ["m1", "m2"]);
  assert.deepEqual(Object.values(state.rotations.rg1.weeks[w0].who).sort(), [1, 2, 3]);
  const w1 = weeks()[1].wk;
  state.rotations.rg1.weeks[w0] = { who: { m1: 1, m2: 1 }, papers: { m1: "A", m2: "B" } };
  app.rgSkip("rg1", "semN", w0, true);
  assert.deepEqual(state.rotations.rg1.weeks[w1].who, { m1: 1, m2: 2 });
  assert.deepEqual(weeks()[1].papers, { m1: "A", m2: "B" });
  app.rgUnskip("rg1", "semN", w0, true);
  assert.deepEqual(state.rotations.rg1.weeks[w0].who, { m1: 1, m2: 2 });
  assert.deepEqual(weeks()[0].papers, { m1: "A", m2: "B" });
});

/* ---------------- 지워진 회차, 떠난 사람, 밀고 당기기 ---------------- */
const paperOf = (i, m) => state.rotations.rg1.weeks[weeks()[i].wk]?.papers?.[m] || null;
const setPaper = (i, m, t) => app.rgUpdate("rg1", { [`weeks/${weeks()[i].wk}/papers/${m}`]: t });
const order = () => weeks().map((w) => (w.off ? "-" : w.seats.join("+")));

test("회차를 지운 주는 '이 주 회차 없음'이고, 발표자는 뒤로 밀리며, 되돌리면 그대로 돌아온다", () => {
  reset(); app.rgFill("rg1", "semN");
  const before = order(), id = weeks()[2].live[0];
  app.deleteOccurrence(id);
  assert.equal(state.events[id], undefined);
  assert.equal(weeks()[2].kind, "gone");
  assert.equal(weeks()[2].off, true);
  assert.deepEqual(order(), [...before.slice(0, 2), "-", ...before.slice(2, -1)], "한 주씩 밀린다");
  assert.equal(app.rgUnskip("rg1", "semN", weeks()[2].wk, true), null, "없는 회차는 다시 진행할 수 없다");
  state.settings.managers = { m0: true }; state.me = "m0";
  const html = weekOfMap(app.viewReading(), weeks()[2].wk);
  assert.match(textOf(html), /이 주 회차 없음/);
  assert.doesNotMatch(html, /rgunskip|rgskip/);
  app.runUndo();
  assert.ok(app.isLive(state.events[id]));
  assert.deepEqual(order(), before);
});

test("다른 주로 옮긴 회차도 원래 주의 발표자를 그대로 데리고 간다", () => {
  reset(); app.rgFill("rg1", "semN");
  const w = weeks(), id = w[1].live[0], who = w[1].all, next = w[2].all;
  const to = A(ds(new Date(w[2].s)), 2);                       // 다음 주 목요일
  app.moveOccurrence(id, D(to, 14), D(to, 15, 30));
  const x = weeks();
  assert.equal(x.length, w.length);
  assert.deepEqual([x[1].kind, x[1].all, ds(new Date(x[1].s))], ["on", who, to], "원래 주 줄에 새 날짜로");
  assert.deepEqual([x[2].live.length, x[2].all], [1, next], "그 주 줄에는 그 주 회차만");
  assert.deepEqual(app.rgPresentersOf(state.events[id]), who);
  app.toggleOcc(id, true, true);
  assert.equal(weeks()[1].off, true, "취소도 원래 주에서");
  assert.deepEqual([weeks()[2].all, weeks()[3].all], [next, who], "그보다 먼저 모이는 셋째 주는 그대로, 발표자는 그 다음 날짜로 밀린다");
});

test("회차를 다음 정규 회차 뒤로 옮기면 주 번호가 아니라 날짜순으로 센다 — '다음', 내 발표, 쉬기", () => {
  const go = () => { reset({ me: "m1", managers: { m1: true } }); app.rgFill("rg1", "semN"); const w = weeks(), to = A(ds(new Date(w[1].s)), 2); app.moveOccurrence(w[0].live[0], D(to, 14), D(to, 15, 30)); return w; };
  let w = go(); const ord = [w[1].all, w[0].all, w[2].all];           // 첫 주 회차를 둘째 주 목요일로 — 날짜순은 둘째, 첫째, 셋째
  const html = app.viewReading();
  assert.match(weekOfMap(html, w[1].wk), /rg-dd/); assert.doesNotMatch(weekOfMap(html, w[0].wk), /rg-dd/);
  app.rgPlace("rg1", "m1", null, w[1].wk, 1); app.rgPlace("rg1", "m1", null, w[0].wk, 1);
  assert.equal(app.myNextTalk().w.wk, w[1].wk, "먼저 오는 날");
  w = go(); app.rgSkip("rg1", "semN", w[0].wk, true);
  assert.deepEqual([weeks()[1].all, weeks()[2].all], [ord[0], ord[1]], "쉰 주의 발표자가 더 이른 날로 가지 않는다");
  app.rgUnskip("rg1", "semN", w[0].wk, true);
  assert.deepEqual([weeks()[1].all, weeks()[0].all, weeks()[2].all], ord);
  app.rgSkip("rg1", "semN", w[1].wk, true);
  assert.deepEqual([weeks()[0].all, weeks()[2].all], [ord[0], ord[1]]);
});

test("발표자만 남고 회차가 없는 주는 줄을 남겨 보여 주되 새로 채우지 않는다", () => {
  reset(); app.rgPlace("rg1", "m1", null, weeks()[3].wk, 1);
  delete state.events[weeks()[3].live[0]];
  const w = weeks()[3];
  assert.ok(w.lost && !w.off);
  app.rgFill("rg1", "semN");
  assert.deepEqual(weeks()[3].seats, ["m1", null], "빈 자리를 채우지 않는다");
  state.settings.managers = { m0: true }; state.me = "m0";
  const html = app.viewReading();
  assert.match(textOf(weekOfMap(html, w.wk)), /회차 없음/);
  assert.doesNotMatch(textOf(html), /빈 자리 채우기 \d/, "채울 수 없는 자리는 세지 않는다");
  const open = weeks().filter((x) => !x.off && !x.brk && !x.lost), n = open.filter((x) => x.all.includes("m1")).length;
  assert.match(textOf(html), new RegExp(`자리 ${open.length * 2}/${open.length * 2}(?!\\d)`), "회차가 없는 주는 자리로 세지 않는다");
  assert.equal(app.rgCounts(weeks()).m1, n, "발표 횟수에서도 빠진다"); assert.ok(n > 0, "그래서 열리는 주에 차례가 돌아온다");
  /* 열리지 않는 날을 내 발표라고 하지 않는다 */
  state.me = "m1"; const day = app.rgText("rg1", "semN").split("\n").find((l) => l.includes("회차 없음"));
  assert.match(day, /^4주 .*— 회차 없음/);
  assert.notEqual(app.myNextTalk()?.w.wk, w.wk);
  assert.ok(!/내 발표[^<]*<b>[^<]*<\/b>/.exec(app.viewReading())?.[0].includes(day.split(" ")[1]));
});

test("꺼 둔 멤버는 명단과 채우기에서 빠지고, 다시 켜면 순서로 돌아온다", () => {
  reset(); app.rgSetRoster("rg1", ["m1", "m2", "m3", "m4", "m5", "m6"]);
  app.rgFill("rg1", "semN");
  assert.equal(app.rgTalks("m2"), weeks().filter((w) => w.all.includes("m2")).length);
  app.setMemberActive("m2", false);
  assert.deepEqual(app.rgRoster("rg1"), ["m1", "m3", "m4", "m5", "m6"]);
  app.leaveMeetings("m2");
  assert.equal(app.rgTalks("m2"), 0, "앞으로의 발표에서도 빠진다");
  assert.ok(!("m2" in state.rotations.rg1.roster), "명단에서도");
  assert.ok(!state.meetings.rg1.participants.m2);
  app.rgFill("rg1", "semN");
  assert.ok(weeks().every((w) => w.seats.every((m) => m && m !== "m2")));
  app.runUndo(); app.runUndo(); app.runUndo();                    // 채우기, 빼기, 끄기를 차례로
  assert.equal(state.members.m2.active, true);
  assert.ok(app.rgTalks("m2") > 0 && state.meetings.rg1.participants.m2 && app.rgRoster("rg1").includes("m2"));
  app.setMemberActive("m2", false); app.rgSetRoster("rg1", ["m6", "m1", "m3", "m4", "m5"]);
  app.setMemberActive("m2", true);
  assert.deepEqual(app.rgRoster("rg1"), ["m6", "m1", "m3", "m4", "m5", "m2"], "꺼 둔 동안 순서를 바꿔도 맨 뒤에 남는다");
});

test("쉬기를 되돌려도 그 뒤에 적은 제목은 그 사람이 돌아가는 주에 남는다", () => {
  reset(); app.rgFill("rg1", "semN");
  const [a] = weeks()[0].seats, before = order();
  setPaper(0, a, "옛 제목");
  app.rgSkip("rg1", "semN", weeks()[0].wk);
  assert.equal(paperOf(1, a), "옛 제목", "제목도 같이 밀린다");
  setPaper(1, a, "새 제목");
  app.runUndo();
  assert.deepEqual(order(), before);
  assert.equal(paperOf(0, a), "새 제목");
  assert.equal(paperOf(1, a), null);
});

test("그 사이 발표 순서가 또 바뀌었으면 되돌리지 않는다", () => {
  reset(); app.rgFill("rg1", "semN");
  app.rgSkip("rg1", "semN", weeks()[0].wk);
  const w = weeks()[2], [x] = w.seats;
  app.rgUpdate("rg1", { [`weeks/${w.wk}/who/${x}`]: null });      // 다른 조정자가 한 일
  const now = order();
  app.runUndo();
  assert.deepEqual(order(), now);
});

test("두 주를 쉬었다가 차례로 다시 진행하면 마지막 주 사람들도 제 순서로 돌아온다", () => {
  reset(); app.rgFill("rg1", "semN");
  const before = order(), a = weeks()[1].wk, b = weeks()[4].wk;
  app.rgSkip("rg1", "semN", a, true); state.rotations.rg1.weeks[a].pushed -= 5000;
  app.rgSkip("rg1", "semN", b, true);
  app.rgUnskip("rg1", "semN", a, true); app.rgUnskip("rg1", "semN", b, true);
  assert.deepEqual(order(), before);
});

test("모두 비운 뒤에는 쉬던 주를 되살려도 밀려났던 사람이 돌아오지 않는다. 비우기는 통째로 되돌릴 수 있다", () => {
  reset(); app.rgFill("rg1", "semN");
  const wk = weeks()[0].wk; setPaper(3, weeks()[3].seats[0], "제목");
  app.rgSkip("rg1", "semN", wk, true);
  const mid = JSON.stringify(order());
  app.rgClear("rg1", "semN");
  assert.ok(weeks().every((w) => !w.all.length && !Object.keys(w.papers).length));
  app.rgUnskip("rg1", "semN", wk, true);
  assert.ok(weeks().every((w) => !w.all.length), "비운 채로 남는다");
  app.rgSkip("rg1", "semN", wk, true);
  app.runUndo();
  assert.equal(JSON.stringify(order()), mid);
  assert.ok(state.rotations.rg1.weeks[wk].spill, "밀려난 사람도 다시 적혀 있다");
});

test("일부만 차 있던 주를 채우고 되돌리면 원래 있던 사람은 남는다", () => {
  reset(); const wk = weeks()[0].wk; app.rgPlace("rg1", "m5", null, wk, 2);
  app.rgFill("rg1", "semN");
  assert.equal(weeks()[0].seats.filter(Boolean).length, 2);
  app.runUndo();
  assert.deepEqual(order().slice(0, 2), ["+m5", "+"]);
});

test("이미 지난 주를 뒤늦게 취소해도 지난 발표 기록은 밀리지 않는다", () => {
  reset();
  const mon = A(THIS_SUN, -34);                                   // 5주 전 월요일
  state.semesters.semP = { name: "진행 중 학기", startDate: mon, endDate: A(mon, 16 * 7 - 3), ts: 3 };
  delete state.semesters.semN; delete state.semesters.cur; for (const id of app.occurrencesOf("rg1")) delete state.events[id];
  app.confirmMeeting("rg1", D(A(mon, 1), 10, 30), D(A(mon, 1), 12), true);
  const W = () => app.rgWeeks("rg1", "semP"), wks = W().map((w) => w.wk), who = (i) => W()[i].all.join();
  state.rotations = { rg1: { weeks: Object.fromEntries(wks.slice(0, 8).map((k, i) => [k, { who: { ["m" + (i % 6 + 1)]: 1 } }])) } };
  const old = [0, 1, 2, 3, 4].map(who), first = W().findIndex((w) => w.e > Date.now()), nx = who(first);
  app.toggleOcc(W()[1].live[0], true, true);
  assert.deepEqual([0, 2, 3, 4].map(who), [0, 2, 3, 4].map((i) => old[i]), "지난 주는 그대로");
  assert.equal(who(first), old[1], "못 한 발표는 앞으로의 첫 주로");
  assert.equal(who(first + 1), nx);
  app.toggleOcc(W()[1].evs[0], false, true);
  assert.equal(who(first), old[1], "그 뒤에 이미 연 주가 있으면 당기지 않는다");
});

test("막 끝난 회차를 잘못 취소했다가 다시 진행하면 순서가 처음대로 돌아온다", () => {
  reset(); const mon = A(THIS_SUN, -34);
  state.semesters.semP = { name: "진행 중 학기", startDate: mon, endDate: A(mon, 16 * 7 - 3), ts: 3 };
  delete state.semesters.semN; delete state.semesters.cur; for (const id of app.occurrencesOf("rg1")) delete state.events[id];
  app.confirmMeeting("rg1", D(A(mon, 1), 10, 30), D(A(mon, 1), 12), true);
  const W = () => app.rgWeeks("rg1", "semP"), ord = () => JSON.stringify(W().map((w) => w.seats));
  state.rotations = { rg1: { weeks: Object.fromEntries(W().map((w, i) => [w.wk, { who: { ["m" + (i % 6 + 1)]: 1 } }])) } };
  const old = ord(), last = W().findIndex((w) => w.e > Date.now()) - 1;
  app.toggleOcc(W()[last].live[0], true, true); assert.notEqual(ord(), old);
  app.toggleOcc(W()[last].evs[0], false, true); assert.equal(ord(), old);
});

test("한 주에 회차가 둘이고 둘 다 취소돼 있으면, 시간표에서 누른 것만 다시 진행한다", () => {
  reset(); app.rgFill("rg1", "semN"); const w = weeks()[1], thu = A(ds(new Date(w.s)), 2), before = order();
  app.addOccurrence("rg1", D(thu, 14), D(thu, 15, 30));
  const [a, b] = weeks()[1].live; app.setOccCancel(a, true, true); app.toggleOcc(b, true, true);
  assert.equal(weeks()[1].off, true);
  app.toggleOcc(b, false, true);
  assert.deepEqual([app.isLive(state.events[a]), app.isLive(state.events[b])], [false, true]);
  assert.deepEqual(order(), before);
});

test("종료일을 정하면 그 뒤 주는 발표 순서에서 빠진다", () => {
  reset(); const end = A(SEM_START, 6 * 7 - 1);                    // 여섯째 주까지
  for (const id of app.occurrencesOf("rg1")) if (ds(new Date(state.events[id].start)) > end) delete state.events[id];
  state.meetings.rg1.recurrence = { freq: "weekly", interval: 1, until: end };
  assert.deepEqual([weeks()[5].off, weeks()[6].off, weeks()[6].kind], [false, true, "gone"]);
  app.rgFill("rg1", "semN"); assert.equal(weeks().filter((x) => x.all.length).length, 6);
  /* 지난 학기에 끝난 미팅이면 다음 학기 순서를 미리 짤 수 있다 */
  for (const id of app.occurrencesOf("rg1")) delete state.events[id];
  const last = A(SEM_START, -13); state.events.last = { title: "Reading Group", type: "paper", start: D(last, 10, 30), end: D(last, 12), participants: { m1: true }, seriesId: "rg1", meetingId: "rg1", seriesDate: last };
  state.meetings.rg1.recurrence.until = A(SEM_START, -5);
  assert.deepEqual([...new Set(weeks().filter((w) => !w.brk).map((w) => w.kind))], ["planned"]);
});

test("미리 쉬기로 해 둔 주는 회차를 만들 때도 취소된 채로 들어온다", () => {
  reset(); fillOnlyTo(12);
  const wk = weeks()[13].wk; app.rgSkip("rg1", "semN", wk, true);
  app.fillSeries("rg1", A(SEM_START, 15 * 7));
  assert.equal(weeks()[13].kind, "cancelled");
  assert.equal(weeks()[12].kind, "on");
  app.rgUnskip("rg1", "semN", wk, true);
  assert.equal(weeks()[13].kind, "on");
  assert.equal(weeks()[13].off, false);
});

test("처음부터 다시 짜도 적어 둔 제목은 그 사람의 새 주로 따라간다", () => {
  reset(); app.rgFill("rg1", "semN");
  const m = weeks()[2].seats[0]; setPaper(2, m, "적어 둔 제목");
  app.rgSetRoster("rg1", ["m6", "m5", "m4", "m3", "m2", "m1"]);
  app.rgFill("rg1", "semN", { reset: true });
  const at = weeks().findIndex((w) => w.all.includes(m));
  assert.notEqual(at, 2);
  assert.equal(paperOf(at, m), "적어 둔 제목");
  assert.equal(weeks().reduce((n, w) => n + Object.keys(w.papers).length, 0), 1);
});

test("끝난 학기에서는 채우라고 하지 않고, 내 발표가 없으면 없다고만 한다", () => {
  reset({ me: "m1" });
  state.semesters.semP = { name: "지난 학기", startDate: A(TODAY, -120), endDate: A(TODAY, -110), ts: 0 }; state.rgSem = "semP";
  assert.match(textOf(app.viewReading()), /내 발표 ?이 학기에는 없음/);
  state.settings.managers = { m1: true };
  assert.match(app.viewReading(), /data-act="rgfill" disabled/);
});

test("처음 채운 것을 되돌리면 명단까지 처음대로 — 채울 것이 없으면 아무것도 적지 않는다", () => {
  reset(); assert.ok(app.rgFill("rg1", "semN") > 0); assert.ok(state.rotations.rg1.roster); app.runUndo();
  const left = state.rotations.rg1 || {}; assert.deepEqual([left.roster, Object.values(left.weeks || {}).filter((w) => Object.keys(w.who || {}).length)], [undefined, []]);
  /* 그래서 나중에 들어온 참여자도 순서에 저절로 들어간다 */
  state.members.m8 = { name: "새 사람", active: true, ts: 99 }; state.meetings.rg1.participants.m8 = true; assert.ok(app.rgRoster("rg1").includes("m8"));
  /* 채울 주가 없으면 */
  reset(); weeks().forEach((w) => app.setOccCancel(w.live[0], true, true)); assert.equal(app.rgFill("rg1", "semN"), 0); assert.deepEqual(state.rotations, {});
  /* 이미 그 순서면 다시 짜도 적지 않는다 */
  reset(); app.rgFill("rg1", "semN"); const was = JSON.stringify(state.rotations); assert.equal(app.rgFill("rg1", "semN", { reset: true }), 0); assert.equal(JSON.stringify(state.rotations), was); app.runUndo(); assert.equal(weeks().flatMap((w) => w.all).length, 0, "⌘Z는 채우기를 되돌린다");
});

test("이미 지난 주라도 하던 미팅인데 회차가 없으면 발표한 주로 세지 않는다", () => {
  reset(); app.rgPlace("rg1", "m1", null, weeks()[3].wk, 1); delete state.events[weeks()[3].live[0]]; const wk = weeks()[3].wk, NOW = Date.now;
  Date.now = () => new Date(`${A(wk, 9)}T12:00:00`).getTime(); try { assert.ok(weeks()[3].lost); } finally { Date.now = NOW; }
});

/* 학기 중 Junior 1명, 방학 Senior/Junior 1명씩. 날짜별 규칙은 같은 로테이션 안에서 적용한다. */
const periodRules = { semester: { S: 0, J: 1 }, vacation: { S: 1, J: 1 } };
function addBreakMeetings() {
  for (const [i, offset] of [-8, -1].entries()) {
    const date = A(SEM_START, offset);
    state.events[`brk${i}`] = { ...state.events[app.occurrencesOf("rg1")[0]], start: D(date, 10, 30), end: D(date, 12), seriesDate: date };
  }
}

test("학기/방학별 설정 — 방학 두 자리, 학기 한 자리로 자동 배정하고 Junior 순번을 이어 간다", () => {
  reset(); addBreakMeetings(); seniorize("m1", "m2");
  app.rgSetPeriodSplit("rg1", periodRules);
  const before = weeks();
  assert.equal(before.filter(w => w.brk && !w.off).length, 2);
  assert.ok(before.every(w => w.per === (w.brk ? 2 : 1)));
  const html = app.viewReading();
  assert.match(html, /학기 1명 · 방학 2명/);
  assert.match(html, /data-act="rgperiodn" data-g="S" data-period="semester"/);
  assert.match(html, /data-act="rgperiodn" data-g="J" data-period="vacation"/);
  assert.match(html, /자리 0\/20/);
  assert.equal(app.rgFill("rg1", "semN"), 20);
  const [a, b, c, d] = weeks();
  assert.deepEqual(a.seats, ["m1", "m3"]);
  assert.deepEqual(b.seats, ["m2", "m4"]);
  assert.deepEqual(c.seats, ["m5"]);
  assert.deepEqual(d.seats, ["m6"]);
  assert.ok(weeks().filter(w => !w.brk).every(w => w.all.length === 1 && app.rgRankOf("rg1", w.all[0]) === "J"));
  assert.deepEqual(app.rgPresentersOf(state.events.brk0), a.all);
  assert.equal(app.rgFill("rg1", "semN"), 0);
  assert.match(app.viewReading(), /자리 20\/20/);
});

test("기간별 규칙에서 방학을 쉬고 다시 진행하면 방학 발표만 밀리고 돌아온다", () => {
  reset(); addBreakMeetings(); seniorize("m1", "m2");
  app.rgSetPeriodSplit("rg1", periodRules);
  app.rgFill("rg1", "semN");
  const before = weeks().map(w => w.seats), [a, b] = weeks();
  app.rgSkip("rg1", "semN", a.wk, true);
  assert.deepEqual(weeks()[1].seats, a.seats);
  assert.deepEqual(weeks().slice(2).map(w => w.seats), before.slice(2));
  app.rgUnskip("rg1", "semN", a.wk, true);
  assert.deepEqual(weeks().map(w => w.seats), before);
  app.rgSkip("rg1", "semN", b.wk, true);
  assert.deepEqual(weeks().slice(2).map(w => w.seats), before.slice(2));
  app.rgUnskip("rg1", "semN", b.wk, true);
  assert.deepEqual(weeks().map(w => w.seats), before);
});

test("공통 규칙으로 작성한 기존 발표자는 설정만 바꾸면 유지하고, 다시 짜기로 기간별 규칙을 적용한다", () => {
  reset(); addBreakMeetings(); seniorize("m1", "m2");
  app.rgSetSplit("rg1", { S: 1, J: 1 });
  app.rgFill("rg1", "semN");
  const saved = JSON.stringify(state.rotations.rg1.weeks);
  app.rgSetPeriodSplit("rg1", periodRules);
  assert.equal(JSON.stringify(state.rotations.rg1.weeks), saved);
  assert.equal(app.rgFill("rg1", "semN", { reset: true }), 20);
  assert.ok(weeks().every(w => w.all.length === w.per));
  assert.ok(weeks().filter(w => !w.brk).every(w => app.rgRankOf("rg1", w.all[0]) === "J"));
  app.rgSetPeriodSplit("rg1", null);
  assert.deepEqual(app.rgSplit("rg1"), { S: 1, J: 1 });
  assert.ok(weeks().every(w => w.per === 2));
});

test("기간별 발표 인원은 서로 독립적으로 바꾸고, 빈 그룹 자리와 방학 발표자 비우기를 처리한다", () => {
  reset(); addBreakMeetings();
  app.rgSetPeriodSplit("rg1", { semester: { S: 0, J: 2 }, vacation: { S: 1, J: 1 } });
  assert.equal(app.rgFill("rg1", "semN"), 34);
  assert.ok(weeks().filter(w => w.brk).every(w => w.seats[0] === null && w.seats[1]));
  assert.ok(weeks().filter(w => !w.brk).every(w => w.all.length === 2));
  assert.equal(app.rgClear("rg1", "semN"), 18);
  assert.ok(weeks().every(w => !w.all.length));
  app.runUndo();
  assert.ok(weeks().every(w => w.all.length));
});

const summaryRow = (html, wk) => html.match(new RegExp(`<tr data-wk="${wk}"[\\s\\S]*?<\\/tr>`))?.[0] || "";

test("요약 보기에서 학기와 방학 회차, 남은 회차, 미정 자리 및 개인별 제목을 표시한다", () => {
  reset({ me: "m1" }); addBreakMeetings(); seniorize("m1", "m2");
  app.rgSetPeriodSplit("rg1", periodRules);
  app.rgFill("rg1", "semN");
  const w = weeks();
  app.rgPlace("rg1", w[1].seats[0], w[1].wk, null);
  app.setOccCancel(w[3].live[0], true, true);
  delete state.events[w[4].live[0]];
  state.rotations.rg1.weeks[w[0].wk].papers = { m1: "논문 A", m3: "논문 <B>" };
  state.rotations.rg1.weeks[w[3].wk].note = "학회 때문에 휴식";
  assert.match(app.viewReading(), /data-act="rgview" data-v="summary"/);
  state.rgView = "summary";
  const html = app.viewReading();
  assert.match(html, /class="on" data-act="rgview" data-v="summary"/);
  assert.match(html, /학기 중<b>14회<\/b>[\s\S]*방학<b>2회<\/b>[\s\S]*남은 회차<b>16회<\/b>[\s\S]*발표 미정<b>1자리<\/b>/);
  assert.match(summaryRow(html, w[0].wk), /class="me">가윤<\/b><span>논문 A<\/span>[\s\S]*다솜<\/b><span>논문 &lt;B&gt;<\/span>/);
  assert.match(summaryRow(html, w[1].wk), /미정/);
  assert.match(summaryRow(html, w[3].wk), /쉼[\s\S]*학회 때문에 휴식/);
  assert.match(summaryRow(html, w[4].wk), /회차 없음/);
  assert.doesNotMatch(html, /data-act="rgchip"|data-act="rgfill"|data-act="rgpaper"/);
  assert.match(html, /data-act="rgcopy"[\s\S]*data-act="rgpng"/);
  const copied = app.rgText("rg1", "semN", true);
  assert.match(copied, /일정 요약\n학기 중 14회 · 방학 2회 · 남은 회차 16회 · 발표 미정 1자리/);
  assert.match(copied, /가윤 — 논문 A \/ 다솜 — 논문 <B>/);
  assert.match(copied, /미정/);
  assert.match(copied, /쉼 \(학회 때문에 휴식\)/);
  state.rgView = "map";
  assert.match(app.viewReading(), /data-act="rgfill"/);
});

test("요약 및 글 복사는 옮겨진 회차를 실제 날짜와 시각 순으로 표시한다", () => {
  reset({ me: "m1", managers: { m0: true } }); app.rgFill("rg1", "semN");
  const w = weeks(), date = A(ds(new Date(w[1].s)), 2);
  app.moveOccurrence(w[0].live[0], D(date, 14), D(date, 15, 30));
  state.rgView = "summary";
  const html = app.viewReading();
  const rows = Array.from(html.matchAll(/<tr data-wk="([^"]+)"/g), m => m[1]);
  assert.deepEqual(rows.slice(0, 3), [w[1].wk, w[0].wk, w[2].wk]);
  assert.match(summaryRow(html, w[1].wk), /class="rg-dd">다음/);
  assert.match(summaryRow(html, w[0].wk), /14:00~15:30/);
  assert.doesNotMatch(summaryRow(html, w[0].wk), /class="rg-dd">다음/);
  const lines = app.rgText("rg1", "semN", true).split("\n").slice(3);
  assert.match(lines[0], /^2주 .*10:30~12:00/);
  assert.match(lines[1], /^1주 .*14:00~15:30/);
  assert.doesNotThrow(() => app.doRender());
});
