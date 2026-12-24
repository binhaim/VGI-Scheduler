/* 앱(index.html)의 도메인 로직과 화면 조립을 Node에서 검증한다.
   브라우저 없이 돌리려고 DOM은 최소 스텁, Firebase는 로컬 state 반영 스텁을 쓴다. */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { loadApp, ds, todayDs } from "./harness.mjs";

const app = await loadApp();
const { state } = app;

const A = app.addDays;
const D = (day, h, m = 0) =>
  new Date(`${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`).getTime();

/* 오늘이 언제든 같은 결과가 나오도록 모든 날짜를 오늘 기준 상대로 잡는다 */
const TODAY = todayDs();
const SEM_START = A(TODAY, -7);
const SEM_END = A(TODAY, 120);
const MON = A(app.weekOf(TODAY)[0], 8);      // 다음 주 월요일
const WED = A(MON, 2);
const [WS, WE] = app.weekOf(MON);

/* 태그를 뺀 글자만 */
const textOf = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
/* #rrggbb 두 색의 대비 (WCAG) */
const lum = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

function reset(opts = {}) {
  app.tick();                                 // 앞 시험이 돌려놓은 시계에서 오늘로 — 안 그러면 날이 바뀐 줄 알고 보던 주를 옮긴다
  Object.assign(state, {
    loading: false, tab: "meetings",
    settings: { activeSemester: "sem1", slotMinutes: 30, dayStart: 9, dayEnd: 21 },
    members: {
      m1: { name: "오경준", active: true, ts: 1 },
      m2: { name: "이태영", active: true, ts: 2 },
      m3: { name: "박경문", active: true, ts: 3 },
    },
    semesters: { sem1: { name: "테스트 학기", startDate: SEM_START, endDate: SEM_END, ts: 1 } },
    projects: {}, events: {}, exceptions: {},
    availability: { sem1: { m1: { d1: { "09:00": true, "09:30": true } } } },  // m1은 월 오전 불가
    meetings: {
      mt1: {
        title: "CE 위클리", type: "meeting", durationMin: 60,
        participants: { m1: true, m3: true },
        rangeStart: TODAY, rangeEnd: A(TODAY, 60),
        projectId: "", location: "세미나실", description: "",
        recurrence: opts.recur === undefined
          ? { freq: "weekly", interval: 1, until: A(MON, 21) }   // 4회차
          : opts.recur,
        status: "planning", ts: 1,
      },
    },
    mtDraft: null, batch: null, me: "", calWeekend: false, mtView: "board", mtSel: "", mtQ: "", weekCancel: null,
    calMode: "week", calWeek: WS, calMonth: TODAY.slice(0, 7), calPick: null,
    calMember: "", calProject: "", calType: "", occPast: {},
    evEdit: null, xDraft: null, subscribeFor: null, showHelp: false, menu: null, find: null, semDraft: null, calHideOff: false,
  });
}

/* ---------------- 반복 미팅과 회차 ---------------- */
test("매주 반복을 확정하면 종료일까지 회차가 한 번에 생긴다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const occ = app.occurrencesOf("mt1");
  assert.deepEqual(occ.map((id) => ds(new Date(state.events[id].start))),
    [MON, A(MON, 7), A(MON, 14), A(MON, 21)]);
  assert.equal(state.meetings.mt1.status, "confirmed");
  assert.ok(occ.every((id) => state.events[id].seriesId === "mt1"));
});

test("격주와 반복 없음", () => {
  reset({ recur: { freq: "weekly", interval: 2, until: A(MON, 21) } });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  assert.equal(app.occurrencesOf("mt1").length, 2);
  reset({ recur: null });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  assert.equal(app.occurrencesOf("mt1").length, 1);
});

/* ---------------- 종료일 없는 반복('계속') ---------------- */
const OPEN = { freq: "weekly", interval: 1, until: null, open: true };
const dsOfEv = (id) => ds(new Date(state.events[id].start));

test("'계속' 반복을 확정하면 4개월 앞까지 회차를 만들고 어디까지 만들었는지 적어 둔다", () => {
  reset({ recur: { ...OPEN } });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const occ = app.occurrencesOf("mt1");
  const H = app.openHorizon();
  assert.ok(occ.length >= 15 && occ.length <= 19, `4개월치 매주 회차 (${occ.length}개)`);
  assert.ok(dsOfEv(occ.at(-1)) <= H && A(dsOfEv(occ.at(-1)), 7) > H, "마지막 회차는 4개월 경계 바로 앞");
  assert.equal(state.meetings.mt1.recurrence.filledUntil, H);
});

test("앱을 열 때 모자란 만큼만 이어 붙이고, 지운 회차는 되살리지 않는다", () => {
  reset({ recur: { ...OPEN } });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  /* 시간이 흘러 4개월 경계가 3주 앞으로 다가온 상황을 흉내 — 뒤 3회차를 지우고 filledUntil을 당긴다 */
  const occ = app.occurrencesOf("mt1");
  occ.slice(-3).forEach((id) => delete state.events[id]);
  const kept = app.occurrencesOf("mt1");
  state.meetings.mt1.recurrence.filledUntil = dsOfEv(kept.at(-1));
  /* 그 사이 사용자가 둘째 회차를 지웠다 */
  app.deleteOccurrence(kept[1]);
  const n = app.topUpOpenSeries();
  assert.equal(n, 3, "지운 뒤 3회차만 다시 채운다");
  const after = app.occurrencesOf("mt1").map(dsOfEv);
  assert.ok(!after.includes(A(MON, 7)), "사용자가 지운 둘째 회차는 그대로 없다");
  assert.equal(app.topUpOpenSeries(), 0, "두 번 돌려도 더 만들지 않는다");
  const ids = app.occurrencesOf("mt1").slice(-3);
  assert.ok(ids.every((id) => id.startsWith("ev_mt1_")), "새 회차는 미팅+날짜 id — 동시에 채워도 겹치지 않는다");
});

test("이어 붙일 때 시간은 정규 회차 기준 — 그 주만 옮긴 회차·추가 회차를 따르지 않는다", () => {
  reset({ recur: { ...OPEN } });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const occ = app.occurrencesOf("mt1");
  occ.slice(-2).forEach((id) => delete state.events[id]);
  const kept = app.occurrencesOf("mt1");
  const last = kept.at(-1);
  app.moveOccurrence(last, Number(state.events[last].start) + 3 * 3600000, Number(state.events[last].end) + 3 * 3600000);
  app.addOccurrence("mt1", Number(state.events[last].start) + 86400000, Number(state.events[last].end) + 86400000);
  state.meetings.mt1.recurrence.filledUntil = dsOfEv(kept.at(-1));
  app.topUpOpenSeries();
  const fresh = app.occurrencesOf("mt1").filter((id) => id.startsWith("ev_mt1_"));
  assert.ok(fresh.length >= 2);
  fresh.forEach((id) => {
    const d = new Date(state.events[id].start);
    assert.equal(d.getDay(), 1, "월요일");
    assert.equal(d.getHours(), 14, "14시 (옮긴 17시가 아니라)");
    assert.equal(state.events[id].end - state.events[id].start, 3600000);
  });
});

test("종료일을 당기면 그 뒤 미래 회차를 지우고, '계속'으로 바꾸면 다시 이어 만든다", () => {
  reset({ recur: { ...OPEN } });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  edit({ recurOpen: false, recurUntil: A(MON, 14) });
  assert.deepEqual(app.occurrencesOf("mt1").map(dsOfEv), [MON, A(MON, 7), A(MON, 14)]);
  edit({ recurOpen: true });
  const occ = app.occurrencesOf("mt1");
  assert.ok(occ.length >= 15, "다시 4개월치");
  assert.equal(new Set(occ.map(dsOfEv)).size, occ.length, "같은 날짜 회차가 두 번 생기지 않는다");
});

test("종료일 있는 반복 미팅을 한 번에 '계속'으로 — 기존 회차는 그대로, 뒤로 이어 붙인다", () => {
  reset();                                               // 4회차 (MON ~ MON+21)
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const before = app.occurrencesOf("mt1");
  app.setOccCancel(before[2], true);
  assert.deepEqual(app.fixedRecurIds(), ["mt1"]);
  assert.equal(app.openAllSeries(), 1);
  assert.ok(app.isOpenRecur(state.meetings.mt1));
  assert.equal(state.meetings.mt1.recurrence.until, null);
  const after = app.occurrencesOf("mt1");
  assert.ok(before.every((id) => after.includes(id)), "기존 회차 id 그대로");
  assert.equal(state.events[before[2]].status, "cancelled", "취소해 둔 회차도 그대로");
  assert.ok(after.length >= 15);
  assert.equal(new Set(after.map(dsOfEv)).size, after.length);
  assert.deepEqual(app.fixedRecurIds(), []);
});

test("새 미팅은 기본이 '계속'이고, 수정 창에서 종료일을 고칠 수 있다", () => {
  reset();
  state.mtDraft = { title: "새거", type: "meeting", durationMin: 60, participants: { m1: true },
    recur: "w1", recurOpen: true, recurUntil: "" };
  assert.doesNotMatch(app.viewMeetingForm(), /id="mtUntil"/, "계속이면 날짜 칸이 없다");
  app.saveMeetingDraft();
  const id = Object.keys(state.meetings).find((k) => state.meetings[k].title === "새거");
  assert.ok(app.isOpenRecur(state.meetings[id]), "종료일 없이 저장");
  state.mtDraft = { id: "mt1", ...state.meetings.mt1, recur: "w1", recurOpen: false, recurUntil: A(MON, 21) };
  const html = app.viewMeetingForm();
  assert.equal((html.match(/id="mtForm"/g) || []).length, 1);
  assert.match(html, /role="dialog"/);
  assert.match(html, /id="mtEnd"/);
  assert.match(html, /id="mtUntil"/, "날짜 지정이면 날짜 칸이 보인다");
});

test("회차 하나만 옮겨도 나머지는 그대로다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const [first, second] = app.occurrencesOf("mt1");
  app.moveOccurrence(second, D(A(MON, 8), 10), D(A(MON, 8), 11));
  assert.equal(state.events[second].moved, true);
  assert.equal(new Date(state.events[second].start).getHours(), 10);
  assert.equal(new Date(state.events[first].start).getHours(), 14);
  assert.equal(app.occurrencesOf("mt1").length, 4);
});

test("취소한 회차는 목록에 남지만 충돌 계산과 장소 점유에서 빠진다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const id = app.occurrencesOf("mt1")[0];
  const [s, e] = [D(MON, 14), D(MON, 15)];
  assert.ok(app.memberBusy("m1", s, e));
  assert.ok(app.locationBusy("세미나실", s, e));
  app.setOccCancel(id, true);
  assert.equal(app.isLive(state.events[id]), false);
  assert.equal(app.memberBusy("m1", s, e), false);
  assert.equal(app.locationBusy("세미나실", s, e), false);
  assert.equal(app.occurrencesOf("mt1").length, 4);
  app.setOccCancel(id, false);
  assert.ok(app.memberBusy("m1", s, e));
});

test("같은 주에 회차를 더 넣을 수 있고, 전부 지우면 다시 조율 상태가 된다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  app.addOccurrence("mt1", D(WED, 16), D(WED, 17));
  const occ = app.occurrencesOf("mt1");
  assert.equal(occ.length, 5);
  assert.equal(occ.filter((id) => state.events[id].extra).length, 1);
  assert.equal(occ.indexOf(occ.find((id) => state.events[id].extra)), 1);   // 시간순
  occ.slice(0, 4).forEach((id) => app.deleteOccurrence(id));
  assert.equal(state.meetings.mt1.status, "confirmed");
  app.deleteOccurrence(occ[4]);
  assert.equal(state.meetings.mt1.status, "planning");
});

test("반복 종료일을 늘리면 회차가 이어서 만들어지고 미래 회차만 갱신된다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const obj = { ...state.meetings.mt1, title: "CE 위클리 v2", location: "304호",
    recurrence: { freq: "weekly", interval: 1, until: A(MON, 42) } };
  state.meetings.mt1 = obj;
  app.syncSeries("mt1", obj);
  const occ = app.occurrencesOf("mt1");
  assert.equal(occ.length, 7);
  assert.ok(occ.every((id) => state.events[id].title === "CE 위클리 v2"));
  assert.ok(occ.every((id) => state.events[id].location === "304호"));
});

/* ---------------- 회차 자리 바꾸기 ---------------- */
test("자리 바꾸기: 길이가 달라도 붙어 있으면 순서만 바뀌고, 다른 일정과 겹치면 거부한다", () => {
  reset({ recur: null });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const a = app.occurrencesOf("mt1")[0];
  state.events.b = { title: "논문 리딩", type: "paper", start: D(WED, 10), end: D(WED, 11),
    participants: { m1: true }, ts: 2 };
  app.swapOccurrence(a, "b");
  assert.equal(state.events[a].start, D(WED, 10));
  assert.equal(state.events.b.start, D(MON, 14));
  assert.equal(state.meetings.mt1.confirmedStart, D(WED, 10));

  /* 60분 바로 뒤에 120분 — 순서만 바뀌어 앞뒤로 딱 붙는다 */
  reset({ recur: null });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const a2 = app.occurrencesOf("mt1")[0];
  state.events.c = { title: "긴 세미나", type: "seminar", start: D(MON, 15), end: D(MON, 17),
    participants: { m1: true }, ts: 2 };
  app.swapOccurrence(a2, "c");
  assert.deepEqual([state.events.c.start, state.events.c.end], [D(MON, 14), D(MON, 16)]);
  assert.deepEqual([state.events[a2].start, state.events[a2].end], [D(MON, 16), D(MON, 17)]);

  /* 떨어진 자리에 긴 것이 들어가며 남의 일정과 겹치면 아무것도 안 바뀐다 */
  reset({ recur: null });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const a3 = app.occurrencesOf("mt1")[0];
  state.events.c = { title: "긴 세미나", type: "seminar", start: D(WED, 10), end: D(WED, 12), participants: { m1: true }, ts: 2 };
  state.events.d = { title: "면담", type: "other", start: D(MON, 15), end: D(MON, 16), participants: { m1: true }, ts: 3 };
  app.swapOccurrence(a3, "c");
  assert.equal(state.events[a3].start, D(MON, 14));
  assert.equal(state.events.c.start, D(WED, 10));
});

/* ---------------- '전원 가능'의 진짜 원인 ---------------- */
/* ---------------- 주간 뷰 (Calendar) ---------------- */
test("주간 뷰는 그 주 배치를 요일×시간 칸에 그리고 종일 예외를 윗줄에 둔다", () => {
  reset({ recur: null });
  state.tab = "calendar";
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  state.exceptions = { x1: { mid: "m1", title: "ICCV", type: "conference", allDay: true,
    startDate: WED, endDate: A(WED, 1), ts: 1 } };
  const { html, count } = app.viewCalWeek(new Date(`${MON}T00:00:00`));
  assert.match(html, /CE 위클리/);
  assert.match(html, /data-act="calevpick"/);
  assert.match(html, /종일/);
  assert.match(html, /ICCV/);
  assert.match(html, /data-act="calslot"/);
  assert.equal(count, 3);                              // 미팅 1 + 종일 예외 2일
});

test("매주 반복은 주를 넘겨도 같은 자리에 나오고, 취소한 주만 취소선으로 남는다", () => {
  reset();
  state.tab = "calendar";
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const seen = [];
  for (let i = 0; i < 4; i++) {
    state.calWeek = A(WS, 7 * i);
    seen.push(/CE 위클리/.test(app.viewCalWeek(new Date()).html));
  }
  assert.deepEqual(seen, [true, true, true, true]);
  app.setOccCancel(app.occurrencesOf("mt1")[2], true);
  state.calWeek = A(WS, 14);
  assert.match(app.viewCalWeek(new Date()).html, /class="wk-blk [^"]*\boff\b/);
});

test("주간 뷰에서 일정을 고르면 그 회차를 바로 고칠 수 있다", () => {
  reset({ recur: null });
  state.tab = "calendar";
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  state.calPick = app.occurrencesOf("mt1")[0];
  const { html } = app.viewCalWeek(new Date());
  assert.match(html, /data-act="caledit"[^>]*data-mode="move"/);
  assert.match(html, /data-act="caledit"[^>]*data-mode="extra"/);
  assert.match(html, /data-act="occcancel"/);
});

/* ---------------- 퍼즐 배치 보드 (Meetings) ---------------- */
/* 보드는 월~금이라 요일 계산이 자주 나온다 */
const MON_OF = (w) => A(w, 1);

test("보드를 열면 조율 중인 미팅은 트레이에, 확정된 미팅은 그 주 자리에 올라온다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  state.meetings.mt2 = { ...state.meetings.mt1, title: "논문 리딩", status: "planning",
    recurrence: null, participants: { m2: true }, ts: 2 };
  app.openBatch();
  const b = state.batch;
  const wd = new Date(`${TODAY}T00:00:00`).getDay();
  assert.equal(b.week, wd === 0 || wd >= 5 ? app.mondayOf(A(TODAY, wd === 0 ? 1 : 8 - wd)) : app.mondayOf(TODAY),
    "기준 주는 이번 주 월요일 — 금·토·일엔 이번 주 월~금이 다 지나가므로 다음 주");
  assert.equal(new Date(b.week).getDay(), 1);
  /* 확정 미팅이 잡힌 주를 보면 그 회차 시각 그대로 올라온다 */
  b.week = app.mondayOf(MON);
  b.placed = app.pzSeed(b.week);
  b.seed = { ...b.placed };
  assert.deepEqual(Object.keys(b.placed), ["mt1"], "확정된 미팅만 미리 놓인다");
  assert.equal(b.placed.mt1.s, D(MON, 14));
  assert.equal(b.pick, null, "아무것도 저절로 집지 않는다 — 집은 블록이 있으면 빈 곳을 누를 때 놓여 버린다");
  const html = app.viewBatchCard();
  assert.equal((html.match(/class="wk-blk pz [^>]*data-pz="mt1"/g) || []).length, 1, "확정된 것은 시간표에");
  assert.match(html, /class="pz-item tile[^>]*data-pz="mt2"/, "안 놓은 것은 옆 줄에");
  assert.match(textOf(html), /남은 블록 1/);
});

test("보드에 올라온 미팅은 자기 회차 때문에 막히지 않는다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  app.openBatch();
  const ign = app.pzIgnoreSet();
  assert.equal(ign.size, app.occurrencesOf("mt1").length, "자기 회차는 전부 계산에서 뺀다");
  assert.ok(app.pzCanPlace("mt1", D(MON, 14), D(MON, 15), ign), "제자리에 다시 놓을 수 있어야 한다");
  assert.ok(app.pzCanPlace("mt1", D(WED, 14), D(WED, 15), ign));
});

test("블록을 고르면 들어갈 수 있는 칸만 초록으로 켜지고, 불가 시간은 빠진다", () => {
  reset();
  app.openBatch();
  state.batch.week = app.mondayOf(MON);        // 이번 주는 요일·시각에 따라 다 지났을 수 있다
  state.batch.pick = "mt1";
  const html = app.viewPuzzleGrid();
  assert.match(html, /data-act="pzdrop"/);
  const ign = app.pzIgnoreSet();
  assert.equal(app.pzCanPlace("mt1", D(MON, 9), D(MON, 10), ign), false, "m1은 월 오전 불가");
  assert.ok(app.pzCanPlace("mt1", D(MON, 14), D(MON, 15), ign));
  /* 놓인 블록이 있으면 그 시간대는 후보에서 빠진다 (참여자가 겹치므로) */
  state.batch.placed = { mt1: { s: D(WED, 14), e: D(WED, 15) } };
  state.meetings.mt2 = { ...state.meetings.mt1, title: "겹치는 미팅", ts: 2 };
  assert.equal(app.pzCanPlace("mt2", D(WED, 14), D(WED, 15), ign), false);
  assert.ok(app.pzCanPlace("mt2", D(WED, 15), D(WED, 16), ign));
});

test("보드의 미팅은 길이만큼 이어진 한 덩어리로 그린다 (20분 구분선 없음)", () => {
  reset();
  state.settings.slotMinutes = 20;
  app.openBatch();
  app.batchGoWeek(app.mondayOf(WED));
  app.pzPut("mt1", D(WED, 14), D(WED, 15));
  const html = app.viewPuzzleGrid(), blk = [...html.matchAll(/class="wk-blk pz [^"]*" style="([^"]*)"/g)];
  assert.equal(blk.length, 1, "조각나지 않는다");
  const px = Number(blk[0][1].match(/height:(\d+)px/)[1]), ppm = Number(html.match(/data-ppm="([\d.]+)"/)[1]);
  assert.ok(Math.abs(px - 60 * ppm) <= 3, `60분만큼의 높이: ${px}px`);
  assert.match(html, /14:00~15:00/, "블록 안에 시작~끝을 적는다");
});

test("보드와 원래 상태의 차이를 새로 확정·시간 변경·확정 취소로 센다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  state.meetings.mt2 = { ...state.meetings.mt1, title: "논문 리딩", status: "planning",
    recurrence: null, participants: { m2: true }, ts: 2 };
  app.openBatch(); app.batchGoWeek(app.mondayOf(MON));
  assert.deepEqual(app.batchDiff(), { add: [], move: [], drop: [] }, "연 직후엔 바뀐 것이 없다");
  assert.equal(app.pendN(), 0);

  app.pzPut("mt2", D(WED, 10), D(WED, 11));                         // 새로 놓음
  assert.deepEqual(app.batchDiff().add, ["mt2"]);
  app.pzPut("mt1", D(MON, 16), D(MON, 17));                         // 확정분을 옮김
  assert.deepEqual(app.batchDiff().move, ["mt1"]);
  assert.equal(app.pendN(), 2);
  app.pzTake("mt1");                                                // 확정분을 뺌
  assert.deepEqual(app.batchDiff().drop, ["mt1"]);
  assert.deepEqual(app.batchDiff().move, []);
  app.pzRevert("mt1"); app.pzRevert("mt2");                         // 하나씩 되돌리기
  assert.deepEqual(app.batchDiff(), { add: [], move: [], drop: [] });
  assert.equal(state.batch.placed.mt1.s, D(MON, 14), "원래 자리로");
});

test("적용하면 새 블록은 확정되고, 뺀 블록은 회차가 지워져 조율 상태로 돌아간다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const before = app.occurrencesOf("mt1").length;
  assert.ok(before > 1, "매주 반복이라 회차가 여럿");
  state.meetings.mt2 = { ...state.meetings.mt1, title: "논문 리딩", status: "planning",
    recurrence: null, participants: { m2: true }, ts: 2 };
  app.openBatch(); app.batchGoWeek(app.mondayOf(MON));
  app.pzPut("mt2", D(WED, 10), D(WED, 11));
  app.pzTake("mt1");
  app.applyBatch();
  assert.equal(state.meetings.mt1.status, "planning", "뺀 미팅은 조율 상태로");
  assert.equal(app.occurrencesOf("mt1").length, 0, "회차도 지워진다");
  assert.equal(state.meetings.mt2.status, "confirmed");
  assert.equal(Number(state.meetings.mt2.confirmedStart), D(WED, 10));
  assert.ok(state.batch && state.batch.placed.mt2, "적용하면 보드가 새 상태로 다시 열린다");
  assert.equal(app.pendN(), 0);
  app.runUndo();                                                    // 적용도 통째로 되돌릴 수 있다
  assert.equal(state.meetings.mt1.status, "confirmed");
  assert.equal(app.occurrencesOf("mt1").length, before);
  assert.equal(state.meetings.mt2.status, "planning");
  assert.equal(app.occurrencesOf("mt2").length, 0);
});

test("주를 넘기면 손대지 않은 확정 블록은 그 주의 실제 회차 자리로 올라온다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const occ = app.occurrencesOf("mt1");
  /* 둘째 주만 수 10시로 옮기고, 셋째 주는 취소 */
  app.moveOccurrence(occ[1], D(A(WED, 7), 10), D(A(WED, 7), 11));
  app.setOccCancel(occ[2], true, true);
  state.meetings.mt2 = { ...state.meetings.mt1, title: "논문 리딩", status: "planning",
    recurrence: { freq: "weekly", interval: 1, until: null, open: true }, participants: { m2: true }, location: "", ts: 2 };
  state.meetings.mt3 = { ...state.meetings.mt2, title: "한 번 만나기", recurrence: null, ts: 3 };
  app.openBatch();
  app.batchGoWeek(app.mondayOf(MON));
  app.pzPut("mt2", D(MON, 11), D(MON, 12));                           // 새로 놓은 매주 미팅
  app.pzPut("mt3", D(MON, 16), D(MON, 17));                           // 새로 놓은 한 번짜리
  assert.equal(state.batch.placed.mt1.s, D(MON, 14));
  app.batchGoWeek(A(app.mondayOf(MON), 7));
  assert.equal(state.batch.placed.mt1.s, D(A(WED, 7), 10), "그 주만 옮긴 시각 그대로 (7일 민 자리가 아님)");
  assert.equal(state.batch.placed.mt2.s, D(A(MON, 7), 11), "이번에 놓은 블록은 같은 요일·시각으로 따라간다");
  assert.equal(state.batch.placed.mt3, undefined, "한 번짜리는 놓은 주에만 있다");
  assert.deepEqual(app.batchDiff(), { add: ["mt2", "mt3"], move: [], drop: [] }, "그대로 둔 확정 블록은 변경으로 치지 않는다");
  app.batchGoWeek(A(app.mondayOf(MON), 14));
  assert.equal(state.batch.placed.mt1.off, true, "취소된 주는 그 자리에 취소 표시로");
  assert.match(app.viewPuzzleGrid(), /이 주 취소/);
  /* 내린 확정 블록은 주를 넘겨도 내린 채 */
  app.pzTake("mt1");
  app.batchGoWeek(A(app.mondayOf(MON), 21));
  assert.equal(state.batch.placed.mt1, undefined);
  assert.deepEqual(app.batchDiff().drop, ["mt1"]);
});

