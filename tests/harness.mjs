/* index.html 안의 <script type="module">을 그대로 뽑아 Node에서 돌린다.
   앱은 단일 HTML 파일이라 빌드가 없다 — 테스트도 같은 소스를 그대로 검증한다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/* 테스트에서 쓰는 것만 열어 둔다 (없는 이름이면 import 단계에서 바로 터진다) */
const EXPORTS = [
  "state", "FB",
  "confirmMeeting", "unconfirmMeeting", "moveOccurrence", "addOccurrence", "swapOccurrence",
  "setOccCancel", "deleteOccurrence", "occurrencesOf", "seriesStarts", "syncSeries",
  "memberBusy", "memberAway", "awayOf", "locationBusy", "calEventsByDate",
  "weekOf", "addDays", "recurKey", "isLive", "fmtDate",
  "viewCalendar", "viewCalWeek", "viewMeetings", "viewMeetingCard", "viewOccurrences",
  "doRender", "namesWithLead", "viewMeetingForm", "saveMeetingDraft", "viewEventModal", "isManager", "managerIds", "canEditAv", "viewMembers", "viewCalEditBar",
  /* 퍼즐 배치 보드 */
  "openBatch", "initBatch", "openWeekCancel", "weekOccurrences", "viewWeekCancelModal", "viewAvailability", "viewCalMonth", "openCalEdit", "applySingle", "moveSeriesFrom", "pzSwap", "pzDurOf", "pzTray", "pzSeed", "pzIgnoreSet", "pzCanPlace", "pzConflict",
  "batchDays", "batchDiff", "applyBatch", "batchGoWeek", "defaultBatchWeek", "retimeSeries", "pzPut", "pzTake", "pzRevert", "pzFrom", "pzLen", "pzDropWeek", "batchView", "pendN", "semAt", "semNow", "swapPlan", "pzSwapPlan", "toggleOcc", "seriesPlan", "usualOf", "evClash", "saveEventEdit", "saveException", "deleteMember", "leaveMeetings", "putSemester", "applyWeekCancel", "weekChanges", "runUndo", "snapSeries", "restoreSeries", "slotWhy", "deleteMeeting", "autoPlace", "solveBatch",
  "viewBatchCard", "viewPuzzleGrid", "mondayOf", "durChoices", "remapAvailability",
  "meetingHue", "meetingColor", "meetingColorPastel", "calSwitchMode",
  /* 종료일 없는 반복 */
  "openHorizon", "isOpenRecur", "fillSeries", "topUpOpenSeries", "openAllSeries", "fixedRecurIds",
  /* 리딩 그룹 로테이션 */
  "rgWeeks", "rgSeats", "rgRoster", "rgFill", "rgPlan", "rgClear", "rgPlace", "rgSkip", "rgUnskip", "rgReorder",
  "rgToggleRoster", "rgCursor", "rgCounts", "rgCandidates", "rgMtId", "rgSemId", "rgNextSemId", "rgNextSemDraft",
  "rgCreateSem", "rgPresentersOf", "rgText", "canEditPaper", "viewReading", "weekBlockHtml", "viewEvPop", "viewJump", "viewMeetingList", "layLanes", "gridBox", "pzStarts", "pzZones", "pzWhy", "batchSync", "endSingle", "presentersLabel", "placeOf", "okHex", "renderBody",
  /* 새 화면 — 찾기, 주소, 글로 복사, 내 시간, 창 */
  "calCount", "calText", "viewFind", "findItems", "parseDay", "hashOf", "readHash", "confCell", "blockPeople", "allDayRow", "pendClash", "pzDropMany", "pzFits", "pendRow",
  "viewPickCard", "viewLoad", "viewMeetingRow", "mtWhen", "rgMonths", "viewSemForm", "avRuns", "avPut", "avReplace", "avPrev", "avHits", "avSlots", "usualSlots", "viewExceptionModal", "viewSubscribeModal", "evClashHtml", "xHitsHtml",
  "calICS", "stageRow", "peopleField", "rgNo", "awayHits", "durTxt",
  "rgSplit", "rgSetSplit", "rgSetRank", "rgRankOf", "rgSeatGroup", "rgSlots", "confByDate", "confShown", "confToggle", "viewConfStrip",
  "pzLeft", "turnOf", "occWk", "atHome", "rgTalks", "rgWeekOf", "rgDrop", "rgSetRoster", "rgUpdate", "setMemberActive", "noteUndo", "viewXList", "fromWeek", "leadMap", "occTimeOf", "putPart", "addMember", "pzHeld", "pzRuns", "canSwapSeries", "myNextTalk",
];

