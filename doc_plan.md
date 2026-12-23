# PROPOS 통합 도큐멘테이션 유지보수 계획

> 상태: DP-00~DP-17 완료  
> 최초 작성: 2026-11-16 · 중복 제거 갱신: 2026-11-17 · 동기화(DP-08): 2026-11-26 · 분야별 문서 중복 정리(DP-09): 2026-12-04 · 시험 구조 반영(DP-10): 2026-12-05 · 기기 유지보수(DP-11)·오류 경계(DP-12) 반영: 2026-12-06 · 코드와 어긋난 문서 정리(DP-13): 2026-12-10~12-14 · DP-13 뒤 코드 변경·ERD 반영(DP-14): 2026-12-14 · 유스케이스(DP-15): 2026-12-20 · 봇·대체율·유지보수 계획 동기화(DP-16·17): 2026-12-21 (Asia/Seoul)  
> 목적: 완성 문서의 내용을 복제하지 않고, 문서 소유권·작업 순서·검증 결과만 관리한다.  
> 단일 시작점: [design_overview.md](design_overview.md)  
> 문서 충돌·중복 대장: [refactoring_mdfile.md](refactoring_mdfile.md)  
> 실제 소스 리팩터링 상태: `docs/refactoring.md` — 이 계획의 수정 대상이 아님  
> 검색 키워드: `[DOC-PLAN]` `[OWNER]` `[PHASE]` `[VALIDATION]` `[DP-07]`

---

<a id="plan-goal"></a>

## 1. 목표 [DOC-PLAN]

처음 보는 사람은 다음 순서로 이해한다.

```text
사람과 목적 → 화면과 행동 → 시스템 협업 → 데이터 → 코드 → 오류·운영 근거
```

이 파일은 위 내용을 설명하지 않는다. 각 내용을 소유하는 문서와 유지보수 순서만 정한다.

---

<a id="ownership"></a>

## 2. 문서 소유권 [OWNER]

| 정보 | 유일한 상세 소유 문서 | 다른 문서의 허용 내용 |
| --- | --- | --- |
| 전체 메뉴·상위 구조·문서 색인 | [design_overview.md](design_overview.md) | 시작 링크만 제공 |
| 액터·권한·UI·사용 시나리오 | [actor_ui_scenarios.md](actor_ui_scenarios.md) | 시나리오 ID와 링크만 제공 |
| API·외부 인터페이스·Sequence·cron | [runtime_interfaces_and_collaboration.md](runtime_interfaces_and_collaboration.md) | 상위 경계와 링크만 제공 |
| 예외·재시도·로그·Slack·마스킹 | [error_observability.md](error_observability.md) | 오류 계약 링크만 제공 |
| 봇 → 하위 기능·규칙 → 코드·테스트, 인터페이스, 두 봇에 걸친 일의 경계 규약 | [documentation_traceability.md](documentation_traceability.md) | 봇·인터페이스·규칙·`BND-` 키와 링크만 제공 |
| 가상 현장관리자의 일 목록과 대체율 | [field_manager_replacement.md](field_manager_replacement.md) | `FM-` ID와 링크만 제공. 봇 이름·봇마다 대신하는 일은 actor_ui_scenarios.md 2.5절 |
| 유지보수 구조 개선의 단계·구조 관찰 지표·규칙이 적힌 자리·변형 검사 결과 | [docs/maintainability_plan.md](docs/maintainability_plan.md) — 관찰 지표의 2026-12-21 기록은 [tests/structure-baseline.json](tests/structure-baseline.json) | `MP-` ID와 링크만 제공 |
| Slack 알림을 받은 뒤 운영자가 할 일 | [docs/operator-runbook.md](docs/operator-runbook.md) | 알림·운영 안내에서 해당 조치 절로 연결 |
| 새 기기 설치 검수 절차 | [docs/runbooks/device-commissioning.md](docs/runbooks/device-commissioning.md) | 기기 유지보수 설계에서 절차로 연결 |
| 문서 충돌·중복·모호성 | [refactoring_mdfile.md](refactoring_mdfile.md) | MD-R ID와 링크만 제공 |
| 시험 구조(폴더·수준·검증 단계)·판정 충실도 검토 | [refactoring_TC.md](refactoring_TC.md) | TC-R·TCR ID와 링크만 제공 |
| 시험 파일별 id·주인(봇·공통 기반)·수준·검증 단계 | [tests/tc-registry.yaml](tests/tc-registry.yaml) | 시험 id와 링크만 제공 |
| 문서 작업 단계·검증 이력 | [doc_plan.md](doc_plan.md) | 진행 상태를 다른 문서에 복제하지 않음 |
| 소스 작업 상태 | 그 일을 다루는 주제 문서의 할 일 절(기기 `docs/device_maintenance.md` 12절, 오류·관측 `error_observability.md` 10절, 입실 준비 `docs/pre-stay-optimization.md` PREP-07, 구조 개선·효과 측정 `docs/maintainability_plan.md`). 2026-12-06까지의 목록은 `docs/refactoring.md`(닫힌 문서) | 통합 문서는 링크만 제공 |

### 중복 판정 기준

다음 중 하나면 중복 후보로 본다.

