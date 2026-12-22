# CONTEXT.md — 개발 인수인계 문서

> 이 문서는 2026-12-23까지의 개발 세션(임하빈 + Claude, 일부 이태영) 내용을 다음 작업자가 이어받을 수 있게 정리한 것이다.
> 새 작업을 시작하기 전에 이 문서와 README.md를 먼저 읽을 것.
> **화면과 조작은 4절이 지금 기준이다.** 3절의 날짜 붙은 항목은 왜 그렇게 되었는지의 기록이다.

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
settings/            { activeSemester(겹치는 날에만 쓴다 — 4절), slotMinutes(지금 10 — 10/20/30/60), dayStart(9), dayEnd(21), managers:{mid:true} }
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
                       weeks:{"월요일 YYYY-MM-DD":{who:{mid:자리(1부터, 같은 번호=함께 발표)}, papers:{mid:"제목"}, note, skip,
                              pushed?, spill?}}, ts }   ← 쉬면서 뒤로 민 주(pushed)와 밀려나 자리가 없어진 마지막 발표자(spill) — 다시 진행할 때 당겨 되돌린다
events/{evid}        { title, type, start(ms), end(ms), participants:{mid:true},
                       projectId, location, meetingId?, ts,
                       seriesId?,          ← 이 회차가 속한 미팅 id (= mtid)
                       seriesDate?,        ← 원래 회차 날짜 "YYYY-MM-DD"
                       status?,            ← 'cancelled' (삭제 대신 취소 표시)
                       moved?, home?, extra? }    ← 그 주만 시간 조정됨 / 옮기기 전 자리 {start,end} / 그 주에 추가된 회차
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
  - _('가능 시간 찾기' 격자(`findMeetingSlots`·`openFind`)는 2026-09-02에 없앴다. 시간을 만지는 화면은 보드 한 벌이다.)_
  - **"전원 가능"이 수상하게 많으면 대개 계산이 아니라 범위 문제다.** `weeklyBusy`는 그날이 든 학기 안에서만 적용되므로
    학기 밖 날짜는 제약이 없어 전부 가능으로 나온다(제목 옆의 `방학` 표시가 그 뜻이다). 매주 안 되는 시간을 안 낸 사람도 늘 가능으로 계산된다 —
    보드 왼쪽과 '내 시간'의 입력 현황에 이름이 나온다.
  - **퍼즐 배치 보드** (2026-08-28 구현. 같은 날 '자동 배치 → 결과 확인' 초안을 퍼즐 UI로 개편 — 사용자 요구:
    "블록이 정해져 있고, 주간 시간표에 그 블록을 채워 넣고, 블록을 선택하면 가능한 시간이 나오도록").
    미팅마다 길이가 다른 **블록**을 한 주(월~금) 시간표 위에 직접 놓는다 — Meetings 탭 `🧩 퍼즐 배치`.
    - **드래그&드랍이 기본 조작** (2026-08-28). 지금의 끌기 방식은 4절.
    - **드래그 성능** (실측: 시작 21ms, 프레임 처리 평균 0.11ms/최대 0.6ms). 셋 다 필요했다:
      ① 고스트를 `left/top` 대신 `transform: translate3d` + `will-change`로 옮기고, 자유 이동엔 transition을 두지 않는다
         (transition이 걸려 있으면 커서보다 늦게 따라와 그 자체로 '랙'처럼 보인다 — 스냅될 때만 .08s).
      ② pointermove는 좌표만 저장하고 **rAF로 한 프레임에 한 번만** 처리(`pzFrame`).
      ③ 놓을 수 있는 시각(`pzMap`)은 집을 때 한 번만 구한다. 집는 순간의 재렌더도 전체가 아니라 **보드만**(`pzRepaint`).
    - **확정된 미팅도 블록이다** (2026-08-28, "이미 배치된 시간표도 뺐다가 넣을 수 있도록"). `pzTray()`는 모든 미팅을
      돌려주고 `pzSeed(week)`가 확정 미팅을 그 주 회차 시각(없으면 확정 시각의 요일·시각)으로 보드에 미리 올린다.
      보드에 올라온 미팅의 회차 event는 `pzIgnoreSet()`으로 가용성 계산에서 뺀다 — 안 그러면 자기 자신 때문에
      놓을 자리가 없다고 나온다(`memberBusy`/`locationBusy`에 `ignoreSet` 인자를 추가한 이유).
      `batchDiff()`가 **새로 확정 / 변경 / 내림**을 세고 `applyBatch`가 반영한다. 2026-12-22부터는 회차를 지우고 다시 만들지 않고
      제자리에서 시각만 바꾼다(`retimeSeries`) — 취소해 둔 주와 그 주만 옮긴 회차가 남는다.
    - **20분 구분선은 없앴다** ("부드럽게 이어질 수 있도록"). 지금은 표가 아니라 열마다 `position:absolute` 블록이고 정시 선만 뒤에 깐다(`gridFrame`).
    - 충돌 기준은 **시간 겹침 + (같은 사람 | 같은 장소)** — 참여자가 겹치지 않으면 같은 시간에 나란히 놓을 수 있다.
    - `남은 블록 자동 배치` = 동적 MRV 그리디 → 실패 시 되돌아가는 DFS(1.5초 상한). `solveBatch(items,mode,fixed)`의
      `fixed`가 이미 놓인 블록(고정 제약). 후보는 `batchFreeMap`(멤버 x 칸)을 한 번만 만들어 `batchCands`가 훑는다.
      실데이터 19개 기준 수 ms. mode: `spread`(요일 고르게, 기본)/`compact`(붙여서 몰기).
    - 주를 넘기면(`batchGoWeek`) 확정 블록은 그 주의 실제 회차 자리(`pzSeed`)로 다시 올라오고, 저장 전 변경(`b.pend`)만 그 위에 얹힌다(`batchView`).
      그 주 회차가 취소됐으면 `off`(점선)로 올린다 — 반복 패턴상 그 시간은 여전히 그 미팅 자리.
    - 보드가 처음 여는 주(`defaultBatchWeek`)는 **금·토·일이면 다음 주** — 지난 칸엔 못 놓으니 금요일 오후에 이번 주를 열면 빈 칸이 다 회색이었다.
    - 적용은 변경마다 적힌 **시작 주부터만** 미친다. 그 전 회차(지난 기록)는 남고, 적용 후에도 보던 주에 머문다.
    - **학기 밖 날짜도 배치 허용**(사용자 결정, 2026-08-28) — 다만 그 날짜엔 주간 반복 불가가 적용되지 않아
      실제보다 널널해 보인다.
    - 새로 확정은 `confirmMeeting(mtid,s,e,silent)` 하나로(회차를 만드는 길을 한 곳에). 매주인지 한 번인지는 그 미팅의 반복 설정을 따른다.
  - **예외(휴가·출장·학회)는 소프트 제약** (2026-08-31). memberBusy에서 빼고 memberAway/awayOf로 분리 —
    배정·자동 배치를 막지 않고, 후보 칸·놓인 블록·회차 목록·주간 블록에 ✈(빠지는 사람 이름)로만 표시한다.
    자동 배치(solveBatch.order)는 부재자가 있는 자리를 뒤로 미룬다. 근거: "학회 기간에도 특정 미팅은
    진행한다"는 요구 — 예외를 하드로 막으면 그 미팅을 넣을 수 없다. 주간 반복 불가와 확정 일정은 여전히 하드.
  - **2026-09-02 사용성 개편** — 진단은 셋이었다: ① 앱에 '나'가 없다 ② 시간을 만지는 화면이 세 벌 ③ 안 쓰는 것이 자리를 차지.
    그래서 정한 것 가운데 지금도 유효한 것: '나'(localStorage `vgi.me`, `state.me`)가 시간표·내 시간·새 미팅·구독의 기준 /
    `members/{mid}.always`(늘 들어가는 사람)는 새 미팅에 자동 포함 / 새 미팅은 이름·길이·참여자가 먼저, 나머지는 접힘 /
    시간을 만지는 엔진은 한 벌(회차 하나 고치기도 `state.batch.single`로 같은 보드 엔진) /
    회차를 바꾸는 함수는 모두 로컬 state에 먼저 반영(서버 에코를 기다리면 깜빡인다). 화면 구성은 그 뒤 바뀌었다 — 4절.
  - **리딩 그룹 발표 순서** (2026-12-21, 탭 `#reading` · `viewReading`). 매주 2명씩 돌아가며 발표하는 미팅(실데이터 `Reading Group`, 종류 논문 리딩)의
    학기별 '누가 언제' 표. 누구나 보고, 조정자만 고친다(발표 제목은 본인도). 화면은 4절.
    - **데이터는 `rotations/{미팅id}`, 주(월요일) 키**. 회차 id가 아니라 주로 적는 이유: 회차는 새 id로 다시 만들어질 수 있고,
      그 주만 옮기면 날짜가 바뀐다 — 주 키면 발표자가 그대로 따라간다. 시간표 블록·회차 줄·.ics 내보내기는 `rgPresentersOf(ev)`로 그 주 발표자를 보여준다.
    - **주 목록 `rgWeeks(mtid,sid)`** — 학기의 월요일마다 그 주에 속한 회차(`occWk`)를 찾는다. 있으면 `on`, 취소됐으면 `cancelled`(쉼), 아직 안 만든 주(4개월 너머)는
      마지막 정규 회차의 요일·시각으로 `planned`, 만들었다가 지운 주는 `gone`(화면에 '이 주 회차 없음'), 격주라 없는 주는 `none`. `gone`에는 배정하지 않고,
      그런 주에 발표자가 남아 있으면 `lost`로 표시한다. 학기 경계 밖으로 떨어지는 첫·마지막 회차는 뺀다.
    - **기본 학기는 날짜로**(`rgSemId` → `semNow`: 진행 중인 학기, 방학이면 다음 학기). 다음 학기가 없으면 조정자에게 만들기 칸(`rgNextSemDraft`: 다음 3/2 또는 9/1, 평일, 16주차 금요일)이 나온다.
    - **채우기 `rgPlan`/`rgFill`** — 앞으로의(지난 주 제외) 쉬지 않는 주의 빈 자리를 명단 순서대로. 고르는 순서: ① 그 주 ✈ 부재가 아닌 사람 ② 이번 학기 횟수가 적은 사람
      ③ `rgCursor`(그 학기 첫 주 앞의 마지막 발표자 다음 순번)에서 가까운 사람 → **로테이션이 학기를 넘어 이어진다**. 명단 '다음' 표시도 같은 `rgPlan`으로 계산.
      명단 기본값 = 미팅 참여자 − `always`(교수님) − 비활성, 이름순. 처음 건드릴 때 `rgEnsureRoster`가 순서를 저장한다.
      '활동 중'을 끈 멤버는 명단에 순번이 남아도 고르지 않는다. 다시 켜면 그 순번으로 돌아온다.
    - **옮기기 `rgPlace(mtid,mid,fromWk,toWk,seat)`** — 끌기·클릭 두 번 공용. 다른 주에서 오면 맞바꾸고, 명단에서 오면 그 자리 사람을 밀어내고, 같은 주 두 번은 거부.
      발표 제목(`papers`)은 사람을 따라간다. 드래그는 퍼즐 보드와 같은 원칙(고스트 `#rg-ghost` transform만, rAF, 드래그 중 `rgDrag`로 렌더 지연).
    - **쉬기 `rgSkip`** — 그 주 회차가 있으면 취소(시간표에도 반영), 없으면 `skip` 표시. 그 주부터 발표자를 한 주씩 뒤로 밀고 마지막 주 사람은 빠진다(알림·되돌리기).
      `rgUnskip`은 회차를 되살리고 뒤 발표자를 한 주씩 다시 당긴다. 시간표에서 그 회차를 쉬게 하거나 되살리거나 지워도 같은 일이 일어난다(`toggleOcc`·`deleteOccurrence`).
      `pushed`는 민 시각(ms)이고 `spill`은 나중에 쉰 주가 넘겨받는다. 그래서 두 주를 쉰 뒤 어느 쪽부터 다시 진행해도 밀려난 사람이 돌아온다. **지난 주는 밀거나 당기지 않는다.**
    - **되돌리기 `rgKeep(mtid)`** — 바꾸기 전에 불러 두고 바꾼 뒤 그 결과를 부르면 되돌리는 함수가 나온다. 그 사이 적은 논문 제목은 남기고, 발표 순서를 누가 또 바꿨으면 되돌리지 않는다.
      '처음부터 다시 짜기'는 적어 둔 제목을 그 사람의 새 주로 옮긴다.
    - **Senior/Junior 나누기** (2026-12-21) — `split:{S,J}`(그룹별 한 주 인원, 기본 1+1), `rank/{mid}='S'|'J'`(없으면 Junior).
      자리 1..S는 Senior, 그 뒤는 Junior(`rgSeatGroup`). `rgPlan`이 자리마다 그 그룹 명단·그룹 안 cursor로 고르므로 **두 그룹이 각자 순서대로 돌고 학기를 넘어 이어진다**.
      한 그룹이 비면 그 자리만 비운다. 명단 사이드바가 그룹 칸(`data-rggroup`)으로 나뉘어 끌어 옮기면 소속이 바뀌고(→S/→J 버튼도),
      해제해도 `rank`는 남겨 둔다. **표의 발표 칸에는 Senior/Junior를 표시하지 않는다**(머리·색·표시 없음, 사용자 요청) — 구분은 명단 사이드바와 채우기 규칙에만.
    - **함께 발표** (2026-12-21) — 발표 하나(자리)를 두 명이 할 수 있다(`RG_MAX_CO=2`). `who`에서 같은 자리 번호를 쓴다.
      `rgSlots`가 자리→발표자 배열, `rgWeeks`의 주마다 `slots`·`seats`(자리마다 첫 사람, 예전 호환)·`all`(전부). 횟수·내 발표·cursor·시간표 표시는 `all` 기준.
      자리의 **＋함께**(`data-rgjoin`)에 끌어 놓거나 이름을 집고 누르면 `rgPlace(...,{join:true})`. 맞바꿀 때는 놓은 이름(`opt.occ`)과 바꾼다.
      제목은 자리에 하나 — 함께하는 사람 모두의 `papers`에 같은 값을 쓴다. 채우기(reset 아님)는 사람별 경로로만 써서 함께 발표를 건드리지 않는다.
    - Firebase multi-path update(`weeks/{wk}/who/{mid}` 같은 키)를 쓰므로 `tests/harness.mjs`·`tests/preview.mjs`의 update 스텁도 슬래시 경로를 처리하게 고쳤다.
    - 테스트는 `tests/reading.test.mjs`. 남은 것: 개인 구독 피드(`calendar/generate.js`)에는 아직 발표자가 안 들어간다 — `rotations`를 읽어 DESCRIPTION에 넣으면 된다.
  - **이태영님의 `viewMeetingBoard`(커밋 6eb91fb)는 이 머지에서 되돌렸다** (2026-08-31, 저장소 주인 결정).
    같은 문제("미팅이 여러 개인데 시간은 한 주 안에서 서로 밀고 당긴다")를 클릭 배정 방식으로 푼 구현이었고,
    이쪽 퍼즐 보드와 화면·CSS가 정면으로 겹쳐 함께 둘 수 없었다. 그 커밋은 히스토리에 남아 있으니
    (`git show 6eb91fb`) 되살릴 여지는 있다. **다만 그 커밋의 좋은 부분은 가져왔다**:
    `tests/`(harness + 앱 테스트)와 `npm test`/`npm run preview` 스크립트는 그대로 살렸다. 그가 지적한 "격자가 두 벌이면 규칙이 갈라진다"는
    2026-12-22에 정리했다 — 시간표·보드·내 시간이 같은 틀(`gridFrame`/`gridGeo`)과 같은 판정 함수를 쓴다.