test("보드에서 시간을 바꾸면 보던 주부터만 다시 만들고, 그 전 회차는 그대로 둔다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const [first, second] = app.occurrencesOf("mt1");
  app.moveOccurrence(first, D(MON, 16), D(MON, 17));                  // 첫 주만 조정해 둔 것
  app.openBatch();
  app.batchGoWeek(A(app.mondayOf(MON), 7));
  assert.equal(state.batch.placed.mt1.s, Number(state.events[second].start));
  app.pzPut("mt1", D(A(WED, 7), 10), D(A(WED, 7), 11));
  app.applyBatch();
  const occ = app.occurrencesOf("mt1").map((id) => state.events[id]);
  assert.equal(Number(occ[0].start), D(MON, 16), "보던 주 앞의 회차(그 주 조정 포함)는 그대로");
  /* 반복 종료일은 MON+21(월) — 수요일 패턴은 두 번 더 들어간다 */
  assert.deepEqual(occ.slice(1).map((e) => ds(new Date(Number(e.start)))), [A(WED, 7), A(WED, 14)]);
  assert.equal(state.batch.week, A(app.mondayOf(MON), 7), "적용 후에도 보던 주에 머문다");
  assert.equal(state.batch.placed.mt1.s, D(A(WED, 7), 10));
  assert.deepEqual(app.batchDiff(), { add: [], move: [], drop: [] });
});

test("주말에 확정된 미팅은 보드에 안 올라오지만 '확정 취소'로 세지 않는다", () => {
  reset();
  const SAT = A(MON, 5);
  app.confirmMeeting("mt1", D(SAT, 14), D(SAT, 15));
  app.openBatch();
  app.batchGoWeek(app.mondayOf(MON));
  assert.equal(state.batch.placed.mt1, undefined);
  assert.deepEqual(app.batchDiff(), { add: [], move: [], drop: [] });
});

test("남은 블록 자동 배치는 사람이 겹치지 않게 채운다", () => {
  reset();
  /* 같은 사람이 들어간 미팅 4개 — 서로 겹치면 안 된다 */
  for (let k = 2; k <= 5; k++)
    state.meetings["mt" + k] = { ...state.meetings.mt1, title: "미팅" + k, ts: k };
  app.openBatch();
  state.batch.week = app.mondayOf(MON);        // 다음 주 기준 — 시간 의존 제거
  app.autoPlace();
  const placed = Object.entries(state.batch.placed);
  assert.equal(placed.length, 5, "전부 놓인다");
  assert.equal(state.batch.autoFail, null);
  for (let i = 0; i < placed.length; i++)
    for (let j = i + 1; j < placed.length; j++) {
      const [, a] = placed[i], [, b] = placed[j];
      assert.ok(!(a.s < b.e && b.s < a.e), "같은 참여자 일정이 겹쳤다");
    }
  /* 학기 시작 전 구간이 아닌 이상 월~금 안에 놓인다 */
  placed.forEach(([, p]) => {
    const wd = new Date(p.s).getDay();
    assert.ok(wd >= 1 && wd <= 5, "주말에 놓였다");
  });
});

test("칸 단위를 바꾸면 저장된 반복 불가 시간을 새 격자로 옮긴다", () => {
  reset();
  const plan = app.remapAvailability(30, 20);
  assert.ok(plan.off, "30분 격자의 09:30은 20분 격자에 없다");
  plan.write();
  const day = state.availability.sem1.m1.d1;
  assert.deepEqual(Object.keys(day).sort(), ["09:00", "09:20", "09:40"],
    "09:00~10:00이 20분 칸 세 개로 (경계는 불가 쪽으로 넓어진다)");
  state.settings.slotMinutes = 20;
  assert.deepEqual(app.durChoices(60).slice(0, 3), [20, 40, 60], "길이 후보도 칸 단위의 배수");
});

test("10분 칸으로 잘게 쪼개도 불가 시간을 옮긴다 — 눈금이 맞아도 사이 칸이 비면 '가능'으로 보인다", () => {
  reset();
  state.settings.slotMinutes = 20;
  state.availability.sem1.m1.d1 = { "09:00": true, "09:20": true };   // 09:00~09:40 불가
  const plan = app.remapAvailability(20, 10);
  assert.ok(plan.off, "09:10·09:30 칸이 새로 생겨야 한다");
  assert.equal(plan.widen, false, "쪼개기만 하므로 넓어지지 않는다 — 확인창 없이 옮긴다");
  plan.write();
  assert.deepEqual(Object.keys(state.availability.sem1.m1.d1).sort(),
    ["09:00", "09:10", "09:20", "09:30"]);
  state.settings.slotMinutes = 10;
  const mon = MON;   // 학기 안의 월요일
  assert.ok(app.memberBusy("m1", D(mon, 9, 10), D(mon, 9, 20)), "09:10~09:20도 불가");
  assert.equal(app.memberBusy("m1", D(mon, 9, 40), D(mon, 9, 50)), false, "09:40부터는 가능");
});

test("10분 → 20분으로 넓히면 걸친 칸이 불가 쪽으로 넓어져 확인을 받는다", () => {
  reset();
  state.settings.slotMinutes = 10;
  state.availability.sem1.m1.d1 = { "09:10": true };
  const plan = app.remapAvailability(10, 20);
  assert.ok(plan.off && plan.widen);
  plan.write();
  assert.deepEqual(Object.keys(state.availability.sem1.m1.d1), ["09:00"]);
});

test("구간이 그대로면 확인 없이 옮기고, 키까지 같으면 쓰지 않는다", () => {
  reset();
  const plan = app.remapAvailability(30, 60);           // 09:00·09:30 → 09:00 (같은 09:00~10:00)
  assert.equal(plan.widen, false);
  assert.ok(plan.off, "키가 09:00 하나로 줄어드니 옮겨 쓴다");
  reset();
  state.availability.sem1.m1.d1 = { "09:00": true, "10:00": true };
  const same = app.remapAvailability(60, 20 * 3);      // 단위가 같으면 바꿀 게 없다
  assert.equal(same.off, false);
  assert.equal(same.widen, false);
});

/* ---------------- 시간표에서 회차 고치기 — 보드 엔진 한 벌 ---------------- */
test("시간 변경은 시간표 위 보드로 열리고, 자기 회차는 후보에서 비켜준다", () => {
  reset({ recur: null });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const evid = app.occurrencesOf("mt1")[0];
  app.openCalEdit(evid, "move");
  assert.equal(state.tab, "calendar");
  assert.equal(state.batch.single.evid, evid);
  assert.equal(state.batch.week, app.mondayOf(MON));
  const ign = app.pzIgnoreSet();
  assert.ok(ign.has(evid), "옮기는 회차 자신은 무시");
  assert.ok(app.pzCanPlace("mt1", D(MON, 14), D(MON, 15), ign), "제자리도 후보");
  assert.equal(app.pzCanPlace("mt1", D(MON, 9), D(MON, 10), ign), false, "m1 월 오전 불가");
  const { html } = app.viewCalWeek(new Date());
  assert.match(html, /id="pzgrid"/);
  assert.match(html, /data-act="pzdrop"/);
  assert.doesNotMatch(app.viewCalEditBar(), /주부터 매주/, "반복 없는 미팅엔 범위 선택이 없다");
});

test("이 주만 옮기면 그 회차만, 이번 주부터 매주면 남은 회차가 전부 옮겨진다", () => {
  reset();
  state.meetings.mt1.recurrence.until = A(MON, 27);
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const [o1, o2, o3] = app.occurrencesOf("mt1");
  app.openCalEdit(o2, "move");
  assert.match(app.viewCalEditBar(), /\d+\/\d+ 주부터 매주/);
  app.applySingle(D(A(MON, 9), 10), D(A(MON, 9), 11));       // 둘째 주 수요일 10시
  assert.equal(state.batch, null, "놓는 순간 편집이 끝난다");
  assert.equal(state.events[o2].moved, true);
  assert.equal(state.events[o1].start, D(MON, 14), "첫 회차는 그대로");
  assert.equal(state.events[o3].start, D(A(MON, 14), 14), "셋째 회차도 그대로");

  app.openCalEdit(o3, "move");
  state.batch.single.scope = "series";
  app.applySingle(D(A(MON, 16), 16), D(A(MON, 16), 17));    // 셋째 주 수요일 16시부터 매주
  const occ = app.occurrencesOf("mt1");
  assert.equal(occ.length, 4);
  assert.equal(state.events[o1].start, D(MON, 14), "지난 회차는 그대로");
  const later = occ.filter((id) => state.events[id].start >= D(A(MON, 14), 0));
  assert.deepEqual(later.map((id) => new Date(state.events[id].start).getDay()), [3, 3]);
  assert.ok(later.every((id) => new Date(state.events[id].start).getHours() === 16));
  assert.equal(state.meetings.mt1.confirmedStart, D(A(MON, 16), 16));
});

test("이 주 추가는 초록 칸에 놓으면 extra 회차가 생기고, 기존 회차와는 겹치지 않는다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const evid = app.occurrencesOf("mt1")[0];
  app.openCalEdit(evid, "extra");
  assert.equal(app.pzIgnoreSet().size, 0, "추가 모드에선 기존 회차도 남의 일정처럼 막는다");
  assert.equal(app.pzCanPlace("mt1", D(MON, 14), D(MON, 15)), false);
  app.applySingle(D(WED, 16), D(WED, 17));
  const occ = app.occurrencesOf("mt1");
  assert.equal(occ.length, 5);
  assert.ok(occ.some((id) => state.events[id].extra && state.events[id].start === D(WED, 16)));
});

test("옮기는 중 다른 미팅 블록에 놓으면 두 회차의 시간이 맞바뀐다", () => {
  reset({ recur: null });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const a = app.occurrencesOf("mt1")[0];
  state.meetings.mt2 = { ...state.meetings.mt1, title: "논문 리딩", participants: { m2: true }, status: "planning", ts: 2 };
  app.confirmMeeting("mt2", D(WED, 10), D(WED, 11));
  const b = app.occurrencesOf("mt2")[0];
  app.openCalEdit(a, "move");
  const r = app.viewCalWeek(new Date());
  assert.match(r.html, new RegExp(`data-act="pzswap"[^>]*data-swap="${b}"`), "다른 미팅 블록이 자리 바꾸기 대상");
  app.pzSwap(b);
  assert.equal(state.events[a].start, D(WED, 10));
  assert.equal(state.events[b].start, D(MON, 14));
  assert.equal(state.batch, null);
});

test("회차를 옮길 땐 미팅 기본 길이가 아니라 그 회차의 길이를 쓰고, 편집 줄에서 바꿀 수 있다", () => {
  reset({ recur: null });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 14, 40));     // 40분 회차 (미팅 기본은 60분)
  const evid = app.occurrencesOf("mt1")[0];
  app.openCalEdit(evid, "move");
  assert.equal(app.pzDurOf("mt1"), 40);
  assert.match(app.viewCalEditBar(), /<option value="40" selected>40분/);
  state.batch.single.dur = 60;
  app.applySingle(D(WED, 13), D(WED, 14));
  assert.equal(state.events[evid].end - state.events[evid].start, 60 * 60000);
});

test("주간 뷰는 월~금이 기본이고 주말은 토글로 보인다", () => {
  reset({ recur: null });
  state.tab = "calendar";
  let { html } = app.viewCalWeek(new Date());
  const heads = (h) => [...h.matchAll(/class="wk-dh[^"]*"[^>]*><span>(.)<\/span><b>/g)].map((m) => m[1]).join("");
  assert.equal(heads(html), "월화수목금");
  state.calWeekend = true;
  ({ html } = app.viewCalWeek(new Date()));
  assert.equal(heads(html), "일월화수목금토");
});

/* ---------------- 되돌리기·이 주 회차 정리·'나' ---------------- */
test("회차 취소는 바로 화면에 반영되고 되돌릴 수 있다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const id = app.occurrencesOf("mt1")[0];
  app.setOccCancel(id, true, true);
  assert.equal(state.events[id].status, "cancelled", "낙관적으로 로컬에도 표시");
  app.setOccCancel(id, false, true);
  assert.equal(state.events[id].status, undefined);
});

test("이 주 회차 정리: 빠지는 사람이 있는 회차만 취소 후보로 두고, 체크 안 한 것만 취소한다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  state.meetings.mt2 = { ...state.meetings.mt1, title: "논문 리딩", participants: { m2: true }, status: "planning", ts: 2 };
  app.confirmMeeting("mt2", D(WED, 10), D(WED, 11));
  state.exceptions = { x1: { mid: "m1", title: "ECCV", type: "conference", allDay: true, startDate: MON, endDate: MON, ts: 1 } };
  app.openWeekCancel(WS);
  const wc = state.weekCancel;
  const a = app.occurrencesOf("mt1")[0], b = app.occurrencesOf("mt2")[0];
  assert.equal(app.weekOccurrences(WS).length, 2);
  assert.equal(wc.keep[a], undefined, "m1이 학회라 mt1 회차는 취소 후보");
  assert.equal(wc.keep[b], true, "빠지는 사람 없는 mt2는 진행");
  assert.match(app.viewWeekCancelModal(), />1개 취소</);
  app.applyWeekCancel();
  assert.equal(state.weekCancel, null);
  assert.equal(app.isLive(state.events[a]), false);
  assert.equal(app.isLive(state.events[b]), true);
  assert.equal(app.occurrencesOf("mt1").length, 4, "취소는 삭제가 아니다");
  /* 같은 창에서 쉬는 것을 다시 진행으로 돌릴 수도 있다 */
  app.openWeekCancel(WS);
  assert.deepEqual(app.weekChanges(), [], "이미 쉬는 회차는 꺼진 채로 열린다");
  state.weekCancel.keep[a] = true;
  assert.match(app.viewWeekCancelModal(), />1개 다시 진행</);
  app.applyWeekCancel();
  assert.equal(app.isLive(state.events[a]), true);
});

test("'나'를 고르면 시간표 필터·내 시간·새 미팅 참여자가 나를 따른다", () => {
  reset();
  state.me = "m2"; state.members.m3.always = true;
  state.tab = "calendar"; state.calMember = state.me;
  const html = app.viewCalendar();
  assert.match(html, /data-act="calmine" data-v="me"/);
  assert.match(html, /data-act="calsub" data-mid="m2"/, "개인 구독은 나로 바로 켜진다");
  state.tab = "availability"; state.avMember = "";
  app.viewAvailability();
  assert.equal(state.avMember, "m2");
  assert.match(app.viewAvailability(), /입력 현황|입력/, "입력 현황 줄");
});

test("월간 뷰의 미팅 회차는 미팅색을 쓰고 주말 열은 좁다", () => {
  reset({ recur: null });
  state.tab = "calendar"; state.calMode = "month"; state.calMonth = MON.slice(0, 7);
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const { html } = app.viewCalMonth(new Date());
  assert.match(html, /class="mo-ev[^"]*" style="[^"]*--pc:/);
  assert.ok(html.includes(`--pc:${app.meetingColor("mt1")}`));
});

/* ---------------- 렌더 스모크 ---------------- */
test("모든 탭과 보드/격자 상태가 예외 없이 렌더된다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  state.exceptions = { x1: { mid: "m1", title: "ICCV", type: "conference", allDay: true,
    startDate: WED, endDate: A(WED, 2), ts: 1 } };
  for (const tab of ["calendar", "reading", "meetings", "members", "availability", "projects"]) {
    state.tab = tab;
    assert.doesNotThrow(() => app.doRender(), `${tab} 탭 렌더 실패`);
  }
  state.tab = "meetings";
  app.openBatch();
  assert.doesNotThrow(() => app.doRender(), "퍼즐 보드 렌더 실패");
  state.batch.pick = "mt1";
  assert.doesNotThrow(() => app.doRender(), "블록 고른 상태 렌더 실패");
  Object.keys(state.batch.placed).forEach((id) => app.pzTake(id));
  assert.doesNotThrow(() => app.doRender(), "전부 내린 상태 렌더 실패");
  state.batch.autoFail = [{ mtid: "mt1", why: "자리가 없습니다" }];
  assert.doesNotThrow(() => app.doRender(), "자동 배치 실패 표시 렌더 실패");
  state.batch = null;
  app.openCalEdit(app.occurrencesOf("mt1")[0], "move");
  assert.doesNotThrow(() => app.doRender(), "시간표 회차 편집 렌더 실패");
  state.batch.single.mode = "extra";
  assert.doesNotThrow(() => app.doRender(), "회차 추가 렌더 실패");
  state.batch = null; state.tab = "meetings";
  state.calPick = app.occurrencesOf("mt1")[0];
  assert.doesNotThrow(() => app.doRender());
  state.mtDraft = { title: "새 미팅", type: "meeting", durationMin: 60, participants: { m1: true },
    rangeStart: TODAY, rangeEnd: A(TODAY, 6), projectId: "", location: "", description: "",
    recur: "w1", recurUntil: SEM_END };
  assert.doesNotThrow(() => app.doRender());
  state.tab = "calendar"; state.calMode = "month";
  assert.doesNotThrow(() => app.doRender());
});

test("길이 선택지는 저장된 값을 그대로 보여준다 — 칸 단위의 배수가 아니어도", () => {
  reset({ recur: null });
  assert.ok(app.durChoices(40).includes(40));          // 30분 격자에서도 40분이 남는다
  assert.deepEqual(app.durChoices(40).slice(0, 3), [30, 40, 60]);
  state.settings.slotMinutes = 20;
  assert.deepEqual(app.durChoices(40).slice(0, 3), [20, 40, 60]);
});

/* ---------------- 퍼즐 보드: 미팅별 색 + 선택 패널 ---------------- */
test("미팅마다 다른 색이 배정되고 등록 순서에 따라 안정적이다", () => {
  reset({ recur: null });
  state.meetings.mt2 = { ...state.meetings.mt1, title: "B", ts: 2 };
  state.meetings.mt3 = { ...state.meetings.mt1, title: "C", ts: 3 };
  for (let i = 4; i < 40; i++) state.meetings["mt" + i] = { ...state.meetings.mt1, title: "M" + i, ts: i };
  const ids = Object.keys(state.meetings), hues = ids.map((id) => app.meetingHue(id));
  /* 이어서 등록한 다섯은 모두 다르다 — 한 바퀴 돌아 처음으로 이어지는 곳까지 */
  hues.forEach((h, i) => assert.ok(!hues.slice(i + 1, i + 5).includes(h), `${i}번째부터 겹친다: ${hues.slice(i, i + 5)}`));
  assert.equal(app.meetingHue("mt2"), hues[1]);                  // 다시 계산해도 같다
  /* 진하게 칠한 블록의 글자도, 옅은 블록의 글자도 읽힌다 */
  ids.forEach((id) => assert.ok(contrast(app.meetingColorPastel(id), app.meetingColor(id)) >= 7, id));
});

test("트레이·보드 블록·선택 패널이 미팅 색을 쓰고, 패널에 참석 인원이 나온다", () => {
  reset({ recur: null });
  state.meetings.mt2 = { ...state.meetings.mt1, title: "논문 리딩",
    participants: { m2: true }, ts: 2 };
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 15));
  app.openBatch(); app.batchGoWeek(app.mondayOf(WED));
  state.batch.pick = "mt1";
  const html = app.viewBatchCard();
  const c1 = app.meetingColor("mt1"), c2 = app.meetingColor("mt2");
  assert.ok(html.includes(`--pc:${c1}`));                        // mt1 색 (트레이/보드/패널)
  assert.ok(html.includes(`--pc:${c2}`));                        // mt2 색
  assert.notEqual(c1, c2);
  /* 바탕은 밝고 글자는 어둡다 — 어느 미팅이든 본문 대비(7:1)를 넘는다 */
  assert.ok(html.includes(`--pcb:${app.meetingColorPastel("mt1")}`));
  for (const id of ["mt1", "mt2"]) assert.ok(contrast(app.meetingColorPastel(id), app.meetingColor(id)) >= 7, id);
  /* 선택 패널: 무엇을 들고 있고 누가 오는지 */
  assert.match(html, /pz-cur/);
  assert.match(textOf(html), /오경준, 박경문/);
  assert.match(textOf(html), /수 14:00~15:00에 놓음/);              // 이미 보드에 있는 위치
  state.batch.pick = "mt2";
  assert.match(app.viewBatchCard(), /class="pw">이태영</);
  assert.match(app.viewBatchCard(), /아직 안 놓음/);
  state.batch = null;
});

