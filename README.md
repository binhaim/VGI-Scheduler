# VGI Lab Scheduler

연구실 전체 일정·미팅 조율 시스템. Talmood BandScheduler의 실시간 스케줄링 엔진을 기반으로 리팩터링했습니다.

- 데이터: Firebase Realtime Database (`vgi/` 네임스페이스)
- 단일 `index.html` vanilla JS 앱 · 실시간 동기화

## 핵심 흐름

1. **나 고르기** — 왼쪽 아래에서 본인을 한 번 고르면 브라우저가 기억한다. 시간표와 내 시간이 내 것부터 열리고, 왼쪽에 내 다음 미팅·내 발표·작은 달력·학회 마감이 나온다.
2. **학기 만들기 (설정)** — 멤버 등록(교수님처럼 늘 들어가는 사람은 `새 미팅에 자동`), 학기 기간, 시간표 칸(10/20/30/60분). 지금이 어느 학기인지는 날짜로 정해지므로 따로 켤 것이 없다.
3. **내 시간 (각자 학기에 한 번)** — 매주 안 되는 시간을 끌어서 칠한다. 지난 학기 것을 가져올 수도 있다. 안 낸 사람은 늘 되는 것으로 계산되고 `입력 현황`에 이름이 보인다.
4. **빠지는 날** — 출장·휴가·학회. 미팅을 막지 않고 누가 빠지는지 비행기로 표시만 한다.
5. **미팅 보드 (조정자)** — 매주 자리를 정하는 곳. 블록을 집으면 모두 되는 구간만 초록으로 켜지고, 막힌 곳은 이유가 나온다. 다른 블록 위에 놓으면 자리를 맞바꾼다.
   바꾼 것은 왼쪽에 모였다가 `적용`에서 한 번에 저장된다. 반복은 기본이 종료일 없는 `계속`이라 회차를 4개월 앞까지 만들어 두고 앱을 열 때마다 이어 붙인다. 남은 블록은 자동 배치.
6. **시간표** — 월~금 주간이 기본(토·일도 볼 수 있다), 한 달은 한 화면에. `전체`로 보면 내가 들어가는 미팅에 테두리가 있다. 조정자는 블록을 끌어서 그 회차를 바로 옮기고, 아래 끝을 끌어 길이를 바꾸고, 빈 곳을 끌어 새 일정을 만든다. 옮긴 뒤 알림에서 `매주`로 넓힐 수 있다.
   학회 주간은 `이 주 정리`에서 진행할 미팅만 남긴다. 글 복사, PNG, .ics, 개인 구독.
7. **리딩 그룹** — 학기별 발표 순서. `빈 자리 채우기`는 명단 순서대로, 지난 학기 마지막 발표자 다음부터, 빠지는 사람은 다음 주로. 이름을 끌어 맞바꾸고, `쉬기`를 누르면 그 주 회차를 취소하고 뒤 발표자를 한 주씩 민다.
   인원 메뉴의 `학기/방학별 발표 인원`을 켜면 학기 중 Junior 1명, 방학 Senior 1명 + Junior 1명을 기본으로 각각 인원을 정할 수 있다. 등록된 학기 날짜로 구분하며 방학 회차도 자동으로 채운다. 왼쪽 명단에서 소속을 편집하고, 이미 짠 순서에 적용하려면 `처음부터 다시 짜기`를 사용한다. 발표할 논문은 본인이 적는다. 상단 `요약`에서 날짜순 발표자·논문 제목·메모와 학기/방학 회차 및 빈자리 현황을 보고, 글이나 PNG로 내보낼 수 있다.
8. **찾기** — `/`를 누르면 미팅·사람·날짜·할 일을 한 칸에서 찾는다(초성도 된다). 바꾼 것은 알림의 `되돌리기`나 ⌘Z로 돌아간다.

## Firebase 스키마