### 주요 AI 학회 마감 (2026-12-22)
- `calendar/conferences.js`가 배포 때 ccfddl/ccf-deadlines YAML(`conference/AI/*.yml`, MICCAI는 `MX/miccai.yml`, SIGGRAPH·SIGGRAPH Asia는 `CG/sig.yml`·`CG/siga.yml`)을 받아 `_site/conferences.json`·`conferences.ics`를 만든다. **DB를 쓰지 않는다.**
  마감 시각은 공지 시간대(AoE·UTC±N·PT — PT는 서머타임 포함)로 UTC ms(`at`)로 바꿔 둔다. 학회 기간은 `date` 글자("June 22-24, 2027")를 파싱.
  ARR은 독립 파일이 없어 ACL·EMNLP·NAACL·EACL 회차에서 comment에 ARR이 있고 commitment가 아닌 `deadline`을 모아 같은 시각은 하나로.
  180일 넘게 지난 회차는 뺀다. 학회 하나라도 받지 못하면 그 학회만 `--previous`(직전 배포본)에서 가져오고 `stale`에 적는다. 단계 전체가 실패하면 워크플로가 직전 파일을 복사.
- 앱: `start()`의 `loadConferences()`가 `SITE_BASE+'conferences.json'`(로컬이면 Pages 주소로 재시도)을 읽어 `state.confs`. 실패하면 조용히 아무것도 안 그린다.
  `confByDate`가 날짜별 마감·학회 기간 → 주간 종일 줄·월간 칸(`confChip`, 링크라서 칸의 caladd 클릭은 건너뛴다). 왼쪽의 '학회 마감'(`viewConfStrip`, 75일 안 가까운 순)에 목록과 학회 고르기가 있다.
  고른 학회는 localStorage `vgi.confs`(없으면 json의 `keys[].on` 기본) + 고를 때 있던 key 목록 `vgi.confsKnown` — 나중에 추가된 기본 학회는 고른 사람에게도 켜져 보인다. 모두 숨김은 `vgi.confHide`. 구독 링크는 `conferences.ics`(기본 학회만).