test("회차 목록은 앞으로의 것만 보이고, 지난 것은 눌러야 펼쳐진다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const old = A(TODAY, -14);
  state.events.old = { ...state.events[app.occurrencesOf("mt1")[0]], start: D(old, 14), end: D(old, 15) };
  let html = app.viewOccurrences("mt1");
  assert.match(textOf(html), /남은 회차 4/);
  assert.equal((html.match(/class="occ-row/g) || []).length, 4);
  assert.match(html, /data-act="occpast"[^>]*>/, "지난 회차를 여는 단추");
  state.occPast.mt1 = true;
  html = app.viewOccurrences("mt1");
  assert.equal((html.match(/class="occ-row/g) || []).length, 5);
  assert.match(html, /class="occ-row past/);
});

test("시간표 블록에 참석자 이름이 들어간다 (한 줄짜리 낮은 블록은 제외)", () => {
  reset({ recur: null });
  state.meetings.mt2 = { ...state.meetings.mt1, title: "짧은 미팅", durationMin: 20,
    participants: { m2: true }, ts: 2 };
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 15));
  app.confirmMeeting("mt2", D(WED, 16), D(WED, 16, 20));
  app.openBatch(); app.batchGoWeek(app.mondayOf(WED));
  const html = app.viewPuzzleGrid(), of = (id) => html.slice(html.indexOf(`data-pz="${id}"`)).split("</button>")[0], cls = (id) => html.slice(0, html.indexOf(`data-pz="${id}"`)).match(/class="wk-blk pz (l\d)[^"]*"[^>]*$/)[1];
  assert.match(textOf(of("mt1")), /오경준, 박경문/);
  assert.equal(cls("mt2"), "l1", "낮은 블록은 한 줄 — 이름 줄은 CSS가 접는다");
  assert.notEqual(cls("mt1"), "l1");
  assert.match(of("mt2"), /짧은 미팅/);                         // 제목은 그대로
  state.batch = null;
});

test("주간 뷰는 퍼즐 보드처럼 이어진 블록으로 그린다 — 미팅색·높이·참석자", () => {
  reset({ recur: null });
  state.tab = "calendar";
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 15));           // 60분 = 두 칸 블록
  state.events.solo = { title: "외부 세미나", type: "seminar", start: D(WED, 10), end: D(WED, 11),
    participants: { m2: true }, ts: 2 };
  const { html } = app.viewCalWeek(new Date());
  assert.match(html, /id="cal-export"/);
  assert.equal((html.match(/class="wk-blk /g) || []).length, 2);
  const [solo, mt1] = [...html.matchAll(/class="wk-blk [^"]*" style="([^"]*)"/g)].map((m) => m[1]);
  assert.equal(solo.match(/height:(\d+)px/)[1], mt1.match(/height:(\d+)px/)[1], "길이가 같으면 높이도 같다");
  assert.ok(mt1.includes(`--pc:${app.meetingColor("mt1")}`));   // 미팅은 미팅색
  assert.ok(!solo.includes(`--pc:${app.meetingColor("mt1")}`)); // 미팅 아닌 일정은 종류색
  assert.match(textOf(html), /오경준, 박경문/);
  assert.match(html, /data-act="calevpick"/);
  assert.match(html, /data-act="calslot"/);                     // 빈 칸은 여전히 일정 추가
  /* 시간 변경을 열면 같은 자리에서 보드 렌더러로 바뀐다 — 블록을 끌어서 놓는다 */
  const evid = app.occurrencesOf("mt1")[0];
  app.openCalEdit(evid, "move");
  const edit = app.viewCalWeek(new Date()).html;
  assert.match(edit, /id="pzgrid"/);
  assert.doesNotMatch(edit, /id="cal-export"/);
  assert.match(textOf(app.viewCalEditBar()), /14:00~15:00/);     // 편집 줄에 지금 시간
  state.batch = null;
});

test("주간↔월간 전환은 보고 있던 날짜를 물려준다", () => {
  reset();
  state.tab = "calendar";
  /* 다음 달 주간을 보다가 월간으로 → 그 달이 떠야 한다 (오늘의 달이 아니라) */
  const far = A(TODAY, 40);
  state.calMode = "week"; state.calWeek = app.weekOf(far)[0];
  app.calSwitchMode("month");
  assert.equal(state.calMonth, A(state.calWeek, 3).slice(0, 7));
  assert.notEqual(state.calMonth === TODAY.slice(0, 7), far.slice(0, 7) !== TODAY.slice(0, 7));
  /* 그 달 월간에서 주간으로 → 그 달 1일이 낀 주 */
  app.calSwitchMode("week");
  assert.equal(state.calWeek, app.weekOf(state.calMonth + "-01")[0]);
  /* 이번 달이면 오늘이 낀 주로 */
  state.calMode = "month"; state.calMonth = TODAY.slice(0, 7);
  app.calSwitchMode("week");
  assert.equal(state.calWeek, app.weekOf(TODAY)[0]);
});

/* ---------------- 휴가·부재는 배정을 막지 않는다 ---------------- */
function vacationReset() {
  reset({ recur: null });
  /* m1이 WED 하루 종일 휴가 */
  state.exceptions = { x1: { mid: "m1", title: "휴가", type: "vacation", allDay: true,
    startDate: WED, endDate: WED, ts: 1 } };
}
test("휴가 기간에도 미팅을 넣을 수 있고, 빠지는 사람만 표시된다", () => {
  vacationReset();
  const s = D(WED, 14), e = D(WED, 15);
  assert.equal(app.memberBusy("m1", s, e), false);              // 더는 막지 않는다
  assert.equal(app.memberAway("m1", s, e), "휴가");              // 대신 부재로 잡힌다
  assert.deepEqual(app.awayOf(["m1", "m3"], s, e), ["m1"]);
  state.batch = app.initBatch(app.mondayOf(WED));
  state.batch.pick = "mt1";
  assert.ok(app.pzCanPlace("mt1", s, e), "휴가 중이어도 놓을 수 있어야 한다");
  const html = app.viewPuzzleGrid();
  assert.match(html, /class="awz"[^>]*title="✈ 오경준 빠짐"/, "초록 자리 위에 누가 빠지는지");
  assert.match(html, new RegExp(`class="zone" data-act="pzdrop" data-di="2"`), "그날도 초록이다");
  state.batch = null;
});

test("퍼즐 보드: 휴가 시간에 놓을 수 있고, 후보 칸과 놓인 블록에 ✈ 표시", () => {
  vacationReset();
  app.openBatch();
  state.batch.week = app.mondayOf(WED);        // 휴가가 있는 주를 보드에 띄운다
  state.batch.pick = "mt1";
  let grid = app.viewPuzzleGrid();
  assert.match(grid, /class="awz"/);
  app.pzPut("mt1", D(WED, 14), D(WED, 15));                     // 휴가 시간에 배치
  grid = app.viewPuzzleGrid();
  assert.match(grid, /<em class="aw"><svg[\s\S]*?<\/svg>1<\/em>/);  // 블록에 부재자 수
  assert.match(grid, /✈ 오경준 휴가·부재/);
  state.batch = null;
});

test("회차 목록·주간 블록에도 휴가 부재가 표시된다", () => {
  vacationReset();
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 15));
  const occ = app.viewOccurrences("mt1");
  assert.match(occ, /<em class="away"/);
  assert.match(textOf(occ), /오경준/);
  assert.doesNotMatch(occ, /<em class="warn"/);                  // 겹침(하드 충돌)으로는 안 잡는다
  state.tab = "calendar"; state.calWeek = WS;
  assert.match(app.viewCalWeek(new Date()).html, /✈ 오경준 휴가·부재/);
});

test("자동 배치는 휴가가 없는 자리를 먼저 고른다", () => {
  vacationReset();
  const mids = ["m1", "m3"];
  const item = { mtid: "mt1", dur: 60, mids, set: new Set(mids), loc: "",
    cands: [D(WED, 14), D(A(WED, 1), 14)] };                    // 휴가 자리와 정상 자리
  const { chosen, failed } = app.solveBatch([item], "compact", []);
  assert.equal(failed.length, 0);
  assert.equal(chosen[0].s, D(A(WED, 1), 14));                  // 휴가 아닌 목요일을 택한다
});

/* ---------------- 조정자 (수정 권한) ---------------- */
test("조정자를 지정하면 그 사람만 고칠 수 있다", () => {
  reset();
  state.settings.managers = {};
  assert.equal(app.isManager(), true);                 // 미지정이면 전원
  state.settings.managers = { m3: true, m2: true };    // 교수님(박경문)·이태영
  state.me = "";
  assert.equal(app.isManager(), false);
  state.me = "m1";
  assert.equal(app.isManager(), false);
  state.me = "m2";
  assert.equal(app.isManager(), true);
  /* 내 시간은 본인 것만 */
  state.me = "m1";
  assert.equal(app.canEditAv("m1"), true);
  assert.equal(app.canEditAv("m3"), false);
  state.me = "m2";
  assert.equal(app.canEditAv("m1"), true);             // 조정자는 남의 것도
  /* 멤버에서 지워진 id만 남으면 전원으로 복귀 (잠금 사고 방지) */
  state.settings.managers = { m_ghost: true };
  state.me = "m1";
  assert.equal(app.isManager(), true);
});

test("조정자가 아니면 미팅·설정 탭이 숨고, 직접 들어와도 가림막이 뜬다", () => {
  reset();
  state.settings.managers = { m3: true, m2: true };
  state.me = "m1"; state.tab = "meetings";
  app.doRender();
  const tabs = () => globalThis.document.getElementById("tabs").innerHTML;
  assert.match(tabs(), /data-tab="calendar"/);
  assert.doesNotMatch(tabs(), /data-tab="meetings"/);
  assert.doesNotMatch(tabs(), /data-tab="members"/);
  let body = globalThis.document.getElementById("app").innerHTML;
  assert.match(body, /조정자만 쓰는 화면/);
  assert.match(body, /본인을 골라/);
  assert.doesNotMatch(body, /박경문|이태영/);          // 누가 조정자인지는 밝히지 않는다
  state.tab = "members"; app.doRender();
  assert.match(globalThis.document.getElementById("app").innerHTML, /조정자만 쓰는 화면/);
  state.me = "m2"; app.doRender();
  assert.match(tabs(), /data-tab="meetings"/);
});

test("조정자가 아니면 시간표는 보기 전용이다", () => {
  reset({ recur: null });
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 15));
  state.settings.managers = { m3: true };
  state.me = "m1"; state.tab = "calendar"; state.calWeek = WS;
  let { html } = app.viewCalWeek(new Date());
  assert.doesNotMatch(html, /data-act="calslot"/);      // 빈 칸 추가 없음
  assert.match(html, /data-act="calevpick"/);           // 블록 정보 보기는 가능
  state.calPick = app.occurrencesOf("mt1")[0];
  html = app.viewCalWeek(new Date()).html;
  assert.doesNotMatch(html, /data-act="caledit"/);      // 시간 변경 없음
  assert.doesNotMatch(html, /data-act="evdelete"/);
  assert.match(html, /data-act="calpickclear"/);        // 닫기는 가능
  state.calMode = "month"; state.calMonth = WED.slice(0, 7);
  const month = app.viewCalendar();
  assert.doesNotMatch(month, /data-act="evedit"/);      // 월간 블록도 클릭 수정 없음
  assert.doesNotMatch(month, /data-act="caladd"/);
  /* 조정자에게는 전부 살아 있다 */
  state.me = "m3"; state.calMode = "week";
  html = app.viewCalWeek(new Date()).html;
  assert.match(html, /data-act="caledit"/);
  assert.match(html, /data-act="calslot"/);
});

test("조정자가 아니면 내 시간은 본인 것만 입력한다", () => {
  reset();
  state.settings.managers = { m3: true };
  state.me = "m1"; state.avMember = "m3"; state.tab = "availability";
  const html = app.viewMembers && app.doRender();       // 렌더 경유
  const body = globalThis.document.getElementById("app").innerHTML;
  assert.doesNotMatch(body, /data-act="avmember"/);     // 멤버 셀렉트 없음
  assert.match(body, /class="wk avt can"/);             // 내 것은 칠할 수 있다
  assert.equal(state.avMember, "m1");                   // 나로 고정
  assert.doesNotMatch(body, /data-act="avpick"/);       // 안 낸 사람 이름도 클릭 불가
  /* '나'를 안 고르면 남의 표를 보여 주지 않고 누구인지부터 묻는다 */
  state.me = ""; state.avMember = ""; app.doRender();
  const ask = globalThis.document.getElementById("app").innerHTML;
  assert.match(ask, /누구의 시간인가요/);
  assert.equal((ask.match(/data-act="iam"/g) || []).length, 3);
  assert.doesNotMatch(ask, /av-day/);
});

test("설정에 조정자 토글이 있다", () => {
  reset();
  state.tab = "members";
  state.settings.managers = { m3: true };
  const html = app.viewMembers();
  assert.match(html, /조정자/);
  assert.match(html, /data-act="mtmanager" data-mid="m2"/);
  const on = (m) => html.match(new RegExp(`aria-checked="(true|false)" data-act="mtmanager" data-mid="${m}"`))[1];
  assert.equal(on("m3"), "true");
  assert.equal(on("m2"), "false");
});

/* ---------------- 격자 밖 시각 (예: 14:30 시작) ---------------- */
test("상세 수정에서는 칸 단위와 무관하게 10분 간격으로 시각을 고를 수 있다", () => {
  reset();
  state.settings.slotMinutes = 20;
  app.confirmMeeting("mt1", D(WED, 14, 20), D(WED, 15));
  const evid = app.occurrencesOf("mt1")[0];
  const ev = state.events[evid];
  state.evEdit = { id: evid, ...ev, date: WED, fromMin: 14 * 60 + 20, toMin: 15 * 60 };
  const html = app.viewEventModal();
  assert.match(html, /<option value="870" >14:30<\/option>/);   // 20분 격자에 없는 14:30
  assert.match(html, /<option value="860" selected>14:20<\/option>/);
  state.evEdit = null;
});

test("격자 밖 시각의 일정도 반복 불가 시간과 겹치면 잡아낸다", () => {
  reset();
  state.settings.slotMinutes = 20;
  /* m1은 WED 14:20~14:40 불가 (20분 격자 키) */
  const wd = "d" + new Date(WED + "T00:00:00").getDay();
  state.availability = { sem1: { m1: { [wd]: { "14:20": true } } } };
  /* 14:30 시작 — 격자 밖. 14:20 칸과 겹치므로 불가로 잡혀야 한다 */
  assert.ok(app.memberBusy("m1", D(WED, 14, 30), D(WED, 15, 10)), "14:20 칸을 놓쳤다");
  assert.equal(app.memberBusy("m1", D(WED, 14, 40), D(WED, 15, 20)), false);  // 안 겹치면 통과
  assert.ok(app.memberBusy("m1", D(WED, 14), D(WED, 15)));       // 격자 정렬 시각은 그대로
});

/* ---------------- 담당(대표) 학생 ---------------- */
test("담당 학생은 참여자 중에서 여러 명 체크할 수 있고, 회차에도 복사되며 ★로 표시된다", () => {
  reset({ recur: null });
  state.mtDraft = { ...state.meetings.mt1, id: undefined, leads: { m1: true },
    recur: "", recurUntil: "" };
  const form = app.viewMeetingForm();
  /* 참여자로 켠 이름에만 별이 붙고, 별을 누르면 담당 — 여러 명도 된다 */
  const star = (m) => form.match(new RegExp(`data-act="mtlead" data-mid="${m}" aria-pressed="(true|false)"`))?.[1];
  assert.equal(star("m1"), "true");
  assert.equal(star("m3"), "false");
  assert.equal(star("m2"), undefined, "참여하지 않는 사람은 담당이 될 수 없다");
  state.mtDraft = null;

  state.meetings.mt1.leads = { m1: true, m3: true };             // 두 명 담당
  assert.equal(app.namesWithLead(state.meetings.mt1), "★오경준, ★박경문");
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 14, 40));
  const ev = state.events[app.occurrencesOf("mt1")[0]];
  assert.deepEqual(ev.leads, { m1: true, m3: true });            // 회차에 복사
  state.tab = "calendar"; state.calWeek = WS;
  assert.match(app.viewCalWeek(new Date()).html, /★오경준, ★박경문/);
  /* 옛 단수 leadId 데이터도 읽힌다 */
  assert.equal(app.namesWithLead({ participants: { m1: true, m3: true }, leadId: "m3" }),
    "★박경문, 오경준");
});

test("담당을 바꾸면 미래 회차에 반영되고, 참여자에서 빠지면 담당도 지워진다", () => {
  reset({ recur: null });
  state.meetings.mt1.leads = { m1: true };
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 14, 40));
  const evid = app.occurrencesOf("mt1")[0];
  const obj = { ...state.meetings.mt1, leads: { m3: true } };
  state.meetings.mt1 = obj;
  app.syncSeries("mt1", obj);
  assert.deepEqual(state.events[evid].leads, { m3: true });
  /* 담당(m3)을 참여자에서 뺀 채 저장 → 담당에서도 걸러진다 */
  state.mtDraft = { ...obj, id: "mt1", participants: { m1: true }, leads: { m3: true },
    recur: "", recurUntil: "" };
  app.saveMeetingDraft();
  assert.deepEqual(state.meetings.mt1.leads, {});
  assert.equal(app.namesWithLead(state.meetings.mt1), "오경준");
});

/* ---------------- 취소 숨김 토글 ---------------- */
test("취소 숨김을 켜면 화면에서 취소 회차가 빠지고, 정상 회차와 빈 시간대는 그대로다", () => {
  reset({ recur: null });
  state.tab = "calendar"; state.calWeek = WS; state.calWeekend = false;
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 14, 40));
  state.meetings.mt2 = { ...state.meetings.mt1, title: "취소될 미팅", ts: 2 };
  app.confirmMeeting("mt2", D(A(WED, 1), 10), D(A(WED, 1), 10, 40));
  app.setOccCancel(app.occurrencesOf("mt2")[0], true);

  const shown = app.viewCalWeek(new Date());
  assert.match(shown.html, /취소될 미팅/);              // 기본은 취소선으로 남는다
  assert.match(shown.html, /class="wk-blk [^"]*\boff\b/);

  state.calHideOff = true;
  const hidden = app.viewCalWeek(new Date());
  state.calHideOff = false;
  assert.doesNotMatch(hidden.html, /취소될 미팅/, "취소 회차가 남았다");
  assert.doesNotMatch(hidden.html, /class="wk-blk [^"]*\boff\b/);
  assert.match(hidden.html, /CE 위클리/);               // 정상 회차는 그대로
  assert.equal(hidden.count, shown.count - 1);          // 건수에서도 빠진다
  /* 시간대는 자르지 않는다 — 빈 칸이 사라지면 그 시간에 일정을 못 넣는다 */
  assert.match(hidden.html, />09:00</);
  assert.match(hidden.html, />20:00</);
  assert.match(hidden.html, /data-act="calslot"/);
});

test("취소 숨김은 월간 뷰와 툴바 토글에도 적용된다", () => {
  reset({ recur: null });
  state.tab = "calendar"; state.calMonth = WED.slice(0, 7);
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 14, 40));
  app.setOccCancel(app.occurrencesOf("mt1")[0], true);

  state.calMode = "month";
  const sw = (h) => h.match(/aria-checked="(true|false)" data-act="calhideoff"/)[1];
  assert.match(app.viewCalendar(), /class="mo-ev[^"]*\boff\b/);   // 월간도 평소엔 취소선
  assert.equal(sw(app.viewCalendar()), "true", "'취소된 회차도 보기'가 켜져 있다");
  state.calHideOff = true;
  const html = app.viewCalendar();
  assert.doesNotMatch(html, /class="mo-ev[^"]*\boff\b/);
  assert.equal(sw(html), "false");
  state.calHideOff = false;
});

/* ---------------- 일정 종류 표시 ---------------- */
test("시간표 블록에 미팅이 아닌 종류는 꼬리표로 구분해 보여준다", () => {
  reset({ recur: null });
  state.tab = "calendar"; state.calWeek = WS; state.calWeekend = false;
  state.meetings.mt1.type = "paper";                       // 논문 리딩
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 14, 40));
  state.meetings.mt2 = { ...state.meetings.mt1, title: "그냥 미팅", type: "meeting", ts: 2 };
  app.confirmMeeting("mt2", D(WED, 16), D(WED, 16, 40));

  const html = app.viewCalWeek(new Date()).html;
  assert.match(html, /btag[^>]*>논문</);                    // 논문 리딩은 꼬리표
  assert.equal((html.match(/btag/g) || []).length, 1, "기본값 '미팅'에는 꼬리표를 달지 않는다");
  assert.match(html, /\[논문 리딩\] CE 위클리/);             // 툴팁엔 전체 이름
  assert.match(html, /\[미팅\] 그냥 미팅/);
  assert.ok(html.includes(`--pc:${app.meetingColor("mt1")}`), "블록은 미팅색 — 종류는 꼬리표가 말한다");
});

test("이름이 이미 종류를 말하면 꼬리표를 또 붙이지 않는다", () => {
  reset({ recur: null });
  state.tab = "calendar"; state.calWeek = WS;
  Object.assign(state.meetings.mt1, { type: "paper", title: "Reading Group" });
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 14, 40));
  assert.doesNotMatch(app.viewCalWeek(new Date()).html, /btag/);
});

test("전체 보기에서는 내 미팅에만 테두리를 두르고, 그 뜻을 위에 적어 둔다", () => {
  reset({ recur: null });
  state.tab = "calendar"; state.calMode = "week"; state.calWeek = WS; state.me = "m1";
  state.meetings.mt2 = { ...state.meetings.mt1, title: "남의 미팅", participants: { m3: true }, leads: null, ts: 2 };
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 14, 40)); app.confirmMeeting("mt2", D(WED, 16), D(WED, 16, 40));
  const cls = (title) => { const h = app.viewCalWeek(new Date()).html, i = h.indexOf(`<span>${title}</span>`); return /class="(wk-blk[^"]*)"/.exec(h.slice(h.lastIndexOf("<button", i), i))[1]; };
  state.calMember = "";
  assert.match(cls("CE 위클리"), /\bmine\b/);
  assert.doesNotMatch(cls("남의 미팅"), /\bmine\b/);
  assert.match(app.viewCalendar(), /class="lgd"[^>]*><i><\/i>내 미팅</);
  /* 내 것만 볼 때와 '나'를 안 골랐을 때는 나눌 것이 없다 */
  state.calMember = "m1"; assert.doesNotMatch(app.viewCalendar(), /class="lgd"/);
  state.calMember = ""; state.me = ""; assert.doesNotMatch(app.viewCalendar(), /class="lgd"|\bmine\b/);
  /* 끝난 미팅이라고 모양이 달라지지 않는다 — 테두리의 뜻은 하나뿐이다 */
  state.me = "m1";
  const id = app.occurrencesOf("mt1")[0], ev = state.events[id], old = { ...ev, start: Date.now() - 7200000, end: Date.now() - 3600000 };
  assert.match(app.weekBlockHtml(old, { h: 60, w: 1 }, ""), /\bmine\b/);
  assert.doesNotMatch(app.weekBlockHtml(old, { h: 60, w: 1 }, ""), /\bpast\b/);
  state.calMember = ""; state.me = "";
});

test("월간 뷰에도 같은 꼬리표가 붙는다", () => {
  reset({ recur: null });
  state.tab = "calendar"; state.calMode = "month"; state.calMonth = WED.slice(0, 7);
  state.meetings.mt1.type = "seminar";
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 14, 40));
  const html = app.viewCalendar();
  assert.match(html, /btag[^>]*>세미나</);
  assert.match(html, /\[세미나\] CE 위클리/);
  state.calMode = "week";
});

/* ---- 주요 AI 학회 — conferences.json을 시간표에 ---- */
test("학회 마감·기간이 시간표 종일 줄·월간 칸·다가오는 마감 줄에 한국 시간으로 뜬다", () => {
  const day = (n) => app.addDays(app.fmtDate(new Date()), n);
  const at = (ds, h, m) => new Date(`${ds}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`).getTime();
  const dl = day(3), cs = day(5), ce = day(7);
  Object.assign(state, {
    tab: "calendar", calMode: "week", calWeek: app.weekOf(dl)[0], calWeekend: true, confSel: null, confHide: false, confPanel: false,
    confs: {
      generated: Date.now(), source: "ccfddl/ccf-deadlines",
      keys: [{ key: "cvpr", name: "CVPR", on: true }, { key: "arr", name: "ARR", on: true }, { key: "acl", name: "ACL", on: false }],
      items: [
        { key: "cvpr", id: "cvpr27", name: "CVPR 2027", full: "CVPR", link: "https://cvpr.example/", place: "Seattle, WA", start: cs, end: ce,
          deadlines: [{ kind: "paper", label: "논문 마감", at: at(dl, 20, 59), tz: "UTC-12", wall: "x" }] },
        { key: "arr", id: "arr", name: "ARR", link: "", start: null, end: null,
          deadlines: [{ kind: "paper", label: "ARR 마감", at: at(dl, 21, 0), tz: "UTC-12", wall: "x" }] },
        { key: "acl", id: "acl27", name: "ACL 2027", link: "", start: dl, end: dl,
          deadlines: [{ kind: "paper", label: "논문 마감", at: at(dl, 9, 0), tz: "UTC-12", wall: "x" }] },
      ],
    },
  });
  const by = app.confByDate(day(0), day(10));
  assert.deepEqual(by[dl].map((o) => o.it.key), ["cvpr", "arr"], "기본이 아닌 ACL은 안 보인다, 마감은 시각 순");
  assert.equal(by[cs][0].first, true);
  assert.equal(by[ce].length, 1);
  let html = app.viewCalendar();
  assert.match(html, /cf-chip dl k-paper[^>]*href="https:\/\/cvpr\.example\/"/);
  assert.match(textOf(html), /CVPR 논문 마감 20:59/);
  assert.match(textOf(html), /ARR 마감 21:00/);
  state.calWeek = app.weekOf(cs)[0];
  assert.match(textOf(app.viewCalendar()), /CVPR 2027 Seattle/, "학회 첫날엔 장소까지");
  assert.match(textOf(app.viewConfStrip()), /학회 마감[\s\S]*D-3/);
  /* 학회 고르기 — ACL 켜기, CVPR 끄기 */
  app.confToggle("acl"); app.confToggle("cvpr");
  assert.deepEqual([...app.confShown()].sort(), ["acl", "arr"]);
  /* 나중에 기본 학회가 추가되면 — 고른 적 있는 사람에게도 켜져 보인다 */
  state.confs.keys.push({ key: "siggraph", name: "SIGGRAPH", on: true });
  assert.deepEqual([...app.confShown()].sort(), ["acl", "arr", "siggraph"]);
  app.confToggle("siggraph");
  assert.deepEqual([...app.confShown()].sort(), ["acl", "arr"], "끄면 꺼진 채로");
  state.confs.keys.pop();
  assert.ok(!app.viewCalendar().includes("CVPR"));
  /* 월간에도 */
  state.calMode = "month"; state.calMonth = dl.slice(0, 7);
  assert.match(textOf(app.viewCalendar()), /ACL 논문 마감/);
  /* 모두 숨기기 */
  state.confHide = true;
  html = app.viewCalendar();
  assert.ok(!html.includes("cf-chip"));
  state.confPanel = true;
  assert.match(app.viewConfStrip(), /학회 일정 보이기[\s\S]*conferences\.ics/);
  assert.ok(!app.viewConfStrip().includes("갱신되지 않았습니다"));
  state.confs.generated = Date.now() - 3 * 86400000;
  assert.match(app.viewConfStrip(), /갱신되지 않았습니다/, "이틀 넘게 그대로면 알린다");
  /* 데이터가 없으면 아무것도 안 그린다 */
  state.confs = null; state.confHide = false; state.confPanel = false;
  assert.equal(app.viewConfStrip(), "");
  assert.doesNotThrow(() => app.viewCalendar());
  state.calMode = "week"; state.calWeekend = false;
});

/* ---------------- 새 화면에서 더해진 것들 ---------------- */
const srcHtml = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const acts = (html) => new Set([...html.matchAll(/data-act="([a-z0-9]+)"/g)].map((m) => m[1]));
const weekly = (over = {}) => ({ ...state.meetings.mt1, status: "planning", location: "", recurrence: { freq: "weekly", interval: 1, until: null, open: true }, ...over });

test("권한 목록 — 조정자에게만 보이는 단추는 모두 MANAGER_ACTS에 있고, 학생 화면에는 하나도 없다", () => {
  const list = new Set(srcHtml.match(/const MANAGER_ACTS=new Set\(\[([\s\S]*?)\]\)/)[1].match(/[a-z0-9]+/g));
  /* 화면마다 조정자·학생으로 그려서 견준다 */
  const draw = (me) => {
    reset(); state.settings.managers = { m2: true }; state.me = me;
    state.meetings.mt2 = weekly({ title: "논문 리딩", type: "paper", participants: { m1: true, m2: true }, ts: 2 });
    state.exceptions.x1 = { mid: "m1", title: "휴가", type: "vacation", allDay: true, startDate: MON, endDate: WED, ts: 1 };
    const seen = new Set(), add = (h) => acts(h).forEach((a) => seen.add(a));
    app.confirmMeeting("mt1", D(MON, 14), D(MON, 15)); app.confirmMeeting("mt2", D(WED, 10), D(WED, 11));
    const evid = app.occurrencesOf("mt1")[0];
    app.setOccCancel(app.occurrencesOf("mt2")[0], true, true);
    add(app.viewCalendar()); state.calPick = evid; add(app.viewCalendar()); add(app.viewEvPop());
    state.calPick = app.occurrencesOf("mt2")[0]; add(app.viewEvPop()); state.calPick = null;
    state.calMode = "month"; add(app.viewCalendar()); state.calMode = "week";
    add(app.viewReading()); add(app.viewAvailability()); app.doRender();
    return seen;
  };
  const mgr = draw("m2"), stu = draw("m1");
  const only = [...mgr].filter((a) => !stu.has(a));
  assert.ok(only.length >= 8, `조정자만 보는 단추 ${only}`);
  const viewOnly = ["rgfold", "avmember"];                         // 접기·남의 표 보기 — 아무것도 고치지 않는다
  assert.deepEqual(only.filter((a) => !list.has(a) && !viewOnly.includes(a)), [], "목록에 빠진 동작");
  assert.deepEqual([...stu].filter((a) => list.has(a)), [], "학생에게 보이면 안 되는 단추");
  state.settings.managers = undefined; state.me = "";
});

test("취소된 회차는 가는 띠로 밀려나고, 진행하는 블록이 제자리를 넓게 쓴다", () => {
  const h = 3600000, it = (id, s, e, off) => ({ id, s: s * h, e: e * h, off });
  const by = Object.fromEntries(app.layLanes([it("a", 10, 11, true), it("b", 10, 11), it("c", 14, 15), it("d", 14, 16)]).map((x) => [x.id, x]));
  assert.ok(by.b.w > by.a.w * 2, "진행하는 쪽이 훨씬 넓다");
  assert.ok(by.b.x < by.a.x, "취소된 것은 오른쪽으로");
  assert.equal(by.c.w, by.d.w, "둘 다 진행하면 반반");
  assert.ok(Math.abs(by.c.w + by.d.w - 1) < 1e-9);
  const [solo] = app.layLanes([it("a", 10, 11, true)]);
  assert.equal(solo.w, 1, "혼자면 취소돼도 칸을 다 쓴다");
});

test("초록 자리는 이어진 시작 시각끼리 한 덩어리로 묶는다", () => {
  reset();
  assert.deepEqual(app.pzZones([540, 570, 600, 720], 60), [{ from: 540, to: 600, end: 660 }, { from: 720, to: 720, end: 780 }]);
  assert.deepEqual(app.pzZones([], 60), []);
});

test("왜 못 놓는지 말해 준다 — 지난 시간, 매주 안 되는 사람, 겹치는 미팅", () => {
  reset();
  state.meetings.mt2 = weekly({ title: "논문 리딩", participants: { m3: true }, ts: 2 });
  app.openBatch(); app.batchGoWeek(app.mondayOf(MON));
  app.pzPut("mt2", D(WED, 10), D(WED, 11));
  assert.equal(app.pzWhy("mt1", D(A(MON, -14), 10), D(A(MON, -14), 11)), "지난 시간");
  assert.match(app.pzWhy("mt1", D(MON, 9), D(MON, 10)), /오경준.*안 됨/);
  assert.match(app.pzWhy("mt1", D(WED, 10, 30), D(WED, 11, 30)), /논문 리딩 미팅과 겹침/);
  assert.equal(app.pzWhy("mt1", D(WED, 11), D(WED, 12)), "", "되는 자리는 빈 문자열");
});