1. 같은 상태표·시나리오·API 계약·Sequence가 둘 이상의 문서에 존재한다.
2. 같은 코드·테스트 매핑 표가 상세 문서와 추적 문서에 함께 존재한다.
3. 허브가 상세 문서의 본문을 다시 설명한다.
4. 계획서가 완성 문서의 목차·요구사항·체크리스트를 계속 보존한다.
5. 날짜·커밋·테스트 수 같은 시점 값이 여러 문서에서 현재값처럼 반복된다.

중복처럼 보여도 데이터 원장과 외부 원천, 인증 역할과 업무 역할처럼 의미가 다른 구조는 합치지 않는다.

---

<a id="boundary"></a>

## 3. 작업 경계

### 수정 가능

- `design_overview.md`
- `actor_ui_scenarios.md`
- `runtime_interfaces_and_collaboration.md`
- `error_observability.md`
- `documentation_traceability.md`
- `refactoring_mdfile.md`
- `refactoring_TC.md`
- `doc_plan.md`
- 동기화 작업 중에만 두는 임시 작업 목록(DP-08의 `sync_md.md`처럼 — 끝나면 지운다)

### 수정 금지

- 제품 소스·테스트·설정·DB
- `docs/refactoring.md` — 닫힌 문서. DP-13에서 머리말의 기록 규칙만 2026-12-05·12-06 사용자 지시에 맞췄다
- 기존 분야별 Markdown의 구조 변경·중복 정리 — 확인받고 한다(MD-R17~20은 2026-12-04 사용자 진행 지시로 DP-09에서 정리). 작고 사실을 맞추는 정정은 바로 고치고 경위는 커밋 메시지에 남긴다(2026-11-26 사용자 지시 — 예: `ef5d5bf`). 단, git에 없는 파일은 고쳐도 저장소에 올리기 전에 확인받는다
- 제품 동작·정책·UI 문구