- 학회 목록을 바꾸려면 `CONFERENCES`(conferences.js)만 고치면 된다 — `on:true`가 기본으로 보이는 학회.

## 4. 지금 화면 (2026-12-22 조작 개편, 2026-12-23 디자인 전면 교체)

12-22에 구조(단일 파일, 데이터 모델, 가용성 엔진)는 그대로 두고 화면과 조작을 새로 짰다. 기능은 좋아졌지만 보라→크림슨 머리띠, 테두리 두른 파스텔, 아이콘 단추가 "올드하고 AI가 만든 느낌"이라는 평을 받아 12-23에 모양을 처음부터 다시 정했다.

### 틀
- **책상과 종이.** 회색 바탕(책상) 위에 흰 종이 한 장(`.main`)이 있고, 왼쪽 책상(`--rail`, 260px)에 로고, 탭, 도구, 나·찾기·도움말이 있다. 본문은 창 높이에 맞고 안쪽 상자만 스크롤한다. 높이 789px에서 09~18시가 스크롤 없이 보인다(`gridPpm`).
- **왼쪽 도구는 탭마다 다르다.** 시간표와 목록은 `viewCtx`(내 다음 미팅 `viewNext`, 내 다음 발표, 작은 달력 `viewMiniMonth`, 학회 마감 `viewConfStrip`), 보드는 남은 블록과 바뀐 것, 리딩 그룹은 명단, 내 시간은 빠지는 날과 입력 현황.
- **종이의 첫 줄**(`.tb`, `stageRow`)에 오늘, 앞뒤 단추, 보는 기간, 그 탭의 조작이 모두 있다. 앞뒤 단추가 날짜보다 앞에 있어 주를 넘겨도 자리가 움직이지 않는다. 덜 쓰는 것(이 주 정리, PNG, 글 복사, .ics, 구독)은 `…` 안에 있다.
- **움직임**은 사용자가 직접 바꾼 순간에만(`glide(fn,'move'|'tab'|'fade')` = View Transitions). 서버 에코로 다시 그릴 때는 바로 그린다.

