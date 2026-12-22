/* 주요 AI 학회 일정 — 마감(초록·논문·리버탈·결과)과 학회 기간을 모아 정적 파일로 낸다.
   출처: ccfddl/ccf-deadlines (커뮤니티가 매일 갱신하는 학회 마감 YAML). 배포 워크플로가 2시간마다 돌린다.
   앱은 같은 사이트의 conferences.json을 읽어 시간표에 그리고, conferences.ics는 구글 캘린더 등에서 구독한다.
   한 학회라도 받기에 실패하면 그 학회는 직전 배포의 내용을 그대로 쓴다 (빈 화면이 되지 않도록). */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ical, { ICalCalendarMethod, ICalEventBusyStatus } from "ical-generator";
import YAML from "yaml";
import { SITE_URL } from "./calendar.js";

export const SOURCE_BASE = "https://raw.githubusercontent.com/ccfddl/ccf-deadlines/main/conference/";
export const SOURCE_NAME = "ccfddl/ccf-deadlines";

/* key → ccfddl 파일. on = 처음부터 보이는 학회(연구실이 주로 보는 것). ARR은 ACL 계열 파일에서 뽑는다 */
export const CONFERENCES = [
  { key: "arr", name: "ARR", full: "ACL Rolling Review", from: ["AI/acl", "AI/emnlp", "AI/naacl", "AI/eacl"], on: true },
  { key: "icml", name: "ICML", path: "AI/icml", on: true },
  { key: "ijcai", name: "IJCAI", path: "AI/ijcai", on: true },
  { key: "cvpr", name: "CVPR", path: "AI/cvpr", on: true },
  { key: "neurips", name: "NeurIPS", path: "AI/nips", on: true },
  { key: "aaai", name: "AAAI", path: "AI/aaai", on: true },
  { key: "eccv", name: "ECCV", path: "AI/eccv", on: true },
  { key: "iccv", name: "ICCV", path: "AI/iccv", on: true },
  { key: "iclr", name: "ICLR", path: "AI/iclr", on: true },
  { key: "miccai", name: "MICCAI", path: "MX/miccai", on: true },
  { key: "siggraph", name: "SIGGRAPH", path: "CG/sig", on: true },
  { key: "siggraph_asia", name: "SIGGRAPH Asia", path: "CG/siga", on: true },
  { key: "acl", name: "ACL", path: "AI/acl" },
  { key: "emnlp", name: "EMNLP", path: "AI/emnlp" },
  { key: "naacl", name: "NAACL", path: "AI/naacl" },
  { key: "wacv", name: "WACV", path: "AI/wacv" },
  { key: "bmvc", name: "BMVC", path: "AI/bmvc" },
  { key: "accv", name: "ACCV", path: "AI/accv" },
  { key: "aistats", name: "AISTATS", path: "AI/aistats" },
  { key: "colm", name: "COLM", path: "AI/colm" },
];

const KIND = {
  abstract_deadline: ["abstract", "초록 마감"],
  deadline: ["paper", "논문 마감"],
  rebuttal_deadline: ["rebuttal", "리버탈 마감"],
  decision_deadline: ["decision", "결과 발표"],
};
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const FULL_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DAY_MS = 86400000;
const pad = (n) => String(n).padStart(2, "0");
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

/* "June 22-24, 2027" · "April 30-May 2, 2025" · "December 8-10 (Sydney), December 9-11 (Atlanta), 2026"
   → {start:"YYYY-MM-DD", end:"YYYY-MM-DD"} (첫 날~마지막 날). 못 읽으면 null */
export function parseConfDates(text, fallbackYear) {
  if (typeof text !== "string") return null;
  const s = text.replace(/\([^)]*\)/g, " ");
  const years = s.match(/\b(19|20)\d{2}\b/g);
  const year = years ? Number(years[years.length - 1]) : Number(fallbackYear);
  if (!year) return null;
  const body = years ? s.slice(0, s.lastIndexOf(years[years.length - 1])) : s;
  const marks = [];
  let month = 0;
  for (const m of body.matchAll(/([A-Za-z]+)|(\d{1,2})(?!\d)/g)) {
    if (m[1]) {
      const w = m[1].toLowerCase(), i = MONTHS.indexOf(w.slice(0, 3));
      if (i >= 0 && (w.length <= 4 || FULL_MONTHS[i] === w)) month = i + 1;   // "Sep"·"Sept"·"September"만 — "Marseille" 같은 낱말은 아님
    } else if (month) marks.push([month, Number(m[2])]);
  }
  if (!marks.length) return null;
  const [sm, sd] = marks[0];
  const [em, ed] = marks[marks.length - 1];
  if (sd < 1 || sd > 31 || ed < 1 || ed > 31) return null;
  const sy = sm > em ? year - 1 : year;                         // 12월~1월에 걸치면 시작은 전년도
  const start = ymd(sy, sm, sd), end = ymd(year, em, ed);
  return start <= end ? { start, end } : null;
}