test("보드에서 자리를 맞바꾼다 — 안 되면 아무것도 안 바뀐다", () => {
  reset();
  state.meetings.mt2 = weekly({ title: "논문 리딩", participants: { m2: true }, ts: 2 });
  app.openBatch(); app.batchGoWeek(app.mondayOf(MON));
  app.pzPut("mt1", D(WED, 14), D(WED, 15)); app.pzPut("mt2", D(MON, 9), D(MON, 10));
  const plan = app.pzSwapPlan("mt1", "mt2");
  assert.match(plan.why, /오경준.*안 됨/, "mt1이 월 9시로 가면 오경준이 안 된다");
  app.pzPut("mt2", D(MON, 16), D(MON, 17));
  assert.equal(app.pzSwapPlan("mt1", "mt2").why || "", "");
  const { a, b } = app.pzSwapPlan("mt1", "mt2");
  app.pzDropMany([["mt1", a.s, a.e], ["mt2", b.s, b.e]]);
  assert.equal(state.batch.placed.mt1.s, D(MON, 16));
  assert.equal(state.batch.placed.mt2.s, D(WED, 14));
});

test("이미 지난 시각에 매주 미팅을 놓으면 다음 주부터로 놓는다", () => {
  reset();
  app.openBatch(); app.batchGoWeek(app.mondayOf(TODAY));
  const wk = app.mondayOf(TODAY), s = D(wk, 0, 30);                 // 이번 주 월요일 새벽 — 언제 돌려도 지난 시각
  if (s >= Date.now()) return;
  app.pzDropMany([["mt1", s, s + 3600000]]);
  assert.equal(state.batch.week, A(wk, 7));
  assert.equal(state.batch.pend.mt1.s, D(A(wk, 7), 0, 30));
});

test("보드에 놓은 매주 미팅이 뒤 주에서 겹치면 적용 전에 알려 준다", () => {
  reset();
  state.events.one = { title: "세미나", type: "seminar", start: D(A(WED, 14), 14), end: D(A(WED, 14), 15), participants: { m3: true }, ts: 1 };
  app.openBatch(); app.batchGoWeek(app.mondayOf(MON));
  app.pzPut("mt1", D(WED, 14), D(WED, 15));
  const l = app.pendClash("mt1");
  assert.equal(l.length, 1);
  assert.equal(l[0][0], D(A(WED, 14), 14));
  assert.match(l[0][1], /박경문.*세미나/);
  assert.match(textOf(app.viewBatchCard()), /에 부딪힘 · 박경문/, "바뀐 것 줄에도 보인다");
});

test("시간표에서 회차를 고치는 동안에도 보드에 놓던 배치는 남는다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  state.meetings.mt2 = weekly({ title: "논문 리딩", participants: { m2: true }, ts: 2 });
  app.openBatch(); app.batchGoWeek(app.mondayOf(MON));
  app.pzPut("mt2", D(WED, 10), D(WED, 11));
  app.openCalEdit(app.occurrencesOf("mt1")[0], "move");
  assert.ok(state.batch.single);
  app.applySingle(D(MON, 16), D(MON, 17));
  assert.ok(state.batch && !state.batch.single, "보드로 돌아온다");
  assert.equal(state.batch.placed.mt2.s, D(WED, 10));
  assert.deepEqual(app.batchDiff().add, ["mt2"]);
});

test("미팅을 지우거나 시간표에서 내려도 되돌리기로 회차까지 그대로 돌아온다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  app.moveOccurrence(app.occurrencesOf("mt1")[1], D(A(WED, 7), 10), D(A(WED, 7), 11));
  app.setOccCancel(app.occurrencesOf("mt1")[2], true, true);
  state.rotations = { mt1: { weeks: { [app.mondayOf(MON)]: { who: { m1: 1 } } } } };
  const snap = () => JSON.stringify([state.meetings.mt1, app.occurrencesOf("mt1").map((id) => [id, state.events[id].start, state.events[id].status || "", !!state.events[id].moved]), state.rotations.mt1 || null]);
  const s0 = snap();
  app.deleteMeeting("mt1");
  assert.equal(state.meetings.mt1, undefined);
  assert.equal(Object.keys(state.events).length, 0);
  assert.equal(state.rotations.mt1, undefined);
  app.runUndo();
  assert.equal(snap(), s0, "삭제 되돌리기");
  app.unconfirmMeeting("mt1");
  assert.equal(state.meetings.mt1.status, "planning");
  app.runUndo();
  assert.equal(snap(), s0, "내리기 되돌리기");
  state.rotations = {};
});

test("지운 사람의 id는 남아 있어도 세지 않고, 미팅을 저장하면 걷어 낸다", () => {
  reset();
  state.meetings.mt1.participants.gone = true; state.meetings.mt1.leads = { gone: true, m1: true };
  assert.doesNotMatch(app.namesWithLead(state.meetings.mt1), /알 수 없음|undefined/);
  state.mtDraft = { id: "mt1", ...state.meetings.mt1, recur: "w1", recurOpen: true };
  app.saveMeetingDraft();
  assert.deepEqual(Object.keys(state.meetings.mt1.participants).sort(), ["m1", "m3"]);
  assert.deepEqual(state.meetings.mt1.leads, { m1: true });
});

test("떠난 사람을 앞으로의 회차에서 빼도 지난 기록은 남고, 되돌릴 수 있다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const old = A(TODAY, -14);
  state.events.old = { ...state.events[app.occurrencesOf("mt1")[0]], start: D(old, 14), end: D(old, 15) };
  app.leaveMeetings("m3");
  const fut = app.occurrencesOf("mt1").filter((id) => id !== "old");
  assert.ok(!state.meetings.mt1.participants.m3 && fut.every((id) => !state.events[id].participants.m3));
  assert.ok(state.events.old.participants.m3, "지난 회차에는 이름이 남는다");
  app.runUndo();
  assert.ok(state.meetings.mt1.participants.m3 && fut.every((id) => state.events[id].participants.m3));
});

test("일정을 넣는 창에서 겹치는 것을 미리 알려 준다 — 매주면 뒤 주까지", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const d = { title: "면담", date: MON, fromMin: 14 * 60 + 30, toMin: 15 * 60 + 30, participants: { m1: true }, location: "" };
  assert.match(app.evClash(d).join(), /CE 위클리 14:00~15:00 · 오경준/);
  assert.deepEqual(app.evClash({ ...d, id: app.occurrencesOf("mt1")[0] }), [], "자기 자신과는 안 겹친다");
  assert.match(app.evClash({ ...d, participants: { m2: true }, location: "세미나실" }).join(), /같은 장소/);
  assert.match(app.evClash({ ...d, fromMin: 9 * 60, toMin: 10 * 60 }).join(), /오경준 매주 안 되는 시간/);
  assert.match(textOf(app.evClashHtml({ ...d, fromMin: 17 * 60, toMin: 18 * 60 })), /모두 되는 시간입니다/);
  /* 다음 주는 비었지만 매주 반복하면 그다음 주부터 걸린다 */
  app.setOccCancel(app.occurrencesOf("mt1")[0], true, true);
  assert.deepEqual(app.evClash(d), []);
  const at = A(MON, 7), md = `${Number(at.slice(5, 7))}/${Number(at.slice(8))}`;
  assert.ok(textOf(app.evClashHtml({ ...d, recur: "w1" })).includes(md) && /에도 겹칩니다/.test(app.evClashHtml({ ...d, recur: "w1" })));
});

test("빠지는 날을 넣으면 그 사람이 빠지게 되는 미팅을 미리 보여 준다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const html = app.xHitsHtml({ mid: "m1", allDay: true, startDate: MON, endDate: A(MON, 7) });
  assert.match(textOf(html), /미팅 2개에서 빠지는 사람으로 표시됩니다/);
  assert.equal(app.xHitsHtml({ mid: "m2", allDay: true, startDate: MON, endDate: A(MON, 7) }), "", "참여하지 않으면 조용하다");
  assert.equal(app.xHitsHtml({ mid: "m1", allDay: false, startDate: MON, fromMin: 600, toMin: 660 }), "");
});

test("내 시간 — 이어진 칸은 한 덩어리, 매주 미팅과 겹치면 알려 주고, 되돌릴 수 있다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  assert.deepEqual(app.avRuns("sem1", "m1")[1], [{ s: 540, e: 600 }]);
  const undo = app.avPut("sem1", "m1", app.avSlots(1, 13 * 60, 14 * 60 + 30, true));
  assert.deepEqual(app.avRuns("sem1", "m1")[1], [{ s: 540, e: 600 }, { s: 780, e: 870 }]);
  assert.deepEqual(app.usualSlots("m1", "sem1").map((u) => [u.id, u.dow, u.s, u.e]), [["mt1", 1, 840, 900]]);
  assert.deepEqual(app.avHits("sem1", "m1").map((u) => u.id), ["mt1"]);
  undo();
  assert.deepEqual(app.avRuns("sem1", "m1")[1], [{ s: 540, e: 600 }]);
  assert.deepEqual(app.avHits("sem1", "m1"), []);
  /* 비우기와 지난 학기 것 가져오기 */
  state.semesters.sem2 = { name: "다음", startDate: A(SEM_END, 30), endDate: A(SEM_END, 140), ts: 2 };
  assert.equal(app.avPrev("sem2", "m1"), "sem1");
  assert.equal(app.avPrev("sem2", "m2"), "", "낸 적이 없으면 없다");
  const back = app.avReplace("sem2", "m1", state.availability.sem1.m1);
  assert.deepEqual(app.avRuns("sem2", "m1")[1], [{ s: 540, e: 600 }]);
  state.availability.sem2.m1.d1["10:00"] = true;
  assert.deepEqual(app.avRuns("sem1", "m1")[1], [{ s: 540, e: 600 }], "가져온 뒤 고쳐도 원본은 그대로");
  back();
  assert.equal(state.availability.sem2?.m1, undefined);
});

test("학기는 날짜로 고른다 — 저장된 '활성 학기'가 지난 학기여도 다음 학기 시간을 본다", () => {
  reset();
  state.semesters.sem2 = { name: "다음 학기", startDate: A(SEM_END, 10), endDate: A(SEM_END, 120), ts: 2 };
  assert.equal(app.semAt(TODAY), "sem1");
  assert.equal(app.semAt(A(SEM_END, 5)), "", "방학");
  assert.equal(app.semAt(A(SEM_END, 20)), "sem2");
  assert.equal(app.semNow(), "sem1");
  state.semesters.sem1.endDate = A(TODAY, -1);
  assert.equal(app.semNow(), "sem2", "학기가 끝났으면 곧 올 학기");
  /* 안 되는 시간도 그 날짜의 학기 것을 쓴다 */
  state.semesters.sem1.endDate = SEM_END;
  let mon = A(SEM_END, 20); while (new Date(D(mon, 0)).getDay() !== 1) mon = A(mon, 1);
  assert.ok(!app.memberBusy("m1", D(mon, 9), D(mon, 10)), "다음 학기엔 아직 안 냈다");
  state.availability.sem2 = { m1: { d1: { "09:00": true } } };
  assert.ok(app.memberBusy("m1", D(mon, 9), D(mon, 10)));
  assert.ok(app.memberBusy("m1", D(MON, 9), D(MON, 10)), "이번 학기는 이번 학기 것");
});

test("찾기 — 이름·초성·날짜로 찾고, 학생에게는 고치는 일을 내놓지 않는다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const find = (q) => app.findItems(q);
  assert.ok(find("CE").some((x) => x.g === "미팅" && x.t === "CE 위클리" && x.d.act === "calshow"));
  assert.ok(find("ㅇㄱㅈ").some((x) => x.g === "사람" && /오경준/.test(x.t)), "초성");
  assert.equal(find("내일")[0].d.date, A(TODAY, 1));
  assert.equal(app.parseDay("모레"), A(TODAY, 2));
  assert.equal(app.parseDay("2027-03-02"), "2027-03-02");
  assert.equal(app.parseDay("2027년3월2일"), "2027-03-02");
  assert.equal(app.parseDay("13/40"), "");
  assert.equal(app.parseDay("3/2").slice(5), "03-02");
  assert.ok(find("새 미팅").some((x) => x.d.act === "mtnew"));
  state.settings.managers = { m2: true }; state.me = "m1";
  const all = [...find(""), ...find("새 미팅"), ...find("일정 추가"), ...find("설정")];
  assert.ok(!all.some((x) => ["mtnew", "caladd", "wkcancel", "mtedit"].includes(x.d.act) || x.d.tab === "members"));
  state.settings.managers = undefined; state.me = "";
});

test("주소에 보던 곳이 남는다 — 탭, 주, 달", () => {
  reset();
  const go = (h) => { globalThis.location.hash = h; return app.readHash(); };
  state.tab = "calendar"; state.calWeek = app.weekOf(TODAY)[0];
  assert.equal(app.hashOf(), "calendar", "이번 주는 짧게");
  state.calWeek = WS;
  assert.equal(app.hashOf(), `calendar/${A(WS, 1)}`);
  state.calWeek = ""; assert.ok(go("#" + `calendar/${A(WS, 1)}`)); assert.equal(state.calWeek, WS);
  state.calMode = "month"; state.calMonth = "2027-03";
  assert.equal(app.hashOf(), "calendar/2027-03");
  state.calMonth = ""; assert.ok(go("#calendar/2027-03")); assert.deepEqual([state.calMode, state.calMonth], ["month", "2027-03"]);
  assert.ok(go("#reading")); assert.equal(state.tab, "reading");
  assert.equal(go("#nothing/here"), false); assert.equal(state.tab, "reading", "모르는 주소는 무시");
  globalThis.location.hash = ""; state.calMode = "week";
});

test("이 주 일정을 글로 — 취소와 발표자까지", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  state.meetings.mt2 = weekly({ title: "논문 리딩", type: "paper", participants: { m1: true, m2: true }, ts: 2 });
  app.confirmMeeting("mt2", D(WED, 10), D(WED, 11));
  state.rotations = { mt2: { weeks: { [app.mondayOf(WED)]: { who: { m1: 1, m2: 2 } } } } };
  app.setOccCancel(app.occurrencesOf("mt1")[0], true, true);
  let t = app.calText();
  assert.match(t, /^\d+\/\d+~\d+\/\d+ 랩 전체 시간표/);
  assert.match(t, /- 14:00~15:00 CE 위클리 \(취소\)/);
  assert.match(t, /- 10:00~11:00 논문 리딩, 발표 오경준, 이태영/);
  app.moveOccurrence(app.occurrencesOf("mt2")[0], D(A(WED, 1), 16), D(A(WED, 1), 17));
  assert.match(app.calText(), /- 16:00~17:00 논문 리딩, 발표 오경준, 이태영/);
  assert.doesNotMatch(app.calText(), /Senior|Junior/);
  state.calType = "paper";
  assert.match(app.calText(), /^[^\n]* 시간표 \(논문[^)\n]*\)\n/, "종류로 거른 글에는 무엇만 담았는지 적는다");
  state.calType = "";
  assert.doesNotMatch(app.calText().split("\n")[0], /\(/, "거르지 않았으면 적지 않는다");
  state.rotations = {};
});

test("화상회의 주소는 화면에 글자로 풀지 않는다", () => {
  reset();
  const url = "https://example.zoom.us/j/1234567890?pwd=SeCrEt";
  assert.deepEqual(app.placeOf(`온라인 ${url}`), { text: "온라인", url, label: "Zoom" });
  assert.equal(app.placeOf(""), null);
  assert.equal(app.placeOf("세미나실").url, "");
  state.meetings.mt1.location = url;
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  state.calPick = app.occurrencesOf("mt1")[0];
  for (const html of [app.viewCalendar(), app.viewEvPop(), app.viewMeetingList(), app.viewMeetingCard("mt1")]) assert.ok(!textOf(html).includes("SeCrEt"));
  assert.ok(app.viewEvPop().includes(`href="${url}"`), "눌러서 들어갈 수는 있다");
  assert.ok(!app.calText().includes("SeCrEt"), "메신저에 붙이는 글에도 없다");
  state.calPick = null;
});

test("미팅의 온라인·오프라인 — 고르면 회차에 따라가고 시간표·상세·글에 보인다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const ids = app.occurrencesOf("mt1");
  assert.ok(ids.every((id) => !state.events[id].mode), "정하지 않으면 아무것도 적지 않는다");
  state.calPick = ids[0];
  assert.doesNotMatch(textOf(app.viewEvPop()), /온라인|오프라인/);
  /* 미팅 수정 창에서 온라인으로 — 앞으로의 회차 모두 */
  state.mtDraft = { id: "mt1", ...structuredClone(state.meetings.mt1), recur: "w1", recurOpen: false, recurUntil: A(MON, 21) };
  state.mtDraft.base = structuredClone(state.mtDraft);
  assert.match(app.viewMeetingForm(), /id="mtMode"/);
  state.mtDraft.mode = "online";
  app.saveMeetingDraft();
  assert.equal(state.meetings.mt1.mode, "online");
  assert.ok(ids.every((id) => state.events[id].mode === "online"));
  assert.match(textOf(app.viewEvPop()), /진행\s*온라인\s*장소\s*세미나실/);
  assert.match(app.viewCalendar(), /md-online/);
  assert.match(app.viewMeetingCard("mt1"), /온라인/);
  assert.match(app.calText(), /CE 위클리 \(온라인\)/);
  assert.match(app.calICS().text, /진행: 온라인/);
  /* 이 회차만 오프라인으로 — 다른 회차는 그대로, 미팅을 다시 고쳐도 이 회차는 남는다 */
  const ev = state.events[ids[1]], d = new Date(Number(ev.start));
  state.evEdit = { id: ids[1], title: ev.title, type: ev.type, projectId: "", location: ev.location, mode: "offline", participants: { ...ev.participants }, leads: {},
    date: ds(d), fromMin: d.getHours() * 60 + d.getMinutes(), toMin: d.getHours() * 60 + d.getMinutes() + 60,
    base: { title: ev.title, type: ev.type, start: Number(ev.start), end: Number(ev.end), participants: structuredClone(ev.participants), leads: {}, projectId: "", location: ev.location, mode: "online" } };
  assert.match(app.viewEventModal(), /id="evMode"/);
  app.saveEventEdit();
  assert.equal(state.events[ids[1]].mode, "offline");
  assert.equal(state.events[ids[2]].mode, "online");
  state.mtDraft = { id: "mt1", ...structuredClone(state.meetings.mt1), recur: "w1", recurOpen: false, recurUntil: A(MON, 21) };
  state.mtDraft.base = structuredClone(state.mtDraft);
  state.mtDraft.title = "CE 위클리 v2";
  app.saveMeetingDraft();
  assert.equal(state.events[ids[1]].mode, "offline", "제목만 고쳤으면 그 회차만 바꾼 진행 방식은 남는다");
  assert.equal(state.events[ids[2]].title, "CE 위클리 v2");
  state.calPick = null;
});

test("기본 Zoom 링크 — 온라인인데 링크가 없는 회차만 그 링크로 참여하고, 장소 겹침으로 치지 않는다", () => {
  reset();
  const zoom = "https://example.zoom.us/j/999?pwd=LaB";
  state.settings = { ...state.settings, zoomUrl: zoom };
  state.meetings.mt1 = { ...state.meetings.mt1, mode: "online" };
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const [a] = app.occurrencesOf("mt1");
  assert.equal(state.events[a].location, "세미나실", "회차에는 복사하지 않는다");
  state.calPick = a;
  assert.ok(app.viewEvPop().includes(`href="${zoom}"`));
  assert.ok(!textOf(app.viewEvPop()).includes("LaB"), "주소를 글자로 풀지 않는다");
  assert.match(app.calICS().text, /LOCATION:세미나실 https:\/\/example\.zoom\.us/);
  assert.equal(app.locationBusy(zoom, D(MON, 14), D(MON, 15)), false, "다른 온라인 미팅을 막지 않는다");
  /* 장소에 자기 링크가 있으면 그것, 오프라인이면 붙이지 않는다 */
  state.events[a] = { ...state.events[a], location: "https://meet.google.com/abc" };
  assert.ok(app.viewEvPop().includes('href="https://meet.google.com/abc"'));
  state.events[a] = { ...state.events[a], location: "세미나실", mode: "offline" };
  assert.ok(!app.viewEvPop().includes("zoom.us"));
  /* 설정 화면에서 고친다 — 조정자 동작 */
  assert.match(app.viewMembers(), /data-act="setzoom"/);
  state.calPick = null;
});

test("내 캘린더 구독 창 — 구글·애플 단추와 주소", () => {
  reset(); state.subscribeFor = "m1";
  const html = app.viewSubscribeModal();
  assert.match(html, /href="https:\/\/calendar\.google\.com\/calendar\/render\?cid=webcal[^"]*m1\.ics/);
  assert.match(html, /href="webcal:[^"]*m1\.ics"/);
  assert.match(html, /data-act="subcopy" data-url="[^"]*m1\.ics"/);
  state.subscribeFor = null;
});

test("시간표 블록 색은 미팅이 많아도 본문 대비를 지킨다", () => {
  reset();
  for (let i = 2; i <= 40; i++) state.meetings["mt" + i] = weekly({ title: "미팅 " + i, ts: i });
  const low = Object.keys(state.meetings).map((id) => [id, contrast(app.meetingColorPastel(id), app.meetingColor(id))]).filter(([, c]) => c < 7);
  assert.deepEqual(low, []);
});

test("보고 있는 주의 일정을 .ics로 — 취소한 회차는 빼고, 다른 주는 섞이지 않는다", () => {
  reset();
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  state.events.a = { title: "면담; 방문", type: "other", start: D(WED, 10), end: D(WED, 11), participants: { m2: true }, ts: 1 };
  state.exceptions.x1 = { mid: "m1", title: "휴가", type: "vacation", allDay: true, startDate: MON, endDate: WED, ts: 1 };
  let x = app.calICS();
  assert.equal(x.n, 3, "미팅 1 + 일정 1 + 휴가 1 (사흘짜리도 한 번만)");
  assert.equal((x.text.match(/BEGIN:VEVENT/g) || []).length, 3);
  assert.match(x.text, /SUMMARY:면담\\; 방문/, "쉼표·쌍반점은 이스케이프");
  assert.match(x.text, new RegExp(`DTEND;VALUE=DATE:${A(WED, 1).replace(/-/g, "")}`), "종일 일정의 끝은 다음 날");
  assert.equal(x.name, `vgi-lab-${A(WS, 1)}.ics`);
  app.setOccCancel(app.occurrencesOf("mt1")[0], true, true);
  assert.equal(app.calICS().n, 2);
  state.calWeek = A(WS, 7 * 20);
  assert.equal(app.calICS(), null, "일정이 없는 주");
  state.calMode = "month"; state.calMonth = MON.slice(0, 7);
  assert.ok(app.calICS().n >= 2);
  state.calMode = "week";
});

test("월간 — 이 달 날짜가 안 보이는 가장자리 주는 그리지 않되, 그 주말에 일정이 있으면 그린다", () => {
  reset(); state.confs = null;
  const cells = () => (app.viewCalMonth(new Date()).html.match(/class="mo-c[ "]/g) || []).length;
  state.calMode = "month"; state.calMonth = "2027-01";            // 말일(1/31)이 일요일
  assert.equal(cells(), 25, "평일 다섯 칸 × 다섯 주");
  state.events.s = { title: "일요 모임", type: "other", start: D("2027-01-31", 14), end: D("2027-01-31", 15), participants: { m1: true }, ts: 1 };
  assert.equal(cells(), 30);
  assert.match(app.viewCalMonth(new Date()).html, /일요 모임/);
  delete state.events.s;
  state.calMonth = "2027-05";                                     // 1일이 토요일
  assert.equal(cells(), 25, "토요일 하루뿐인 첫 주는 빠진다");
  state.calWeekend = true;
  assert.equal(cells(), 42, "주말까지 볼 때는 모두");
  state.calWeekend = false; state.calMode = "week";
});

/* ---------------- 되돌리기, 같이 쓰기, 바뀌는 자리 ---------------- */
const weeklyMt = (o) => ({ ...state.meetings.mt1, recurrence: { freq: "weekly", interval: 1, until: A(MON, 28) }, location: "", status: "planning", ...o });

test("되돌리기는 여러 번 — 마지막에 한 일부터 하나씩 거꾸로", () => {
  reset(); while (app.runUndo());
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const [a, b] = app.occurrencesOf("mt1");
  app.moveOccurrence(a, D(MON, 16), D(MON, 17));
  app.setOccCancel(b, true);
  app.addMember("새 사람");
  assert.equal(Object.keys(state.members).length, 4);
  app.runUndo(); assert.equal(Object.keys(state.members).length, 3);
  app.runUndo(); assert.ok(app.isLive(state.events[b]));
  app.runUndo(); assert.equal(Number(state.events[a].start), D(MON, 14));
  assert.equal(app.runUndo(), false, "더 되돌릴 것이 없다");
});

test("한 번만 하는 미팅은 잡힌 그 주에만 있다 — 다른 주의 자리를 막지 않고, 남은 블록으로도 세지 않는다", () => {
  reset({ recur: null });
  app.confirmMeeting("mt1", D(WED, 14), D(WED, 15));
  app.openBatch(); app.batchGoWeek(app.mondayOf(WED));
  assert.equal(state.batch.placed.mt1.s, D(WED, 14));
  app.batchGoWeek(A(app.mondayOf(WED), 7));
  assert.equal(state.batch.placed.mt1, undefined);
  assert.equal(app.pzLeft("mt1"), false);
  assert.match(textOf(app.viewBatchCard()), /남은 블록 ?0/);
  state.batch.pick = "mt1";
  assert.match(textOf(app.viewPickCard("mt1")), /14:00~15:00에 놓음/, "어디 있는지는 말해 준다");
  assert.equal(app.batchDiff().drop.length + app.batchDiff().move.length, 0);
});