### 화면별
- **시간표** — 블록을 누르면 옆에 상세(`viewEvPop`, 자리는 `placePop`). 조정자는 **블록을 끌어서 그 회차를 바로 옮긴다**: 다른 미팅 위에 놓으면 맞바꾸고, 아래 끝을 끌면 길이, 왼쪽·오른쪽 끝에 잠깐 대면 앞뒤 주. 옮긴 뒤 알림의 `○ 주부터 매주`로 남은 회차 전부. 빈 곳을 끌면 새 일정. 월간은 한 달이 한 화면에 들어오게 줄 높이를 맞춘다(끌기는 없음). 여러 사람의 휴가를 묶은 줄을 누르면 한 명씩 펼친다(`viewXList`). 내보내기에는 이 주와 `앞으로의 일정 모두`(`calICS(true)`)가 있다.
- **미팅 › 보드** — 블록을 집으면 놓을 수 있는 구간만 초록(`pzZones`)이고, 막힌 곳은 이유가 나온다(`pzWhy`). 바꾼 것은 `b.pend`에 모였다가 `적용`에서 저장된다. **놓은 뒤 다음 블록을 저절로 집지 않는다.** 블록은 그 주에 실제로 열리는 미팅만 나온다(`pzSeed`·`pzRuns`) — 한 번만 하는 미팅은 잡힌 그 주에만, 격주가 쉬는 주와 종료일 뒤에는 없다. **이미 회차를 한 주에는 다시 놓이지 않는다** — 끌든, 길이를 바꾸든, 내렸다 다시 놓든, 자동 배치든 다음 회차부터다(`pzHeld`·`pzSkip`). 놓아 둔 사이에 그 시각이 지나면 `적용`이 다음 회차부터로 저장하고, 남은 회차가 없으면(한 번만 하는 미팅, 종료일 뒤) 저장하지 않고 놓아 둔 채로 남긴다. 종료일 뒤로는 놓을 수 없다(`pzEnds`).
- **미팅 › 목록** — 줄을 고르면 오른쪽에 그 미팅의 정보와 회차. 사람 이름이나 초성으로 거른다. 다음 회차가 평소와 다르면 `이 주만`(다음 주에 돌아온다)이나 `이 주까지`(다음 주부터 자리가 바뀐다)를 붙인다 — 판단은 `usualOf`·`turnOf`.
- **내 시간** — 같은 시간표 틀 위에 안 되는 시간을 끌어서 칠하고, 칠한 곳을 끌면 지우고, 끝을 잡으면 늘인다. 매주 들어가는 미팅이 옅게 깔려 겹치면 바로 보인다. 지난 학기 것 가져오기, 빠지는 날, 입력 현황.
- **리딩 그룹** — 달마다 한 줄인 노선도. 이름 끌기, ＋함께, 쉬기, 다음 학기 만들기. 방학에 실제로 열리는 주는 맨 위에 따로 붙고(`brk`) 자동 채우기에서 빠진다. 자세한 규칙은 3절.
- **설정** — 멤버(이름·이메일·새 미팅에 자동·조정자·활동 중), 학기, 시간표 칸, 프로젝트.
- **찾기**(`/` 또는 ⌘K, `findItems`) — 미팅·사람·날짜·할 일을 한 칸에서. 초성도 된다. **단축키**는 `SHORTCUTS` 한 곳에 적고 도움말이 그것을 보여준다.
- **주소** — `#calendar/2027-01-04`(그 주), `#calendar/2027-01`(그 달), 나머지는 탭 이름(`hashOf`/`readHash`). 뒤로 가기는 탭 단위.