기존 분야별 Markdown의 중복은 [refactoring_mdfile.md](refactoring_mdfile.md#duplicates)에 기록하고, 승인된 것만 고친다. MD-R17~20은 DP-09에서 정리했고, MD-R16(dev-tunnel 두 사본)은 둘 다 git에 없어 유지한다.

---

<a id="phases"></a>

## 4. 실행 단계 [PHASE]

| 단계 | 결과 | 상태 |
| --- | --- | --- |
| DP-00 | 저장소·문서·코드·다이어그램 인벤토리 | 완료 |
| DP-01 | 액터·권한·UI·시나리오 문서 | 완료 |
| DP-02 | 런타임 인터페이스·협업 문서 | 완료 |
| DP-03 | 오류·재시도·관측 문서 | 완료 |
| DP-04 | 추적성·MD-R 연결 | 완료 |
| DP-05 | 단일 허브 조립 | 완료 |
| DP-06 | 링크·앵커·Mermaid·범위 검증 | 완료 |
| DP-07 | 통합 문서 중복 제거·소유권 고정 | 완료 |
| DP-08 | 2026-11-17 이후 리팩토링 결과와 통합 문서 동기화 | 완료 · 2026-11-26 |
| DP-09 | 분야별 문서의 구조 중복(MD-R17~20)·수락/배정 표현(MD-R28)·인증 표현 점검(MD-R26) | 완료 · 2026-12-04 |
| DP-10 | 시험 구조 정리(TCR-03·02·07)·관리자 도어 관측 조회를 통합 문서에 반영 | 완료 · 2026-12-05 |
| DP-11 | 기기 유지보수 1~4단계·RF-59를 오류·관측 문서와 추적 문서 알림 출구에 반영 | 완료 · 2026-12-06 |
| DP-12 | 오류·관측 문서 8절 1~5번 구현(DEC-30)을 그 문서의 현재 상태와 추적 문서에 반영 | 완료 · 2026-12-06 |
| DP-13 | 코드와 어긋난 분야별 문서·매 세션 자동으로 읽히는 지시 파일 정리, 안 쓰는 문서 삭제 | 완료 · 2026-12-14 |
| DP-14 | DP-13 뒤 코드 변경 3건을 통합 문서에 반영, ERD를 지금 DB로 다시 그림 | 완료 · 2026-12-14 |
| DP-15 | 핵심 유스케이스 표(`actor_ui_scenarios.md`)와 그 표로 그리는 유스케이스 그림 — 사용자가 "문서와 상시 동기화·추적 가능하면 그려라"고 해서 3절의 "시험·설정 수정 금지" 밖의 생성 스크립트·시험(s185)·`npm run usecase`를 함께 더함 | 완료 · 2026-12-20 |
| DP-16 | 가상 현장관리자 — L1 이름을 봇으로(일정봇·기기봇·상태봇·작업봇·레포트봇, 키는 그대로), 두 봇에 걸친 일의 경계 규약(청소 미배정·입실 준비), 봇을 유스케이스 액터로, 대체율 문서·계산 스크립트·시험(s186)·`npm run replacement` | 완료 · 2026-12-21 (일 목록·횟수·등급도 같은 날 사용자 확인) |
| DP-17 | 유지보수 구조 개선 계획·관찰 도구·규칙 연결을 문서 지도에 반영, 누락된 운영자 조치 안내·기기 설치 검수·대체율 문서 링크 등록 | 문서 동기화 완료 · 2026-12-21 (소스 작업은 [MP](docs/maintainability_plan.md#mp-phases)) |
| DP-18 | 결정 기록(`.claude/rules/decisions.md`)을 매 세션 읽히는 목차와 봇 지도 영역별 본문 파일 넷(레포트봇, 기록, 권한·기기 접근, 지도 밖 기반)으로 나눔 — 나누는 기준과 파일마다 읽히는 경로는 봇 지도 4절의 근거 규칙·코드 칸, 5절 진입점(모두 먼저 거치는 `AUTH>진입점` 포함), 화면 → API 표(MAP-01)의 hook에서 가져오고, 본문은 원문 그대로 옮김. 목차·본문·봇 지도가 어긋나면 s191이 실패 | 완료 · 2026-12-23 (소스 쪽 기록은 [MP-6](docs/maintainability_plan.md#mp-phases)) |

### DP-07 · 2026-11-17

수행 내용:

1. 허브의 상세 Sequence, S01~S05 구현 목록, 명령 목록을 제거하고 소유 문서 링크로 바꿨다.
2. 액터·런타임·오류 문서의 단계 완료 체크리스트와 반복 테스트 근거표를 제거했다.
3. 런타임 문서의 데이터 계보 복제본을 제거하고 허브의 상위 계보를 참조하게 했다.
4. 이 계획서를 완성 문서의 장문 명세에서 소유권·단계·검증 기록 중심으로 축소했다.
5. [MD-R29](refactoring_mdfile.md#md-r29)에 통합 문서 중복의 판정과 정리 결과를 기록했다.

기존 분야별 Markdown은 수정하지 않았다. 남은 구조 중복은 MD-R16~20의 승인 대상이다.

### DP-08 · 2026-11-26

2026-11-17 이후 끝난 리팩토링(DEC-02·09~24, RF-25·42·43, ACT-08, 담당자 앱 등록 단순화 `4ea6801`)을 통합 문서 8개에 반영했다. 임시 작업 목록 `sync_md.md`(SM-00~33)로 단계마다 커밋하며 진행했고, 끝난 뒤 목록 파일은 지웠다. 목록 전체는 `git show 09c582e:sync_md.md`로 볼 수 있다.

| 단계 | 내용 | 커밋 |
| --- | --- | --- |
| 0 | 고치기 전 상태 그대로 처음 커밋(그때까지 git에 없었음) | `36133ae` |
| 1 | 지금 규칙과 반대로 읽히는 곳 — 상태 = 일정, 액터 번호 `AC-`·시험 수준 `T0~T6`, 깨진 링크, 이벤트 수신 주소, 담당자 앱 등록 | `6e883a7` |
| 2 | 끝난 일 표시 — MD-R05·12·14 종결, MD-R07·26 판정, TC-R01·02 해결, s34 한계 삭제, 이 계획의 수정 범위 | `61914d1` |
| 3 | 빠진 큰 흐름 — 운영 원칙, 서버→Pi 일정, Pi→운영자 넘김(SEQ-07), Pi 코드 위치, 이상 감지(TR-13), 재시도·개입 규칙, 용어 | `11202c2` |
| 4 | 시점 숫자 삭제, 머리말을 "마지막 동기화"로 | `4ad1abb` |

방식: 판정은 `docs/refactoring.md` 5절(완료)·6절(정해진 규칙)만 기준으로 하고, 코드는 그 항목 확인에 필요한 만큼만 봤다. 분야별 문서는 다시 전부 읽지 않았고 SM-04(`room-state-machine.md` 0절의 Pi 반영 표시) 하나만 고쳤다. 다음 동기화도 같은 방식으로 한다 — 임시 목록 → 단계마다 커밋 → 끝나면 목록 삭제, 기록은 DP 항목에.

문서 범위 밖에서 발견한 것은 `docs/refactoring.md` 2절에 사용자 결정으로 올렸다: RF-56(규칙과 다른 문자 경로), RF-57(앱 연결 Slack 문구), RF-58(자동화 개선율 계산·표시 코드 없음). 처음엔 `operationalMetricsDomain.js`의 "아직 계산하지 않음" 주석을 낡았다고 봤지만, 확인해 보니 주석이 맞고 `reporting-feature-design.md` 0-2의 "지금 표시한다"가 틀려서 그 문장과 이번에 넣은 그림 표시를 고쳤다.


### DP-09 · 2026-12-04

사용자 지시("refactoring_mdfile.md 진행")로 [refactoring_mdfile.md](refactoring_mdfile.md#review-findings)의 남은 항목을 처리했다. 판정은 코드를 직접 읽어 맞췄고, 시험 폴더·`docs/refactoring.md`는 다른 작업이 진행 중이라 건드리지 않았다.

| 단계 | 내용 | 커밋 |
| --- | --- | --- |
| 1 | 청소 작업 상태 정의를 `cleaning-automation-design.md` 4절 하나로(MD-R18), 앱 "수락" ≠ `ASSIGNED` 확정 표현 정정(MD-R28), 매트릭스 S24 낡은 줄 | `b40b669` |
| 2 | 레포트 문서의 상태 트리·네비게이션 표·KPI 타일 사본을 링크로, 요약 문장 규칙을 지금 코드 문장으로(MD-R17·R20) | `27b2ae9` |
| 3 | Codex 인계 문서 스냅샷 표시(MD-R19), 인증 강제 표현 재점검(MD-R26), 이 계획·검토 문서·추적 문서 갱신 | `2a629d0` |
| 4 | 자체 리뷰 보정 — 숙소 상세의 "오늘"도 `TodayStatusPanel`, 미래 요약은 화면의 `futureSummaryFor`, 실시간 센서값 출처(MD-R04) 문장 복원 | `8d91bd3` |
| 5 | `design_overview.md`와 맞춤(사용자 위임 “overview와 일관된 방향으로”) — 완료 3단계로 정함(MD-R15), 오류·로그는 CURRENT/TARGET 구분 유지 + 남은 Slack 전화번호 3곳은 `docs/refactoring.md` RF-60으로(MD-R27), overview의 문서 역할·검색 링크·깨진 표 줄·동기화 날짜, 두 레포트 문서의 “관련 문서 관계” 표를 11절 이동에 맞춤, `refactoring_mdfile.md` 머리말의 “분야별 문서 정정은 `docs/refactoring.md` 작업” 원칙을 overview 1.2의 문서 책임 분리에 맞춤 | `75e303f` |
| 6 | 형식 항목 정리(사용자 “계속해”) — 큰 문서는 나누지 않고 이력을 git으로(MD-R22: `report-architecture.md` 10절은 열린 항목만, 14-7·14-8 구현 파일 목록 삭제, Template-F “퇴실 감지 때 청소 작업 생성”·15-3 “배정 요청 필요” 정정), 시점 값은 날짜와 함께만(MD-R23 — 현재 문서에 날짜 없는 값 없음 확인), 링크 규칙을 정하고 적용(MD-R24: 계약 문서의 코드 줄 링크 5개를 함수 이름으로, 감사 문서의 Markdown 줄 링크 4개를 절 앵커로), 아래 5절에 쓰는 규칙 추가 | `cb70794` |
| 7 | MD-R07 종결 — 코드의 문자 경로는 DP-08에서 올린 사용자 결정 RF-56(c)로 이미 정해졌고 문서들이 같은 말로 적고 있음 | `0e52afa` |
| 8 | 추적 문서의 코드 줄 링크 74개를 파일 링크와 함수 이름으로(MD-R24 종결) — 시험 정리 작업이 같은 파일을 고치는 중이라 그쪽 수정은 그대로 두고 이 변경만 커밋 | `f79db07` |

남은 것 없음. MD-R27에서 넘긴 코드 작업 RF-60은 `b08edb3`에서 고쳤다([docs/refactoring.md](docs/refactoring.md#done) 5절).

### DP-10 · 2026-12-05

사용자 지시("design_overview부터 관련 문서 점검 → 제안 순서대로 진행"). DP-09 이후 바뀐 것은 시험 구조(11-30 TCR-03 폴더 재배치, 시험 목록 `tests/tc-registry.yaml`, 매니저 지도의 계산된 "닿는 시험")와 API 하나(12-03 관리자 도어 관측 조회)였다. 링크 검사는 고치기 전에도 깨진 곳이 없었다.

| 단계 | 내용 | 커밋 |
| --- | --- | --- |
| 1 | 작업 트리에만 있던 시험 판정 검토(`refactoring_TC.md` 12.22~12.79·13절, 시험 166개 파일, s06·s07 삭제)를 먼저 커밋 — 리뷰에서 찾은 s02의 시간대 의존 단언(한국 시각에서만 `02:00`)은 형식만 보게 고침 | `c2b6acb` |
| 2 | `design_overview.md` — 시험 폴더, `refactoring_TC.md` 역할("계획 문서"가 아니라 구조·판정 검토), 시험 목록 정본, 검색 인덱스의 실제 TC id, 검사 스크립트. 런타임 3.6 — 도어 관측 조회 계약. README — `verify:pr` 범위와 `verify:tc`·`verify:trace`·`trace:tests` | `0cf7b3a` |
| 3 | 범위 밖 — `docs/refactoring.md` 3절 5번(Pi 감지기 반영)에 12-03 워처 반영과 12-05 운영 DB 읽기 결과를 반영(열린 채 유지), 리뷰에서 찾은 v1 데모 메시지 시각 결함을 RF-61로 기록 | `ffcd4af` |

이 계획의 소유권 표에 시험 구조·시험 목록 두 줄을 더하고, 5절의 시험 목록 소유를 지금 구조로 바꿨다. 커밋하지 않은 `package.json`의 `trace` 명령과 `scripts/trace-diagram.mjs`는 별도 작업이라 손대지 않았다 — 리뷰에서 지금 문서(3절 표 4칸, 줄 번호 링크 없음)와 맞지 않아 실패한다는 지적이 있었다.

### DP-11 · 2026-12-06

사용자 지시("error_observability.md 개선 진행 전에, 최근 바꾼 소스 — 특히 device maintenance — 로 갱신할 것이 있으면 먼저 반영"). 대조한 코드는 `6a7f7e0`(기기 유지보수 1~4단계 `d46f420`·`fa2fe21`·`ab2ad57`·`5178805`, RF-59 `f0c8001`).

- [error_observability.md](error_observability.md): 기기 정비의 오류 표현(2.2), 명시적 오류 ERR-C06(정비 동작 code)·ERR-C07(숙소 없음 422), 422·409 상태와 응답 모양(3.1·3.2), 기기 관리 화면 오류 표시(3.3), 재시도 표 — Pi 점검 전송 대기열·지금 바로 1회 알림·감시의 감시·하트비트·브리핑 줄·화면 동작, Calendar Watch(RF-59), 저녁 정기 작업의 실패 격리 범위(4.2), 로그·Slack·DB·하트비트 채널(5절), 하트비트 주소·정비 이력의 역할만 기록(5.4), ERR-L10(Pi 멈춤 확인이 하루 두 번), 시험 근거 3줄(9절).
- [documentation_traceability.md](documentation_traceability.md): `*>ALR`에 `notifyDeviceAlert()`(DEV.4), 진입점 `api/events`에 기기 경로 3개.

### DP-12 · 2026-12-06

사용자 지시("error_observability.md에 명시된 개선사항 진행"). 범위는 사용자 결정대로 8절 1~5번이고 6·7번은 보류했다([DEC-30](error_observability.md#err-todo-rules)). 코드는 `c5f6b7b`. 문서는 코드와 같은 커밋에서 고쳤다.

- [error_observability.md](error_observability.md): 오류 경계와 공통 오류 타입(2.1~2.3, ERR-C08), 응답에 `code`·`requestId`를 덧붙이고 5xx는 고정 문장(3.1~3.3), 구조화 로그와 가리기 적용 위치(5절), 해결된 로그 항목(6절), 7절 머리 `[TARGET · 일부 구현]`(7.2 덧붙이기, 7.4 승인), 8절 상태 열, 9절 시험 근거 3줄.
- [documentation_traceability.md](documentation_traceability.md): 실행 보조 줄에 오류 경계·로그·가리기 파일, "닿는 시험" 다시 계산.
- 오류·관측의 할 일·정한 것·끝난 일(DEC-30 규칙·완료, 6·7번의 시작 조건)은 처음에 `docs/refactoring.md`에 적었다가, 같은 날 사용자 지시(“refactoring.md는 이미 완료한 파일 — 할 일은 error_observability.md에”)로 [error_observability 10절](error_observability.md#err-todo)로 옮겼다.
- 같은 날 이어서(사용자 위임 “잘 생각해서 계속”) 관리자 화면의 남은 원문을 정리한 [RF-62](error_observability.md#err-todo-rules)(`520a91b`) — 오류 문서 3.1·3.2·5.4·6절과 10절의 규칙·완료 줄.
- 이어서 예약 행에 복사되던 캘린더 비밀 주소를 막은 [RF-63](error_observability.md#err-todo-done)(`5bbf5fa`) — 오류 문서 5.4 iCal 줄, 운영 DB의 남은 26행도 같은 날 사용자 승인으로 정리.

<a id="dp-13"></a>

### DP-13 · 2026-12-10~12-14

사용자 지시("현재 기준에 맞지 않는 문서와 쓰지 않는 문서를 면밀히 검토 — 잘못된 문서는 LLM이 엉뚱한 방향으로 버그를 만든다", 이어서 "추천하는 방식으로 진행, 변경이 많으면 먼저 푸시"). 임시 목록 `doc_cleanup.md`에 항목을 올리고 고치기 직전마다 코드로 다시 확인했다 — 목록은 끝나고 지웠다(원문 `git show 819629f:doc_cleanup.md`). 커밋: `d737335`(시작) · `2373f4f`(자동으로 읽히는 지시) · `16e87dd`(따라 하면 사고가 나는 명령·절차) · `50ce387`(사실 정정) · `50b2ee8`(삭제·사용자 결정) · `2179344`(결정·시험 검토 이력을 git으로) · `819629f`(새 세션 시험에서 찾은 것).

- 자동으로 읽히는 지시: `CLAUDE.md` — API catch-all 목록, 없는 `escapeHtml()`, 기본 `npm run dev`가 운영에 붙는다는 것(화면을 열면 예약 동기화·Pi 워처 설정 쓰기, 버튼은 Pi를 거쳐 기기 제어)과 데모 프로필, 작업 중 기기 제어 금지를 상시 규칙으로. `.claude/rules/decisions.md` — 결정마다 구현·검증·리뷰 기록을 덜고 바뀐 규칙은 "현재 규칙"·"보완" 줄로(155KB → 85KB). 저장소 밖 상위 폴더의 옛 `CLAUDE.md`(단일 HTML·CDN 시절)는 `CLAUDE.v1-archive.md`로 이름을 바꿔 자동으로 읽히지 않게 했다.
- 따라 하면 사고가 나는 명령·절차: 이미 끝난 "반드시 함께 수정" 지시, 구현 중 임시 금지 규칙, 옛 전송 설계(파일 큐·`@vercel/postgres`·Blob), 옛 감지 기준, 운영 Pi를 바꾸는 시험 절차의 경고.
- 사실 정정: API 계약·화면 트리의 기기 관리 경로, 기기 유지보수 단계, 데이터 구조 문서의 범위, 입실 준비 시작 시각(`preparationLeadMs` 60·90·120분), 이벤트 수신 경로(`/api/events/write` → Postgres, KV 없음)와 워처 대기열 규칙, 레포트 드릴다운 경로, 코드 주석 세 곳.
- 삭제: 11월·9월 상태 스냅샷 2개, 7월 WebSocket 전환 설계, 7월 상태도 HTML, 4월 유스케이스 그림, 옛 이미지 안내. 표시만: v1 데모 전용(`docs/scenarios.yaml`·시나리오 그림·`docs/content-guide.md`, D-013 미결), 분석 전략 보류.
- [refactoring_TC.md](refactoring_TC.md) 12절의 묶음별 판정 기록 120여 개를 결과 요약(12.3)으로(239KB → 84KB, 원문 `git show 50b2ee8:refactoring_TC.md`).
- 검증: 기억 없는 새 세션에 실제 작업 요청을 주고 어느 문서를 따라가는지 시험했다 — 입실 준비 시각·함수 한도·데모 명령·D-026 현재 규칙은 맞게 찾았고, 이벤트 원장 줄(REC.1)·대기열 규칙·저장소 밖 링크 등 남은 어긋남은 `819629f`에서 고쳤다.
- 실수 하나: `50b2ee8`에서 s20 머리 주석에 워처 파일 이름을 넣어, 격리 도우미 순서를 검사하는 s50이 실패했다. `819629f`까지 `npm test`가 실패했다(GitHub CI도 같은 시험을 돈다). 운영 배포는 빌드만 해서 영향이 없었다.

<a id="dp-14"></a>

### DP-14 · 2026-12-14

사용자 지시("이 세션이 하려던 md 파일의 일을 묻지 말고 신중하게 끝까지"). DP-13까지 단계는 끝났으므로 [5절](#maintenance-flow) 순서대로 그 뒤 코드 변경을 통합 문서에 반영하고, 7절에 "필요할 때"로 남겼던 ERD를 확인했다.

- DP-13 뒤 코드 변경 3건: 옛 이벤트 경로·KV 상태 삭제(`1559567`)는 분야별·통합 문서를 같은 커밋에서 고쳤다. smoke 시험 서버(`c45bf93`)는 문서에 적힌 곳이 없었다. 입실 준비 PREP-07(`2544d91` — 방 연결이 없으면 꺼짐, Pi 실패 알림 3번까지, 실패 Slack 한 번)은 분야별 문서를 `347a331`에서, 통합 문서를 이번에 고쳤다: [error_observability.md](error_observability.md) 4.2 재시도 표에 "입실 준비 실패 알림" 줄, [runtime_interfaces_and_collaboration.md](runtime_interfaces_and_collaboration.md) SEQ-07, [documentation_traceability.md](documentation_traceability.md) DEV.5.
- ERD: 운영 DB 카탈로그(표 구조만, 데이터 행은 읽지 않음)와 비교하니 구조 파일(`.uml`)은 같았지만 표 9개(자동화 이상·숙박·청소 의무 등)에 설명·색·자리가 없었고, draw.io와 PNG는 2026-10-15판이라 그 뒤 생긴 표가 빠져 있었다. `scripts/erd.config.json`에 9개를 더하고 `npm run erd -- --force-drawio --png`로 다시 생성했다(표 22개). draw.io는 사람이 옮긴 기록이 없어 덮어썼다. `docs/data-architecture-and-simulator.md`의 표 개수(21개)는 빼고 ERD를 정본으로 가리키게 했다.

<a id="dp-16"></a>

### DP-16 · 2026-12-21

사용자 지적: 문서가 액터를 사람과 눈에 보이는 시스템(Vercel·Pi 등)으로만 한정해, 가장 중요한 액터인 **PROPOS가 대신하는 가상 현장관리자**를 놓쳤다. 역할을 나눠 기능을 할당하면 PROPOS가 현장관리자의 몇 %를 대신하는지 잴 수 있다. 사용자가 정한 것: 역할은 업무 매니저 5개 그대로, "○○관리자"는 사람과 헷갈리니 다른 이름(추천안 "봇" 채택), 대체율은 업무 개수와 시간 가중 둘 다, 청소 미배정은 작업봇(경계는 양쪽 봇이 데이터·행동 모두 규약으로 안다), 입실 준비는 숙소 차원 상태봇·그 아래 기기 차원 기기봇. 문서 배치는 위임받아 정했다.

- 이름·경계 정본은 봇 지도([documentation_traceability.md](documentation_traceability.md)) — 4절 제목이 이름, 3.3절이 경계 규약 `BND-01`(청소 미배정)·`BND-02`(입실 준비). `STA.4`에서 청소 미배정을 빼 `WRK.6`으로 옮기고 `STA.6` 입실 준비 판단을 새로 만들었다. 주인 없던 코드 파일 5개를 하위 기능에 넣었다. 시험 두 개는 주인이 바뀌어 id를 `TC-WRK-CLEANING-UNASSIGNED-DETECTOR(-SQL)`로 바꾸고 옛 id를 `legacy_ids`에 남겼다.
- 봇이 대신하는 일과 액터 카탈로그는 [actor_ui_scenarios.md 2.5절](actor_ui_scenarios.md#virtual-actors)(`BOT-SCH`~`BOT-RPT`). 사람 없이 일어나는 유스케이스의 주 액터를 Vercel cron·Pi watcher에서 그 일을 하는 봇으로 바꾸고, 봇마다 주 액터인 일이 있도록 `UCD-13`~`15`(입실 준비·기기 점검·아침저녁 보고)를 더했다. SCN-07을 봇별로 다시 썼다.
- 대체율은 새 문서 [field_manager_replacement.md](field_manager_replacement.md) — 운영·실물 상태를 적으므로 봇 지도(저장소 코드 기준, 상태를 적지 않는다)와 나눴다. 계산은 `npm run replacement`, 이름이 네 곳(봇 지도·actor 2.5절·시험 목록 이름표·대체율 문서)에서 다르거나 결과가 표와 다르면 s186이 실패한다.
- 같은 날 사용자 확인: 작업봇 이름은 그대로 둔다 — 나중에 설비·시설 작업 담당자의 일정도 작업봇이 배정하므로 "청소봇"보다 맞다(봇 지도 4.4, 대체율 문서 FM-25는 작업봇이 맡을 일로 [FM-Q4](field_manager_replacement.md#fm-open)에 적었다). 일 목록·한 달 횟수·분·등급 정의는 초안 그대로 확정(FM-Q1~Q3). 봇 번호는 사용자 제안으로 처음의 `AC-SCH`에서 `BOT-SCH`로 바꿨다 — 사람·시스템 번호(`AC-`)와 한눈에 갈리게.
- 남은 것: 입실 준비 코드를 두 봇으로 나누는 일은 [PREP-07](docs/pre-stay-optimization.md#prep-todo), 청소 "배정됨"의 정의가 세 곳에 있는 것은 봇 지도 `BND-01` 판정 △로 남겼다.

---

<a id="maintenance-flow"></a>

## 5. 이후 유지보수 순서

```text
변경 사실 확인
  → 상세 소유 문서 1개 수정
    → documentation_traceability.md의 관련 봇·규칙·인터페이스·경계 규약 줄 갱신
      (일을 맡는 봇이나 등급이 바뀌면 field_manager_replacement.md 일 표 → npm run replacement)
      → 충돌이 생긴 경우에만 refactoring_mdfile.md에 MD-R 추가
        → design_overview.md 메뉴·링크 검증
```

- 같은 내용을 다른 문서에 붙여 넣지 않는다.
- 요약이 필요하면 한 문장과 링크만 둔다.
- Markdown을 추가·이동·삭제하면 2절의 소유권과 `design_overview.md`의 메뉴·파일 가이드·7절 문서 목록에서 해당 항목을 확인하고, 관련 문서 링크와 검색 인덱스도 갱신한다. 새 명령은 README, 새 시험 파일·ID는 시험 목록에서 확인한다. 6절 기준으로 변경 범위를 검증한다.
- 시험 파일 목록·id는 `tests/tc-registry.yaml`, 기능별로 닿는 시험은 추적성 문서(`npm run trace:tests`로 계산), 실행 명령은 README/package.json이 소유한다.
- 완료 체크리스트는 이 계획의 단계 기록에만 둔다.
- 구현·배포·운영 관측·제안을 서로 다른 근거로 표시한다. “완료”는 로컬 완료 / 운영 반영 / 실물 검증 세 단계로만 쓴다([MD-R15](refactoring_mdfile.md#md-r15)).
- 링크: 문서→문서는 절 제목 앵커나 `<a id>`로 걸고 줄 번호(`#L12`)를 쓰지 않는다. 설계·계약 문서→코드는 파일 링크와 함수·상수 이름으로 건다. 줄 번호 링크는 날짜가 붙은 감사 문서의 그 시점 근거에만 쓴다([MD-R24](refactoring_mdfile.md#md-r24)).
- 시험 개수·커밋·배포 ID 같은 시점 값은 관측 날짜와 함께만 쓴다. 지금 상태 요약은 그 일을 다루는 주제 문서의 할 일 절 한 곳이다([MD-R23](refactoring_mdfile.md#md-r23)) — `docs/refactoring.md`는 2026-12-06부터 닫힌 문서.
- 끝난 항목·구현 파일 목록 같은 이력은 계약 문서에 쌓지 않는다 — 커밋 메시지와 `git show <커밋>:<파일>`로 보낸다([MD-R22](refactoring_mdfile.md#md-r22)).

---

<a id="validation"></a>

## 6. 검증 기준 [VALIDATION]

매 문서 변경 후 다음을 확인한다.

1. 로컬 파일 링크와 Markdown fragment가 존재한다.
2. 명시적 앵커와 H1이 중복되지 않는다.
3. Mermaid fence·diagram type·괄호와 화살표 방향이 맞는다.
4. 동일 표·다이어그램·체크리스트가 다른 통합 문서에 다시 생기지 않았다.
5. `CURRENT`, 정책, 날짜가 붙은 운영 관측, `TARGET · 미구현`이 섞이지 않았다.
6. 허용된 Markdown 외 파일을 수정하지 않았다.

### 문서 검증 기준점

| 항목 | 값 |
| --- | --- |
| 대조한 코드 | `347a331` · 2026-12-14 (DP-14 — 이전 기준 `819629f`, DP-13) |
| 검증일 | 2026-12-14 (Asia/Seoul) — git에 있는 Markdown 전체의 링크·앵커 0건 깨짐. git에 없는 곳을 가리키는 링크는 `refactoring_TC.md`의 `artifacts/` 8개뿐(이 컴퓨터에서만 열린다고 문서에 적음). `verify:trace`·`verify:tc`·`verify:scenarios`·`verify:deploy`·`erd:check` 통과, `npm test` 3,912건·통합 247건 통과(DP-13 때 3,932건 — 옛 이벤트 경로 시험을 지우고 입실 준비 시험을 더했다) |
| Markdown 인벤토리 | git에 있는 것 34개(빌드 생성본 `dist/icons/icon-style-guide.md` 포함) · 2026-12-14. DP-13에서 3개 지움(상태 스냅샷 2개·WebSocket 전환 설계). DP-08의 45개는 git 밖 파일까지 센 값이라 비교하지 않는다 |
| 변경 범위 | DP-14: 위 [DP-14 기록](#dp-14). DP-13 범위는 [DP-13 기록](#dp-13) |

DP-17 부분 동기화 검증(2026-12-21): git 추적 Markdown 37개를 `design_overview.md` 7절 목록과 대조해 누락 0개, 로컬 파일 링크·Markdown 앵커 확인. `verify:tc`, `verify:trace`, `usecase -- --check`, `replacement -- --check` 통과. 전체 격리 검증 기록은 위 기준점과 각 작업의 검증 결과를 참조한다.

DP-18 검증(2026-12-23): 옮긴 결정 본문 35개가 원문과 글자까지 같다(나누는 스크립트가 확인). 목차·본문 파일·봇 지도 4·5절·화면 → API 표의 대조는 [s191](tests/contract/s191.decision-rules.test.js), 바꾼 문서의 로컬 링크·앵커 확인, `verify:tc`·`verify:trace` 통과.

실제 배포 환경값·외부 계정·실기 수신 상태는 별도 운영 근거 없이는 확정하지 않는다.

---

<a id="next-action"></a>

## 7. 다음 작업

문서 작업 단계(DP-00~18)는 완료됐다. 남은 일은 그 일을 다루는 주제 문서의 할 일 절에만 있다 — 기기는 `docs/device_maintenance.md` 12절, 오류·관측은 `error_observability.md` 10절, 입실 준비(Pi 반영)는 `docs/pre-stay-optimization.md` PREP-07, 구조 개선은 [유지보수 계획 3절](docs/maintainability_plan.md#mp-phases). 닫힌 `docs/refactoring.md`에 남은 두 줄(Pi 감지기 반영 확인 3절 4번 — 사람 몫, v1 데모 메시지 시각 RF-61 — v1 유지가 정해질 때)은 그 문서에 그대로 있다.

DP-13에서 남겼던 것은 2026-12-14에 정했다(사용자 위임 "면밀히 검토해서 결정"):

- **안 쓰는 이벤트 코드** — 지웠다(`1559567`): 운영에서 404였던 뿌리 `POST /api/events` 분기, 그것만 쓰던 `eventService.js`·`kvStore.js`, 부르는 곳 없던 `scripts/outbox.mjs`, 숙소 이름 변경 때 아무도 쓰지 않는 KV 키를 지우던 부분. 운영 동작은 그대로다.
- **화면 smoke 시험** — 운영으로 새지는 않았다(브라우저가 `/api`를 전부 가로챈다). 이미 떠 있는 서버를 다시 쓰던 것만 E2E와 같은 규칙(전용 포트 4174·데모 서버·재사용 안 함)으로 바꿨다(`c45bf93`).
- **입실 준비** — 할 일 자리를 [docs/pre-stay-optimization.md PREP-07](docs/pre-stay-optimization.md#prep-todo)로 만들고 거기 적었다. 확인하다 더 큰 문제를 찾았다: 설정이 없는 파주201에서 입실 준비가 매번 시작했다가 실패하고, 실패 알림은 Slack에 가지 않으며 Pi가 30초마다 다시 보낸다. 사용자 확인을 받아 코드를 고쳤다(`2544d91`) — Pi 반영은 사람 몫(PREP-07 1번).
- **git 밖 옛 파일** — `docs/handoff-to-claude.md`, `docs/UI_Tree_*.txt` 2개, `etc_files/trace-versions/`는 지우지 않고 프로젝트 폴더 밖(상위 폴더의 `propos-archive-2026-12-14/`, 안내 README 포함)으로 옮겼다. `docs/*.docx` 4개는 사람이 읽는 현장 안내라 그대로 둔다(Pi 워처·Cloudflared 안내는 2026-08-01판).
- **그대로 남은 것**: v1 데모 화면을 계속 둘지(D-013) — 정해지면 `docs/scenarios.yaml`·시나리오 그림·`docs/ui-test-guide.md`·`verify:scenarios`를 함께 정리한다. ERD 그림은 DP-14에서 다시 그렸다.

새 코드·정책 변경이 생기면 [5. 이후 유지보수 순서](#maintenance-flow)에 따라 상세 소유 문서 하나부터 갱신한다.