test("바꾼 것이 뒤 주에서 부딪히나 — 같이 바꾸는 미팅은 시작 주 앞에서는 옛 자리, 뒤에서는 새 자리로 본다", () => {
  reset();
  state.meetings.mt1 = weeklyMt({ title: "가", participants: { m1: true } });
  state.meetings.mt2 = weeklyMt({ title: "나", participants: { m1: true }, ts: 2 });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15)); app.confirmMeeting("mt2", D(WED, 14), D(WED, 15));
  app.openBatch(); const w = app.mondayOf(MON); app.batchGoWeek(w);
  /* '나'는 2주 뒤부터 목 10시로, '가'는 이번부터 '나'의 옛 자리(수 14시)로 */
  state.batch.pend = { mt2: { s: D(A(WED, 15), 10), e: D(A(WED, 15), 11), wk: A(w, 14) }, mt1: { s: D(WED, 14), e: D(WED, 15), wk: w } };
  app.batchView();
  assert.deepEqual(app.pendClash("mt1").map(([s]) => ds(new Date(s))), [WED, A(WED, 7)], "'나'가 떠나기 전 두 주");
  /* '나'의 새 자리와 겹치는 쪽은 그 주부터 */
  state.batch.pend.mt1 = { s: D(A(WED, 1), 10), e: D(A(WED, 1), 11), wk: w }; app.batchView();
  assert.deepEqual(app.pendClash("mt1").map(([s]) => ds(new Date(s))), [A(WED, 15), A(WED, 22)]);
});

test("다른 주로 끌고 가서 '매주'로 바꿔도 한 주에 둘이 되거나 빠지는 주가 없다", () => {
  reset({ recur: { freq: "weekly", interval: 1, until: A(MON, 32) } });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const [a] = app.occurrencesOf("mt1"), to = A(WED, 7);
  app.retimeSeries("mt1", D(to, 10), D(to, 11), a);
  const days = app.occurrencesOf("mt1").map((id) => ds(new Date(state.events[id].start)));
  assert.deepEqual(days, [MON, A(WED, 7), A(WED, 14), A(WED, 21), A(WED, 28)]);
});

test("'매주'를 되돌려도 그 사이 다른 사람이 고친 것은 남는다", () => {
  reset(); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const ids = app.occurrencesOf("mt1");
  app.moveSeriesFrom("mt1", ids[0], D(WED, 10), D(WED, 11));
  state.events[ids[1]] = { ...state.events[ids[1]], location: "302호" };          // 다른 조정자가 장소를 바꾸고
  state.meetings.mt1 = { ...state.meetings.mt1, description: "논문 두 편" };         // 설명을 적었다
  app.runUndo();
  assert.deepEqual(app.occurrencesOf("mt1").map((id) => Number(state.events[id].start)), [0, 7, 14, 21].map((n) => D(A(MON, n), 14)));
  assert.equal(state.events[ids[1]].location, "302호");
  assert.equal(state.meetings.mt1.description, "논문 두 편");
});

test("옮긴 회차를 누가 또 옮겼으면 되돌리지 않는다", () => {
  reset(); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const [a] = app.occurrencesOf("mt1");
  app.moveOccurrence(a, D(MON, 16), D(MON, 17));
  state.events[a] = { ...state.events[a], start: D(MON, 18), end: D(MON, 19) };
  app.runUndo();
  assert.equal(Number(state.events[a].start), D(MON, 18));
});

test("미팅 수정 창을 열어 둔 사이 바뀐 것은 덮지 않는다 — 내가 바꾼 칸만 저장한다", () => {
  reset(); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const mt = state.meetings.mt1, open = () => { const d = { id: "mt1", ...JSON.parse(JSON.stringify(state.meetings.mt1)), leads: {}, recur: "w1", recurOpen: false, recurUntil: A(MON, 21) }; return { ...d, base: JSON.parse(JSON.stringify(d)) }; };
  state.mtDraft = open();
  state.meetings.mt1 = { ...mt, participants: { ...mt.participants, m2: true }, durationMin: 50 };      // 그 사이 다른 조정자가 사람을 넣고 길이를 바꿨다
  const [a, b] = app.occurrencesOf("mt1");
  state.events[a] = { ...state.events[a], location: "온라인", participants: { m1: true, m2: true, m3: true } };       // 이 회차만 장소가 다르다
  state.mtDraft.title = "CE 정기"; delete state.mtDraft.participants.m3;
  app.saveMeetingDraft();
  assert.deepEqual([state.meetings.mt1.title, state.meetings.mt1.durationMin], ["CE 정기", 50]);
  assert.deepEqual(Object.keys(state.meetings.mt1.participants).sort(), ["m1", "m2"], "뺀 사람만 빠진다");
  assert.deepEqual([state.events[a].title, state.events[a].location], ["CE 정기", "온라인"], "안 건드린 칸은 회차에도 쓰지 않는다");
  assert.deepEqual(Object.keys(state.events[a].participants).sort(), ["m1", "m2"]);
  assert.equal(state.events[b].title, "CE 정기");
  /* 지워진 미팅은 저장으로 되살아나지 않는다 */
  state.mtDraft = open(); delete state.meetings.mt1;
  app.saveMeetingDraft();
  assert.equal(state.meetings.mt1, undefined); assert.equal(state.mtDraft, null);
});

test("일정 수정 창도 바꾼 칸만 — 그 사이 옮겨진 시간을 옛 시간으로 돌리지 않는다", () => {
  reset(); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const [a] = app.occurrencesOf("mt1"), ev = state.events[a], base = { title: ev.title, type: ev.type, start: Number(ev.start), end: Number(ev.end), participants: { ...ev.participants }, leads: {}, projectId: "", location: ev.location };
  state.evEdit = { id: a, title: ev.title, type: ev.type, projectId: "", location: "302호", participants: { ...ev.participants }, leads: {}, date: MON, fromMin: 14 * 60, toMin: 15 * 60, base };
  state.events[a] = { ...ev, start: D(MON, 16), end: D(MON, 17), moved: true };
  app.saveEventEdit();
  assert.deepEqual([Number(state.events[a].start), state.events[a].location, state.events[a].moved], [D(MON, 16), "302호", true]);
  app.runUndo();
  assert.deepEqual([Number(state.events[a].start), state.events[a].location], [D(MON, 16), "세미나실"], "되돌리기도 내가 바꾼 칸만");
});

/* 하는 동안 뜬 마지막 알림의 글 */
const said = (fn) => { const mk = document.createElement, got = []; document.createElement = (t) => { const e = mk(t); got.push(e); return e; }; try { fn(); } finally { document.createElement = mk; } return got.map((e) => e.textContent).filter((t) => t && t !== "되돌리기").pop() || ""; };
const minutes = (id) => (Number(state.events[id].end) - Number(state.events[id].start)) / 60000;

test("두 사람이 시각을 따로 바꿔도 끝이 시작보다 빠른 회차는 생기지 않는다", () => {
  reset(); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const ids = app.occurrencesOf("mt1"), at = (id) => Number(state.events[id].start), HALF = 30 * 60000;
  /* 매주 자리를 옮긴 뒤 다른 조정자가 길이를 늘렸다 — 되돌리면 자리만 돌아오고 길이는 남는다 */
  app.moveSeriesFrom("mt1", ids[0], D(WED, 10), D(WED, 11));
  state.events[ids[1]] = { ...state.events[ids[1]], end: Number(state.events[ids[1]].end) + HALF, moved: true };
  state.meetings.mt1 = { ...state.meetings.mt1, confirmedEnd: Number(state.meetings.mt1.confirmedEnd) + HALF };
  app.runUndo();
  assert.deepEqual(ids.map((id) => [at(id), minutes(id)]), [0, 7, 14, 21].map((n, i) => [D(A(MON, n), 14), i === 1 ? 90 : 60]));
  assert.equal(state.events[ids[1]].moved, true, "평소와 길이가 다르니 '옮김'은 남는다");
  assert.equal(state.meetings.mt1.confirmedEnd - state.meetings.mt1.confirmedStart, 90 * 60000);
  /* 창을 연 사이 옮겨진 회차의 끝만 늘린다 */
  const a = ids[2], ev = state.events[a], day = A(MON, 14);
  state.evEdit = { id: a, title: ev.title, type: ev.type, projectId: "", location: ev.location, participants: { ...ev.participants }, leads: {}, date: day, fromMin: 14 * 60, toMin: 15 * 60 + 30,
    base: { title: ev.title, type: ev.type, start: Number(ev.start), end: Number(ev.end), participants: { ...ev.participants }, leads: {}, projectId: "", location: ev.location } };
  state.events[a] = { ...ev, start: D(day, 17), end: D(day, 18), moved: true };
  app.saveEventEdit();
  assert.deepEqual([at(a), minutes(a)], [D(day, 17), 90], "시작은 옮긴 사람의 것, 길이는 내 것");
  app.runUndo();
  assert.deepEqual([at(a), minutes(a)], [D(day, 17), 60]);
});

test("내리거나 반복을 바꾼 것을 다른 사람이 벌써 바로잡았으면, 되돌려도 한 주에 둘이 되지 않는다", () => {
  const perWeek = () => { const c = {}; app.occurrencesOf("mt1").forEach((id) => { const w = app.occWk(state.events[id]); c[w] = (c[w] || 0) + 1; }); return Object.values(c); };
  reset(); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  app.unconfirmMeeting("mt1"); app.confirmMeeting("mt1", D(WED, 10), D(WED, 11), true);
  assert.match(said(() => app.runUndo()), /되돌리지 않았습니다/);
  assert.deepEqual(perWeek(), [1, 1, 1], "수요일로는 종료일 전까지 세 번"); assert.equal(Number(state.events[app.occurrencesOf("mt1")[0]].start), D(WED, 10));
  /* 격주로 바꾼 뒤 다른 조정자가 매주 자리를 옮겼다 — 지운 회차를 옛 자리로 되살리지 않는다 */
  const draft = (over) => { const m = JSON.parse(JSON.stringify(state.meetings.mt1)), d = { id: "mt1", ...m, leads: {}, recur: app.recurKey(m), recurOpen: false, recurUntil: m.recurrence.until }; state.mtDraft = { ...d, ...over, base: d }; };
  reset(); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  draft({ recur: "w2" }); app.saveMeetingDraft(); assert.equal(app.occurrencesOf("mt1").length, 2);
  app.retimeSeries("mt1", D(WED, 10), D(WED, 11), app.occurrencesOf("mt1")[0]);
  assert.match(said(() => app.runUndo()), /되돌리지 않았습니다/);
  assert.deepEqual(perWeek(), [1, 1]);
  /* 아무도 안 건드렸으면 그대로 돌아오고, 그 사이 바뀐 참여자는 되살린 회차에도 들어간다 */
  reset(); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15)); app.unconfirmMeeting("mt1");
  state.meetings.mt1 = { ...state.meetings.mt1, participants: { m1: true, m2: true, m3: true } };
  app.runUndo();
  assert.deepEqual(perWeek(), [1, 1, 1, 1]);
  assert.ok(app.occurrencesOf("mt1").every((id) => state.events[id].participants.m2));
});

test("반복은 '매주·격주'와 '언제까지'를 따로 저장한다 — 창을 연 사이 바뀐 쪽은 남는다", () => {
  reset({ recur: { freq: "weekly", interval: 1, until: A(MON, 49) } }); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const m = JSON.parse(JSON.stringify(state.meetings.mt1)), d = { id: "mt1", ...m, leads: {}, recur: "w1", recurOpen: false, recurUntil: A(MON, 49) };
  state.mtDraft = { ...d, recurUntil: A(MON, 21), base: d };
  state.meetings.mt1 = { ...m, recurrence: { ...m.recurrence, interval: 2 } };          // 그 사이 다른 조정자가 격주로
  app.saveMeetingDraft();
  assert.deepEqual([state.meetings.mt1.recurrence.interval, state.meetings.mt1.recurrence.until], [2, A(MON, 21)]);
});

test("사람을 넣고 뺀 일은 내가 넣고 뺀 사람만 되돌린다", () => {
  reset(); state.members.m4 = { name: "하늘", active: true, ts: 4 }; app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const ids = app.occurrencesOf("mt1"), put = (o, m) => ({ ...o, participants: { ...o.participants, [m]: true } }), who = (o) => Object.keys(o.participants).sort();
  const d = { id: "mt1", ...JSON.parse(JSON.stringify(state.meetings.mt1)), leads: {}, recur: "w1", recurOpen: false, recurUntil: A(MON, 21) };
  state.mtDraft = { ...put(d, "m2"), base: d }; app.saveMeetingDraft();
  state.meetings.mt1 = put(state.meetings.mt1, "m4"); ids.forEach((id) => { state.events[id] = put(state.events[id], "m4"); });      // 다른 조정자가 한 명 더
  app.runUndo();
  assert.deepEqual([who(state.meetings.mt1), ...ids.map((id) => who(state.events[id]))], Array(5).fill(["m1", "m3", "m4"]));
  /* 멤버를 미팅에서 뺀 것도 */
  app.leaveMeetings("m3"); state.meetings.mt1 = put(state.meetings.mt1, "m2"); app.runUndo();
  assert.deepEqual(who(state.meetings.mt1), ["m1", "m2", "m3", "m4"]);
  /* 발표 명단에서 뺀 것도 */
  state.rotations = { mt1: { roster: { m1: 1, m3: 2 } } };
  const undo = app.rgDrop("mt1", ["m3"]); app.rgUpdate("mt1", { "roster/m2": 3 }); undo();
  assert.deepEqual(state.rotations.mt1.roster, { m1: 1, m2: 3, m3: 2 });
  state.rotations = {};
});

test("일부만 되돌렸으면 그렇다고 말한다", () => {
  reset(); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const [a, b] = app.occurrencesOf("mt1"), wk = (n) => A(app.mondayOf(MON), 7 * n);
  state.rotations = { mt1: { perWeek: 1, roster: { m1: 1, m3: 2 }, weeks: { [wk(0)]: { who: { m1: 1 } }, [wk(1)]: { who: { m3: 1 } } } } };
  /* 회차를 지우면 발표자가 밀린다. 그 뒤에 순서가 바뀌었으면 회차만 취소된 채로 돌아온다 */
  app.deleteOccurrence(a); assert.deepEqual(state.rotations.mt1.weeks[wk(1)].who, { m1: 1 });
  app.rgUpdate("mt1", { [`weeks/${wk(1)}/who`]: { m2: 1 } });
  assert.match(said(() => app.runUndo()), /취소된 채로/);
  assert.equal(state.events[a].status, "cancelled"); assert.deepEqual(state.rotations.mt1.weeks[wk(1)].who, { m2: 1 });
  /* 그 사이 미팅이 지워졌으면 주인 없는 회차를 만들지 않는다 */
  app.deleteOccurrence(b); const mt = state.meetings.mt1; delete state.meetings.mt1;
  assert.match(said(() => app.runUndo()), /되돌리지 않았습니다/); assert.equal(state.events[b], undefined); state.meetings.mt1 = mt;
  /* 그 사이 누가 반복을 바꿔 그 주 회차가 다시 생겼으면 되살리지 않는다 — 한 주에 둘이 된다 */
  const d = app.occurrencesOf("mt1")[2], ev = { ...state.events[d] }; app.deleteOccurrence(d); state.events.again = ev;
  assert.match(said(() => app.runUndo()), /되돌리지 않았습니다/); assert.equal(state.events[d], undefined);
  delete state.events.again; state.events[d] = ev; app.deleteOccurrence(d); assert.match(said(() => app.runUndo()), /^되돌렸습니다/); assert.ok(state.events[d]);
  /* 취소한 것을 누가 벌써 되살렸다 */
  const c = app.occurrencesOf("mt1").find((id) => app.isLive(state.events[id])); app.setOccCancel(c, true); delete state.events[c].status;
  assert.match(said(() => app.runUndo()), /되돌리지 않았습니다/);
  state.rotations = {};
});

test("새로 만든 미팅도 되돌릴 수 있다 — 그 앞에 한 일이 대신 되돌아가지 않는다", () => {
  reset(); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15)); const [a] = app.occurrencesOf("mt1"); app.setOccCancel(a, true);
  state.mtDraft = { title: "잘못 만든 미팅", type: "meeting", participants: { m1: true }, leads: {}, durationMin: 60, recur: "w1", recurOpen: true };
  app.saveMeetingDraft(); assert.equal(Object.keys(state.meetings).length, 2);
  app.runUndo();
  assert.deepEqual(Object.keys(state.meetings), ["mt1"]); assert.equal(state.events[a].status, "cancelled");
});

test("빠지는 날 창도 바꾼 칸만 저장한다", () => {
  reset(); state.exceptions = { x1: { mid: "m1", title: "출장", type: "trip", allDay: true, startDate: MON, endDate: WED, ts: 1 } };
  const x = state.exceptions.x1, open = (over) => { state.xDraft = { id: "x1", base: { ...x }, mid: "m1", title: "출장", type: "trip", allDay: true, startDate: MON, endDate: WED, fromMin: 540, toMin: 660, ts: 1, ...over }; };
  open({ title: "학회 발표" }); state.exceptions.x1 = { ...x, endDate: A(WED, 2) };        // 그 사이 본인이 하루 더 늘렸다
  app.saveException();
  assert.deepEqual([state.exceptions.x1.title, state.exceptions.x1.endDate], ["학회 발표", A(WED, 2)]);
  app.runUndo(); assert.deepEqual([state.exceptions.x1.title, state.exceptions.x1.endDate], ["출장", A(WED, 2)]);
  /* 종일을 시간으로 바꾼 뒤 본인이 날짜를 또 바꿨으면 날짜 묶음은 그대로 둔다 */
  state.exceptions.x1 = { ...x }; open({ allDay: false }); app.saveException(); assert.equal(state.exceptions.x1.startDate, undefined);
  state.exceptions.x1 = { ...state.exceptions.x1, start: D(WED, 9), end: D(WED, 11) };
  assert.match(said(() => app.runUndo()), /되돌리지 않았습니다/); assert.equal(state.exceptions.x1.start, D(WED, 9));
  /* 지워진 것은 저장으로 되살아나지 않는다 */
  open({ title: "다시" }); delete state.exceptions.x1; app.saveException(); assert.equal(state.exceptions.x1, undefined);
});

test("미팅 시간은 매주 바뀌는 것이 보통이라, 어디에도 '옮김'이나 '원래 몇 시'를 적지 않는다", () => {
  reset({ recur: { freq: "weekly", interval: 1, until: A(MON, 28) } }); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15)); const ids = app.occurrencesOf("mt1");
  /* 한 번 옮긴 회차, 매주 자리가 다음 회차부터 바뀌는 회차 */
  app.moveOccurrence(ids[0], D(WED, 10), D(WED, 11)); for (const id of ids.slice(2)) { const d = A(ds(new Date(state.events[id].start)), 2); Object.assign(state.events[id], { start: D(d, 11), end: D(d, 12) }); }
  [ids[0], ids[1]].forEach((id, i) => {
    state.calPick = id; state.calWeek = app.weekOf(A(MON, 7 * i))[0]; onBoard(A(MON, 7 * i));
    const pop = textOf(app.viewEvPop()), html = app.viewCalWeek(new Date()).html;
    [pop, html, app.calText(), app.viewMeetingRow("mt1"), app.viewOccurrences("mt1"), app.viewPickCard("mt1")].forEach((x) => assert.doesNotMatch(x, /옮김|원래|이 주만|이 주까지|주부터|class="mv"/));
    assert.match(pop, /60분 · 매주/, "옮긴 회차도 아닌 회차도 같은 말"); assert.match(textOf(app.viewPickCard("mt1")), /에 놓음 · 매주/);
  });
  state.calPick = null;
});

test("보드의 '바뀐 것'은 바뀌기 시작하는 주에 있던 시각에서 새 시각으로 적는다", () => {
  const row = (kind = "move") => textOf(app.pendRow("mt1", kind)).trim();
  start(OPEN, MON); at8(() => { app.moveOccurrence(nth(1), D(A(WED, 7), 10), D(A(WED, 7), 11)); onBoard(A(MON, 7)); drop(A(THU, 7), 15);
    const day = (d) => "일월화수목금토"[new Date(D(d, 12)).getDay()], want = new RegExp(`^CE 위클리 ?${day(WED)} 10:00 ?${day(THU)} 15:00`);
    assert.match(row(), want); app.batchGoWeek(A(MON, 14)); assert.match(row(), want, "다른 주를 봐도 같다"); assert.doesNotMatch(row(), /원래|매주/);
    app.batchGoWeek(A(MON, 7)); app.pzTake("mt1"); assert.match(row("drop"), new RegExp(`^CE 위클리 ?${day(WED)} 10:00 ?시간표에서 내림`)); });
  /* 길이만 바꿨으면 시각은 한 번만 */
  start(OPEN, MON); at8(() => { onBoard(MON); app.pzLen("mt1", 90); assert.match(row(), /^CE 위클리 ?. 10:00 60→90분/); });
});

test("바꿨다가 다시 바꿔 제자리로 오면 '옮김'이 떨어진다. 한 번짜리 일정과도 바꾼다", () => {
  reset(); state.meetings.mt2 = weeklyMt({ title: "나", participants: { m2: true }, ts: 2 });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15)); app.confirmMeeting("mt2", D(WED, 14), D(WED, 15));
  const [a] = app.occurrencesOf("mt1"), [b] = app.occurrencesOf("mt2");
  app.swapOccurrence(a, b); assert.ok(state.events[a].moved && state.events[b].moved);
  app.swapOccurrence(a, b); assert.ok(!state.events[a].moved && !state.events[b].moved);
  state.events.solo = { title: "세미나", type: "seminar", start: D(A(MON, 1), 10), end: D(A(MON, 1), 11), participants: { m2: true } };
  app.swapOccurrence(a, "solo");
  assert.deepEqual([Number(state.events[a].start), Number(state.events.solo.start), !!state.events.solo.moved], [D(A(MON, 1), 10), D(MON, 14), false]);
});

test("시간을 안 낸 사람이 있으면 '모두 되는 시간'이라고 하지 않는다", () => {
  reset(); const d = { title: "면담", date: MON, fromMin: 17 * 60, toMin: 18 * 60, participants: { m1: true, m3: true }, location: "" };
  const t = app.evClashHtml(d);
  assert.match(textOf(t), /겹치는 일정이 없습니다\. 안 되는 시간을 아직 안 낸 사람: 박경문/); assert.doesNotMatch(t, /clash ok/);
  assert.match(textOf(app.evClashHtml({ ...d, participants: { m1: true } })), /모두 되는 시간입니다/);
  assert.match(textOf(app.evClashHtml({ ...d, date: A(SEM_END, 10) })), /모두 되는 시간입니다/, "방학에는 매주 안 되는 시간이 없다");
});

test("앞으로의 일정을 한 번에 .ics로 — 지난 것과 취소한 것은 빼고", () => {
  reset(); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const ids = app.occurrencesOf("mt1"); app.setOccCancel(ids[1], true, true);
  state.events.old = { title: "지난 것", type: "other", start: D(A(TODAY, -3), 14), end: D(A(TODAY, -3), 15), participants: { m1: true } };
  const x = app.calICS(true);
  assert.equal(x.n, 3); assert.doesNotMatch(x.text, /지난 것/); assert.match(x.name, new RegExp(`from-${TODAY}`));
  assert.equal(app.calICS().n, 1, "인자가 없으면 보고 있는 주만");
});

test("등록된 마지막 학기가 끝난 뒤의 주는 방학, 한참 뒤는 학기 없음", () => {
  reset(); state.tab = "calendar";
  const at = (d) => { state.calWeek = app.weekOf(d)[0]; return textOf(app.stageRow()); };
  assert.match(at(MON), /테스트 학기 \d+주차/);
  assert.match(at(A(SEM_END, 14)), /방학/);
  assert.match(at(A(SEM_END, 120)), /학기 없음/);
});

test("같은 이유로 빠지는 사람이 여럿이면 한 칸으로 묶고, 내 것이 하나면 바로 고친다", () => {
  reset(); const x = (mid) => ({ mid, title: "휴가", type: "vacation", allDay: true, startDate: MON, endDate: MON });
  state.exceptions = { x1: x("m1"), x2: x("m2") }; state.settings.managers = { m3: true };
  const row = () => app.allDayRow([MON], { [MON]: Object.entries(state.exceptions).map(([id, o]) => ({ ...o, id, kind: "x" })) }).html;
  state.me = "m1"; assert.match(row(), /data-act="xopen" data-xid="x1"/);
  state.me = "m3"; assert.match(row(), /data-act="xlist" data-ids="x1,x2"/);
  state.xList = ["x1", "x2"]; assert.equal((app.viewXList().match(/data-act="xopen"/g) || []).length, 2);
  state.me = "m2"; assert.equal((app.viewXList().match(/data-act="xopen"/g) || []).length, 1); state.xList = null;
});

/* ---------------- 보드가 보여 주는 주와 실제 회차 ---------------- */
const onBoard = (d) => { app.openBatch(); app.batchGoWeek(app.mondayOf(d)); };
const slots = (id) => app.occurrencesOf(id).map((x) => Number(state.events[x].start));
const H = 3600000;

test("한 번만 하는 미팅을 다음 주에 다시 놓으면 그 주로 간다 — 줄에 날짜가 나오고 옛 자리는 비운다", () => {
  reset({ recur: null }); const w = app.mondayOf(WED), to = A(WED, 8);
  onBoard(WED); app.pzPut("mt1", D(WED, 14), D(WED, 15));
  app.batchGoWeek(A(w, 7)); app.pzPut("mt1", D(to, 16), D(to, 17));
  assert.equal(state.batch.placed.mt1.s, D(to, 16), "보는 주에 그대로 있다");
  assert.match(textOf(app.pendRow("mt1", "add")), new RegExp(`새로 ${Number(to.slice(5, 7))}/${Number(to.slice(8))} 목 16:00`));
  app.applyBatch();
  assert.deepEqual(slots("mt1"), [D(to, 16)]);
  /* 확정한 뒤 또 다음 주로 — 적용하기 전에도 옛 자리는 비었다 */
  state.meetings.mt2 = weeklyMt({ title: "나", participants: { m1: true }, ts: 2 });
  onBoard(A(WED, 14)); app.pzPut("mt1", D(A(WED, 14), 10), D(A(WED, 14), 11)); app.batchGoWeek(A(w, 7));
  assert.equal(state.batch.placed.mt1, undefined);
  assert.equal(app.pzWhy("mt2", D(to, 16), D(to, 17)), "");
});

test("그 주만 다른 자리거나 쉬는 주의 보드에서 길이를 바꿔도 매주 자리는 그대로다", () => {
  reset(); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const ids = app.occurrencesOf("mt1"), now = () => ids.map((id) => [Number(state.events[id].start), minutes(id), app.isLive(state.events[id])]);
  app.moveOccurrence(ids[0], D(WED, 10), D(WED, 11)); app.setOccCancel(ids[1], true, true);
  onBoard(MON);
  assert.match(said(() => app.pzLen("mt1", 90)), /주부터 90분/);
  assert.equal(state.batch.week, A(app.mondayOf(MON), 14), "매주 자리 그대로인 첫 주로 넘어간다");
  app.applyBatch();
  assert.deepEqual(now(), [[D(WED, 10), 60, true], [D(A(MON, 7), 14), 60, false], [D(A(MON, 14), 14), 90, true], [D(A(MON, 21), 14), 90, true]]);
});