### 모양에서 지킬 것 (2026-12-23)
- **화면은 흑백, 색은 미팅 블록에만.** 크림슨(`--hot`)은 '지금'과 '급한 것'에만, 노란 형광펜은 리딩 그룹에서 내 이름에만. 그러데이션, 장식 아이콘, 테두리 두른 단추는 쓰지 않는다. 탭은 글자만. 한 화면에 검은 단추는 하나.
- **모양의 차이마다 뜻은 하나다.** 사용자가 시간표를 보고 "진한 거랑 연한 거랑 무슨 차이지?"라고 물었다. 설명이 필요한 차이는 넣지 않는다.
  - 블록은 모두 같은 옅은 바탕이다. **`전체` 보기에서 내가 들어가는 미팅에만 그 색의 테두리**를 두르고(`isMine` → `.mine`), 그 뜻을 표 위에 적어 둔다(`.lgd`). 진하게 칠해 구분하던 것은 사용자 요청으로 바꿨다. `나` 보기에는 모두 내 것이라 테두리가 없다.
  - 보드에서 **점선 테두리**는 아직 적용하지 않은 블록(`.chg`)이다. **진하게 차는 것**은 지금 집었거나 상세를 연 블록뿐이다.
  - 취소된 회차는 색 없이 회색에 취소선. 끝난 미팅이라고 옅어지지 않는다(지난 날은 요일 머리만 옅다).
  - 블록을 집으면 다른 블록이 모두 회색이 되어 놓을 수 있는 초록 구간과 든 블록만 색이 남는다.
- **미팅 색은 등록 순서로**(`meetingHue` → `HUES`) 정한다. 순서는 같은 요일이나 같은 사람의 미팅, 이어서 등록한 미팅이 비슷한 색이 되지 않게 골랐다. 색마다 네 톤(`hueVars`: 글자 `--pc`, 바탕 `--pcb`, 테두리와 집은 블록 `--pcd`, 그 위 글자 `--pct`)이고 노랑과 연두는 위 글자가 어둡다. 색상환의 값(OKLCH)에서 hex로 바꿔 내보낸다(html2canvas가 `oklch()`를 못 읽는다).
- **이름이 이미 종류를 말하면 꼬리표를 붙이지 않는다**(`typeTag`, `TYPE_SAID`) — 'Reading Group'에 '논문 리딩'을 또 적지 않는다. 자리가 모자라면 글자를 자르지 않고 덜 중요한 것(시간, 꼬리표)을 통째로 뺀다.