```
vgi/
  settings/        { slotMinutes(10/20/30/60), dayStart, dayEnd, managers:{mid:true}, activeSemester }   # activeSemester는 두 학기가 겹치는 날에만 쓴다
  members/{mid}    { name, email, role, active, always?, ts }   # always = 새 미팅에 자동 참여
  semesters/{sid}  { name, startDate, endDate, ts }
  availability/{sid}/{mid}/{d0..d6}/{HH:MM}: true   # 주간 반복 불가 슬롯
  exceptions/{xid} { mid, title, type, allDay, start|startDate, end|endDate, ts }
  projects/{pid}   { name, members:{mid:true}, ts }
  meetings/{mtid}  { title, type, participants, durationMin, rangeStart, rangeEnd,
                     projectId, location, description, status, confirmedEventId?, ... }
  events/{evid}    { title, type, start, end, participants, projectId, location, meetingId?, ts }
  rotations/{mtid} { perWeek, roster:{mid:순번}, weeks:{"월요일":{who:{mid:자리}, papers:{mid:제목}, note, skip}}, split?, rank?, periodSplit?:{semester:{S,J},vacation:{S,J}} }   # 리딩 그룹 발표 순서
```

- availability는 프로젝트가 아니라 **member × semester** 전역 데이터
- 모든 참조는 이름 문자열이 아닌 **memberId** 기준
- 반복 미팅은 회차를 실제 event로 만들어 `seriesId`로 묶는다 (이유는 CONTEXT.md 3절)

## 개인 구독 캘린더 (.ics)

멤버마다 `calendars/{memberId}.ics` 피드가 생성됩니다. 본인이 참여자로 포함된 **확정 일정**과 본인의 **예외 일정**이 담기며,
시간표 오른쪽 위 **… › 내 캘린더에 구독**에서 URL을 복사할 수 있습니다.

- 생성기: [`calendar/`](calendar/) — Firebase REST로 `vgi/{members,events,exceptions,projects}`를 읽어 .ics와 `manifest.json`을 만듭니다
- 갱신: push 시 + 2시간마다 (`.github/workflows/deploy-pages.yml`의 cron)
- 내용이 그대로면 파일을 다시 쓰지 않아 구독자 쪽 갱신이 불필요하게 튀지 않습니다 (manifest의 fingerprint)

```bash
npm ci
npm test                                     # 앱·리딩 그룹·피드 테스트
npm run preview                              # 가짜 데이터로 도는 사본 — 실제 DB에 쓰지 않고 눌러 볼 때
npm run generate:feeds -- --output ./_feeds   # 실제 DB로 직접 생성해보기
```

## 주요 AI 학회 마감 (자동)

ARR·ICML·IJCAI·CVPR·NeurIPS·AAAI·ECCV·ICCV·ICLR·MICCAI·SIGGRAPH·SIGGRAPH Asia(+ ACL·EMNLP·NAACL·WACV 등 선택)의 마감(초록·논문·리버탈·결과)과 학회 기간이
시간표(종일 줄·월간 칸)와 왼쪽의 **학회 마감**에 한국 시간으로 뜹니다. 볼 학회는 그 옆 **학회 고르기**에서 정합니다.

- 생성기: [`calendar/conferences.js`](calendar/conferences.js) — [ccfddl/ccf-deadlines](https://github.com/ccfddl/ccf-deadlines)의 YAML을 받아
  `conferences.json`(앱이 읽음)과 `conferences.ics`(기본 학회 마감 구독용)를 만듭니다. ARR은 ACL·EMNLP·NAACL·EACL 회차의 ARR 제출 마감을 모아 만듭니다
- 갱신: 배포 워크플로와 같이 (push 시 + 2시간마다). 받지 못한 학회는 직전 배포 값을 그대로 씁니다
- DB(RTDB)는 쓰지 않습니다. 어떤 학회를 띄울지는 사람마다 브라우저(localStorage `vgi.confs`)에 저장

```bash
npm run generate:conferences -- --output ./_conf/conferences.json   # 직접 받아 보기
```

## 남은 작업

- [ ] (선택) 관리자 권한 분리 — Firebase Auth + 규칙. 현재는 "링크 아는 사람 전부 편집" 모델
- [x] 개인 구독 .ics 피드 · 반복 미팅 · 학회 주간 일괄 정리 · 퍼즐 배치 보드
