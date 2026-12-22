# CONTEXT.md — 개발 인수인계 문서

> 이 문서는 2026-09-02까지의 개발 세션(임하빈 + Claude, 일부 이태영) 내용을 다음 작업자가 이어받을 수 있게 정리한 것이다.
> 새 작업을 시작하기 전에 이 문서와 README.md를 먼저 읽을 것.

## 1. 이 프로젝트는 무엇인가

**VGI Lab Scheduler** — 연구실 전체 일정·미팅 조율 시스템.

원본은 밴드 동아리용 합주 일정 조율 앱 **Talmood BandScheduler**(https://github.com/binhaim/Talmood-BandScheduler)이며,
그 엔진(실시간 동기화, 캘린더 렌더러, 드래그 페인팅, 충돌 판정, 모달/디자인 시스템)을 재사용해
"프로젝트별 합주 일정" 모델을 "랩 멤버 + 학기 반복 일정 + 예외 + 미팅 조율" 모델로 리팩터링했다.
4,286줄 → 2,278줄. 이 저장소의 git 히스토리에 밴드 앱 히스토리가 그대로 남아 있다 (참고용).

**핵심 UX 원칙** (원 요구사항에서 가장 중요):
- When2Meet처럼 매주 availability를 다시 받지 않는다.
- 학기 시작에 주간 반복 "안 되는 시간"을 **한 번만** 입력 → 이후엔 출장/휴가/학회 같은 **예외만** 추가.
- 미팅 계산은 항상 저장된 정보(반복+예외+확정 일정)에서 자동으로.

## 2. 인프라 현황 (전부 세팅 완료)

| 항목 | 값 |
|---|---|
| GitHub | https://github.com/binhaim/VGI-Scheduler (public) |
| 배포 | GitHub Pages, https://binhaim.github.io/VGI-Scheduler/ — push 시 + 2시간마다 `.github/workflows/deploy-pages.yml`이 index.html·개인 피드·학회 마감(`conferences.json/.ics`)을 배포 |
| Firebase 프로젝트 | `vgi-scheduler` (밴드의 talmood-timetable과 **완전 분리**, 소유 계정 habinbin1211@gmail.com) |
| RTDB | https://vgi-scheduler-default-rtdb.firebaseio.com (us-central1) |
| 보안 규칙 | `{"rules":{"vgi":{".read":true,".write":true}}}` — vgi 외 경로는 전부 거부 |
| 규칙 수정 방법 | Firebase 콘솔 → Realtime Database → 규칙, 또는 firebase CLI 인증 토큰으로 `/.settings/rules.json` REST PUT |

밴드 앱 DB에 임시로 쓰던 `vgi` 경로·규칙은 **제거 완료** (밴드 DB는 원상태).

## 3. 데이터 모델 (RTDB, 전부 `vgi/` 아래)

```
settings/            { activeSemester, slotMinutes(20 — 10/20/30/60 선택), dayStart(9), dayEnd(21) }
members/{mid}        { name, email, role, active, ts }
semesters/{sid}      { name, startDate:"YYYY-MM-DD", endDate, ts }
availability/{sid}/{mid}/d{0..6}/{HH:MM} = true     ← 주간 반복 "불가" 슬롯 (d+요일번호, 일=0)
exceptions/{xid}     { mid, title, type(conference|travel|vacation|personal|other),
                       allDay, startDate/endDate(종일) 또는 start/end(ms, 시간지정), ts }
projects/{pid}       { name, members:{mid:true}, ts }
meetings/{mtid}      { title, type, participants:{mid:true}, durationMin, rangeStart, rangeEnd,
                       projectId, location, description, status:'planning'|'confirmed',
                       recurrence:{freq:'weekly', interval:1|2, until:"YYYY-MM-DD"|null,
                                   open?:true,           ← 종료일 없음('계속') — until은 null
                                   filledUntil?:"YYYY-MM-DD"}|null,   ← 회차를 어디까지 만들어 뒀나
                       confirmedEventId?, confirmedStart?, confirmedEnd?, ts }
rotations/{mtid}     { perWeek(기본 2), roster:{mid:순번}, split?:{S,J}, rank?:{mid:'S'|'J'},   ← 리딩 그룹 발표 로테이션 (2026-12 추가)
                       weeks:{"월요일 YYYY-MM-DD":{who:{mid:자리(1부터, 같은 번호=함께 발표)}, papers:{mid:"제목"}, note, skip}}, ts }
events/{evid}        { title, type, start(ms), end(ms), participants:{mid:true},
                       projectId, location, meetingId?, ts,
                       seriesId?,          ← 이 회차가 속한 미팅 id (= mtid)
                       seriesDate?,        ← 원래 회차 날짜 "YYYY-MM-DD"
                       status?,            ← 'cancelled' (삭제 대신 취소 표시)
                       moved?, extra? }    ← 그 주만 시간 조정됨 / 그 주에 추가된 회차
```

**설계 결정과 이유**
- 사람은 항상 **memberId**로 참조 (이름 문자열 비교 금지 — 동명이인·개명 안전). 밴드 앱의 최대 문제를 고친 부분.
- availability는 프로젝트가 아닌 **member × semester** 전역 데이터.
- meeting(조율 단위)과 event(확정된 캘린더 항목)를 분리. 확정 시 event가 생성되고 meeting이 참조.
- project는 스케줄링 단위가 아니라 **선택적 분류 메타데이터**.
- **반복 미팅은 "회차 실체화" 방식** (2026-08-19 구현). rrule을 화면에서 가상 전개하지 않고, 확정 시 반복 종료일까지 회차를
  실제 event로 만들어 `seriesId`로 묶는다. 이유: 가용성 엔진·캘린더·PNG/ICS·구독 피드(Node)가 전부 event 단위라
  가상 전개를 택하면 같은 전개 로직을 브라우저와 `calendar/generate.js` 양쪽에 이중으로 유지해야 한다.
  회차 수는 학기당 미팅 하나에 15~20개 수준이라 데이터량은 문제되지 않는다.
  - 그 주만 시간 변경 = 그 event 하나 수정(`moved:true`), 그 주에 회차 추가 = event 추가(`extra:true`),
    학회 등으로 쉬는 주 = `status:'cancelled'` (캘린더에 회색 취소선으로 남고 되돌릴 수 있음).
  - **취소된 회차는 일정으로 치지 않는다** — `isLive(ev)` 헬퍼로 `memberBusy`/`locationBusy`에서 제외.
    구독 피드에서는 취소된 회차를 **아예 뺀다** — `STATUS:CANCELLED`는 애플만 숨기고 구글은 구독 피드에서 일반 일정으로 그대로 보여준다(2026-09 실측). 피드에서 빼야 양쪽에서 사라진다
    (회차가 목록에서 빠지므로 `calendar/generate.js`의 지문도 자동으로 달라져 피드가 갱신된다).
  - 미팅 정보를 고치면 `syncSeries()`가 **아직 오지 않은 회차**에만 제목·참여자·장소를 반영하고,
    반복 종료일을 늘렸으면 마지막 회차 뒤로 이어서 만든다. 시간은 회차별 관리라 건드리지 않는다.
    종료일을 당겼으면 그 뒤의 **아직 오지 않은** 회차를 지운다(저장 전에 확인).
  - **종료일 없는 반복('계속', 2026-12 추가, 새 미팅·보드 확정의 기본값)** — 끝이 없으니 회차는 늘
    **오늘부터 4개월 앞까지만**(`OPEN_MONTHS`) 실제 event로 만든다. 앱을 열 때 미팅·회차가 둘 다 로드되면
    `topUpOpenSeries()`가 한 번 돌아 `fillSeries()`로 모자란 만큼 이어 붙인다.
    - `filledUntil`(없으면 마지막 회차 날짜) **뒤만** 채운다 → 사용자가 지운 회차는 되살아나지 않는다.
    - 요일·시각은 마지막 **정규** 회차(`moved`·`extra` 아님) 기준 → 그 주만 옮긴 시간이 이후로 번지지 않는다.
    - 새 회차 id는 `ev_{미팅id}_{YYYYMMDD}` → 두 브라우저가 동시에 채워도 같은 키에 같은 값이 써져 중복이 안 생긴다.
    - Node 피드 생성기는 회차를 만들지 않는다(로직 이중화 방지). 4개월 동안 아무도 앱을 안 열면 피드도 거기서 멈춘다.
    - 미팅 탭의 **모두 '계속'으로**(`openAllSeries`)가 종료일 있는 반복 미팅을 한 번에 바꾼다 — 기존 회차는 그대로 두고 뒤로 이어 붙인다.
  - _(아래 세 항목은 2026-09-02 개편에서 제거된 '가능 시간 찾기' 격자의 기록이다 — 역사용. 지금은 보드 한 벌이다.)_
  - **후보 격자(`findMeetingSlots` → `viewMeetingFind`)는 "빈 칸 목록"이 아니라 배치표**다. 칸마다
    `{kind:'free'|'ev'|'na'|'past'}`를 담아 기존 일정(제목·타입색)·참여자 불가 이유·지난 시간을 그대로 그린다.
    `ok[분]`은 **길이가 통째로 들어가는 시작 칸**만 담으므로 90분 미팅은 30분 칸 3개가 연속으로 비어야 후보가 된다.
    선택하면 길이만큼 칸이 함께 칠해진다.
  - 회차 시간 변경은 그 주(일~토)로 좁힌 격자에서 하고, 원래 시간대는 `find.cur`로 주황색 표시된다.
    격자 위 `길이` 선택으로 그 회차만 길이를 조정할 수 있다(`openFind`가 같은 조건으로 재계산).
  - **미팅 순서 바꾸기**: 시간 변경 격자에서 다른 미팅 칸을 누르면 `swapOccurrence(a,b)`로 두 일정의
    시작 시각을 맞바꾼다(각자 길이는 유지). 길이가 달라 서로 겹치게 되면 거부한다.
  - **Calendar(시간표) 탭 기본은 주간 뷰**(`state.calMode`, localStorage `vgi.calMode`에 저장. 월간은 `viewCalMonth`로 유지). _(아래 `openFind` 부분은 2026-09-02에 `openCalEdit`로 대체됨.)_
    `viewCalWeek`이 요일(열) x 슬롯(행) 표를 그리고 종일 예외는 맨 윗줄에 둔다. 일정을 누르면 `state.calPick`이 잡히고
    아래 줄에서 그 회차를 바로 고친다(시간 변경/이 주 취소/+이 주 추가/상세 수정). 시간 변경을 누르면
    `openFind(..., {inCal:true})`로 **같은 주간 표 위에** 후보 칸(초록)·현재 시간(주황)·자리 바꾸기 대상이 겹쳐 그려진다
    (이때 미팅 카드 쪽은 격자를 중복해 그리지 않는다).
    새 미팅 기본값은 `매주 반복` + 후보 범위 1주 — "한 주를 정하면 매주 반복되고, 예외만 그 주에 넣는다"는 원칙 그대로.
  - **"전원 가능"이 수상하게 많으면 대개 계산이 아니라 범위 문제다.** `weeklyBusy`는 활성 학기 안에서만
    적용되므로 학기 밖 날짜는 제약이 없어 전부 가능으로 나온다(2026-08 실데이터에서 실제로 이렇게 보였다:
    학기 9/1~12/18인데 미팅 후보 범위가 8/14부터). 그래서 `findMeetingSlots`는
    기본적으로 검색 시작을 **학기 시작일로 당기고**(`clamped`), 사유와 `[전체 보기]`를 배너로 알린다.
    `noClamp:true`로 전체를 보면 학기 밖 날짜는 헤더 `학기밖` + 빗금으로 구분하고 `outTotal`로 따로 센다.
    반복 불가 시간을 입력하지 않은 참여자(`noAvail`)도 이름으로 경고한다 — 그 사람은 늘 가능으로 계산되기 때문.
    주간 뷰도 보고 있는 주가 학기 밖이면 같은 배너를 띄운다.
  - **퍼즐 배치 보드** (2026-08-28 구현. 같은 날 '자동 배치 → 결과 확인' 초안을 퍼즐 UI로 개편 — 사용자 요구:
    "블록이 정해져 있고, 주간 시간표에 그 블록을 채워 넣고, 블록을 선택하면 가능한 시간이 나오도록").
    미팅마다 길이가 다른 **블록**을 한 주(월~금) 시간표 위에 직접 놓는다 — Meetings 탭 `🧩 퍼즐 배치`.
    - **드래그&드랍이 기본 조작** (2026-08-28 오후, "드래그 앤 드랍 느낌 + UI 개선" 요구로 개편).
      왼쪽 **sticky 사이드바**(`.pz-side`)에 블록 목록 — 남은/놓은 블록 그룹, 블록마다 길이 셀렉트(`pzdur`)와 내리기 ✕.
      블록을 **끌면**(`data-pz` pointerdown, PC 6px 이동·터치 long-press 280ms) 실제 칸 크기의 고스트(`#pz-ghost`)가
      따라오고, 그 순간 `pzCanPlace`로 **들어갈 수 있는 시작 칸만 초록색**으로 켜진다(참여자+장소+보드 위 블록).
      초록 칸 위에서는 고스트가 그 자리에 **스냅**되고 놓으면 배치, 보드 위 블록을 끌면 이동,
      사이드바로 끌면 내려놓기. 드래그 중엔 `pzDrag`로 재렌더를 미루고, 드랍 직후 click 1회는 `pzDidDrag`로 무시.
      클릭 방식(블록 선택 → 초록 칸 클릭)도 폴백으로 유지 — 놓으면 다음 남은 블록이 자동 선택된다.
    - **드래그 성능** (실측: 시작 21ms, 프레임 처리 평균 0.11ms/최대 0.6ms). 셋 다 필요했다:
      ① 고스트를 `left/top` 대신 `transform: translate3d` + `will-change`로 옮기고, 자유 이동엔 transition을 두지 않는다
         (transition이 걸려 있으면 커서보다 늦게 따라와 그 자체로 '랙'처럼 보인다 — 스냅될 때만 .08s).
      ② pointermove는 좌표만 저장하고 **rAF로 한 프레임에 한 번만** 처리(`pzFrame`).
      ③ 칸 목록(`pzCells`)은 드래그 시작 때 한 번만 모으고, 하이라이트는 지금 칠해진 칸(`pzSpanned`)만 지운다.
      집는 순간의 재렌더도 전체가 아니라 **보드만**(`pzRepaint` — `.mtg-wrap` outerHTML 교체 + 스크롤 복원).
    - **확정된 미팅도 블록이다** (2026-08-28, "이미 배치된 시간표도 뺐다가 넣을 수 있도록"). `pzTray()`는 모든 미팅을
      돌려주고 `pzSeed(week)`가 확정 미팅을 그 주 회차 시각(없으면 확정 시각의 요일·시각)으로 보드에 미리 올린다.
      보드에 올라온 미팅의 회차 event는 `pzIgnoreSet()`으로 가용성 계산에서 뺀다 — 안 그러면 자기 자신 때문에
      놓을 자리가 없다고 나온다(`memberBusy`/`locationBusy`에 `ignoreSet` 인자를 추가한 이유).
      `batchDiff()`가 보드와 원래 상태를 비교해 **새로 확정 / 시간 변경 / 확정 취소**를 세고, `applyBatch`가 그대로 반영한다
      (시간 변경은 회차 재생성이라 그 주만 조정·취소했던 내용은 사라진다 — 확인 창에 명시).
    - **20분 구분선은 없앴다** ("부드럽게 이어질 수 있도록"). 블록은 겹치는 것끼리 묶어 **`rowspan` 한 칸**으로 그리고
      (`viewPuzzleGrid`의 `dayCover`), 칸 안을 `position:absolute`로 채워 둥근 카드로 만든다.
      가로선은 정시 행(`tr.hr`)에만 남기고 행 머리도 정시만 표시 — 대신 블록 안에 `시작~끝`을 적어 길이를 읽게 했다.
      이 CSS는 전부 `#pzgrid`로 한정해 기존 '가능 시간 찾기' 격자는 그대로다(회귀 확인함).
    - 충돌 기준은 **시간 겹침 + (같은 사람 | 같은 장소)** — 참여자가 겹치지 않으면 같은 시간에 나란히 놓을 수 있다.
    - `남은 블록 자동 배치` = 동적 MRV 그리디 → 실패 시 되돌아가는 DFS(1.5초 상한). `solveBatch(items,mode,fixed)`의
      `fixed`가 이미 놓인 블록(고정 제약). 후보는 `batchFreeMap`(멤버 x 칸)을 한 번만 만들어 `batchCands`가 훑는다.
      실데이터 19개 기준 수 ms. mode: `spread`(요일 고르게, 기본)/`compact`(붙여서 몰기).
    - 주를 넘기면(`batchGoWeek`) **손대지 않은 확정 블록은 새 주의 실제 회차 자리로 다시 올린다**(`pzSeed`) — 이번에 놓거나 옮긴 블록만
      같은 요일·시각으로 따라가고, 새 주에서 안 되면 확정 미팅은 원래 자리로 되돌린다(내리면 '확정 취소'가 되므로).
      그 주 회차가 취소됐으면 그 자리에 `off`(점선·"이 주 취소")로 올린다 — 반복 패턴상 그 시간은 여전히 그 미팅 자리.
      (2026-11-06 수정: 예전엔 전부 7일씩 밀어서, 그 주에만 옮긴/취소한 회차가 보드와 시간표에서 다르게 보였다 — 실데이터 22개 중 10개 어긋남.)
    - 보드가 처음 여는 주(`defaultBatchWeek`)는 **금·토·일이면 다음 주** — 지난 칸엔 못 놓으니 금요일 오후에 이번 주를 열면 빈 칸이 다 회색이었다.
      지난 칸은 빗금, 지난 시간이 섞인 주엔 `다음 주 보기` 안내.
    - 적용 시 시간 변경은 `regenSeriesFrom(mtid, max(보던 주 월요일, 지금), …)` — **보던 주부터만** 다시 만들고 그 전 회차(지난 기록)는 남긴다.
      적용 후에도 보던 주에 머문다.
    - **학기 밖 날짜도 배치 허용**(사용자 결정, 2026-08-28) — 다만 그 날짜엔 주간 반복 불가가 적용되지 않아
      실제보다 널널해 보인다는 경고를 띄운다(`batchDays`의 `outSem`은 이제 표시용).
    - 확정은 `applyBatch` → 기존 `confirmMeeting(mtid,s,e,silent)` 재사용(회차 실체화 경로 단일 유지).
      `매주 반복`이면 반복 없는 미팅에 `recurrence:{weekly,1,until:null,open:true}`('계속')을 넣고, `이 주만`이면 반복을 지운다.
  - **예외(휴가·출장·학회)는 소프트 제약** (2026-08-31). memberBusy에서 빼고 memberAway/awayOf로 분리 —
    배정·자동 배치를 막지 않고, 후보 칸·놓인 블록·회차 목록·주간 블록에 ✈(빠지는 사람 이름)로만 표시한다.
    자동 배치(solveBatch.order)는 부재자가 있는 자리를 뒤로 미룬다. 근거: "학회 기간에도 특정 미팅은
    진행한다"는 요구 — 예외를 하드로 막으면 그 미팅을 넣을 수 없다. 주간 반복 불가와 확정 일정은 여전히 하드.
  - **2026-09-02 사용성 개편** (검증 → 계획 → 전부 구현. 계획 문서는 사용자 아티팩트 "VGI Scheduler 개편안").
    진단은 셋이었다: ① 앱에 '나'가 없다 ② 시간을 만지는 화면이 세 벌 ③ 안 쓰는 것이 자리를 차지.
    - **'나'** — 헤더의 `me-sel`(localStorage `vgi.me`, `state.me`). 시간표 기본 필터 = 나(`calmine` 나/전체 토글),
      내 시간 기본 = 나, 새 미팅 참여자에 나 + `members/{mid}.always`(항상 참여, 설정 탭 토글) 자동 체크,
      개인 구독은 `calMember||me`로 바로 켜짐. 멤버가 지워지면 `doRender`가 풀어 준다.
    - **탭** — 시간표 / 미팅 / 내 시간 / 설정. Projects 탭은 없앴고(데이터·`viewProjects`는 설정 탭의 접힘 `details.fold`
      안에 남김), `#projects` 해시는 설정으로 간다. 설정 = 멤버(역할 칸 제거, 항상 참여 추가) / 학기 / 시간표 칸 / 프로젝트(접힘).
    - **새 미팅 폼 3칸** — 이름·길이·참여자. 반복(기본 매주)·종류·장소·프로젝트·메모는 `details.mt-more`(수정 중 값이 있으면 펼침).
      후보 시작·종료일은 폼에서 뺐다 — `saveMeetingDraft`가 학기 범위로 채운다(스키마 호환용일 뿐, 이제 아무도 읽지 않는다).
    - **미팅 탭 = 보드가 첫 화면** — `viewMeetings`가 `state.batch`가 없으면(또는 single이면) `initBatch()`로 연다.
      카드 목록은 `mtListOpen` 접힘. 카드의 '가능 시간 찾기'는 `mtboard`(그 블록을 집은 채 보드로 스크롤)로 바뀜.
      `confirmMeeting`/`removeSeriesEvents`/`moveOccurrence`/`addOccurrence`/`swapOccurrence`/`setOccCancel`은 이제 **로컬 state에도
      낙관적으로 반영**한다 — 보드가 첫 화면이라 서버 에코를 기다리면 깜빡인다.
    - **시간 화면 한 벌 (P2-1)** — `findMeetingSlots`·`viewMeetingFind`·`viewFindBar`·`openFind`·`chipHtml`·`flatBody`를 지웠다.
      시간표 주간은 월~금 기본(`state.calWeekend`, localStorage `vgi.calWeekend`로 토·일 열), 블록 클릭 → 조작줄은 그대로.
      **시간 변경 / + 이 주 추가는 `openCalEdit(evid,mode)`** — `state.batch={...,single:{evid,mtid,mode:'move'|'extra',scope,dur}}`를
      만들고 시간표 자리에 `viewCalEditBar()+viewPuzzleGrid()`를 그린다. 같은 드래그 엔진이 돈다.
      single 모드의 규칙: `pzTray()`는 그 미팅 하나, `pzIgnoreSet()`은 move면 그 회차 하나(extra면 없음 — 같은 주 기존 회차와
      겹치면 안 되니까), `pzDurOf()`가 회차의 실제 길이(편집 줄 `pzsdur`로 바꿈). 놓는 순간 `applySingle` → `moveOccurrence`
      (이 주만) / `moveSeriesFrom`(이번 주부터 매주: 이 회차 이후를 지우고 `seriesStarts`로 다시 만든다, 지난 회차는 그대로) /
      `addOccurrence`. 다른 미팅 블록(`.swappable[data-swap]`)에 놓으면 `pzSwap` → `swapOccurrence`.
    - **되돌리기 토스트** — `toast(msg,{undo})`. 회차 취소(`setOccCancel`), 블록 내리기, 전부 내리기에 적용. 확정 취소·미팅 삭제·
      회차 삭제·멤버 삭제는 여전히 `confirm()`이되 문구를 "무엇이 사라지는지 → 되돌릴 수 있는지"로 통일.
    - **이 주 회차 정리** (`openWeekCancel(week)` → `viewWeekCancelModal` → `applyWeekCancel`) — 시간표 힌트 줄과 보드 바에서 연다.
      체크한 회차는 진행, 나머지는 `setOccCancel(…,true,true)`. 기본값: ✈ 부재자가 있는 회차만 체크 해제. 한 토스트로 전체 되돌리기.
    - **부하 계기** (`.pz-load`) — 놓인 블록 기준으로 가장 많이 들어가는 사람의 주간 합계 + 요일별. 실데이터에선 교수님 19.8h.
    - **월간** — 미팅 회차는 미팅색(`agg-event.mt`), 주말 열 `.62fr`. 캘린더 '일정 추가'의 종류 기본은 '기타'(미팅은 미팅 탭에서).
    - **톤** — 학기 경계 안내는 `.note.info`, 보드의 미입력자 경고는 사이드바 한 줄(`.pz-side-note`), 예외 목록 헤더에 멤버 이름,
      도움말은 6절로 다시 씀. 미구현으로 남긴 것: 권한 분리(P3-3, 아래 6절).
  - **리딩 그룹 발표 순서** (2026-12-21, 탭 `#reading` · `viewReading`). 매주 2명씩 돌아가며 발표하는 미팅(실데이터 `Reading Group`, 종류 논문 리딩)의
    학기별 '누가 언제' 표. 누구나 보고, 조정자만 고친다(발표 제목은 본인도).
    - **데이터는 `rotations/{미팅id}`, 주(월요일) 키**. 회차 id가 아니라 주로 적는 이유: 시간 변경(`regenSeriesFrom`)은 회차를 새 id로 다시 만들고,
      그 주만 옮기면 날짜가 바뀐다 — 주 키면 발표자가 그대로 따라간다. 시간표 블록·회차 줄·.ics 내보내기는 `rgPresentersOf(ev)`로 그 주 발표자를 보여준다.
    - **주 목록 `rgWeeks(mtid,sid)`** — 학기의 월요일마다 그 미팅 회차를 찾는다. 회차가 취소된 주 = 쉼(`kind:'cancelled'`), 회차가 아직 없는 주(4개월 너머) =
      마지막 정규 회차의 요일·시각으로 `planned`('예정'), 격주면 없는 주 `none`. 학기 경계 밖으로 떨어지는 첫·마지막 회차는 뺀다.
    - **기본 학기는 '다음 학기'**(`rgNextSemId` = 오늘 뒤에 시작하는 첫 학기). 없으면 조정자에게 `rgNextSemDraft`(다음 3/2 또는 9/1, 평일, 16주차 금요일) 만들기 칸을 띄운다.
      만들어도 `settings.activeSemester`는 건드리지 않는다(반복 불가 시간 기준이 바뀌면 안 되므로).
    - **채우기 `rgPlan`/`rgFill`** — 앞으로의(지난 주 제외) 쉬지 않는 주의 빈 자리를 명단 순서대로. 고르는 순서: ① 그 주 ✈ 부재가 아닌 사람 ② 이번 학기 횟수가 적은 사람
      ③ `rgCursor`(그 학기 첫 주 앞의 마지막 발표자 다음 순번)에서 가까운 사람 → **로테이션이 학기를 넘어 이어진다**. 명단 '다음' 표시도 같은 `rgPlan`으로 계산.
      명단 기본값 = 미팅 참여자 − `always`(교수님) − 비활성, 이름순. 처음 건드릴 때 `rgEnsureRoster`가 순서를 저장한다.
    - **옮기기 `rgPlace(mtid,mid,fromWk,toWk,seat)`** — 끌기·클릭 두 번 공용. 다른 주에서 오면 맞바꾸고, 명단에서 오면 그 자리 사람을 밀어내고, 같은 주 두 번은 거부.
      발표 제목(`papers`)은 사람을 따라간다. 드래그는 퍼즐 보드와 같은 원칙(고스트 `#rg-ghost` transform만, rAF, 드래그 중 `rgDrag`로 렌더 지연).
    - **쉼 `rgSkip`** — 그 주 회차가 있으면 `setOccCancel`로 취소(시간표에도 반영), 없으면 `skip` 표시. 그 주부터 발표자를 한 주씩 뒤로 밀고 마지막 주 사람은 빠진다(토스트로 알림·되돌리기).
      `rgUnskip`은 회차를 되살리고 그 주를 빈 자리로 둔다.
    - **Senior/Junior 나누기** (2026-12-21) — `split:{S,J}`(그룹별 한 주 인원, 기본 1+1), `rank/{mid}='S'|'J'`(없으면 Junior).
      자리 1..S는 Senior, 그 뒤는 Junior(`rgSeatGroup`). `rgPlan`이 자리마다 그 그룹 명단·그룹 안 cursor로 고르므로 **두 그룹이 각자 순서대로 돌고 학기를 넘어 이어진다**.
      한 그룹이 비면 그 자리만 비운다. 명단 사이드바가 그룹 칸(`data-rggroup`)으로 나뉘어 끌어 옮기면 소속이 바뀌고(→S/→J 버튼도),
      해제해도 `rank`는 남겨 둔다. **표의 발표 칸에는 Senior/Junior를 표시하지 않는다**(머리·색·표시 없음, 사용자 요청) — 구분은 명단 사이드바와 채우기 규칙에만.
    - **함께 발표** (2026-12-21) — 발표 하나(자리)를 두 명이 할 수 있다(`RG_MAX_CO=2`). `who`에서 같은 자리 번호를 쓴다.
      `rgSlots`가 자리→발표자 배열, `rgWeeks`의 주마다 `slots`·`seats`(자리마다 첫 사람, 예전 호환)·`all`(전부). 횟수·내 발표·cursor·시간표 표시는 `all` 기준.
      자리의 **＋함께**(`data-rgjoin`)에 끌어 놓거나 이름을 집고 누르면 `rgPlace(...,{join:true})`. 맞바꿀 때는 놓은 이름(`opt.occ`)과 바꾼다.
      제목은 자리에 하나 — 함께하는 사람 모두의 `papers`에 같은 값을 쓴다. 채우기(reset 아님)는 사람별 경로로만 써서 함께 발표를 건드리지 않는다.
    - Firebase multi-path update(`weeks/{wk}/who/{mid}` 같은 키)를 쓰므로 `tests/harness.mjs`·`tests/preview.mjs`의 update 스텁도 슬래시 경로를 처리하게 고쳤다.
    - 테스트는 `tests/reading.test.mjs`(21개). 남은 것: 개인 구독 피드(`calendar/generate.js`)에는 아직 발표자가 안 들어간다 — `rotations`를 읽어 DESCRIPTION에 넣으면 된다.
  - **이태영님의 `viewMeetingBoard`(커밋 6eb91fb)는 이 머지에서 되돌렸다** (2026-08-31, 저장소 주인 결정).
    같은 문제("미팅이 여러 개인데 시간은 한 주 안에서 서로 밀고 당긴다")를 클릭 배정 방식으로 푼 구현이었고,
    이쪽 퍼즐 보드와 화면·CSS가 정면으로 겹쳐 함께 둘 수 없었다. 그 커밋은 히스토리에 남아 있으니
    (`git show 6eb91fb`) 되살릴 여지는 있다. **다만 그 커밋의 좋은 부분은 가져왔다**:
    `tests/`(harness + 앱 테스트)와 `npm test`/`npm run preview` 스크립트는 그대로 살렸고,
    테스트는 퍼즐 보드에 맞게 고쳐 33개가 통과한다. 그가 지적한 "격자가 두 벌이면 규칙이 갈라진다"는
    아직 유효한 숙제다 — 지금 `weekGridTable`(Calendar 주간) / `viewMeetingFind`(가능 시간) /
    `viewPuzzleGrid`(퍼즐 보드) 세 벌이 공존한다. 다음에 정리할 것.

### 주요 AI 학회 마감 (2026-12-22)
- `calendar/conferences.js`가 배포 때 ccfddl/ccf-deadlines YAML(`conference/AI/*.yml`, MICCAI는 `MX/miccai.yml`, SIGGRAPH·SIGGRAPH Asia는 `CG/sig.yml`·`CG/siga.yml`)을 받아 `_site/conferences.json`·`conferences.ics`를 만든다. **DB를 쓰지 않는다.**
  마감 시각은 공지 시간대(AoE·UTC±N·PT — PT는 서머타임 포함)로 UTC ms(`at`)로 바꿔 둔다. 학회 기간은 `date` 글자("June 22-24, 2027")를 파싱.
  ARR은 독립 파일이 없어 ACL·EMNLP·NAACL·EACL 회차에서 comment에 ARR이 있고 commitment가 아닌 `deadline`을 모아 같은 시각은 하나로.
  180일 넘게 지난 회차는 뺀다. 학회 하나라도 받지 못하면 그 학회만 `--previous`(직전 배포본)에서 가져오고 `stale`에 적는다. 단계 전체가 실패하면 워크플로가 직전 파일을 복사.
- 앱: `start()`의 `loadConferences()`가 `SITE_BASE+'conferences.json'`(로컬이면 Pages 주소로 재시도)을 읽어 `state.confs`. 실패하면 조용히 아무것도 안 그린다.
  `confByDate`가 날짜별 마감·학회 기간 → 주간 종일 줄·월간 칸(`confChip`, 링크라서 칸의 caladd 클릭은 건너뛴다), `viewConfStrip`이 시간표 위 '다가오는 학회 마감'(75일 안 6개)과 학회 고르기 패널.
  고른 학회는 localStorage `vgi.confs`(없으면 json의 `keys[].on` 기본) + 고를 때 있던 key 목록 `vgi.confsKnown` — 나중에 추가된 기본 학회는 고른 사람에게도 켜져 보인다. 모두 숨김은 `vgi.confHide`. 구독 링크는 `conferences.ics`(기본 학회만).
- 학회 목록을 바꾸려면 `CONFERENCES`(conferences.js)만 고치면 된다 — `on:true`가 기본으로 보이는 학회.

## 4. 코드 구조 (단일 index.html, vanilla JS)

- CSS ~960줄 (밴드 앱 디자인 시스템 유지 + `.av-*`(주간 그리드), `.mt-*`(미팅 카드), `.x-*`(예외) 추가)
- JS `<script type="module">` 안에 전부. 섹션 순서:
  1. `firebaseConfig` / `DB_ROOT='vgi'` / `SITE_BASE`
  2. `state` — 탭·필터·드래프트·모달 상태 + 실시간 데이터 8종
  3. 유틸 (`$`, `esc`, `fmtDate`, `timeList`, `hm`, `overlap`, `sortedIds` …)
  4. 도메인 상수 (`EVENT_TYPES`, `EXC_TYPES`, 타입별 hue)
  5. Firebase (`initFirebase`, `R()`, `wErr`, `watchConnection`(오프라인 배너), `subscribeAll`)
  6. **가용성 엔진**: `excRange`, `weeklyBusy`, `memberAway`/`awayOf`(소프트), `memberBusy`, `locationBusy`
     + **배치 보드**: `batchDays`, `pzTray`, `pzIgnoreSet`, `pzDurOf`, `pzConflict`/`pzCanPlace`, `batchFreeMap`, `batchCands`, `solveBatch`, `autoPlace`,
       `initBatch`, `batchDiff`, `applyBatch` / 캘린더 회차 편집: `openCalEdit`, `applySingle`, `moveSeriesFrom`, `pzSwap` / 이 주 정리: `weekOccurrences`, `openWeekCancel`, `applyWeekCancel`
  7. 쓰기 동작 (member/semester/project/meeting/event/exception CRUD, `confirmMeeting`/`unconfirmMeeting`)
  8. 렌더 (`render`/`doRender` — 포커스·스크롤 보존, `syncScrollLock`)
  9. 뷰: `viewCalendar`(주간 `viewCalWeek` = 블록 보기 / 회차 편집 중엔 `viewCalEditBar`+`viewPuzzleGrid`, 월간 `viewCalMonth`) /
     `viewReading`(리딩 그룹 발표 순서 — 표 + 명단 사이드바) / `viewMeetings`(보드 `viewBatchCard`→`viewPuzzleGrid` + 접힌 카드 목록) / `viewMembers`(설정: 멤버·학기·칸·프로젝트 접힘) /
     `viewAvailability`(입력 현황 + 격자 + 예외) / 모달 4종(일정·예외·구독·이 주 회차 정리) / `viewHelp`
  10. PNG(`exportCalPNG`) / ICS(`exportCalICS`)
  11. `bindEvents` — 위임 클릭/체인지 핸들러, draft sync, Escape, **주간 그리드 페인팅 엔진**(박스 드래그, PC 즉시·모바일 long-press 320ms, pointercancel 복구)
  12. `start()` — 해시 라우팅(#calendar 등) + 구독 시작

**아키텍처 불변식 (건드릴 때 주의)**
- 모든 UI는 문자열 템플릿 → `#app.innerHTML` 전체 교체. 이벤트는 `#app`/`#hbar` 위임 리스너로만 (재렌더에도 살아남음).
- `render()`는 텍스트 입력 포커스 중·페인팅 중이면 defer (`deferRender`) → blur/commit 시 반영. 입력값은 change 이벤트 또는 저장 직전 `sync*Draft()`로 상태에 동기화.
- 쓰기는 **낙관적**: 로컬 state 먼저 변경 → doRender → FB 쓰기 `.catch(wErr)`. 서버 에코가 최종 상태.
- `R()`는 `vgi/` 프리픽스를 붙이되 `.info/*`(연결 감지)는 예외.
- 모달 열림 동안 `body.no-scroll`(position:fixed, 위치 기억·복원)로 배경 스크롤 잠금.

## 5. 검증된 것 (E2E, Playwright + Chrome)

멤버 3명·학기(2026 Fall) 생성 → 하빈 월 10:00~12:00 반복 불가 드래그 입력 → ECCV 출장(9/7~9/9) 예외 →
미팅(교수님+하빈, 60분, 9/7~9/11) 가능 시간 찾기 → **출장 3일 정확히 제외**(9/10·9/11만 제시) →
확정 → Lab Calendar 표시 → 두 번째 미팅 검색에서 **확정 일정과 겹치는 슬롯 자동 제외** 확인.
장소 충돌(`locationBusy`)도 엔진에 포함(같은 location 문자열의 확정 event와 겹치면 차단).

## 6. 남은 작업 (우선순위 순)

1. ~~개인 구독 .ics 피드 포팅~~ — 완료. `calendar/generate.js`가 `vgi/{members,events,exceptions,projects}`를 읽어 memberId별
   `calendars/{mid}.ics`를 만들고, deploy-pages.yml이 push 시 + 2시간 cron으로 돌린다(manifest 200 확인, 2026-09-02).
2. ~~반복 미팅~~ — 완료(회차 실체화). ~~학회 주간 일괄 취소~~ — 완료(이 주 회차 정리).
3. 모바일 실기기 점검 — 사용자가 "모바일은 고려하지 않아도 된다"고 했다(2026-09-02). 기본 대응만 유지.
4. (선택) **관리자 권한 분리 — 클라이언트 가림까지만 구현.** `settings.managers`(조정자)에 지정된 멤버가
   '나'로 선택된 브라우저만: 미팅·설정 탭이 보이고, 시간표에서 일정을 고치고(빈 칸 추가·시간 변경·취소·삭제),
   남의 '내 시간'도 대신 입력한다. 나머지는 보기 + 본인 '내 시간'(반복 페인팅·예외)만 — `isManager()` /
   `canEditAv(mid)`가 판정하고, UI 숨김에 더해 handleClick/handleChange 앞단의 `actAllowed()`(MANAGER_ACTS)가
   이중 방어한다. 비우면 전원 조정자, 유효하지 않은 id만 남으면 전원으로 복귀(잠금 사고 방지).
   이것은 화면 가림일 뿐이며(누구나 '나'를 바꿔 뚫을 수 있다) 진짜 권한은 여전히 Firebase Auth + 규칙이 필요하다. 현재는 밴드 앱과 같은 "링크 아는 사람 전부 편집" 모델이다.
   `members/{mid}.role`은 자유 텍스트 표시용일 뿐 권한과 무관하고, 도움말의 "학기 시작 (관리자)"도 안내 문구일 뿐이다.
   실제로 나누려면 Firebase Auth(구글 로그인) + RTDB 규칙에서 `admins/{uid}` 화이트리스트 확인이 필요하다.
   지금 RTDB 규칙은 `vgi` 경로 전체가 `.read`/`.write` 공개라, 클라이언트에서 버튼만 숨기는 것은 보호가 되지 않는다.

## 7. 함정·주의사항

- **밴드 저장소와 히스토리 공유**: 이 repo는 Talmood-BandScheduler의 클론에서 출발. 리모트는 새 repo로 교체됨. 밴드 쪽에 push할 일 없음.
- `_site/`, `firebase-debug.log`는 밴드 시절 잔재 (gitignore 처리됨/무해).
- RTDB 규칙은 vgi 외 경로 전부 거부 — 새 최상위 경로를 추가하면 규칙도 함께 열어야 한다.
- 시간 저장은 모두 **로컬(KST) 기준 ms** 또는 "YYYY-MM-DD"/"HH:MM" 문자열. 타임존 로직 없음 (연구실 로컬 전제).
- `findMeetingSlots`는 오늘 이전 날짜를 자동 제외하고, 후보 80개에서 잘라 `truncated` 플래그를 세운다.
- 학기 밖 날짜엔 주간 반복이 적용되지 않음(`weeklyBusy`의 학기 범위 체크) — 의도된 동작.
- **칸 단위(`slotMinutes`)를 바꾸면 저장된 반복 불가 시간이 격자에서 미끄러진다.** `weeklyBusy`는 칸 단위로 걸으며
  `hm(t)` 키를 정확히 찾으므로, 30분 격자에 저장된 `09:30`은 20분 격자에서 **조회조차 되지 않아 '가능'으로 보인다**.
  그래서 설정 변경은 `changeSlot()`을 타고 `remapAvailability()`가 겹치는 칸을 새 격자로 옮긴다
  (경계는 불가 쪽으로 넓어진다 — 사람을 잘못 넣는 것보다 넓게 막는 편이 안전).
  2026-08-28에 30분 → **20분**으로 전환하며 17명분 422칸 → 661칸으로 이전했다(막힌 총 시간 12,660분 → 13,220분, +4.4%).
- 미팅 길이가 칸 단위의 배수가 아니면(20분 격자의 30분 미팅) 후보 계산이 다음 칸까지 비어 있기를 요구해 조금 빡빡해진다.
  `durChoices()`가 칸 단위의 배수만 제시하고, 배치 화면의 `길이 맞추기`로 선택한 미팅을 한꺼번에 바꿀 수 있다.
- 테스트 시 실DB에 쓰게 되므로 테스트 후 `vgi/` 하위 경로 정리 습관 유지 (settings는 남길 것).

## 8. 밴드 앱 쪽 참고 (별개 프로젝트, 계속 운영 중)

Talmood-BandScheduler는 이 세션에서 함께 개선됨: UI/UX 개편(TALENDAR 리브랜딩, 모바일 풀블리드, 접근성),
동방 사용표(개인 연습 시트, 한 칸 다중 이름 토글) 추가. 그쪽 DB(talmood-timetable)와 이 프로젝트는 이제 완전 무관하다.