### 지킬 것
- **학기는 날짜로 정한다**(`semAt(ds)`, 지금 볼 학기는 `semNow()`). `settings.activeSemester`는 두 학기가 겹치는 날에만 본다. 예전엔 이 값 하나만 봐서, 학기가 바뀌었는데 설정을 안 바꾸면 매주 안 되는 시간이 통째로 무시됐다. 그래서 '활성 학기' 고르기는 화면에서 없앴다.
- **아홉 경로가 다 와야 화면을 믿는다**(`PATHS`, `subscribeAll`). 그 전에는 `state.loading`이라 '나'나 조정자 여부를 지우거나 새로 판단하지 않는다. 불러오는 동안 탭 수는 지난번 조정자 여부(`vgi.mgr`)로 정한다. 8초가 지나면 연결 안내가 나온다.
- **배치 보드의 변경은 `b.pend` 한 곳에** — `{미팅:{s,e,wk}}`(wk 주부터 이 시각) 또는 `{미팅:{drop:true}}`. `b.placed`는 보고 있는 주에 얹어 본 모습일 뿐이라 직접 고치지 않는다(`pzPut`·`pzTake`·`pzRevert`·`pzFrom`만).
- **매주 시간을 바꿀 때 회차를 지우고 새로 만들지 않는다**(`retimeSeries`). 구독한 캘린더에서 같은 일정이 움직이고, 취소해 둔 주와 그 주만 옮긴 회차가 남는다.
- **겹침 판정은 한 벌** — 일정은 `slotWhy`, 보드는 `pzWhy`, 창 안의 안내는 `evClash`/`xHits`. ✈ 부재는 경고일 뿐 막지 않는다.
- **되돌릴 수 있으면 묻지 않는다** — `toast(msg,{undo})`, 알림 없이 되돌리기만 둘 때는 `noteUndo(fn,말)`. ⌘Z는 5분 안의 일을 뒤에서부터 하나씩 물린다(`_undo` 최대 30개). 확인 창(`ask`)은 되돌릴 수 없거나 크게 지우는 일에만.
- **되돌리기와 저장은 내가 바꾼 항목만** — 여럿이 같이 쓰므로 통째로 덮어쓰면 남의 변경이 사라진다. 창은 열 때의 값(`base`)과 달라진 항목만 저장하고(`mergeDraft`·`putPart`·`syncSeries`), 되돌리기는 내가 바꾼 항목만 푼다(`undoDiff`; 시리즈는 바꾸기 전에 `seriesUndo(ids)`를 부르고 바꾼 뒤 그 결과를 한 번 더 부르면 되돌리는 함수가 나온다). 그 사이 같은 항목이 또 바뀌었으면 `false`를, 일부만 됐으면 알릴 문장을 돌려준다(`undoSum`). 화면은 그대로 말한다. 사람은 넣고 뺀 사람만 합치고(`mergeSet`), **시각은 시작과 길이로** 합친다. 시작과 끝을 따로 합치면 끝이 시작보다 빠른 회차가 저장된다. 지운 회차를 되살리는 되돌리기는 그 사이 확정 여부, 반복, 매주 자리가 바뀌었으면 하지 않는다(`restoreSeries`). 되살리면 한 주에 둘이 된다.
- **회차가 속한 주는 `occWk(ev)`로 묻는다** — 다른 주로 옮긴 회차도 원래 주(`seriesDate`)에 속한다. `start`로 주를 구하면 옮긴 회차가 남의 주에 섞인다. `moved` 표시는 `atHome`이 정하고, 제자리로 돌아오면 지운다. 원래 자리는 처음 옮길 때 그 회차의 `home`에 적는다(`homeOf`·`usualOf`) — 매주 시간이 바뀌는 때에는 앞뒤 회차를 보고 짐작하면 틀린다. 매주 자리를 바꾸면 그 주만 옮겨 둔 회차의 `home`도 새 자리로 바꾼다(`retimeSeries`).
- **발표 순서는 실제 날짜로 센다**(`rgAt`·`rgAhead`) — 회차를 다음 정규 회차 뒤로 옮길 수 있어서, 주 번호로 세면 '다음' 표시가 틀리고 쉬기가 발표자를 앞당긴다.
- **적던 것을 버리지 않는다** — 창을 닫으면 `다시 열기`가 나온다(`closeDraft`).
- **리딩 그룹 발표 칸에는 Senior/Junior를 표시하지 않는다**(사용자 요청). 표·복사한 글·PNG 모두. 구분은 명단에만.
- **화상회의 주소는 글자로 보이지 않는다**(`placeOf`) — 암호가 들어 있다. '참여' 단추와 주소 복사로만 쓴다.
- 조정자가 아닌 사람에게는 못 누르는 단추를 보여주지 않는다.
- 아이콘은 Lucide(ISC)에서 쓰는 것만 `ICON`에 넣어 둔다. 이모지는 OS마다 모양이 달라 쓰지 않는다. 글꼴은 Pretendard Variable(CDN).
- 같은 일에는 한 낱말: 회차는 `이 주 취소` ↔ `다시 진행`, 리딩 그룹의 주는 `쉬기` ↔ `다시 진행`(발표자가 한 주씩 밀린다), 미팅은 `시간표에서 내리기`, 창은 `닫기`.

## 5. 코드 구조 (단일 index.html, vanilla JS)