test("이번 주에 이미 한 미팅은 자동 배치나 '언제부터'로도 이번 주에 또 놓이지 않는다", () => {
  const wk = app.mondayOf(TODAY), s = D(wk, 0, 10); if (s >= Date.now()) return;            // 월요일 0시 10분 전에는 볼 것이 없다
  reset({ recur: { freq: "weekly", interval: 1, until: null, open: true } }); app.confirmMeeting("mt1", s, s + H);
  onBoard(TODAY); assert.ok(app.pzHeld("mt1", wk) && !app.pzHeld("mt1", A(wk, 7)));
  app.pzTake("mt1");
  assert.match(said(() => app.autoPlace()), /1개를 다음 주부터로/);
  assert.equal(state.batch.pend.mt1.wk, A(wk, 7));
  const opts = [...app.pendRow("mt1", "move").matchAll(/<option value="([\d-]+)"/g)].map((m) => m[1]);
  assert.ok(opts.includes(A(wk, 7)) && !opts.includes(wk));
  app.runUndo(); assert.deepEqual([state.batch.week, state.batch.pend.mt1.drop], [wk, true], "되돌리면 보던 주로");
});

/* 시계를 그 시각에 세워 두고 돌린다 — '그 주 회차를 이미 했나'는 지금이 언제인지에 달렸다 */
const clock = (ms, fn) => { const RD = Date; globalThis.Date = class extends RD { constructor(...a) { if (a.length) super(...a); else super(ms); } static now() { return ms; } }; try { return fn(); } finally { globalThis.Date = RD; } };
const TUE = A(MON, 1), THU = A(MON, 3), FRI = A(MON, 4);
const weeksOf = (id) => app.occurrencesOf(id).map((x) => app.occWk(state.events[x]));
const oncePerWeek = (id, say) => { const l = weeksOf(id); assert.equal(new Set(l).size, l.length, say); };
/* 다음 주 화요일 10시에 시작하는 매주 미팅. 그 주 수요일 낮(NOON)이면 그 주 회차는 이미 했다 */
const NOON = D(WED, 12), tuesday = (o = {}) => { reset({ recur: OPEN, ...o }); clock(D(MON, 8), () => app.confirmMeeting("mt1", D(TUE, 10), D(TUE, 11))); };
const drop = (d, h) => app.pzDropWeek("mt1", D(d, h), D(d, h + 1));

test("그 주 회차를 이미 한 미팅은 어느 길로 놓아도 그 주에 또 열리지 않는다", () => {
  const LATER = D(A(WED, 7), 12), take = () => { onBoard(MON); app.pzTake("mt1"); };
  [["지난 주 보드에서 내리고 자동 배치", LATER, 14, () => { take(); app.autoPlace(); }],
    ["지난 주 보드에서 길이 바꾸기", LATER, 14, () => { onBoard(MON); app.pzLen("mt1", 90); }],
    ["내려서 적용한 뒤 자동 배치", NOON, 7, () => { take(); app.applyBatch(); app.autoPlace(); }],
    ["내려서 적용한 뒤 손으로", NOON, 7, () => { take(); app.applyBatch(); drop(THU, 14); }],
    ["그대로 끌어서", NOON, 7, () => { onBoard(MON); drop(THU, 14); }],
  ].forEach(([say, now, wk, go]) => {
    tuesday(); clock(now, () => { go(); assert.equal(state.batch.pend.mt1?.wk, A(MON, wk), say); app.applyBatch(); });
    oncePerWeek("mt1", say); assert.equal(slots("mt1")[0], D(TUE, 10), say);
  });
  /* 다음 주 것을 이번 주로 당겨 이미 했으면 다음 주도 한 것이다. 자동 배치는 그 미팅만 미룬다 */
  tuesday(); state.meetings.mt2 = { ...state.meetings.mt1, title: "나", participants: { m2: true }, location: "", status: "planning", ts: 2 };
  clock(D(MON, 8), () => app.moveOccurrence(app.occurrencesOf("mt1")[1], D(WED, 9), D(WED, 10)));
  clock(NOON, () => { onBoard(A(MON, 7)); app.pzTake("mt1"); app.autoPlace(); });
  assert.deepEqual([state.batch.week, state.batch.pend.mt1.wk, state.batch.pend.mt2.wk], [A(MON, 7), A(MON, 14), A(MON, 7)]);
});

test("격주 미팅은 이번 주에 이미 했으면 두 주 뒤부터 놓인다", () => {
  const recur = { ...OPEN, interval: 2 };
  tuesday({ recur }); clock(NOON, () => { onBoard(MON); drop(THU, 14); }); assert.equal(state.batch.pend.mt1.wk, A(MON, 14));
  tuesday({ recur }); clock(NOON, () => { onBoard(MON); app.pzTake("mt1"); app.autoPlace(); }); assert.deepEqual([state.batch.week, state.batch.pend.mt1.wk], [A(MON, 14), A(MON, 14)], "놓인 주를 보여 준다");
});

/* 미팅 수정 창에서 몇 칸만 바꿔 저장 — 확인 창이 떴으면 그 글을 돌려준다 */
const edit = (over, id = "mt1") => {
  const m = JSON.parse(JSON.stringify(state.meetings[id])), rk = app.recurKey(m), d = { id, ...m, leads: m.leads || {}, recur: rk, recurOpen: !rk || app.isOpenRecur(m), recurUntil: m.recurrence?.until || A(MON, 28) }, c = globalThis.confirm;
  let text = ""; globalThis.confirm = (t) => { text = t; return true; }; state.mtDraft = { ...d, ...over, base: d };
  try { app.saveMeetingDraft(); } finally { globalThis.confirm = c; } return text;
};
const live = (id) => slots(id).filter((_, i) => app.isLive(state.events[app.occurrencesOf(id)[i]]));

test("격주 미팅은 남아 있는 다음 회차의 주부터 놓인다 — 그 회차가 옛 자리에 남지 않는다", () => {
  /* 매주 하던 미팅을 이번 주에 하고 나서 격주로 바꿨다 — 다음 회차는 다음 주에 남아 있다 */
  const turn = (go, until) => { tuesday(until ? { recur: { freq: "weekly", interval: 1, until } } : {}); clock(NOON, () => { edit({ recur: "w2" }); onBoard(MON); go(); app.applyBatch(); }); };
  turn(() => drop(THU, 14)); assert.deepEqual(slots("mt1").slice(0, 3), [D(TUE, 10), D(A(THU, 7), 14), D(A(THU, 21), 14)]);
  turn(() => { app.pzTake("mt1"); app.autoPlace(); assert.equal(state.batch.week, A(MON, 7)); }); assert.deepEqual(weeksOf("mt1").slice(0, 3), [MON, A(MON, 7), A(MON, 21)]);
  /* 종료일 앞에 그 회차가 남아 있으면 '남은 회차가 없다'고 막지 않는다 */
  turn(() => { assert.equal(app.pzWhy("mt1", D(THU, 14), D(THU, 15)), ""); assert.equal(drop(THU, 14), true); }, A(MON, 13)); assert.deepEqual(slots("mt1"), [D(TUE, 10), D(A(THU, 7), 14)]);
  /* 쉬는 주에 놓아 두었다가 그 시각이 지나 적용해도 */
  tuesday({ recur: { ...OPEN, interval: 2 } }); clock(D(A(MON, 7), 9), () => { onBoard(A(MON, 7)); drop(A(TUE, 7), 14); }); clock(D(A(WED, 7), 12), () => app.applyBatch());
  assert.deepEqual(slots("mt1").slice(0, 3), [D(TUE, 10), D(A(TUE, 14), 14), D(A(TUE, 28), 14)]);
});

test("앱이 미루다 닿은 주를 쉬기로 했거나 따로 옮겨 뒀으면 그 주는 그대로 두고 그다음 주부터 놓는다", () => {
  const next = (id) => app.occurrencesOf(id)[1];
  [["취소", () => app.setOccCancel(next("mt1"), true, true)], ["옮김", () => app.moveOccurrence(next("mt1"), D(A(WED, 7), 9), D(A(WED, 7), 10))]].forEach(([say, set]) => {
    const at = say === "취소" ? D(A(TUE, 7), 10) : D(A(WED, 7), 9);
    [() => { onBoard(MON); drop(THU, 14); }, () => { onBoard(MON); app.pzTake("mt1"); app.autoPlace(); }].forEach((go) => {
      tuesday(); clock(D(MON, 8), set); const ev = { ...state.events[next("mt1")] };
      clock(NOON, () => { go(); assert.deepEqual([state.batch.pend.mt1.wk, state.batch.week], [A(MON, 14), A(MON, 14)], say); app.applyBatch(); });
      assert.equal(slots("mt1")[1], at); assert.deepEqual([state.events[next("mt1")].status, state.events[next("mt1")].moved], [ev.status, ev.moved], say);
    });
  });
  /* 놓아 둔 사이에 시각이 지나 미뤄질 때도 */
  reset({ recur: OPEN }); clock(D(MON, 8), () => { app.confirmMeeting("mt1", D(FRI, 14), D(FRI, 15)); app.setOccCancel(next("mt1"), true, true); });
  clock(D(TUE, 9), () => { onBoard(MON); drop(TUE, 13); }); clock(D(TUE, 15), () => app.applyBatch());
  assert.deepEqual(live("mt1").slice(0, 2), [D(FRI, 14), D(A(TUE, 14), 13)]);
  /* 그 주를 직접 고르면 그 주부터 */
  tuesday(); clock(NOON, () => { app.setOccCancel(next("mt1"), true, true); onBoard(A(MON, 7)); drop(A(THU, 7), 14); }); assert.equal(state.batch.pend.mt1.wk, A(MON, 7));
});

test("앞 주부터로 놓아 둔 미팅을 뒤 주에서 고치면 시작 주는 그대로다 — 말, 보드, 저장이 모두 같다", () => {
  const at = (n) => [state.batch.pend.mt1.wk, state.batch.week, state.batch.placed.mt1?.s], start = (recur, h = 8) => { tuesday({ recur }); clock(D(MON, h), () => { onBoard(MON); drop(WED, 14); app.batchGoWeek(A(MON, 14)); }); };
  start(OPEN); assert.equal(clock(D(MON, 8), () => said(() => drop(A(THU, 14), 16))), ""); assert.deepEqual(at(), [MON, A(MON, 14), D(A(THU, 14), 16)]);
  /* 고친 주의 회차를 당겨서 이미 했어도 — 시작 주가 그대로라 미룰 까닭이 없다 */
  tuesday(); clock(D(MON, 8), () => app.moveOccurrence(app.occurrencesOf("mt1")[2], D(WED, 9), D(WED, 10)));
  clock(NOON, () => { onBoard(A(MON, 7)); drop(A(WED, 7), 14); app.batchGoWeek(A(MON, 14)); assert.equal(said(() => drop(A(THU, 14), 16)), ""); });
  assert.deepEqual(at().slice(0, 2), [A(MON, 7), A(MON, 14)]);
  /* 격주는 두 주의 배수만큼 떨어진 주에서만. 엇갈린 주에 놓으면 그 주부터다 */
  const W2 = { ...OPEN, interval: 2 };
  start(W2); clock(D(MON, 8), () => drop(A(THU, 14), 16)); assert.deepEqual(at(), [MON, A(MON, 14), D(A(THU, 14), 16)]);
  start(W2); clock(D(MON, 8), () => { app.batchGoWeek(A(MON, 7)); drop(A(THU, 7), 16); app.applyBatch(); }); assert.deepEqual(slots("mt1").slice(0, 3), [D(TUE, 10), D(A(THU, 7), 16), D(A(THU, 21), 16)], "고른 주 앞의 회차는 그대로");
  /* 맞바꾸면 둘 다 같은 주부터 */
  start(OPEN); state.meetings.mt2 = { ...state.meetings.mt1, title: "나", ts: 2 }; clock(D(MON, 8), () => app.pzDropMany([["mt1", D(A(FRI, 14), 9), D(A(FRI, 14), 10)], ["mt2", D(A(WED, 14), 14), D(A(WED, 14), 15)]]));
  assert.deepEqual([state.batch.pend.mt1.wk, state.batch.pend.mt2.wk], [A(MON, 14), A(MON, 14)]);
  /* 뒤 주에서 원래 자리로 되돌려 놓으면 바뀐 것이 없다 */
  start(OPEN); clock(D(MON, 8), () => drop(A(TUE, 14), 10)); assert.deepEqual(state.batch.pend, {});
});

test("미뤄서 놓은 까닭과 주를 맞게 말한다", () => {
  tuesday(); clock(NOON, () => { onBoard(MON); app.batchGoWeek(A(MON, 7)); assert.match(said(() => drop(THU, 14)), /이번 주 회차는 이미 지나서 다음 주부터로/); assert.equal(state.batch.week, A(MON, 7), "보고 있던 주가 아니라 놓은 시각에서 센다"); });
  tuesday(); clock(D(MON, 8), () => app.moveOccurrence(app.occurrencesOf("mt1")[1], D(WED, 9), D(WED, 10)));
  clock(NOON, () => { onBoard(A(MON, 7)); assert.match(said(() => drop(A(THU, 7), 14)), /그 주 회차는 이미 해서 .*주부터로/); });
  /* 자동 배치 — 늦게 시작하는 것은 따로 */
  tuesday(); state.meetings.mt2 = { ...state.meetings.mt1, title: "나", participants: { m2: true }, location: "", status: "planning", ts: 2 };
  clock(D(MON, 8), () => app.moveOccurrence(app.occurrencesOf("mt1")[1], D(WED, 9), D(WED, 10)));
  assert.match(clock(NOON, () => { onBoard(MON); app.pzTake("mt1"); return said(() => app.autoPlace()); }), /2개를 다음 주부터로 놓았습니다 · 그중 1개는 \d+\/\d+ 주부터/);
});

test("늦게 적용해 밀린 미팅의 옛 회차와 겹치게 되면 그 날짜를 알린다", () => {
  const go = (h) => { reset({ recur: OPEN }); state.meetings.mt2 = { ...state.meetings.mt1, title: "나", location: "", ts: 2 };
    clock(D(MON, 8), () => { app.confirmMeeting("mt1", D(FRI, 14), D(FRI, 15)); app.confirmMeeting("mt2", D(WED, 10), D(WED, 11)); });
    clock(D(TUE, 9), () => { onBoard(MON); drop(TUE, 13); app.pzDropWeek("mt2", D(FRI, 14), D(FRI, 15)); assert.deepEqual(app.pendClash("mt2"), []); });
    return clock(D(TUE, h), () => said(() => app.applyBatch())); };
  assert.match(go(15), new RegExp(`${Number(FRI.slice(5, 7))}/${Number(FRI.slice(8))}에 겹치는 미팅이 있습니다`)); assert.doesNotMatch(go(10), /겹치는/);
});

test("이번 주에 끝나는 미팅을 이미 했으면 놓을 자리가 없고, 종료일 뒤로 넘어가지 않는다", () => {
  tuesday({ recur: { freq: "weekly", interval: 1, until: FRI } });
  clock(NOON, () => {
    onBoard(MON); assert.match(app.pzWhy("mt1", D(THU, 14), D(THU, 15)), /에 끝나는 미팅/); assert.ok(app.pzStarts("mt1").every((l) => !l.length));
    assert.match(said(() => assert.equal(drop(THU, 14), false)), /남은 회차가 없습니다/); assert.deepEqual(state.batch.pend, {});
  });
  clock(D(MON, 9), () => { onBoard(MON); assert.equal(app.pzWhy("mt1", D(THU, 14), D(THU, 15)), "", "아직 안 했으면 이번 주 안에서 옮긴다"); });
  /* 놓아 둔 뒤 종료일을 그 앞으로 당겼으면 저장하지 않고 남겨 둔다 */
  reset({ recur: OPEN }); onBoard(A(MON, 14)); drop(A(TUE, 14), 10); state.meetings.mt1.recurrence = { freq: "weekly", interval: 1, until: FRI };
  assert.match(said(() => app.applyBatch()), /남은 회차가 없습니다/); assert.deepEqual([slots("mt1"), Object.keys(state.batch.pend)], [[], ["mt1"]]);
  /* '언제부터'와 시간표의 '매주'도 종료일 안에서만 */
  reset({ recur: { freq: "weekly", interval: 1, until: A(TUE, 7) } }); app.confirmMeeting("mt1", D(TUE, 10), D(TUE, 11));
  onBoard(MON); drop(MON, 13); assert.equal([...app.pendRow("mt1", "move").matchAll(/<option value="([\d-]+)"/g)].pop()[1], A(MON, 7));
  const id = app.occurrencesOf("mt1")[1], to = (d) => said(() => app.moveOccurrence(id, D(d, 14), D(d, 15)));
  assert.match(to(A(MON, 7)), /매주$/); assert.match(to(A(WED, 7)), /옮겼습니다$/);
});

test("더한 회차만 지났으면 이번 주에 남은 정규 회차를 이번 주 안에서 옮긴다", () => {
  reset({ recur: OPEN }); clock(D(MON, 8), () => { app.confirmMeeting("mt1", D(THU, 10), D(THU, 11)); app.addOccurrence("mt1", D(TUE, 9), D(TUE, 10)); });
  clock(NOON, () => { onBoard(MON); drop(FRI, 14); app.applyBatch(); });
  assert.deepEqual(slots("mt1").slice(0, 3), [D(TUE, 9), D(FRI, 14), D(A(FRI, 7), 14)]);
});

test("놓아 둔 사이에 시각이 지나면 다음 회차부터 저장하고, 한 번만 하는 미팅은 저장하지 않고 남겨 둔다", () => {
  reset({ recur: OPEN }); state.meetings.mt2 = { ...state.meetings.mt1, title: "한 번", recurrence: null, location: "", participants: { m2: true }, ts: 2 };
  clock(D(MON, 8), () => app.confirmMeeting("mt1", D(FRI, 14), D(FRI, 15)));
  clock(D(TUE, 9), () => { onBoard(MON); drop(TUE, 13); app.pzDropWeek("mt2", D(TUE, 13), D(TUE, 14)); });
  assert.match(clock(D(TUE, 15), () => said(() => app.applyBatch())), /이미 지난 1개는 다음 회차부터 · 남은 회차가 없는 1개는 남겨 두었습니다/);
  assert.deepEqual(slots("mt1").slice(0, 2), [D(FRI, 14), D(A(TUE, 7), 13)], "이번 주 금요일 회차는 그대로 열린다");
  assert.deepEqual([state.meetings.mt2.status, Object.keys(state.batch.pend)], ["planning", ["mt2"]]);
  assert.match(clock(D(TUE, 15), () => said(() => app.applyBatch())), /남은 회차가 없습니다/);
  clock(D(TUE, 15), () => app.runUndo()); assert.deepEqual([slots("mt1")[1], state.batch.pend.mt1.s], [D(A(FRI, 7), 14), D(TUE, 13)]);
});

test("이미 지난 한 번짜리 미팅은 보드에서 길이를 바꿔도 회차가 또 생기지 않는다", () => {
  reset({ recur: null }); clock(D(MON, 8), () => app.confirmMeeting("mt1", D(TUE, 10), D(TUE, 11)));
  clock(NOON, () => { onBoard(MON); assert.match(said(() => app.pzLen("mt1", 90)), /지난 시간이라/); assert.deepEqual(state.batch.pend, {}); app.applyBatch(); });
  assert.deepEqual(slots("mt1"), [D(TUE, 10)]);
});

test("한 회차만 옮겨 둔 격주 미팅의 자리를 바꾸거나 쉬는 주가 엇갈려도 한 주에 둘이 되지 않는다", () => {
  const recur = (n) => ({ freq: "weekly", interval: 2, until: A(MON, n) });
  reset({ recur: recur(23) }); clock(D(MON, 8), () => {
    app.confirmMeeting("mt1", D(FRI, 10), D(FRI, 11)); app.moveOccurrence(app.occurrencesOf("mt1")[1], D(A(TUE, 14), 15), D(A(TUE, 14), 16));
    onBoard(MON); drop(WED, 10); app.applyBatch(); });
  assert.deepEqual(slots("mt1"), [D(WED, 10), D(A(TUE, 14), 15)]);
  reset({ recur: recur(60) }); clock(D(MON, 8), () => { app.confirmMeeting("mt1", D(WED, 9), D(WED, 10)); [A(WED, 21), A(THU, 7)].forEach((d) => { app.retimeSeries("mt1", D(d, 9), D(d, 10)); oncePerWeek("mt1"); }); });
  assert.deepEqual(weeksOf("mt1"), [0, 7, 21, 35, 49].map((n) => A(MON, n)));
  /* 뒤에서 홀짝을 한 번 바꿔 둔 미팅을 앞 주부터 또 바꾼다 — 이미 회차가 있는 주를 빈 주로 보고 하나 더 만들지 않는다 */
  reset({ recur: recur(90) }); clock(D(MON, 8), () => { app.confirmMeeting("mt1", D(WED, 9), D(WED, 10)); [A(FRI, 35), A(TUE, 14)].forEach((d) => { app.retimeSeries("mt1", D(d, 9), D(d, 10)); oncePerWeek("mt1"); }); });
  assert.deepEqual(weeksOf("mt1").slice(0, 5), [0, 14, 28, 42, 56].map((n) => A(MON, n)));
});

test("아직 시작 전인 매주 미팅을 앞으로 당기면 더한 회차나 예전 기록이 있어도 사이 주가 모두 생긴다", () => {
  const pull = () => { onBoard(A(MON, 7)); drop(A(THU, 7), 14); app.applyBatch(); }, five = [7, 14, 21, 28, 35].map((n) => A(MON, n));
  reset({ recur: OPEN }); clock(D(MON, 8), () => { app.confirmMeeting("mt1", D(A(TUE, 28), 10), D(A(TUE, 28), 11)); app.addOccurrence("mt1", D(TUE, 9), D(TUE, 10)); pull(); });
  assert.deepEqual(weeksOf("mt1").slice(1, 6), five, "더한 회차");
  tuesday(); clock(NOON, () => { onBoard(MON); app.pzTake("mt1"); app.applyBatch(); app.batchGoWeek(A(MON, 28)); drop(A(THU, 28), 14); app.applyBatch(); pull(); });
  assert.deepEqual(weeksOf("mt1").slice(1, 6), five, "예전 기록");
});

test("시간표에서 회차를 고치는 동안 적용을 되돌려도 보드에 놓던 자리가 돌아온다", () => {
  reset({ recur: OPEN }); state.meetings.mt2 = weeklyMt({ title: "나", participants: { m2: true }, ts: 2 }); app.confirmMeeting("mt2", D(MON, 14), D(MON, 15));
  onBoard(MON); drop(WED, 14); const p = { ...state.batch.pend.mt1 }; app.applyBatch();
  app.openCalEdit(app.occurrencesOf("mt2")[0], "move"); assert.ok(state.batch.single);
  app.runUndo(); assert.equal(state.meetings.mt1.status, "planning"); app.endSingle(); assert.deepEqual(state.batch.pend.mt1, p);
});

test("그 주만 옮긴 회차는 처음 자리를 기억한다 — 돌려놓으면 더는 옮긴 회차가 아니다", () => {
  reset({ recur: { freq: "weekly", interval: 1, until: A(MON, 28) } }); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const ids = app.occurrencesOf("mt1"), ev = (i) => state.events[ids[i]], was = (i) => { const t = new Date(ev(i).home.start); return `${"일월화수목금토"[t.getDay()]} ${t.getHours()}:00`; }, to = (i, d, h) => app.moveOccurrence(ids[i], D(d, h), D(d, h + 1));
  app.moveSeriesFrom("mt1", ids[1], D(A(WED, 7), 11), D(A(WED, 7), 12));                      // 둘째 주부터 수 11시
  to(0, A(MON, 1), 16); assert.equal(was(0), "월 14:00", "가까운 회차가 아니라 제 자리");
  to(0, A(MON, 3), 9); assert.equal(was(0), "월 14:00", "또 옮겨도 처음 자리");
  to(0, MON, 14); assert.deepEqual([ev(0).moved, ev(0).home], [undefined, undefined]);
  app.runUndo(); assert.equal(was(0), "월 14:00", "되돌려도 남는다");
  /* 매주 자리를 또 바꾸면 따로 옮겨 둔 회차가 돌아갈 곳도 새 매주 자리다 */
  to(2, A(MON, 14), 9); assert.equal(was(2), "수 11:00");
  app.moveSeriesFrom("mt1", ids[1], D(A(MON, 10), 15), D(A(MON, 10), 16)); assert.equal(was(2), "목 15:00");
  assert.equal(Number(ev(2).start), D(A(MON, 14), 9), "자리는 그대로");
  to(2, A(MON, 17), 15); assert.ok(!ev(2).moved);
  app.runUndo(); app.runUndo(); assert.equal(was(2), "수 11:00");
  /* 옮겨 둔 바로 그 시각으로 매주 자리가 오면 더는 옮긴 회차가 아니다 */
  assert.match(said(() => app.moveSeriesFrom("mt1", ids[1], D(A(MON, 7), 9), D(A(MON, 7), 10))), /^(?!.*그대로)/);
  assert.ok(!ev(2).moved && !ev(2).home); app.runUndo(); assert.deepEqual([ev(2).moved, was(2)], [true, "수 11:00"]);
});