function installDomStubs() {
  const el = () => ({
    innerHTML: "", value: "", scrollLeft: 0, scrollTop: 0, dataset: {}, style: {},
    classList: { add() {}, remove() {}, contains: () => false },
    querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
    appendChild() {}, remove() {}, scrollIntoView() {}, focus() {}, setAttribute() {},
  });
  const cache = {};
  globalThis.window = { addEventListener() {}, scrollY: 0, scrollTo() {} };
  globalThis.document = {
    getElementById: (id) => (cache[id] = cache[id] || el()),
    querySelectorAll: () => [],
    addEventListener() {},
    createElement: () => el(),
    body: { classList: { add() {}, remove() {}, contains: () => false }, style: {}, appendChild() {}, removeChild() {} },
    documentElement: {},
  };
  globalThis.location = { hash: "", origin: "http://localhost", pathname: "/index.html" };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.confirm = () => true;
  globalThis.alert = () => {};
}

export async function loadApp() {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const open = '<script type="module">';
  const i = html.indexOf(open);
  const j = html.indexOf("</script>", i);
  if (i < 0 || j < 0) throw new Error("index.html에서 모듈 스크립트를 찾지 못했습니다");
  let src = html.slice(i + open.length, j).trimEnd();
  if (!src.endsWith("start();")) throw new Error("모듈 끝의 start() 호출을 찾지 못했습니다");
  src = src.slice(0, -"start();".length);          // 앱 부팅은 하지 않는다
  src += `\nexport {${EXPORTS.join(",")}};\nexport function setDbStub(stub){ FB=stub; }\n`;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vgi-app-"));
  const file = path.join(dir, "app.mjs");
  fs.writeFileSync(file, src);
  installDomStubs();
  const app = await import(pathToFileURL(file).href);

  /* Firebase 대신 로컬 state에 곧바로 반영 (서버 에코 흉내) */
  const nodeFor = (p) => {
    const parts = p.replace(/^vgi\/?/, "").split("/").filter(Boolean);
    let cur = app.state;
    for (let k = 0; k < parts.length - 1; k++) cur = (cur[parts[k]] = cur[parts[k]] || {});
    return [cur, parts[parts.length - 1]];
  };
  /* 실제 Firebase가 거절하는 저장은 여기서도 거절한다 — undefined, NaN, 못 쓰는 키, 부모와 자식 경로를 한 묶음에 */
  const check = (p, v) => {
    if (v === undefined || (typeof v === "number" && !Number.isFinite(v))) throw new Error(`저장할 수 없는 값: ${p} = ${v}`);
    if (v && typeof v === "object") for (const k in v) { if (/[.#$/[\]]/.test(k)) throw new Error(`못 쓰는 키: ${p}/${k}`); check(`${p}/${k}`, v[k]); }
  };
  const checkMany = (p, v) => {
    const keys = Object.keys(v);
    for (const a of keys) for (const b of keys) if (a !== b && b.startsWith(a + "/")) throw new Error(`부모와 자식 경로가 한 묶음에: ${p}/${a}, ${b}`);
    keys.forEach((k) => check(`${p}/${k}`, v[k]));
  };
  app.setDbStub({
    ref: (_db, p) => p,
    set: (p, v) => { check(p, v); const [o, k] = nodeFor(p); o[k] = JSON.parse(JSON.stringify(v)); return Promise.resolve(); },
    /* 실제 Firebase처럼 키에 'a/b/c' 경로가 오면 그 깊이에 쓴다 (multi-path update) */
    update: (p, v) => {
      checkMany(p, v); const [o, k] = nodeFor(p); o[k] = o[k] || {};
      for (const f in v) {
        const parts = f.split("/"); let cur = o[k];
        for (let i = 0; i < parts.length - 1; i++) cur = (cur[parts[i]] = cur[parts[i]] && typeof cur[parts[i]] === "object" ? cur[parts[i]] : {});
        const leaf = parts[parts.length - 1];
        if (v[f] === null) delete cur[leaf]; else cur[leaf] = JSON.parse(JSON.stringify(v[f]));
      }
      return Promise.resolve();
    },
    remove: (p) => { const [o, k] = nodeFor(p); delete o[k]; return Promise.resolve(); },
  });
  return app;
}

/* 로컬 시간대 기준 "YYYY-MM-DD" — 앱의 fmtDate와 같은 규칙 */
export const ds = (d) => {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
export const todayDs = () => ds(new Date());