/* 그 시간대에서 벽시계 시각 → 분 단위 UTC 오프셋. AoE=UTC-12, PT·ET 등은 서머타임까지 */
const NAMED_TZ = { PT: "America/Los_Angeles", PST: "America/Los_Angeles", PDT: "America/Los_Angeles",
  ET: "America/New_York", EST: "America/New_York", EDT: "America/New_York", CET: "Europe/Paris", CEST: "Europe/Paris" };
function ianaOffset(zone, utcMs) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - utcMs) / 60000;
}
export function tzOffsetMin(tz, wallUtcMs) {
  const t = String(tz || "").trim().toUpperCase();
  if (!t || t === "AOE") return -720;
  if (t === "UTC" || t === "GMT" || t === "Z") return 0;
  const m = /^(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?$/.exec(t);
  if (m) return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0));
  if (NAMED_TZ[t]) {
    const o1 = ianaOffset(NAMED_TZ[t], wallUtcMs);
    return ianaOffset(NAMED_TZ[t], wallUtcMs - o1 * 60000);
  }
  return -720;                                                  // 모르는 표기는 AoE로 (세계에서 가장 늦은 시각)
}
/* "2026-11-16 23:59:59" + "UTC-12" → UTC ms */
export function deadlineMs(wall, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(String(wall || "").trim());
  if (!m) return null;
  const w = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 23), +(m[5] ?? 59), +(m[6] ?? 59));
  return w - tzOffsetMin(tz, w) * 60000;
}
const tzLabel = (tz) => {
  const t = String(tz || "AoE").trim();
  return /^aoe$/i.test(t) ? "AoE" : t.replace(/^UTC\+0$/i, "UTC");
};