test("격주가 쉬는 주와 끝난 뒤의 주에는 보드에 블록이 없고, 끝난 뒤에는 놓이지 않는다", () => {
  reset({ recur: { freq: "weekly", interval: 2, until: A(MON, 29) } }); app.confirmMeeting("mt1", D(WED, 14), D(WED, 15));
  state.meetings.mt2 = weeklyMt({ title: "나", participants: { m1: true }, ts: 2 });
  onBoard(MON); const w = state.batch.week, at = (n) => { app.batchGoWeek(A(w, n)); return state.batch.placed.mt1?.s; };
  assert.equal(slots("mt1").length, 2);
  assert.deepEqual([at(0), at(7), at(14), at(21), at(28)], [D(WED, 14), undefined, D(A(WED, 14), 14), undefined, undefined], "종료일이 화요일이면 그 주 수요일도 없다");
  at(7); assert.equal(app.pzLeft("mt1"), false); assert.match(textOf(app.viewPickCard("mt1")), /이 주에는 없음/);
  assert.equal(app.pzWhy("mt2", D(A(WED, 7), 14), D(A(WED, 7), 15)), "", "그 자리는 비어 있다");
  at(28); assert.match(app.pzWhy("mt1", D(A(WED, 28), 16), D(A(WED, 28), 17)), /에 끝나는 미팅/); assert.ok(app.pzStarts("mt1")[0].length && !app.pzStarts("mt1")[2].length);
  /* 보드에서 옮긴 것도 — 쉬는 주에는 없다 */
  at(0); app.pzPut("mt1", D(MON, 16), D(MON, 17)); assert.deepEqual([at(7), at(14), at(28)], [undefined, D(A(MON, 14), 16), D(A(MON, 28), 16)]);
  /* 시간표에서 마지막 회차 하나를 종료일 뒤로 미루는 것은 된다 */
  app.openCalEdit(app.occurrencesOf("mt1")[1], "move"); assert.equal(app.pzWhy("mt1", D(A(WED, 30), 16), D(A(WED, 30), 17)), "");
});

test("더한 회차가 앞에 있어도 보드에는 그 주의 정규 회차가 올라온다", () => {
  reset(); app.confirmMeeting("mt1", D(WED, 14), D(WED, 15)); app.addOccurrence("mt1", D(MON, 10), D(MON, 11));
  assert.equal(app.pzSeed(app.mondayOf(MON)).mt1.s, D(WED, 14));
  onBoard(MON); assert.match(textOf(app.viewPickCard("mt1")), /수 14:00~15:00에 놓음 · 매주/);
});

test("주가 다른 두 회차를 맞바꾸면 '매주'로 넓히지 않는다", () => {
  reset(); state.meetings.mt1 = weeklyMt({ title: "가", participants: { m1: true } }); state.meetings.mt2 = weeklyMt({ title: "나", participants: { m2: true }, ts: 2 });
  app.confirmMeeting("mt1", D(MON, 14), D(MON, 15)); app.confirmMeeting("mt2", D(WED, 14), D(WED, 15));
  const a = app.occurrencesOf("mt1"), b = app.occurrencesOf("mt2");
  assert.ok(app.canSwapSeries(a[0], b[0])); assert.ok(!app.canSwapSeries(a[0], b[1]));
});

test("종료일이 있는 미팅의 요일을 뒤로 바꿨다가 되돌리면 마지막 회차도 돌아온다", () => {
  reset({ recur: { freq: "weekly", interval: 1, until: A(MON, 23) } }); const tue = A(MON, 1), thu = A(MON, 3);
  app.confirmMeeting("mt1", D(tue, 14), D(tue, 15)); const old = slots("mt1"); assert.equal(old.length, 4);
  app.retimeSeries("mt1", D(thu, 14), D(thu, 15)); assert.equal(slots("mt1").length, 3, "마지막 목요일은 종료일 뒤");
  app.retimeSeries("mt1", D(tue, 14), D(tue, 15)); assert.deepEqual(slots("mt1"), old);
});

test("길이를 늘리면 따로 옮겨 둔 회차가 부딪히는지도 알려 준다", () => {
  reset(); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15)); const w = A(WED, 7);
  app.moveOccurrence(app.occurrencesOf("mt1")[1], D(w, 13), D(w, 14));
  state.events.one = { title: "세미나", type: "seminar", start: D(w, 14), end: D(w, 15), participants: { m3: true }, ts: 1 };
  onBoard(MON); assert.deepEqual((app.pzLen("mt1", 60), app.pendClash("mt1")), []);
  app.pzLen("mt1", 120); assert.deepEqual(app.pendClash("mt1").map(([s]) => s), [D(w, 13)]);
  /* 옮겨 둔 바로 그 시각으로 매주 자리를 놓아도 */
  state.batch.pend = {}; app.batchView(); state.events.one.start = D(w, 13); app.pzPut("mt1", D(WED, 13), D(WED, 14));
  assert.deepEqual(app.pendClash("mt1").map(([s]) => s), [D(w, 13)]);
});

test("반복을 바꿔 지워진 회차를 되살릴 때, 그 사이 바뀐 길이를 따른다", () => {
  reset({ recur: { freq: "weekly", interval: 1, until: A(MON, 28) } }); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15));
  const old = slots("mt1"); state.mtDraft = { id: "mt1", ...state.meetings.mt1, recur: "w2", recurOpen: false, recurUntil: A(MON, 28) };
  app.saveMeetingDraft(); assert.equal(slots("mt1").length, 3);
  const l = app.occurrencesOf("mt1"); state.meetings.mt1 = { ...state.meetings.mt1, durationMin: 90 };                 // 다른 조정자가 길이를 늘렸다
  l.forEach((id) => { state.events[id] = { ...state.events[id], end: Number(state.events[id].start) + 90 * 60000 }; });
  app.runUndo(); assert.deepEqual(slots("mt1"), old);
  assert.deepEqual(app.occurrencesOf("mt1").map(minutes), [90, 90, 90, 90, 90]);
});

test("한 번만 하는 미팅은 시간표에서 옮겨도 '이 주만'이 아니다", () => {
  reset({ recur: null }); app.confirmMeeting("mt1", D(MON, 14), D(MON, 15)); const [id] = app.occurrencesOf("mt1");
  assert.doesNotMatch(said(() => app.moveOccurrence(id, D(WED, 10), D(WED, 11))), /이 회차만/);
  assert.equal(state.events[id].moved, undefined);
});

test("시험용 DB도 Firebase가 거절할 저장은 거절한다", () => {
  reset();
  assert.throws(() => app.FB.update("vgi/events", { a: { x: 1 }, "a/y": 2 }), /부모와 자식/);
  assert.throws(() => app.FB.update("vgi/events", { a: { x: undefined } }), /저장할 수 없는 값/);
  assert.throws(() => app.FB.set("vgi/events/a", { start: NaN }), /저장할 수 없는 값/);
  assert.throws(() => app.FB.set("vgi/events/a", { "b.c": 1 }), /못 쓰는 키/);
  assert.doesNotThrow(() => app.FB.update("vgi/events", { "a/x": 1, "a/y": null, ab: { z: 1 } }));
});

/* 알림과 그 단추 — 단추를 누르면 그 일이 된다 */
const pressed = (fn) => { const mk = document.createElement, got = []; document.createElement = (t) => { const e = mk(t); e.addEventListener = (k, f) => { if (k === "click") e.onclick = f; }; got.push(e); return e; }; try { fn(); } finally { document.createElement = mk; }
  const say = got.filter((e) => e.textContent && !e.onclick).pop()?.textContent || "", btn = got.filter((e) => e.onclick && e.textContent !== "되돌리기").pop(); return { say, label: btn?.textContent || "", press: () => btn.onclick() }; };

test("이미 한 회차를 끌어 '매주'를 눌러도 그 기록은 남고, 보드처럼 다음 회차부터 바뀐다", () => {
  tuesday(); clock(NOON, () => {
    const id = app.occurrencesOf("mt1")[0], t = pressed(() => app.moveOccurrence(id, D(THU, 14), D(THU, 15)));
    assert.equal(t.label, `${app.fromWeek(D(A(THU, 7), 14))} 매주`); assert.match(pressed(() => t.press()).say, new RegExp(`${app.fromWeek(D(A(THU, 7), 14))} 매주 목 14:00`));
  });
  assert.deepEqual(slots("mt1").slice(0, 3), [D(TUE, 10), D(A(THU, 7), 14), D(A(THU, 14), 14)]); oncePerWeek("mt1");
  /* 다음 주 자리로 끌었으면 그 주부터 — 끌던 기록을 옮기지 않고 그 주 회차를 옮긴다 */
  tuesday(); clock(NOON, () => app.moveSeriesFrom("mt1", app.occurrencesOf("mt1")[0], D(A(THU, 7), 14), D(A(THU, 7), 15)));
  assert.deepEqual(slots("mt1").slice(0, 3), [D(TUE, 10), D(A(THU, 7), 14), D(A(THU, 14), 14)]);
  /* 시간 변경 줄에도 실제로 바뀌기 시작하는 주를 적는다 */
  tuesday(); clock(NOON, () => { app.openCalEdit(app.occurrencesOf("mt1")[0], "move"); assert.match(textOf(app.viewCalEditBar()), new RegExp(`${app.fromWeek(D(A(MON, 7), 0))} 매주`)); });
});

test("다른 주의 회차를 이미 연 주로 끌어와 '매주'를 눌러도 한 주에 한 번이다 — 그 기록은 두고 다음 회차부터", () => {
  const W2 = { ...OPEN, interval: 2 }, at = (id) => Number(state.events[id].start);
  const pull = (o = {}, now = NOON) => { tuesday({ recur: o.recur || OPEN }); return clock(now, () => { const id = app.occurrencesOf("mt1")[o.i || 1]; o.first?.(id); const t = pressed(() => app.moveOccurrence(id, D(THU, 14), D(THU, 15))); if (t.label) t.press(); oncePerWeek("mt1"); return t.label; }); };
  const from = (n, k = "매주") => `${app.fromWeek(D(A(THU, n), 14))} ${k}`, thu = (...l) => l.map((n) => D(A(THU, n), 14));
  /* 이번 주 화요일에 이미 했다 */
  assert.equal(pull(), from(7)); assert.deepEqual(slots("mt1").slice(0, 3), [D(TUE, 10), ...thu(7, 14)]);
  assert.equal(pull({ i: 3 }), from(7), "몇 주 뒤 회차를 끌어와도 같다"); assert.deepEqual(slots("mt1").slice(0, 4), [D(TUE, 10), ...thu(7, 14, 21)]);
  assert.equal(pull({ recur: W2 }), from(14, "격주")); assert.deepEqual(slots("mt1").slice(0, 3), [D(TUE, 10), ...thu(14, 28)]);
  /* 끌어온 회차가 따로 옮겨 둔 것이라도 그 주부터 */
  [[OPEN, 7, "매주"], [W2, 14, "격주"]].forEach(([recur, n, k]) => { assert.equal(pull({ recur, first: (id) => app.moveOccurrence(id, D(A(FRI, n), 9), D(A(FRI, n), 10)) }), from(n, k)); assert.deepEqual(slots("mt1").slice(0, 3), [D(TUE, 10), ...thu(n, 2 * n)]); assert.ok(app.occurrencesOf("mt1").every((id) => !state.events[id].moved)); });
  /* 이번 주 것이 아직 남았으면 그것을 옮기므로 이번 주부터 */
  assert.equal(pull({}, D(MON, 8)), "이번 주부터 매주"); assert.deepEqual(slots("mt1").slice(0, 3), thu(0, 7, 14));
  /* 다음 회차가 종료일 뒤면 '매주'가 없고, 시간표에서 고칠 때도 자리가 없는 까닭을 말한다 */
  assert.equal(pull({ recur: { freq: "weekly", interval: 1, until: A(MON, 9) } }), "");
  clock(NOON, () => { app.runUndo(); app.openCalEdit(app.occurrencesOf("mt1")[1], "move"); state.batch.week = MON; state.batch.single.scope = "series"; assert.match(app.pzWhy("mt1", D(THU, 14), D(THU, 15)), /에 끝나는 미팅/); });
  /* 시간 변경 줄도 보고 있는 주를 보고 말한다 */
  tuesday(); clock(NOON, () => { app.openCalEdit(app.occurrencesOf("mt1")[2], "move"); const bar = (w) => { state.batch.week = w; return textOf(app.viewCalEditBar()); }; assert.match(bar(MON), new RegExp(from(7))); assert.match(bar(A(MON, 7)), new RegExp(from(7))); assert.match(bar(A(MON, 14)), new RegExp(from(14))); });
});

test("종료일 뒤로는 매주 자리를 옮기지 않는다", () => {
  reset({ recur: { freq: "weekly", interval: 1, until: A(MON, 9) } }); app.confirmMeeting("mt1", D(TUE, 10), D(TUE, 11)); const old = slots("mt1"), id = app.occurrencesOf("mt1")[1];
  assert.match(said(() => app.moveSeriesFrom("mt1", id, D(A(FRI, 7), 10), D(A(FRI, 7), 11))), /에 끝나는 미팅이라 남은 회차가 없습니다/); assert.deepEqual(slots("mt1"), old);
  /* 이 주만 옮기는 것은 되고, '매주' 단추는 없다 */
  assert.equal(pressed(() => app.moveOccurrence(id, D(A(FRI, 7), 10), D(A(FRI, 7), 11))).label, "");
});

test("맞바꾸기는 격주를 격주라고 하고, '매주'로 골랐는데 못 했으면 까닭을 말한다", () => {
  const two = (ra, rb) => { reset(); state.meetings.mt1 = weeklyMt({ title: "젊은 모임", participants: { m1: true }, recurrence: ra }); state.meetings.mt2 = weeklyMt({ title: "나", participants: { m2: true }, recurrence: rb, ts: 2 });
    app.confirmMeeting("mt1", D(TUE, 10), D(TUE, 11)); app.confirmMeeting("mt2", D(THU, 14), D(THU, 15)); return [app.occurrencesOf("mt1")[0], app.occurrencesOf("mt2")[0]]; }, W2 = { ...OPEN, interval: 2 };
  let [a, b] = two(W2, W2), t = pressed(() => app.swapOccurrence(a, b)); assert.match(t.label, / 격주$/); assert.match(pressed(() => t.press()).say, /부터 격주 젊은 모임 목 14:00~15:00, 나 화 10:00~11:00/);
  [a, b] = two(W2, OPEN); t = pressed(() => app.swapOccurrence(a, b)); assert.match(pressed(() => t.press()).say, /부터 젊은 모임 격주 목 14:00~15:00, 나 매주 화 10:00~11:00/);
  /* 종료일 때문에 */
  [a, b] = two({ freq: "weekly", interval: 1, until: A(MON, 2) }, OPEN); app.openCalEdit(a, "move"); state.batch.single.scope = "series";
  assert.match(said(() => app.pzSwap(b)), /이 회차만 바꿨습니다\. \d+\/\d+에 끝나는 미팅이라 그 뒤는 그대로입니다/); assert.equal(slots("mt2")[1], D(A(THU, 7), 14));
  /* 다른 주로 옮겨 둔 회차와 바꾸면 '매주'가 없다 — 시작하는 주가 어긋나 그 사이에 겹친다 */
  [a, b] = two(OPEN, OPEN); app.moveOccurrence(a, D(A(MON, 7), 12), D(A(MON, 7), 13)); assert.ok(!app.canSwapSeries(a, b)); assert.equal(pressed(() => app.swapOccurrence(a, b)).label, "");
});

test("옮긴 것을 되돌릴 주에 그 사이 다른 회차가 생겼으면 되돌리지 않는다", () => {
  const twin = (d) => { state.events.tw = { ...state.events[app.occurrencesOf("mt1")[2]], start: D(d, 16), end: D(d, 17), seriesDate: d }; };
  tuesday(); const id = app.occurrencesOf("mt1")[1]; clock(D(MON, 8), () => app.moveOccurrence(id, D(A(WED, 14), 9), D(A(WED, 14), 10)));
  twin(A(TUE, 7)); assert.match(said(() => app.runUndo()), /되돌리지 않았습니다/); assert.equal(Number(state.events[id].start), D(A(WED, 14), 9));
  delete state.events.tw; clock(D(MON, 8), () => app.moveOccurrence(id, D(A(FRI, 14), 9), D(A(FRI, 14), 10))); app.runUndo(); assert.equal(Number(state.events[id].start), D(A(WED, 14), 9), "둘이 아니면 되돌린다");
});

/* ---- 반복과 종료일을 바꿀 때 ---- */
const show = (id = "mt1") => app.occurrencesOf(id).map((k) => { const e = state.events[k]; return `${e.extra ? "+" : ""}${Math.round((D(ds(new Date(Number(e.start))), 12) - D(MON, 12)) / 86400000)}${e.moved ? `*${Math.round((D(app.occWk(e), 12) - D(MON, 12)) / 86400000)}` : ""}${app.isLive(e) ? "" : "x"}`; });      // 다음 주 월요일에서 며칠 뒤 · *원래 주
const start = (recur, day = TUE, now = D(MON, 8)) => { reset({ recur }); clock(now, () => app.confirmMeeting("mt1", D(day, 10), D(day, 11))); }, until = (n) => ({ freq: "weekly", interval: 1, until: A(MON, n) }), W2 = { ...OPEN, interval: 2 };
const nth = (i) => app.occurrencesOf("mt1")[i], at8 = (fn) => clock(D(MON, 8), fn);

test("'계속' 미팅에서 장소만 고치면 회차가 지워지지 않는다", () => {
  /* 요일을 금요일로 옮기면 마지막 회차가 넉 달보다 며칠 뒤에 있다 */
  start(OPEN); at8(() => { app.moveSeriesFrom("mt1", nth(1), D(A(FRI, 7), 15), D(A(FRI, 7), 16)); const n = show().length; assert.equal(edit({ location: "302호" }), "", "묻지 않는다"); assert.equal(show().length, n); });
  /* 일부러 종료일 뒤에 둔 회차도 */
  start(until(9)); at8(() => { app.moveOccurrence(nth(1), D(A(TUE, 14), 10), D(A(TUE, 14), 11)); app.addOccurrence("mt1", D(A(THU, 14), 15), D(A(THU, 14), 16)); assert.equal(edit({ location: "302호" }), ""); assert.deepEqual(show(), ["1", "15*7", "+17"]);
    /* 종료일을 당기면 그때는 묻고 지운다 */
    assert.match(edit({ recurUntil: A(MON, 8) }), /회차 2개가 없어집니다\n\d+\/\d+ 뒤에 잡혀 있던 회차입니다/); assert.deepEqual(show(), ["1"]); });
});

test("종료일이 있던 미팅도 종료일을 없애면 빈 주 없이 이어진다", () => {
  /* 전에 '계속'이던 미팅을 내려서 종료일을 두고 다시 놓았다 */
  start(OPEN); at8(() => { app.unconfirmMeeting("mt1"); state.meetings.mt1.recurrence = { ...state.meetings.mt1.recurrence, until: A(MON, 14), open: false }; app.confirmMeeting("mt1", D(THU, 10), D(THU, 11)); assert.deepEqual(show(), ["3", "10"]); edit({ recurOpen: true }); });
  assert.deepEqual(show().slice(0, 5), ["3", "10", "17", "24", "31"]); assert.ok(show().length > 14);
  /* 마지막 회차를 지웠으면 장소를 고쳐도 되살아나지 않는다 */
  start(until(28)); at8(() => { const l = app.occurrencesOf("mt1"); app.deleteOccurrence(l[l.length - 1]); const was = show(); edit({ location: "302호" }); assert.deepEqual(show(), was); });
  /* 종료일 뒤에 한 번 더 잡아 두었어도 그 앞 주가 비지 않는다 */
  start(until(9)); at8(() => { app.addOccurrence("mt1", D(A(THU, 35), 15), D(A(THU, 35), 16)); delete state.meetings.mt1.recurrence.filledUntil; app.openAllSeries(); }); assert.deepEqual(show().slice(0, 5), ["1", "8", "15", "22", "29"]);
});

test("끝난 미팅을 다시 이으면 지금 뒤의 회차만 생긴다", () => {
  const go = [["계속", () => edit({ recurOpen: true })], ["종료일 늘리기", () => edit({ recurUntil: A(MON, 40) })], ["종료일 없애기", () => app.openAllSeries()]];
  go.forEach(([say, fn]) => { start(until(3)); clock(D(A(WED, 14), 12), fn); assert.deepEqual(show().slice(0, 3), ["1", "22", "29"], say); });
  /* 앱을 오래 안 열었을 때 지난 주를 채우는 것은 그대로 */
  start(OPEN); const l = app.occurrencesOf("mt1"); l.slice(2).forEach((id) => delete state.events[id]); state.meetings.mt1.recurrence.filledUntil = A(MON, 13); clock(D(A(WED, 21), 12), () => app.topUpOpenSeries()); assert.deepEqual(show().slice(0, 4), ["1", "8", "15", "22"]);
});

test("반복을 바꿀 때 따로 옮겨 둔 회차는 한 주에 하나가 되게 센다", () => {
  /* 격주 → 매주: 쉬는 주로 옮겨 둔 회차는 그 주의 회차가 되고, 원래 주에는 새로 생긴다 */
  start(W2); at8(() => { app.moveOccurrence(nth(1), D(A(THU, 21), 13), D(A(THU, 21), 14)); edit({ recur: "w1" }); }); assert.deepEqual(show().slice(0, 5), ["1", "8", "15", "24*21", "29"]); oncePerWeek("mt1");
  assert.equal(state.events[nth(3)].home.start, D(A(TUE, 21), 10), "돌아갈 자리는 이 주의 매주 자리");
  start(W2); at8(() => { app.moveOccurrence(nth(1), D(A(TUE, 21), 10), D(A(TUE, 21), 11)); edit({ recur: "w1" }); }); assert.deepEqual(show().slice(0, 5), ["1", "8", "15", "22", "29"], "평소 시각과 같으면 옮긴 표시도 뗀다");
  /* 매주 → 격주: 옮겨 둔 회차가 제 주 몫을 한다 — 옛 자리에 또 생기지 않고, 지워지지도 않는다 */
  start(OPEN); at8(() => { app.moveOccurrence(nth(2), D(THU, 14), D(THU, 15)); edit({ recur: "w2" }); }); assert.deepEqual(show().slice(0, 3), ["1", "3*14", "29"]); oncePerWeek("mt1");
  start(OPEN); at8(() => { app.moveOccurrence(nth(2), D(A(THU, 21), 11), D(A(THU, 21), 12)); edit({ recur: "w2" }); }); assert.deepEqual(show().slice(0, 3), ["1", "24*14", "29"]);
  /* 당겨서 이미 한 주에도 새로 만들지 않는다 */
  start(W2); at8(() => app.moveOccurrence(nth(2), D(WED, 9), D(WED, 10))); clock(NOON, () => edit({ recur: "w1" })); assert.deepEqual(show().slice(0, 6), ["1", "2*28", "8", "15", "22", "36"]);
  /* 한 번만으로 바꾸면 옮긴 회차도 그냥 그 회차다 */
  start(OPEN, TUE); at8(() => { app.moveOccurrence(nth(0), D(FRI, 15), D(FRI, 16)); edit({ recur: "" }); }); assert.deepEqual(show(), ["4"]);
});

test("반복과 종료일을 같이 바꾸면 종료일 뒤에는 만들지도 남기지도 않고, 까닭을 나눠 말한다", () => {
  start(OPEN); let say; clock(NOON, () => { say = edit({ recur: "w2", recurOpen: false, recurUntil: A(MON, 6) }); }); assert.deepEqual(show(), ["1"]); assert.match(say, /^앞으로의 회차 \d+개가 없어집니다\n\d+\/\d+ 뒤에 잡혀 있던 회차입니다\.$/);
  start(OPEN); at8(() => { say = edit({ recur: "w2", recurOpen: false, recurUntil: A(MON, 20) }); }); assert.deepEqual(show(), ["1", "15"]); assert.match(say, /회차부터 한 주씩 건너뜁니다\.\n그중 \d+개는 \d+\/\d+ 뒤에 잡혀 있던 회차입니다/);
  start(W2); at8(() => { say = edit({ recur: "w1", recurOpen: false, recurUntil: A(MON, 9) }); }); assert.deepEqual(show(), ["1", "8"]); assert.doesNotMatch(say, /건너뜁니다/);
  /* 다 끝난 반복 — 한 번만으로 바꾸거나 간격만 바꿔도 새로 생기지 않는다 */
  ["", "w2"].forEach((recur) => { start(until(3)); clock(D(A(WED, 7), 12), () => edit({ recur })); assert.deepEqual(show(), ["1"], recur); });
  /* 취소해 둔 앞 주는 취소인 채로 남는다 */
  start(OPEN); at8(() => { app.setOccCancel(nth(0), true, true); edit({ recur: "w2" }); }); assert.deepEqual(show().slice(0, 3), ["1x", "8", "22"]);
});

test("종료일을 첫 회차보다 앞으로 당기면 시간 없는 블록으로 돌아가고, 다시 놓으면 빈 주가 없다", () => {
  reset({ recur: OPEN }); at8(() => { app.confirmMeeting("mt1", D(A(TUE, 42), 10), D(A(TUE, 42), 11)); assert.match(edit({ recurOpen: false, recurUntil: A(MON, 25) }), /뒤에 잡혀 있던/); });
  assert.deepEqual([show(), state.meetings.mt1.status, state.meetings.mt1.confirmedStart, state.meetings.mt1.recurrence.filledUntil], [[], "planning", undefined, undefined]);
  at8(() => { onBoard(MON); drop(WED, 14); app.applyBatch(); }); assert.deepEqual(show(), ["2", "9", "16", "23"]);
  /* 되돌리면 처음 모습 */
  reset({ recur: OPEN }); at8(() => { app.confirmMeeting("mt1", D(A(TUE, 42), 10), D(A(TUE, 42), 11)); const was = show(), m = JSON.stringify(app.recurKey(state.meetings.mt1)); edit({ recurOpen: false, recurUntil: A(MON, 25) }); app.runUndo(); assert.deepEqual(show(), was); assert.equal(state.meetings.mt1.status, "confirmed"); assert.ok(app.isOpenRecur(state.meetings.mt1), m); });
});

test("몇 주 뒤 회차를 당겨서 한 미팅을 내렸다가 다시 놓으면 그 주는 건너뛴다", () => {
  start(OPEN); at8(() => app.moveOccurrence(nth(2), D(WED, 9), D(WED, 10)));
  clock(D(A(MON, 7), 8), () => { onBoard(A(MON, 7)); app.pzTake("mt1"); app.applyBatch(); drop(A(WED, 7), 10); app.applyBatch(); }); assert.deepEqual(show().slice(0, 5), ["1", "2*14", "9", "23", "30"]); oncePerWeek("mt1");
});