- CSS ~700줄, JS는 `<script type="module">` 하나에 전부. JS 섹션 순서:
  1. `firebaseConfig` / `DB_ROOT='vgi'` / 로고 / `SITE_BASE`
  2. `state` — 탭·필터·초안·창 상태 + 실시간 데이터 9종
  3. 유틸 (`$`, `esc`, `toast`/`runUndo`, `ask`, `fmtDate`, `weekOf`(일~토 배열), `mondayOf`, `sortedIds` …)
  4. 도메인 상수와 색 (`EVENT_TYPES`, `EXC_TYPES`, `okHex`·`TONES`·`meetingHue`, 반복)
  5. 설정/파생 (`cfgSlot`, `gridPpm`, `isManager`, `semAt`/`semNow`, `participantsOf` …)
  6. Firebase (`initFirebase`, `R()`, `wErr`, `watchConnection`, `subscribeAll`)
  7. **가용성 엔진**: `excRange`, `weeklyBusy`, `memberAway`/`awayOf`(소프트), `memberBusy`, `locationBusy`
     + **배치 보드**: `pzSeed`, `batchView`, `pzPut`/`pzTake`/`pzRevert`/`pzFrom`, `pzCanPlace`, `solveBatch`, `autoPlace`, `batchDiff`, `applyBatch`
     + **회차 하나 고치기**: `openCalEdit`, `applySingle`, `retimeSeries`, `moveSeriesFrom` / 자리 바꾸기: `slotWhy`, `swapPlan`, `pzSwapPlan`, `pzSwap` / 이 주 정리
  8. 리딩 그룹 로테이션 (`rg*`)
  9. 쓰기 동작 (멤버·학기·칸·프로젝트·미팅·회차·일정·빠지는 날)
  10. 렌더 (`ICON`, `render`/`doRender`, `renderHeader`(탭과 나), `stageRow`, `renderBody`, `modal`, `menu`, `glide`)
  11. 뷰 — 시간표 틀(`gridFrame`·`gridGeo`·`layLanes`), 시간표, 왼쪽 도구(`viewCtx`), 학회, 주간·월간, 미팅(보드·목록·양식), 리딩 그룹, 내 시간, 설정, 창, 찾기, 도움말
  12. PNG(`savePNG`) / 글(`calText`) / ICS(`calICS`)
  13. `bindEvents` — 위임 클릭·체인지, 초안 동기화, 키보드, 끌기 엔진(칠하기 · 블록 · 길이 · 새 일정 · 리딩 그룹)
  14. `start()` — 저장값·주소 복원 + 구독 시작. **모듈은 `start();`로 끝나야 한다** (`tests/harness.mjs`·`tests/preview.mjs`가 이 줄을 찾아 바꾼다)

**아키텍처 불변식 (건드릴 때 주의)**
- 본문은 문자열 템플릿 → `#app.innerHTML` 전체 교체, 탭과 나(`#hbar`)는 `put()`으로 바뀐 조각만. 이벤트는 `#app`/`#hbar` 위임 리스너로만 (재렌더에도 살아남음).
- `render()`는 글자 입력 중 · 끌기 중 · **마우스를 누르고 있는 동안**이면 미룬다(`deferRender`) → 끝나면 반영. 입력값은 change 이벤트 또는 저장 직전 `sync*Draft()`로 상태에 동기화.
- 스크롤을 지키고 싶은 상자에는 `class="scroll" data-sk="이름"`. 시간표와 보드는 같은 이름(`grid`)이라 탭을 오가도 보던 시간대가 남는다.
- 쓰기는 **낙관적**: 로컬 state 먼저 변경 → doRender → FB 쓰기 `.catch(wErr)`. 서버 에코가 최종 상태.
- `R()`는 `vgi/` 프리픽스를 붙이되 `.info/*`(연결 감지)는 예외.
- multi-path update 한 묶음에 부모 경로와 자식 경로를 같이 넣을 수 없다. 일정 여러 개는 `evBatch()`로 모은다.
- 새 `data-act`를 만들면 조정자용인지 정해 `MANAGER_ACTS`에 넣는다. 빠뜨리면 '화면에 나오는 단추와 권한 목록' 테스트가 잡는다.

## 6. 검증된 것 (E2E, Playwright + Chrome)

멤버 3명·학기(2026 Fall) 생성 → 하빈 월 10:00~12:00 반복 불가 드래그 입력 → ECCV 출장(9/7~9/9) 예외 →
미팅(교수님+하빈, 60분, 9/7~9/11) 가능 시간 찾기 → **출장 3일 정확히 제외**(9/10·9/11만 제시) →
확정 → Lab Calendar 표시 → 두 번째 미팅 검색에서 **확정 일정과 겹치는 슬롯 자동 제외** 확인.
장소 충돌(`locationBusy`)도 엔진에 포함(같은 location 문자열의 확정 event와 겹치면 차단).

**2026-12-22 개편** — 단위 시험(`npm test`)과 별도로, 실제 데이터를 떠 온 사본에서 마우스·키보드·내려받기를 직접 돌려 확인했다.
같은 점검을 Firebase처럼 까다롭게 받는 사본에서도 돌렸다(부모·자식 경로를 한 묶음에 넣으면 거절, 빈 객체는 버리고 키를 정렬해 바로 되돌려 보냄).
가짜 서버 하나에 창 두 개를 붙여 두 조정자가 번갈아 고치고 되돌린 뒤 두 창의 데이터가 똑같은 것도 확인했다. 단위 시험의 DB 흉내도 이제 그런 저장을 거절한다(`tests/harness.mjs`).

## 7. 남은 작업 (우선순위 순)

1. ~~개인 구독 .ics 피드 포팅~~ — 완료. `calendar/generate.js`가 `vgi/{members,events,exceptions,projects}`를 읽어 memberId별
   `calendars/{mid}.ics`를 만들고, deploy-pages.yml이 push 시 + 2시간 cron으로 돌린다(manifest 200 확인, 2026-09-02).
