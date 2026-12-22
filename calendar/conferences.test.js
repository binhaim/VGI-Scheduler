/* 주요 AI 학회 — ccfddl YAML을 읽어 마감 시각(UTC)·학회 기간·ARR을 맞게 뽑는지. 네트워크 없이 고정 YAML로 */
import assert from "node:assert/strict";
import test from "node:test";
import ICAL from "ical.js";
import { buildConferences, buildConferencesIcs, deadlineMs, parseConfDates, tzOffsetMin } from "./conferences.js";

const NOW = Date.UTC(2026, 11, 22);

const CVPR = `
- title: CVPR
  description: IEEE/CVF Conference on Computer Vision and Pattern Recognition
  confs:
    - year: 2025
      id: cvpr25
      link: https://cvpr.thecvf.com/Conferences/2025
      timeline:
        - deadline: '2024-11-14 23:59:59'
      timezone: UTC-8
      date: June 13-15, 2025
      place: Nashville, USA
    - year: 2027
      id: cvpr27
      link: https://cvpr.thecvf.com/Conferences/2027
      timeline:
        - abstract_deadline: '2026-11-10 23:59:59'
          deadline: '2026-11-16 23:59:59'
          rebuttal_deadline: '2027-02-01 23:59:59'
          decision_deadline: '2027-02-25 23:59:59'
      timezone: UTC-12
      date: June 22-24, 2027
      place: Seattle, WA, United States
`;
const MICCAI = `
- title: MICCAI
  description: Medical Image Computing and Computer Assisted Intervention
  confs:
    - year: 2027
      id: miccai27
      link: https://conferences.miccai.org/2027/en/
      timeline:
        - abstract_deadline: '2027-02-11 23:59:59'
          deadline: '2027-02-25 23:59:59'
          rebuttal_deadline: '2027-05-13 23:59:59'
          decision_deadline: 'TBD'
      timezone: PT
      date: September 28-30, 2027
      place: Auckland, New Zealand
`;
const ACL = `
- title: ACL
  description: Annual Meeting of the Association for Computational Linguistics
  confs:
    - year: 2027
      id: acl27
      link: https://2027.aclweb.org/
      timeline:
        - deadline: '2027-01-04 23:59:59'
          comment: 'ARR Submission'
        - deadline: '2027-03-20 23:59:59'
          comment: 'ARR commitment; reviewed papers only'
      timezone: UTC-12
      date: August 20-22, 2027
      place: Kyoto, Japan
`;
const NAACL = `
- title: NAACL
  description: NAACL
  confs:
    - year: 2027
      id: naacl27
      timeline:
        - deadline: '2027-01-04 23:59:59'
          comment: 'ARR January cycle'
      timezone: UTC-12
      date: May 1-3, 2027
`;

test("학회 기간 글자 → 첫 날~마지막 날", () => {
  assert.deepEqual(parseConfDates("June 22-24, 2027"), { start: "2027-06-22", end: "2027-06-24" });
  assert.deepEqual(parseConfDates("April 30-May 2, 2025"), { start: "2025-04-30", end: "2025-05-02" });
  assert.deepEqual(parseConfDates("Oct 16-20, 2028"), { start: "2028-10-16", end: "2028-10-20" });
  assert.deepEqual(parseConfDates("May 01-04, 2023"), { start: "2023-05-01", end: "2023-05-04" });
  assert.deepEqual(parseConfDates("December 8-10 (Sydney), December 9-11 (Atlanta and Paris), 2026"),
    { start: "2026-12-08", end: "2026-12-11" }, "괄호 속 도시는 무시");
  assert.deepEqual(parseConfDates("December 30 - January 2, 2027"), { start: "2026-12-30", end: "2027-01-02" });
  assert.equal(parseConfDates("TBD"), null);
  assert.equal(parseConfDates(undefined), null);
});

test("마감 시각 — AoE·UTC±N·PT(서머타임)을 UTC로", () => {
  assert.equal(tzOffsetMin("AoE", 0), -720);
  assert.equal(tzOffsetMin("UTC+0", 0), 0);
  assert.equal(tzOffsetMin("UTC-7", 0), -420);
  assert.equal(deadlineMs("2026-11-16 23:59:59", "UTC-12"), Date.UTC(2026, 10, 17, 11, 59, 59), "AoE 23:59 = 다음 날 11:59 UTC (한국 20:59)");
  assert.equal(deadlineMs("2027-02-25 23:59:59", "PT"), Date.UTC(2027, 1, 26, 7, 59, 59), "2월은 PST(UTC-8)");
  assert.equal(deadlineMs("2027-05-13 23:59:59", "PT"), Date.UTC(2027, 4, 14, 6, 59, 59), "5월은 PDT(UTC-7)");
  assert.equal(deadlineMs("TBD", "AoE"), null);
});