test("하던 격주를 매주로 바꾸면 쉬던 다음 주부터 열린다", () => {
  start(W2); clock(NOON, () => edit({ recur: "w1" })); assert.deepEqual(show().slice(0, 4), ["1", "8", "15", "22"]);
  /* 아직 시작 전이면 시작하기로 한 주부터 */
  start(W2, A(TUE, 14)); at8(() => edit({ recur: "w1" })); assert.deepEqual(show().slice(0, 3), ["15", "22", "29"]);
  /* 다음 회차를 취소해 둔 채로 바꿔도 그 뒤 주가 비지 않는다 */
  start(W2); clock(NOON, () => { app.setOccCancel(nth(1), true, true); edit({ recur: "w1" }); }); assert.deepEqual(show().slice(0, 4), ["1", "8", "15x", "22"]);
});

test("전에 남은 '만들어 둔 날'이 종료일보다 뒤여도, 종료일을 없애면 빈 주가 없다", () => {
  [() => edit({ recurOpen: true }), () => app.openAllSeries(), () => edit({ recurUntil: A(MON, 60) })].forEach((go) => {
    start(until(9)); state.meetings.mt1.recurrence.filledUntil = A(MON, 50); at8(go); assert.deepEqual(show().slice(0, 8), ["1", "8", "15", "22", "29", "36", "43", "50"]);
  });
});

test("뒤 주부터 자리를 바꾼 격주 미팅의 시작을 앞으로 당겨도 그 사이가 비지 않는다", () => {
  start(W2, A(THU, 21)); at8(() => { app.moveSeriesFrom("mt1", nth(2), D(A(MON, 42), 10), D(A(MON, 42), 11)); app.retimeSeries("mt1", D(FRI, 20), D(FRI, 21)); });
  assert.deepEqual(show().slice(0, 4), ["4", "18", "32", "46"]); oncePerWeek("mt1");
});

/* ---- 보드는 그 주에 실제로 열리는 미팅만 ---- */
test("회차를 만들어 둔 주인데 그 주 회차가 없으면 블록도, 남은 블록도 없고 자리를 막지 않는다", () => {
  const at = (n) => { onBoard(A(MON, n)); return [state.batch.placed.mt1?.s, app.pzLeft("mt1")]; };
  /* 다른 주로 옮긴 주, 지운 주, 아직 시작 전인 주 */
  start(OPEN); at8(() => { app.moveOccurrence(nth(1), D(A(THU, 14), 15), D(A(THU, 14), 16)); app.deleteOccurrence(nth(4)); }); clock(D(MON, 8), () => { assert.deepEqual(at(7), [undefined, false]); assert.deepEqual(at(28), [undefined, false]); assert.deepEqual(at(35), [D(A(TUE, 35), 10), false]); });
  state.meetings.mt2 = { ...state.meetings.mt1, title: "나", status: "planning", ts: 2 }; at8(() => { onBoard(A(MON, 7)); assert.equal(app.pzWhy("mt2", D(A(TUE, 7), 10), D(A(TUE, 7), 11)), ""); app.autoPlace(); assert.ok(!state.batch.pend.mt1, "자동 배치도 건드리지 않는다"); });
  start(OPEN, A(TUE, 21)); at8(() => { assert.deepEqual(at(0), [undefined, false]); assert.deepEqual(at(21)[0], D(A(TUE, 21), 10)); });
  /* 회차를 아직 안 만든 뒤 주는 매주 자리로 */
  start(OPEN); at8(() => assert.deepEqual(at(7 * 40), [D(A(TUE, 280), 10), false]));
  /* 당겨서 이미 한 주에는 당긴 시각이 아니라 아무것도 없다 */
  start(OPEN); at8(() => app.moveOccurrence(nth(1), D(WED, 15), D(WED, 16))); clock(D(FRI, 9), () => assert.deepEqual(at(7), [undefined, false]));
});

test("주말에 하는 미팅은 보드의 남은 블록이 아니다", () => {
  const sat = A(MON, 5); start(OPEN, sat); at8(() => { [0, 7, 7 * 40].forEach((n) => { onBoard(A(MON, n)); assert.deepEqual([state.batch.placed.mt1, app.pzLeft("mt1")], [undefined, false]); }); const was = slots("mt1"); app.autoPlace(); assert.deepEqual([state.batch.pend, slots("mt1")], [{}, was]); });
});

test("적용하기 전에도 뒤 주는 적용한 모습 그대로 — 쉬는 주, 따로 옮긴 주, 지운 주", () => {
  start(OPEN); at8(() => { app.setOccCancel(nth(2), true, true); app.moveOccurrence(nth(3), D(A(WED, 21), 9), D(A(WED, 21), 10)); app.deleteOccurrence(nth(4)); onBoard(MON); drop(THU, 14); });
  const look = () => [7, 14, 21, 28, 35].map((n) => { app.batchGoWeek(A(MON, n)); const p = state.batch.placed.mt1; return p ? [p.s, !!p.off] : null; }), was = at8(look), before = JSON.stringify([state.events, state.meetings]);
  assert.deepEqual(was, [[D(A(THU, 7), 14), false], [D(A(THU, 14), 14), true], [D(A(WED, 21), 9), false], null, [D(A(THU, 35), 14), false]]); at8(look); assert.equal(JSON.stringify([state.events, state.meetings]), before, "보기만 했으니 아무것도 바뀌지 않는다");
  at8(() => { app.batchGoWeek(A(MON, 21)); assert.doesNotMatch(app.viewPuzzleGrid(), /class="new"/, "바뀌지 않는 주에는 '옮김'이 없다"); app.batchGoWeek(A(MON, 7)); assert.match(app.viewPuzzleGrid(), /class="new">옮김/); app.applyBatch(); assert.deepEqual(look(), was); });
});

test("보드에서 바꿔 둔 길이는 이름만 고쳐도 남고, 창에서 길이를 고치면 그 길이가 된다", () => {
  start(OPEN); const len = () => { const x = state.batch.pend.mt1; return x && (x.e - x.s) / 60000; };
  at8(() => { onBoard(A(MON, 7)); app.pzLen("mt1", 90); edit({ title: "새 이름" }); assert.equal(len(), 90); app.applyBatch(); assert.deepEqual([minutes(nth(0)), minutes(nth(1)), minutes(nth(2))], [60, 90, 90]); });
  start(OPEN); at8(() => { onBoard(A(MON, 7)); drop(A(THU, 7), 14); edit({ durationMin: 30 }); assert.equal(len(), 30); });
  /* 뒤 주부터 옮겨 둔 미팅의 길이를 앞 주에서 바꿔도 시작 주와 시각은 그대로 */
  start(OPEN); at8(() => { onBoard(A(MON, 14)); drop(A(THU, 14), 14); app.batchGoWeek(MON); assert.match(said(() => app.pzLen("mt1", 90)), /부터 90분입니다/); assert.deepEqual([state.batch.pend.mt1.wk, state.batch.pend.mt1.s, len()], [A(MON, 14), D(A(THU, 14), 14), 90]); });
  /* 내려 둔 미팅의 길이는 다시 놓은 뒤에 */
  start(OPEN); at8(() => { onBoard(MON); app.pzTake("mt1"); assert.match(said(() => app.pzLen("mt1", 30)), /놓은 뒤에 길이를 바꿀 수 있습니다/); assert.deepEqual(state.batch.pend.mt1, { drop: true }); });
  /* 못 두게 된 까닭을 그대로 말한다 */
  reset({ recur: null }); at8(() => { onBoard(MON); drop(TUE, 13); }); assert.match(clock(D(TUE, 15), () => said(() => app.pzLen("mt1", 30))), /이미 지나서/);
});

test("놓아 둔 뒤 종료일을 그 앞으로 당기면 놓아 둔 것을 빼고 그렇다고 말한다", () => {
  start(OPEN); at8(() => { onBoard(A(MON, 21)); drop(A(THU, 21), 14); app.batchGoWeek(MON); assert.match(said(() => edit({ recurOpen: false, recurUntil: A(MON, 9) })), /놓아 둔 자리는 \d+\/\d+ 뒤라 뺐습니다/); assert.deepEqual(state.batch.pend, {}); assert.deepEqual(show(), ["1", "8"]); });
});

/* ---- 되돌리기 — 그 사이 다른 조정자가 바꾼 것 ---- */
/* 다른 조정자가 한 일 — 내 되돌리기 목록에는 남지 않는다 */
const other = (fn) => { fn(); const ev = structuredClone(state.events), mt = structuredClone(state.meetings); app.runUndo(); state.events = ev; state.meetings = mt; };
const all = () => JSON.stringify([state.events, state.meetings, state.rotations || {}]);
const refused = (say) => { const was = all(); assert.match(said(() => app.runUndo()), /되돌리지 않았습니다/, say); assert.equal(all(), was, `${say} — 아무것도 바뀌지 않는다`); };

test("내리거나 확정하거나 적용한 뒤 다른 조정자가 반복이나 종료일을 바꿨으면 되돌리지 않는다", () => {
  const kinds = { 격주: { recur: "w2" }, 종료일: { recurOpen: false, recurUntil: A(MON, 9) }, "한 번만": { recur: "" } };
  Object.entries(kinds).forEach(([k, o]) => { start(OPEN); at8(() => { app.unconfirmMeeting("mt1"); other(() => edit(o)); refused(`내리기 → ${k}`); }); });
  start(W2); at8(() => { other(() => edit({ recur: "w1" })); refused("확정 → 매주"); });
  start(W2); at8(() => { onBoard(A(MON, 7)); drop(A(WED, 7), 14); app.applyBatch(); other(() => edit({ recur: "w1" })); refused("적용 → 매주"); });
  /* 이름만 바뀌었으면 되돌리고 새 이름은 남는다 */
  start(OPEN); at8(() => { const was = show(); app.unconfirmMeeting("mt1"); other(() => edit({ title: "새 이름" })); app.runUndo(); assert.deepEqual([show(), state.meetings.mt1.title, state.events[nth(3)].title], [was, "새 이름", "새 이름"]); });
});

test("회차 하나를 지운 뒤 내리거나 반복이나 매주 자리가 바뀌었으면 되살리지 않는다", () => {
  const go = { 내리기: () => app.unconfirmMeeting("mt1"), 격주: () => edit({ recur: "w2" }), 종료일: () => edit({ recurOpen: false, recurUntil: A(MON, 5) }), "한 번만": () => edit({ recur: "" }), "매주 자리": () => app.moveSeriesFrom("mt1", nth(1), D(A(THU, 14), 15), D(A(THU, 14), 16)) };
  Object.entries(go).forEach(([k, fn]) => { start(OPEN); at8(() => { app.deleteOccurrence(nth(1)); other(fn); refused(k); }); });
  start(OPEN); at8(() => { const was = show(); app.deleteOccurrence(nth(1)); other(() => edit({ title: "새 이름" })); app.runUndo(); assert.deepEqual(show(), was, "이름만 바뀌었으면 되살린다"); });
});

test("매주 자리를 옮긴 뒤 다른 조정자가 또 옮겼으면 되돌렸다고 하지 않는다", () => {
  const again = () => other(() => app.moveSeriesFrom("mt1", nth(1), D(A(FRI, 7), 16), D(A(FRI, 7), 17)));
  start(OPEN); at8(() => { app.moveSeriesFrom("mt1", nth(1), D(A(THU, 7), 15), D(A(THU, 7), 16)); again(); refused("시간표"); });
  start(OPEN); at8(() => { onBoard(A(MON, 7)); drop(A(THU, 7), 15); app.applyBatch(); again(); refused("보드"); assert.deepEqual(state.batch.pend, {}, "보드에 옛 자리가 되살아나지 않는다"); });
});

/* 회차마다 시각, 돌아갈 자리, 속한 주가 서로 맞나 */
const fits = (say) => Object.entries(state.events).forEach(([id, e]) => { assert.equal(!!e.moved, !!e.home, `${say} — 옮긴 회차만 돌아갈 자리가 있다`); assert.equal(e.seriesDate, ds(new Date(Number((e.home || e).start))), `${say} — 속한 날`); assert.ok(!e.moved || minutes(id) !== (e.home.end - e.home.start) / 60000 || e.start !== e.home.start, `${say} — 제자리면 옮긴 회차가 아니다`); assert.ok([60, 90].includes(minutes(id)), `${say} — 길이 ${minutes(id)}분`); });
/* 일정 창에서 고쳐 저장 */
const win = (id, over) => { const e = state.events[id], t = new Date(Number(e.start)), m = t.getHours() * 60 + t.getMinutes(), base = { title: e.title, type: e.type, start: Number(e.start), end: Number(e.end), participants: { ...e.participants }, leads: {}, projectId: "", location: e.location };
  state.evEdit = { id, ...structuredClone(base), date: ds(t), fromMin: m, toMin: m + minutes(id), base, ...over }; app.saveEventEdit(); };
const at = (id) => Number(state.events[id].start), hour = 3600000;

test("매주 자리를 바꾼 뒤 다른 조정자가 회차 하나를 따로 옮겼으면 — 되돌려도 그 시각은 남고, 옛 매주 자리의 회차가 된다", () => {
  const go = { 끌기: (id, t) => app.moveOccurrence(id, t, t + hour), 창: (id, t) => win(id, { date: ds(new Date(t)), fromMin: 9 * 60, toMin: 10 * 60 }) };
  /* 격주는 쉬는 주로 당겨서 — 주가 바뀌므로 어긋나면 어느 주는 비고 어느 주는 둘이 된다 */
  [[OPEN, 7, 7], [W2, 14, 7]].forEach(([recur, gap, to]) => Object.entries(go).forEach(([k, fn]) => { start(recur); at8(() => { const was = show(), id = nth(2), t = D(A(FRI, 2 * gap), 9);
    app.moveSeriesFrom("mt1", nth(1), D(A(THU, to), 14), D(A(THU, to), 15)); other(() => fn(id, t)); app.runUndo();
    fits(k); oncePerWeek("mt1"); assert.deepEqual([at(id), state.events[id].home], [t, { start: D(A(TUE, 2 * gap), 10), end: D(A(TUE, 2 * gap), 11) }], k);
    app.moveOccurrence(id, D(A(TUE, 2 * gap), 10), D(A(TUE, 2 * gap), 11)); assert.deepEqual(show(), was, `${k} — 제자리로 끌면 처음 모습`); }); }));
});

test("회차 하나를 옮긴 뒤 다른 조정자가 매주 자리를 바꿨으면 — 되돌리면 옛 자리가 아니라 새 매주 자리로 간다", () => {
  const T = D(A(FRI, 28), 9), go = { 끌기: (id) => app.moveOccurrence(id, T, T + hour), 창: (id) => win(id, { date: A(FRI, 28), fromMin: 9 * 60, toMin: 10 * 60 }),
    맞바꾸기: (id) => { state.events.x = { title: "세미나", type: "seminar", start: T, end: T + hour, participants: { m2: true }, leads: {}, projectId: "", location: "", ts: 1 }; app.swapOccurrence(id, "x"); } };
  [[OPEN, 7, 4], [W2, 14, 2]].forEach(([recur, gap, i]) => Object.entries(go).forEach(([k, fn]) => { let alone;
    const weekly = () => app.moveSeriesFrom("mt1", nth(1), D(A(THU, 7), 14), D(A(THU, 7), 15));
    start(recur); at8(() => { weekly(); alone = show(); });                                      // 매주 자리만 바꿨을 때
    start(recur); at8(() => { const id = nth(i); fn(id); assert.equal(at(id), T, k); other(weekly); app.runUndo(); delete state.events.x; fits(k); assert.deepEqual(show(), alone, `${k} ${gap}일마다`); }); }));
  /* 새 매주 자리가 종료일 뒤라 돌아갈 자리가 없으면 되돌리지 않는다 */
  start(until(9)); at8(() => { const id = nth(1); app.moveOccurrence(id, D(A(MON, 7), 9), D(A(MON, 7), 10)); other(() => app.moveSeriesFrom("mt1", nth(0), D(THU, 14), D(THU, 15))); refused("종료일 뒤"); });
});

test("두 조정자가 거의 같이 바꿔도 한 회차의 시각과 속한 주가 반씩 섞이지 않는다", () => {
  /* second는 first가 한 일을 못 본 채 썼고, 서버에는 first, second 순서로 닿았다 */
  const crossed = (first, second) => { const was = structuredClone([state.events, state.meetings]), db = app.FB, sent = [], spy = (k) => (p, v) => { sent.push([k, p, structuredClone(v)]); return db[k](p, v); };
    app.setDbStub({ ...db, update: spy("update"), set: spy("set"), remove: spy("remove") }); try { second(); } finally { app.setDbStub(db); }
    [state.events, state.meetings] = was; first(); sent.forEach(([k, p, v]) => db[k](p, v)); };
  const go = { 매주: () => app.moveSeriesFrom("mt1", nth(1), D(A(THU, 7), 14), D(A(THU, 7), 15)), "이 회차": () => app.moveOccurrence(nth(2), D(A(FRI, 14), 9), D(A(FRI, 14), 10)), "늘리기": () => win(nth(2), { toMin: 11 * 60 + 30 }), 길이: () => edit({ durationMin: 90 }), "앞 회차": () => app.moveOccurrence(nth(1), D(A(MON, 7), 16), D(A(MON, 7), 17)) };
  [OPEN, W2].forEach((recur) => Object.entries(go).forEach(([a, x]) => Object.entries(go).forEach(([b, y]) => { start(recur); at8(() => { crossed(x, y); fits(`${a} → ${b}`); if (recur === OPEN) oncePerWeek("mt1", `${a} → ${b}`); }); })));
  /* 이미 옮겨 둔 회차를 한 사람은 또 옮기고 한 사람은 매주 자리를 바꿨으면 둘 다 남는다 */
  const again = () => app.moveOccurrence(nth(2), D(A(MON, 14), 16), D(A(MON, 14), 17));
  [[go.매주, again], [again, go.매주]].forEach(([x, y], i) => { start(OPEN); at8(() => { const id = nth(2); app.moveOccurrence(id, D(A(FRI, 14), 9), D(A(FRI, 14), 10)); crossed(x, y); fits(`순서 ${i}`); assert.deepEqual([at(id), state.events[id].home.start], [D(A(MON, 14), 16), D(A(THU, 14), 14)]); }); });
});

test("격주의 쉬는 주가 엇갈리면 따로 옮겨 둔 회차의 차례도 같이 한 주 밀린다", () => {
  start(W2); at8(() => { const id = nth(2); app.moveOccurrence(id, D(A(FRI, 28), 9), D(A(FRI, 28), 10)); app.moveSeriesFrom("mt1", nth(1), D(A(THU, 7), 14), D(A(THU, 7), 15));
    assert.deepEqual([at(id), state.events[id].home.start], [D(A(FRI, 28), 9), D(A(THU, 35), 14)]); fits("엇갈림"); assert.deepEqual(weeksOf("mt1").sort().slice(0, 5), [0, 7, 21, 35, 49].map((n) => A(MON, n))); });
  /* 뒤로 미뤄 둔 이번 회차를 쉬는 주로 정하면 그 회차가 간다 — 미뤄 둔 것이 남고 하나 더 생기지 않는다 */
  start(W2); at8(() => { const id = nth(0); app.moveOccurrence(id, D(A(FRI, 7), 9), D(A(FRI, 7), 10)); app.moveSeriesFrom("mt1", id, D(A(WED, 7), 14), D(A(WED, 7), 15)); assert.deepEqual(slots("mt1").slice(0, 3), [7, 21, 35].map((n) => D(A(WED, n), 14))); fits("미뤄 둔 회차"); });
});

test("고친 이름이나 길이를 되돌리면 그 사이 생긴 회차에도 옛 이름과 길이가 들어간다", () => {
  start(OPEN); at8(() => { edit({ title: "새 이름", durationMin: 90 }); app.fillSeries("mt1", A(state.meetings.mt1.recurrence.filledUntil, 14)); const n = app.occurrencesOf("mt1").length; app.runUndo();
    assert.equal(app.occurrencesOf("mt1").length, n); app.occurrencesOf("mt1").forEach((id) => assert.deepEqual([state.events[id].title, minutes(id)], ["CE 위클리", 60])); });
  /* 미팅 길이를 바꾸면 따로 늘려 둔 회차도 돌아갈 자리는 새 길이다 */
  start(OPEN); at8(() => { const id = nth(1); win(id, { toMin: 12 * 60 }); edit({ durationMin: 90 }); assert.deepEqual([minutes(id), (state.events[id].home.end - state.events[id].home.start) / 60000], [120, 90]); });
});

test("창에서 다른 주로 옮긴 것도, 돌아갈 주에 그 사이 다른 회차가 생겼으면 되돌리지 않는다", () => {
  start(OPEN); at8(() => { const id = nth(1); win(id, { date: A(FRI, 14) }); state.events.tw = { ...structuredClone(state.events[nth(0)]), start: D(A(WED, 7), 16), end: D(A(WED, 7), 17), seriesDate: A(WED, 7) }; refused("둘이 된다"); });
  start(OPEN); at8(() => { const id = nth(1), was = show(); win(id, { date: A(FRI, 14) }); app.runUndo(); assert.deepEqual(show(), was); });
});

test("삭제를 묻는 동안 바뀐 것도 같이 지우고 그대로 되살린다", () => {
  /* 확인 창이 떠 있는 사이 다른 조정자가 한 일 */
  const asked = (meanwhile, fn) => { const was = globalThis.confirm; globalThis.confirm = () => { meanwhile(); return true; }; try { return fn(); } finally { globalThis.confirm = was; } };
  start(OPEN); at8(() => { let was; asked(() => { other(() => app.addOccurrence("mt1", D(FRI, 9), D(FRI, 10))); state.rotations = { mt1: { roster: { m1: 1 }, weeks: { [MON]: { who: { m1: 1 } } } } }; was = all(); }, () => app.deleteMeeting("mt1"));
    assert.deepEqual([Object.keys(state.events), state.meetings.mt1, state.rotations], [[], undefined, {}]); app.runUndo(); assert.deepEqual(JSON.parse(all()), JSON.parse(was)); state.rotations = {}; });
  start(OPEN); at8(() => { assert.match(asked(() => { delete state.meetings.mt1; state.events = {}; }, () => said(() => app.deleteMeeting("mt1"))), /그 사이 지워진 미팅입니다/); assert.doesNotThrow(() => app.runUndo()); });
});

test("바뀐 것 없이 저장하면 아무것도 쓰지 않고 그렇다고 말하며, 되돌리기는 그 앞의 일로 간다", () => {
  start(OPEN); at8(() => { app.setOccCancel(nth(1), true); const was = all(); assert.match(said(() => edit({})), /^바뀐 것이 없습니다$/); assert.equal(all(), was); app.runUndo(); assert.ok(app.isLive(state.events[nth(1)]), "취소한 것이 되돌아간다"); });
});

test("보드에서 내려 둔 미팅을 시간표에서 내렸다가 되돌리면 내려 둔 것도 그대로다", () => {
  start(OPEN); at8(() => { onBoard(MON); app.pzTake("mt1"); const was = show(); app.unconfirmMeeting("mt1"); app.runUndo(); assert.deepEqual([show(), state.batch.pend], [was, { mt1: { drop: true } }]); });
});

test("그 사이 지워진 회차나 미팅을 옮기거나 바꾸거나 더 잡으면 그렇다고 말한다", () => {
  start(OPEN); const id = nth(1); delete state.events[id];
  at8(() => { assert.match(said(() => app.moveOccurrence(id, D(THU, 14), D(THU, 15))), /그 사이 지워진 회차입니다/); assert.match(said(() => app.moveSeriesFrom("mt1", id, D(THU, 14), D(THU, 15))), /그 사이 지워진 회차입니다/); assert.equal(state.events[id], undefined, "반쪽으로 되살아나지 않는다"); });
  start(OPEN); at8(() => { app.openCalEdit(nth(0), "move"); const k = nth(1); delete state.events[k]; assert.match(said(() => app.pzSwap(k)), /그 사이 지워진 회차입니다/); assert.equal(state.batch, null, "고치던 창도 닫힌다"); });
  start(OPEN); delete state.meetings.mt1; at8(() => { const n = Object.keys(state.events).length; assert.match(said(() => app.addOccurrence("mt1", D(FRI, 9), D(FRI, 10))), /그 사이 지워진 미팅입니다/); assert.equal(Object.keys(state.events).length, n); });
});

test("취소한 주에 다른 회차가 생긴 뒤 다시 진행하면 더한 회차가 된다", () => {
  start(OPEN); at8(() => { const id = nth(1); app.setOccCancel(id, true, true); other(() => app.moveOccurrence(nth(2), D(A(FRI, 7), 9), D(A(FRI, 7), 10))); state.events[nth(2)].moved = false; delete state.events[nth(2)].seriesDate;
    assert.match(said(() => app.setOccCancel(id, false)), /더한 회차로 두었습니다/); assert.equal(state.events[id].extra, true); assert.equal(weeksOf("mt1").filter((w, i) => w === A(MON, 7) && !state.events[nth(i)].extra).length, 1);
    app.runUndo(); assert.deepEqual([state.events[id].status, state.events[id].extra], ["cancelled", undefined]); });
  /* 다른 회차가 없으면 원래 회차로 */
  start(OPEN); at8(() => { const id = nth(1); app.setOccCancel(id, true, true); assert.doesNotMatch(said(() => app.setOccCancel(id, false)), /더한 회차/); assert.deepEqual([state.events[id].status, state.events[id].extra], [undefined, undefined]); });
});

test("보드에서 집은 블록 — 지난 주이거나 종료일 뒤면 자리가 없는 까닭을 말한다", () => {
  start(until(9)); at8(() => { onBoard(A(MON, 14)); assert.match(textOf(app.viewPickCard("mt1")), new RegExp(`${Number(A(MON, 9).slice(5, 7))}/${Number(A(MON, 9).slice(8))}에 끝나는 미팅입니다`)); });
  reset({ recur: OPEN }); clock(D(A(MON, 7), 8), () => { onBoard(MON); assert.match(textOf(app.viewPickCard("mt1")), /이미 지난 주입니다/); });
});

test("회차가 하나도 안 바뀐 적용도 되돌리면 보드에 놓던 자리가 돌아온다", () => {
  start(OPEN); at8(() => { onBoard(MON); const l = app.occurrencesOf("mt1"), x = { mt1: { s: D(TUE, 10), e: D(TUE, 11), wk: MON } }; state.meetings.mt1.recurrence.filledUntil = ds(new Date(Number(state.events[l[l.length - 1]].start))); state.batch.pend = structuredClone(x); app.batchView();
    const was = show(); app.applyBatch(); assert.deepEqual([show(), state.batch.pend], [was, {}]); assert.match(said(() => app.runUndo()), /^되돌렸습니다/); assert.deepEqual(state.batch.pend, x); });
});