2. ~~반복 미팅~~ — 완료(회차 실체화). ~~학회 주간 일괄 취소~~ — 완료(이 주 회차 정리).
3. 모바일 실기기 점검 — 사용자가 "모바일은 고려하지 않아도 된다"고 했다(2026-09-02). 기본 대응만 유지.
4. (선택) **관리자 권한 분리 — 클라이언트 가림까지만 구현.** `settings.managers`(조정자)에 지정된 멤버가
   '나'로 선택된 브라우저만: 미팅·설정 탭이 보이고, 시간표에서 일정을 고치고(빈 칸 추가·시간 변경·취소·삭제),
   남의 '내 시간'도 대신 입력한다. 나머지는 보기 + 본인 '내 시간'(반복 페인팅·예외)과 본인 발표 제목만 — `isManager()` /
   `canEditAv(mid)`가 판정하고, UI 숨김에 더해 handleClick/handleChange 앞단의 `actAllowed()`(MANAGER_ACTS)가
   이중 방어한다. 비우면 전원 조정자, 유효하지 않은 id만 남으면 전원으로 복귀(잠금 사고 방지).
   이것은 화면 가림일 뿐이며(누구나 '나'를 바꿔 뚫을 수 있다) 진짜 권한은 여전히 Firebase Auth + 규칙이 필요하다. 현재는 밴드 앱과 같은 "링크 아는 사람 전부 편집" 모델이다.
   `members/{mid}.role`은 자유 텍스트 표시용일 뿐 권한과 무관하다.
   실제로 나누려면 Firebase Auth(구글 로그인) + RTDB 규칙에서 `admins/{uid}` 화이트리스트 확인이 필요하다.
   지금 RTDB 규칙은 `vgi` 경로 전체가 `.read`/`.write` 공개라, 클라이언트에서 버튼만 숨기는 것은 보호가 되지 않는다.
5. (선택) 개인 구독 피드에 발표자 넣기 — `calendar/generate.js`가 `rotations`를 읽어 DESCRIPTION에.

## 8. 함정·주의사항

- **밴드 저장소와 히스토리 공유**: 이 repo는 Talmood-BandScheduler의 클론에서 출발. 리모트는 새 repo로 교체됨. 밴드 쪽에 push할 일 없음.
- `_site/`, `firebase-debug.log`는 밴드 시절 잔재 (gitignore 처리됨/무해).
- RTDB 규칙은 vgi 외 경로 전부 거부 — 새 최상위 경로를 추가하면 규칙도 함께 열어야 한다.
- 시간 저장은 모두 **로컬(KST) 기준 ms** 또는 "YYYY-MM-DD"/"HH:MM" 문자열. 타임존 로직 없음 (연구실 로컬 전제).
- 학기 밖 날짜엔 주간 반복이 적용되지 않음(`weeklyBusy`의 학기 범위 체크) — 의도된 동작.
- **칸 단위(`slotMinutes`)를 바꾸면 저장된 반복 불가 시간이 격자에서 미끄러진다.** `weeklyBusy`는 칸 단위로 걸으며
  `hm(t)` 키를 정확히 찾으므로, 30분 격자에 저장된 `09:30`은 20분 격자에서 **조회조차 되지 않아 '가능'으로 보인다**.
  그래서 설정 변경은 `changeSlot()`을 타고 `remapAvailability()`가 겹치는 칸을 새 격자로 옮긴다
  (경계는 불가 쪽으로 넓어진다 — 사람을 잘못 넣는 것보다 넓게 막는 편이 안전).
  2026-08-28에 30분 → **20분**으로 전환하며 17명분 422칸 → 661칸으로 이전했다(막힌 총 시간 12,660분 → 13,220분, +4.4%).
  2026-12 현재는 10분이다.
- **브라우저 테스트는 `npm run preview`로 만든 사본에서** — 실제 페이지를 열어 누르면 연구실의 실제 DB에 써진다.
- `npm install`은 `package.json`에 없는 Playwright를 지운다. 브라우저 점검이 필요하면 `npm install --no-save playwright`.
- 한 화면에 같은 `view-transition-name`이 두 번 나오면 전환이 통째로 취소된다. 블록에는 `vtNamer()`가 준 이름을 쓴다.
- 전환이 도는 0.3초 동안 움직이는 조각은 마우스를 못 받는다(그 뒤의 요소가 대신 받는다). 그래서 누르는 순간 전환을 끝내고 다음 프레임에 누름을 다시 준다.
  어느 조각이 움직이는지는 CSS(`html[data-vt=…]`)와 `VT_PARTS` 두 곳에 있다 — 하나를 바꾸면 다른 쪽도 바꾼다.
- PNG는 html2canvas로 그린다. `oklch()`를 못 읽어서 색은 hex로 내보낸다. 내보낼 때는 `.mine` 같은 화면용 표시를 떼고 흰 바탕에 로고와 제목을 얹는다.

## 9. 밴드 앱 쪽 참고 (별개 프로젝트, 계속 운영 중)

Talmood-BandScheduler는 이 세션에서 함께 개선됨: UI/UX 개편(TALENDAR 리브랜딩, 모바일 풀블리드, 접근성),
동방 사용표(개인 연습 시트, 한 칸 다중 이름 토글) 추가. 그쪽 DB(talmood-timetable)와 이 프로젝트는 이제 완전 무관하다.