/* ccfddl YAML 한 파일 → 학회 회차들 */
function editionsOf(yamlText) {
  const doc = YAML.parse(yamlText);
  const list = Array.isArray(doc) ? doc : [doc];
  return list.flatMap((c) => (c?.confs || []).map((e) => ({ conf: c, e })));
}
function deadlinesOf(e, { arrOnly = false } = {}) {
  const tz = e.timezone || "AoE";
  const out = [];
  for (const t of e.timeline || []) {
    const note = String(t?.comment || "").trim();
    const isArr = /\bARR\b/.test(note) && !/commit/i.test(note);
    if (arrOnly && !isArr) continue;
    for (const [field, [kind, label0]] of Object.entries(KIND)) {
      if (arrOnly && field !== "deadline") continue;
      const wall = t?.[field];
      const at = deadlineMs(wall, tz);
      if (at == null) continue;
      let label = label0;
      if (field === "deadline" && note) {
        if (/commit/i.test(note)) label = "커밋 마감";
        else if (isArr) label = arrOnly ? "ARR 마감" : "ARR 제출 마감";
      }
      out.push({ kind, label, at, tz: tzLabel(tz), wall: String(wall).slice(0, 16), ...(note ? { note } : {}) });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/* sources: {"AI/cvpr": yamlText, ...} → 표시용 데이터. 지난 것은 180일까지만 남긴다 */
export function buildConferences(sources, { now = Date.now(), previous = null } = {}) {
  const keep = now - 180 * DAY_MS;
  const items = [], failed = [];
  for (const c of CONFERENCES) {
    const paths = c.from || [c.path];
    if (paths.some((p) => typeof sources[p] !== "string")) {
      failed.push(c.key);
      items.push(...(previous?.items || []).filter((it) => it.key === c.key));
      continue;
    }
    if (c.key === "arr") {                                      // ARR — ACL 계열 회차의 ARR 제출 마감만, 같은 시각은 하나로
      const seen = new Map();
      for (const p of paths) for (const { e } of editionsOf(sources[p])) {
        const host = `${String(p).split("/").pop().toUpperCase()} ${e.year}`;
        for (const d of deadlinesOf(e, { arrOnly: true })) {
          if (d.at < keep) continue;
          const prev = seen.get(d.at);
          if (prev) { if (!prev.note.includes(host)) prev.note += `, ${host}`; continue; }
          seen.set(d.at, { ...d, note: `${d.note ? d.note + " → " : "→ "}${host}` });
        }
      }
      const dl = [...seen.values()].sort((a, b) => a.at - b.at);
      if (dl.length) items.push({ key: "arr", id: "arr", name: "ARR", full: c.full, year: null,
        link: "https://aclrollingreview.org/dates", place: "", start: null, end: null, deadlines: dl });
      continue;
    }
    for (const { conf, e } of editionsOf(sources[c.path])) {
      const dates = parseConfDates(e.date, e.year);
      const dl = deadlinesOf(e);
      const last = Math.max(dates ? Date.parse(dates.end + "T00:00:00Z") + DAY_MS : 0, ...dl.map((d) => d.at), 0);
      if (!last || last < keep) continue;
      items.push({ key: c.key, id: String(e.id || `${c.key}${e.year}`), name: `${c.name} ${e.year}`,
        full: String(conf.description || c.full || c.name), year: Number(e.year) || null,
        link: String(e.link || ""), place: String(e.place || ""),
        start: dates?.start || null, end: dates?.end || null, deadlines: dl });
    }
  }
  items.sort((a, b) => (a.start || "9").localeCompare(b.start || "9") || a.id.localeCompare(b.id));
  return {
    generated: now, source: SOURCE_NAME,
    keys: CONFERENCES.map(({ key, name, full, on }) => ({ key, name, ...(full ? { full } : {}), on: !!on })),
    items, ...(failed.length ? { stale: failed } : {}),
  };
}

/* 구독용 .ics — 처음부터 보이는(on) 학회만. 마감은 그 시각의 짧은 일정, 학회 기간은 종일 */
export function buildConferencesIcs(data, { url = `${SITE_URL}conferences.ics` } = {}) {
  const on = new Set((data.keys || []).filter((k) => k.on).map((k) => k.key));
  const stamp = new Date(data.generated || Date.now());
  const cal = ical({ name: "AI 학회 마감 · VGI Lab", description: `주요 AI 학회 마감과 학회 기간 (출처: ${SOURCE_NAME})`,
    prodId: { company: "VGI Lab", product: "Scheduler", language: "KO" }, method: ICalCalendarMethod.PUBLISH,
    ttl: 12 * 60 * 60, source: url, url });
  let n = 0;
  for (const it of data.items || []) {
    if (!on.has(it.key)) continue;
    for (const d of it.deadlines) {
      cal.createEvent({ id: `${it.id}-${d.kind}-${d.at}@vgi-conf`, start: new Date(d.at), end: new Date(d.at + 30 * 60000),
        stamp, summary: it.key === "arr" ? d.label : `${it.name} ${d.label}`, url: it.link || null, busystatus: ICalEventBusyStatus.FREE,
        description: `${d.wall} ${d.tz}${d.note ? `\n${d.note}` : ""}${it.link ? `\n${it.link}` : ""}` });
      n++;
    }
    if (it.start && it.end) {
      cal.createEvent({ id: `${it.id}-conf@vgi-conf`, allDay: true, start: new Date(it.start + "T00:00:00Z"),
        end: new Date(Date.parse(it.end + "T00:00:00Z") + DAY_MS), stamp, summary: it.name,
        location: it.place || null, url: it.link || null, busystatus: ICalEventBusyStatus.FREE,
        description: `${it.full}${it.link ? `\n${it.link}` : ""}` });
      n++;
    }
  }
  return { body: cal.toString(), eventCount: n };
}

export async function fetchSources({ fetchImpl = fetch, base = SOURCE_BASE } = {}) {
  const paths = [...new Set(CONFERENCES.flatMap((c) => c.from || [c.path]))];
  const out = {};
  await Promise.all(paths.map(async (p) => {
    try {
      const r = await fetchImpl(`${base}${p}.yml`, { signal: AbortSignal.timeout(20000) });
      if (r.ok) { const t = await r.text(); YAML.parse(t); out[p] = t; }
      else console.warn(`[conferences] ${p}: HTTP ${r.status}`);
    } catch (err) { console.warn(`[conferences] ${p}: ${err.message}`); }
  }));
  return out;
}

function argOf(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
async function main() {
  const outJson = resolve(argOf("--output", "_site/conferences.json"));
  const outIcs = resolve(argOf("--ics", outJson.replace(/\.json$/, ".ics")));
  let previous = null;
  try { previous = JSON.parse(await readFile(resolve(argOf("--previous", ".cache/conferences.json")), "utf8")); }
  catch { previous = null; }
  if (previous && !Array.isArray(previous.items)) previous = null;
  const sources = await fetchSources();
  const data = buildConferences(sources, { previous });
  await mkdir(dirname(outJson), { recursive: true });
  await writeFile(outJson, JSON.stringify(data));
  const ics = buildConferencesIcs(data);
  await writeFile(outIcs, ics.body);
  console.log(`[conferences] ${data.items.length}개 회차 · 구독 일정 ${ics.eventCount}개${data.stale ? ` · 이전 값 사용: ${data.stale.join(", ")}` : ""}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((err) => { console.error(err); process.exitCode = 1; });
}