test("학회 회차 · 마감 · ARR — 지난 회차는 빼고, TBD는 건너뛰고, ARR은 ACL 계열에서 같은 시각을 하나로", () => {
  const sources = { "AI/cvpr": CVPR, "MX/miccai": MICCAI, "AI/acl": ACL, "AI/naacl": NAACL, "AI/emnlp": "[]", "AI/eacl": "[]" };
  const d = buildConferences(sources, { now: NOW });
  const cvpr = d.items.filter((x) => x.key === "cvpr");
  assert.deepEqual(cvpr.map((x) => x.id), ["cvpr27"], "180일 넘게 지난 CVPR 2025는 뺀다");
  assert.equal(cvpr[0].start, "2027-06-22");
  assert.deepEqual(cvpr[0].deadlines.map((x) => x.kind), ["abstract", "paper", "rebuttal", "decision"]);
  assert.equal(cvpr[0].deadlines[1].label, "논문 마감");
  assert.equal(cvpr[0].deadlines[1].tz, "UTC-12");
  const mic = d.items.find((x) => x.key === "miccai");
  assert.equal(mic.deadlines.length, 3, "결과 발표 TBD는 건너뛴다");
  const arr = d.items.find((x) => x.key === "arr");
  assert.equal(arr.deadlines.length, 1, "ACL·NAACL이 같은 ARR 마감 — 하나로, 커밋 마감은 ARR이 아니다");
  assert.equal(arr.deadlines[0].label, "ARR 마감");
  assert.match(arr.deadlines[0].note, /ACL 2027.*NAACL 2027/);
  const acl = d.items.find((x) => x.key === "acl");
  assert.deepEqual(acl.deadlines.map((x) => x.label), ["ARR 제출 마감", "커밋 마감"]);
  assert.ok(d.keys.find((k) => k.key === "cvpr").on && !d.keys.find((k) => k.key === "acl").on, "기본은 연구실 목록");
  assert.ok(d.stale.includes("icml"), "받지 못한 학회는 stale로 표시");
});

test("받기에 실패한 학회는 직전 배포 값을 그대로 쓴다", () => {
  const previous = { items: [{ key: "icml", id: "icml27", name: "ICML 2027", deadlines: [{ kind: "paper", at: 1 }] }] };
  const d = buildConferences({ "AI/cvpr": CVPR }, { now: NOW, previous });
  assert.deepEqual(d.items.filter((x) => x.key === "icml").map((x) => x.id), ["icml27"]);
});

test("구독용 .ics — 기본 학회의 마감과 학회 기간", () => {
  const d = buildConferences({ "AI/cvpr": CVPR, "MX/miccai": MICCAI, "AI/acl": ACL, "AI/naacl": NAACL, "AI/emnlp": "[]", "AI/eacl": "[]" }, { now: NOW });
  const { body, eventCount } = buildConferencesIcs(d);
  const comp = new ICAL.Component(ICAL.parse(body));
  const evs = comp.getAllSubcomponents("vevent").map((v) => new ICAL.Event(v));
  assert.equal(evs.length, eventCount);
  assert.ok(evs.some((e) => e.summary === "CVPR 2027 논문 마감"));
  assert.ok(evs.some((e) => e.summary === "ARR 마감"));
  assert.ok(!evs.some((e) => /^ACL /.test(e.summary)), "기본이 아닌 ACL은 구독에 없다");
  const conf = evs.find((e) => e.summary === "CVPR 2027");
  assert.ok(conf.startDate.isDate, "학회 기간은 종일");
});

test("SIGGRAPH — 'August 8 - 12, 2027'·UTC+0 22:00 마감", () => {
  const SIG = `
- title: ACM SIGGRAPH
  description: ACM SIGGRAPH Annual Conference
  confs:
    - year: 2027
      id: siggraph27
      link: https://s2027.siggraph.org/
      timeline:
        - abstract_deadline: '2027-01-21 22:00:00'
          deadline: '2027-01-28 22:00:00'
          comment: 'Submissions form & conflicts / paper deadline'
      timezone: UTC+0
      date: August 8 - 12, 2027
      place: Anaheim, California
`;
  const d = buildConferences({ "CG/sig": SIG }, { now: NOW });
  const it = d.items.find((x) => x.key === "siggraph");
  assert.equal(it.name, "SIGGRAPH 2027");
  assert.deepEqual([it.start, it.end], ["2027-08-08", "2027-08-12"]);
  assert.equal(it.deadlines[1].at, Date.UTC(2027, 0, 28, 22), "한국 시간 1/29 07:00");
  assert.equal(it.deadlines[1].label, "논문 마감");
  assert.ok(d.keys.find((k) => k.key === "siggraph").on && d.keys.find((k) => k.key === "siggraph_asia").on);
});
