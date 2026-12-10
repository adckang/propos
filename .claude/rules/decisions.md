# Design Decisions

> 이미 검토하고 버린 선택지를 Claude가 다시 제안하는 것을 방지.
> D-035 이후의 결정은 `docs/refactoring.md`의 "정해진 규칙"(DEC)과 주제 문서의 정한 것(오류·관측 `error_observability.md` 10.2, 기기 `docs/device_maintenance.md` 13절). 작업 상태는 그 일을 다루는 주제 문서의 할 일 절이다 — `docs/refactoring.md`는 2026-12-06부터 닫힌 문서.
> **각 결정의 "구현"·"검증" 칸은 결정 당시 기록이다.** 그 뒤 바뀐 것: `src/components/v2/reporting/SelectedPropertyReport.jsx`는 2026-11-04(`eda0f13`)에 지웠다 — 세 화면이 `PeriodReport.jsx`·`usePropertySelection`을 같이 쓴다. `vite.config.mjs`의 개발용 가짜 응답(`mockMonthlyInsights`·`mockWeeklyInsights`·`ACTIVE_STATS`·`/api/cleaning/stats` 목업 등)은 없어졌다 — 로컬 화면 확인용 데이터는 DEMO 프로필(`PROPOS_DATA_PROFILE=demo`, `src/application/demoReportingService.js`와 API 핸들러의 DEMO 분기)이고, 기본 `npm run dev`는 운영 API로 넘긴다. 지금 코드 위치는 `documentation_traceability.md`에서 찾는다.

---

## 현재 활성 결정

## [D-035] 운영자에게 스마트홈·모니터링·CCTV를 "자기 숙소 범위"로 열기 (2026-10-16 확정)
- **결정**: 파주201 운영자가 자기 숙소의 스마트홈 정보를 못 보던 문제(D-034에서 `ha/*`·CCTV·모니터링·Pi 숙소를 관리자 전용으로 막아 둔 결과)를 해결한다. 사용자 선택: 스마트홈은 **자기 숙소의 모든 기기 보기 + 제어**, CCTV는 **자기 숙소 것만 보기**. D-034 항목 4("스마트홈·CCTV·모니터링·Pi 숙소는 관리자 전용")를 이 결정으로 **대체**한다(iCal 중계·설정은 여전히 관리자 전용).
  1. **스마트홈(`/api/ha/*`)**: 서버가 운영자 요청을 "자기 숙소의 HA 영역(숙소 이름 = 영역 이름, D-016) 안"으로 제한한다. 영역의 기기 목록은 서버가 HA에서 직접 읽고(60초 캐시) 요청을 그 목록과 대조한다. 화면의 호출 방식(템플릿으로 영역 기기 조회 → 상태 조회 → 서비스 호출)은 그대로라 화면 수정이 거의 없다.
     - `template`: 화면이 보내는 **정해진 문자열 하나**(`{{ area_entities('<내 숙소>') | list | tojson }}`)만 정확히 일치할 때 허용, 나머지 질문은 전부 거절(임의 템플릿은 집 안 모든 기기를 읽는 수단). 문자열은 화면·서버가 한 함수(`src/domain/haAreaTemplate.js`)로 만든다.
     - `state`·`states`·`history`: 요청한 기기가 전부 내 영역에 속해야 한다(하나라도 섞이면 전체 거절). `all-states`는 항상 거절.
     - `service`(제어): `entity_id`가 내 영역 기기, 서비스 도메인은 기기 자신의 도메인이거나 `homeassistant`(켜기/끄기/토글만), `device_id`·`floor_id`·`label_id` 같은 우회 대상 키 거절, `data` 안 어디에든 다른 기기를 가리키는 값(`group_members` 등)이 있으면 거절 — 값을 쪼개 공백을 처리하면 HA(Python `strip`)와 검사(JS `trim`)의 공백 정의가 달라 틈이 생기므로(예: `U+001C`로 감싼 id, 직접 재현) **문자열에서 entity id 모양의 부분 문자열을 전부 뽑아** 대소문자 무시로 비교하고 객체 **키**도 같은 방식으로 본다(숫자 `'1.5'`는 기기가 아니다; 대가로 `song.mp3` 같은 id 모양 일반 값도 거절된다 — 조명·스위치 제어엔 영향 없음). 상태 조회는 화면이 영역 전체를 한 번에 묻기 때문에 개수 상한으로 막지 않고 "전부 내 영역 기기"로만 판정(상식적 상한 5000). **영역 전체 켜기/끄기(`area_id`)는 운영자에게 거절한다** — 이 호출은 버튼이 아니라 화면의 **자동화**(퇴실 감지 시 전체 끄기, 입실 준비 상태가 되면 전체 켜기)가 쓰는 것이라, 허용하면 열려 있는 아무 운영자 브라우저 탭이 숙소 전체 기기를 끄거나 켜게 되고 `OPERATOR_BLOCKED_DOMAINS`도 우회한다(D-035 초안은 자기 영역 한정으로 허용했다가 두 번째 리뷰에서 발견해 되돌림). 운영자의 "모든 기기 제어"는 기기별 제어로 충족된다. 영역 전체 자동화는 관리자·Pi 워처 몫.
     - 차단할 도메인을 정하는 자리는 `OPERATOR_BLOCKED_DOMAINS`(`server/auth/haScope.js`) **한 곳**이다. 기본은 `script`·`automation`·`scene`만 막는다 — 기기가 아니라 HA 안에서 임의 동작(다른 숙소의 기기 포함)을 실행하는 묶음이라, 영역에 배정돼 있어도 영역 소속만으로는 영향 범위가 제한되지 않기 때문이다(3차 리뷰에서 지적). 사용자가 "모든 **기기** 제어"를 선택했으므로 **도어락(`lock`)·경보(`alarm_control_panel`) 등 기기는 열려 있다**(⚠️ 영역에 도어락이 생기면 운영자가 열 수 있다 — 막으려면 목록에 추가).
  2. **숙소 메타데이터(`GET /api/properties`)**: 운영자에게 자기 숙소 항목만(워처 id·기기 목록). 저장(PUT)은 관리자만. 워처 오류 내용은 운영자에게 내려주지 않는다.
  3. **모니터링(`/api/monitoring/state` GET)·CCTV(`/api/camera/snapshot`)**: 운영자는 "자기 숙소에 연결된 워처"만. 연결은 Pi가 가진 숙소 메타데이터(`watcherId`)에서 서버가 읽는다. **이름표(watcherId)만 맞으면 안 된다** — 우리가 실제로 호출할 주소가 "그 숙소를 보고한 Pi의 주소"와 같아야 한다(주소 맵에 없는 이름이면 기본 Pi로 폴백돼 다른 숙소의 CCTV가 보이는 우회를 막는다, `operatorMayUseWatcher`). 또 **그 워처가 운영자 범위 밖의 숙소도 함께 맡고 있으면 거절**한다(워처 하나가 여러 숙소를 맡으면 상태·스냅샷을 숙소별로 나눌 수 없다 — 설정 창이 새 숙소에 `watcher1`을 미리 채워 두므로 실제로 생길 수 있다. 닫는 쪽 선택: 그런 숙소의 운영자는 모니터링·CCTV가 비어 보이므로 숙소마다 워처 id를 따로 지정해야 한다). 설정 전송·상태 쓰기는 관리자 전용. CCTV 응답은 `Cache-Control: private, max-age=300` + `Vary: Cookie`(기존 `public, 86400`은 공용 캐시에 남고 로그아웃·정지 뒤에도 24시간 유지됐다. 사진은 파일마다 이름이 달라 길게 캐시해도 되지만, 로그인한 사람에게만 주는 이미지라 5분으로 줄였다).
  4. **실패 처리**: HA 영역 조회는 **실패를 캐시하지 않는다**(한 번 흔들린 결과가 정상 캐시처럼 남아 "내 기기가 아님"으로 굳지 않게). HA 실패·무응답은 403이 아니라 **503**(`HA_UNAVAILABLE`)으로 알려 권한 문제로 오해하지 않게 하고, 응답 없는 HA에 대비해 영역 조회에 5초 제한 시간을 둔다(플랫폼이 먼저 끊으면 504가 된다). 워처 숙소 목록은 **워처(주소)별로** 캐시한다 — 한 워처가 죽어도 나머지는 캐시를 쓰고(전체가 매번 5초씩 기다리지 않게), 실패한 워처는 15초 동안 다시 묻지 않으며 마지막 성공 목록을 10분 안에서만 임시로 쓴다(그 뒤엔 목록에서 뺀다 = 안 보이는 쪽이 안전). 동시 요청은 진행 중인 조회 하나를 같이 기다린다(영역별 병렬).
  5. **DB 연결 공용화**: 여러 API가 복사하던 연결 생성 코드를 `server/auth/authDb.js`로 모으고, `requireScope`가 DB를 **함수로** 받아 운영자 세션일 때만 연결을 만든다(관리자·인증 꺼짐 상태에서는 연결 없음).
  6. **숙소 이름 규칙 정렬**: 숙소 이름 = HA 영역 이름이 템플릿 문자열에 들어가므로 따옴표·역슬래시·중괄호가 든 이름은 만들 수 없게 했다(`validatePropertyName`). 안 그러면 그런 이름의 숙소는 운영자 HA 검사에서 조용히 거절된다.
- **독립 코드 리뷰(`/code-review xhigh`) 2회 반영 — 반영 전에 찾은 결함**: (1차 15건, 2차 10건 — 1차 수정이 만든 허점과 남은 허점, 3차 11건 — 같은 방식) ① **(높음) 이력 조회 우회** — 인증은 `req.query.entityId`(내 기기)를 보지만 이력 핸들러가 쿼리를 인코딩 없이 이어붙여 다시 해석해, 다른 파라미터 값에 섞은 `&entityId=남의기기`가 먼저 읽혀 다른 숙소 기기의 이력이 조회됐다(직접 재현). → 핸들러가 `entityId`·`start`만 정확히 꺼내 인코딩해서 쓰고, 인증은 `start`를 ISO 시각 형식으로 강제. ② **(높음) 테스트가 실제 집의 HA를 호출할 수 있었다** — 로컬 설정 파일에 HA 토큰이 있어 `npm test`가 실제 조명을 끄거나 켤 수 있었다 → 테스트가 서비스로 나가는 요청을 전부 가로채 기록하고, 거절된 요청은 HA로 나간 요청이 **0건**임을 단언. ③ **(높음) 이름표만 검사해 기본 Pi로 폴백되는 CCTV·모니터링 우회**(위 3번). ④ `homeassistant` 도메인의 모든 서비스(설정 재로드·엔티티 갱신 등, 연동 전체에 영향)가 허용되던 것 → 켜기/끄기/토글만. ⑤ `data`의 다른 기기 참조(`group_members` 등) 미검사 → 재귀 검사. ⑥ JSON 본문이 `null`이면 예외 → 본문 정규화. ⑦ HA·워처 조회 실패를 빈 목록으로 캐시(위 4번). ⑧ 모니터링·숙소 메타데이터가 워처의 오류 상세·주소를 운영자에게 노출 → 일반 메시지. ⑨ 화면·서버 템플릿 문자열이 따로 있어 한쪽만 바뀌면 운영자 화면에서만 기기가 사라짐 → 한 함수로 통일 + 계약 테스트. ⑩ 영역 조회가 순차·동시 요청마다 중복 → 병렬 + 진행 중 조회 합치기, 영역 전체 끄기는 조회 자체가 불필요. ⑪ 테스트 도우미가 쿼리를 덮어써 배열 슬러그(Vercel 방식) 경로가 안 걸리던 것 → 정리. **[2차]** ⑫ 영역 전체 켜기/끄기 허용이 자동화를 열린 운영자 탭에 넘기고 차단 목록을 우회(위 1번) → 거절로 되돌림. ⑬ 다른 기기 참조 검사가 대문자·쉼표 목록·객체 키를 놓침 → 정규화 + 키 검사(`media_player.join` 의 `group_members` 로 남의 플레이어 제어 가능했음, 직접 재현). ⑭ 영역 기기 200개 상한이 기기가 많은 숙소의 패널을 비움 → 상한 제거. ⑮ 워처를 숙소가 아니라 이름표로만 판단 — 한 워처가 여러 숙소를 맡으면 섞여 보임 → 범위 밖 숙소가 함께 있으면 거절. ⑯ 죽은 워처 하나가 전체 캐시를 꺼서 모든 요청이 5초씩 기다림 → 워처별 캐시. ⑰ HA 무응답 시 503 대신 504 → 제한 시간. ⑱ 관리자 요청도 DB 연결 객체를 만들던 것(주석·테스트와 불일치) → 운영자일 때만 호출(테스트로 확인). ⑲ 중복 코드(워처 주소 해석 4곳, 정규식 2곳, 이름 규칙 2곳) → 한 곳으로. ⑳ 실패 시각 `0` 을 "기록 없음"으로 오판하던 비교(`failAt && …`) → `!= null`(테스트에서 발견). **[3차]** ㉑ 공백 정의 불일치(Python `strip` vs JS `trim`)로 다른 기기 참조 검사 우회 → 부분 문자열 추출(위 설명). ㉒ `script`·`automation`·`scene` 은 영역 소속만으로 영향 범위가 안 막힘 → 기본 차단. ㉓ 이름 규칙 강화가 **이미 저장된 숙소**의 모든 설정 저장을 막을 수 있음(따옴표 든 기존 이름) → 새로 만들거나 이름을 바꿀 때만 적용(저장된 이름과 같으면 허용; 서버·화면 모두). ㉔ 워처 조회에서 `fetch` 가 동기 예외를 던지면 "진행 중" 표시가 영원히 남아 회복돼도 그 워처가 계속 비어 보임(직접 재현) → 대입 순서 수정. ㉕ HA 제한 시간이 응답만 포기하고 요청은 안 끊음 → 취소 신호 + 시간 경쟁 병행(신호를 무시하는 구현에서도 끝나도록 — 취소 신호만 쓰면 테스트의 멈춘 HA 에서 영원히 기다렸다). ㉖ 워처 id 없는 요청(5초 폴링)이 DB·워처 조회까지 감 → 값싼 검사 먼저. ㉗ CCTV `path` 를 두 번 보내면 500 → 문자열 강제. 워처 이름이 `constructor` 같은 상속 멤버면 주소로 오인 → 문자열 자기 속성만. ㉘ 공용 DB 풀에 오류 리스너가 없어 유휴 연결 오류가 프로세스를 죽일 수 있고, 접속 주소가 없으면 조용히 localhost 로 붙음 → 리스너 + 명시적 실패. ㉙ 영역 캐시 TTL 30초가 폴링 주기와 같아 매 주기 HA 를 두 번 두드림 → 60초. ㉚ **화면이 서버가 거절한 호출에도 "종료 중" 성공 토스트를 띄움**(운영자는 항상 거절) → 호출이 성공한 뒤에만 안내.
- **검증**: 단위·핸들러 테스트 s79(현재 69개) — 순수 규칙, 실제 핸들러(HA·숙소 메타데이터·모니터링·CCTV)를 가짜 DB·가로챈 fetch로 실행. 방어를 하나씩 끄는 변형을 모두 테스트가 잡는 것까지 확인(처음엔 이력 우회 변형이 살아남아 — 테스트의 쿼리 키 순서가 공격 시나리오와 달라서 — 순서를 고쳐 잡음). 전체 `npm test` 통과.
- **한계/후속(정직하게)**: ① 워처 하나가 여러 숙소를 맡으면 그 워처의 CCTV·상태는 숙소별로 나눌 수 없어 운영자에게 닫힌다(숙소마다 워처 id를 다르게 지정해야 함). ⑤ ⚠️ **운영자가 쓰는 v2 화면에는 기기를 하나씩 켜고 끄는 UI가 없다** — v2 화면의 HA 제어 호출은 숙소 전체 자동화 두 곳(퇴실 감지 시 끄기, 입실 준비 시 켜기)뿐이고 그건 운영자에게 거절된다. 그래서 "모든 기기 제어"는 **서버 쪽 허용(기기별 제어 API가 열려 있음)일 뿐 운영자가 화면에서 실제로 쓸 수는 없다 — 사실상 보기 전용**이다. 기기별 켜기/끄기 UI는 별도 작업(사용자 확인 필요). 운영자 탭에서도 화면의 자동화 로직 자체는 돌지만 서버가 거절하고, 이제 성공했을 때만 안내한다. ② 운영자가 보는 CCTV 스냅샷은 워처 단위 격리일 뿐 파일 단위 격리는 아니다(같은 워처의 다른 스냅샷 파일 이름을 추측하면 볼 수 있다). ③ `occupancyWatcher.js`(Pi)의 템플릿 문자열은 아직 별도 문자열이다(Pi 런타임). ④ 운영자 계정으로 실제 화면을 끝까지 눌러 보는 확인은 사용자 몫.
- **구현**: `server/auth/haScope.js`(HA 규칙)·`server/auth/watcherScope.js`(워처 연결)·`server/auth/authDb.js`(공용 연결)·`src/domain/haAreaTemplate.js`(공통 템플릿), `api/ha`·`api/properties`·`api/monitoring`·`api/camera`(운영자 범위 적용), `server/haApiHandlers.js`(이력 쿼리 고정), `src/infrastructure/haBrowserClient.js`·`src/domain/propertyIdentityDomain.js`. 테스트 `tests/handler/s79.operator-device-scope.test.js`, 계약 `s76` 갱신.

## [D-034] 다중 운영자 — 계정별 허용 숙소, "먼저 누구인지 확인하고 그 사람 몫만 가져온다" (2026-10-15 확정)
- **결정**: D-033의 단일 비밀번호 로그인을 운영자별 계정·숙소 권한으로 확장한다. 사용자 요구: 운영자가 여럿이고 각자 볼 수 있는 숙소가 다르다.
  1. **역할 2단계**: 슈퍼관리자(= 환경변수 `PROPOS_ADMIN_PASSWORD` 로그인, DB 계정 아님 → DB가 고장 나도 갇히지 않고 전부 본다)와 운영자(DB 계정, 배정된 숙소만). 관리자는 현재 1명(사장님)만이고 관리자를 늘리는 기능은 만들지 않음.
  2. **테이블 2개**: `operators`(이메일 유일·소문자 강제, scrypt 비밀번호 해시, `active` 정지 플래그), `operator_properties`(운영자↔숙소 연결 테이블, 복합 PK, 숙소 FK는 `ON UPDATE CASCADE ON DELETE CASCADE` — 숙소 이름 변경(D-016)을 따라가고 삭제 시 권한도 정리, 계정 삭제 시 권한도 삭제). 배정이 없으면 아무것도 안 보인다(기본 거부).
  3. **"데이터를 가져오기 전에 먼저 신원 확인"**: 요청마다 `requireScope()`가 세션(서명 쿠키의 role·sub)으로 누구인지 확인하고 DB에서 허용 숙소를 다시 읽는다(관리자가 배정을 바꾸거나 계정을 정지하면 즉시 반영, 정지 계정의 기존 세션은 401). 그 범위로만 쿼리한다 — 요청한 `property_ids`와 허용 숙소의 **교집합**. 비어 있는 범위는 `['__no_access__']`로 바꿔 어떤 코드 경로에서도 "전체"로 오해되지 않고 0건이 나온다. 허용 밖 숙소의 단건(일정·이벤트)은 **404**(존재 여부도 알리지 않음).
  4. **기본 거부(허용 목록)**: 운영자에게 열린 청소 API는 `OPERATOR_ALLOWED` = 숙소·일정·통계·담당자 조회, 문자 발송(dispatch), 일정 취소, 내 숙소 iCal 동기화뿐. 새 경로를 만들고 깜빡해도 자동으로 관리자 전용이라 새지 않는다(소스 계약 테스트가 목록을 못 박음). iCal 중계·설정은 관리자 전용(`guardAdmin`). ~~스마트홈 `ha/*`·CCTV·모니터링·Pi 숙소도 관리자 전용~~ → **D-035로 대체**(자기 숙소 범위로 운영자에게 열림).
  5. **운영자에게 안 내려주는 것**: 숙소 응답에서 호스트 전화·캘린더 주소·구글 캘린더 설정, 담당자 응답에서 이메일·푸시 토큰. 담당자는 "내 숙소 일정에 배정되었거나 알림이 나간 담당자"만. 담당자 추가·삭제, 숙소 추가·이름 변경·설정, 수동 배정(담당자 전체 목록이 필요), 숙소 지정 없는 전체 iCal 동기화는 관리자만.
  6. **계정 관리**: 관리자 전용 API(`/api/cleaning/operators`: 목록·생성·수정(정지·비밀번호 재설정·숙소 배정 통째 교체), 트랜잭션, 이메일 중복 409·없는 숙소 400)와 화면(`OperatorManager`, 로그인이 필수이고 관리자일 때만 보이는 "운영자 관리" 버튼). 로그인 폼은 이메일 칸을 추가(비우면 관리자).
- **이유**: 화면에서만 숙소를 거르면 서버가 22개 숙소 전체(호스트 전화·캘린더 비밀 URL·게스트 이름)를 그대로 내려주므로 개발자 도구 네트워크 탭에서 다 보인다 — "UI에 안 보이면 모른다"는 성립하지 않는다(운영 사이트에서 직접 확인한 사실). 그래서 서버가 애초에 그 사람 몫만 보낸다.
- **버린 대안**: DB 행 수준 보안(RLS) — 현재 접속 역할 `neondb_owner`는 `BYPASSRLS`라 우회되고, 역할 분리·요청마다 트랜잭션·진짜 Postgres 테스트가 필요해 과함(가능은 확인: 새 역할 생성 가능, PG17, 풀러) / 화면에서만 거르기(위 이유) / 운영자별 DB·배포 분리(관리자가 전체를 못 보고 운영 부담 N배) / 각 API에 필터만 추가(새 API를 깜빡하면 유출 — 허용 목록으로 기본 거부를 더해 보완).
- **검증**: 단위 테스트 s76·s77(범위 계산·토큰 위조·정지 계정·배정 없음→0건·적용 범위 소스 계약). 운영 DB에서 **롤백 리허설 2회**(마이그레이션 적용 → 임시 운영자 → 핸들러와 같은 쿼리 → 롤백): 숙소·일정·담당자가 배정 범위로만 제한됨, 센티널·미배정은 0건, 숙소 이름 변경이 배정을 따라감, 계정 삭제 시 배정 정리, 이메일 중복·대문자 거절, 없는 숙소 배정은 23503 후 롤백.
- **한계/후속(정직하게)**: ⓪ `stats`·`events` 핸들러는 요청마다 `new Pool`이라 가짜 DB 주입이 안 돼 핸들러 수준 테스트가 없다(범위 계산은 단위 테스트, 적용은 소스 계약 테스트). ① 운영자 화면이 관리자 전용 API(숙소 설정 저장 `POST /api/cleaning/properties`, 담당자 CRUD, 수동 배정 등)를 부르면 403이 난다 — 운영자 계정으로 실제 화면을 끝까지 눌러 보지는 못했다(운영 DB에 계정이 아직 없음). 운영자 화면에서 이 403을 조용히 처리하고 관리자 전용 메뉴를 숨기는 정리가 필요하다. 스마트홈·모니터링·CCTV는 이후 D-035에서 자기 숙소 범위로 열렸다. ② 운영자 비밀번호 변경(본인)·감사 로그(누가 문자를 보내고 무엇을 바꿨는지)는 미구현. ③ 로그인 시도 제한은 인스턴스별 메모리(완전하지 않음). ④ `/api/stats`의 `property_ids`는 이제 교집합이지만, 운영자가 아무 숙소도 배정받지 못한 경우 통계는 0으로 보인다(의도).
- **독립 코드 리뷰(`/code-review xhigh`) 반영 — 반영 전에 찾은 실제 결함들**: ① **(치명) 계정 관리 API가 off/log 모드에서 익명에게 열려 있었다** — 일반 문지기는 켜기 전 단계에서 동작을 안 바꾸려고 off/log를 통과시키는데, 그 상태에서 누구나 영구 운영자 계정을 만들거나 남의 비밀번호를 재설정할 수 있었다(나중에 enforce를 켜면 그 계정이 유효한 로그인). → `requireAdminSession`: 모드와 무관하게 진짜 관리자 세션만 통과, 로그인 설정이 없으면 503. ② **(치명) 손상된 비밀번호 해시가 아무 비밀번호나 통과시켰다**(`scrypt$aa$zz` → 빈 버퍼 == 빈 버퍼 → true, 직접 재현) → 저장 형식을 `scrypt$<32hex>$<64hex>`로 엄격히 검증, 틀리면 항상 실패. ③ 로그인 시도 제한이 IP 단독이고 성공하면 지워져 자기 계정으로 성공해 카운터를 비운 뒤 남의 계정을 계속 추측할 수 있었다 → 계정별(5회)+IP별(20회), IP 카운터는 성공해도 안 지움. ④ 비밀번호 재설정이 이미 발급된 세션을 무효화하지 않았다 → 세션에 비밀번호 해시 지문(`ph`)을 넣고 요청마다 DB 값과 비교(재설정하면 즉시 무효). ⑤ 운영자에게 알림의 **거절 토큰**(공개 링크 `/d/:token`으로 담당자를 대신해 거절할 수 있는 자격증명)과 담당자의 관리자 내부 메모가 내려갔다 → 제외. ⑥ 운영자 화면에서 캘린더 주소를 숨긴 탓에 15분 iCal 동기화가 조용히 멈춘다 → 서버가 `ical_configured`(설정 여부)만 알려주고 화면이 그걸로 동기화를 허용. ⑦ AuthGate: 세션 만료·로그아웃 때 관리 창이 안 닫혀 다음 로그인 사람에게 남음 / 로그인 직후 권한 확인 실패 시 관리자로 가정 → 닫고 최소 권한(운영자)으로. 앱을 `div`로 감싸 레이아웃이 바뀔 수 있어 Fragment로 교체. 쓰이지 않던 `AuthContext` 제거. ⑧ 세션 확인이 쿼리 2번(비원자) → 1번(JOIN). ⑨ 계정 관리 화면이 모든 숙소의 예약·게스트·캘린더 주소를 내려받음 → `?view=names`. ⑩ 생성 시 `property_ids` 형식 오류를 조용히 빈 목록으로 → 400. ⑪ 운영자 PATCH 제한이 분기 중간의 손으로 둔 `if`라 취약 → 본문 상태를 읽은 직후 "CANCELLED 아니면 403"으로 기본 거부. ⑫ 계정 관리 코드를 `server/auth/operatorAdmin.js`로 분리. ⑬ 핸들러 격리가 소스 정규식으로만 검증된다는 지적 → 실제 핸들러를 가짜 DB로 실행하는 `s78`(21개) 추가, 방어를 하나씩 끄는 변형 6개로 테스트가 실제로 깨지는 것까지 확인.
- **검증(반영 전)**: 단위 2316개 통과. 실제 Postgres에서 **실제 모듈 코드**(`createOperator`·`authenticateOperator`·`resolveScope`·`updateOperator`)를 롤백 트랜잭션으로 실행 — 생성·중복 409·없는 숙소 400·실패 시 흔적 없음·세션 확인 DB 왕복 1회·재설정 후 옛 세션 무효·배정 해제→빈 범위·정지 후 무효 전부 통과. 브라우저(Playwright)로 AuthGate 시나리오(로그인 화면, 관리자/운영자별 버튼, 401 시 복귀·관리 창 닫힘, off에서 UI 변화 없음, 인증 API 부재 시 앱 정상) 15개 + 기존 스모크 통과.
- **운영 DB 적용 완료(2026-10-15)**: `operators`·`operator_properties` 생성(0행). ERD 갱신(`operator_properties`가 연결 테이블로 자동 인식).
- **켜는 법**: D-033과 같다 — (마이그레이션은 적용 완료) → 환경변수 3개 → `log` → `enforce`. 관리자가 환경변수 비밀번호로 먼저 로그인한 뒤 "운영자 관리"에서 계정을 만든다.
- **구현**: `server/auth/operatorAccounts.js`(scrypt, 계정 확인, 범위 계산), `server/auth/operatorAuth.js`(역할 있는 세션, `guardAdmin`/`requireScope`, 로그인), `api/cleaning/[...slug].js`(범위 적용·허용 목록·계정 관리), `api/stats.js`·`api/events/[...slug].js`(범위), `api/ha`·`camera`·`monitoring`·`properties`·`ical`·`config`(`guardAdmin`), `data/migrate-operators.sql`·`schema-cleaning.sql`, `src/components/AuthGate.jsx`·`OperatorManager.jsx`, `vercel.json`(rewrite).

## [D-033] 운영자 로그인 도입 — 인증 없이 열려 있던 API 보호 (2026-10-15 확정, 기본 off로 배포)
- **결정**: D-031이 "범위 밖"으로 미뤘던 미인증 노출을 해결한다. 운영 사이트(`www.proposonline.com`)에서 로그인 없이 `/api/cleaning/cleaners`(청소 담당자 전화·이메일·푸시 토큰), `/api/cleaning/properties`(호스트 전화·**Airbnb 캘린더 비밀 URL**·게스트 이름), `/api/cleaning/jobs`, `/api/ha/states`, `/api/stats`가 200으로 열려 있음을 실제 확인했다. 쓰기도 열려 있다(코드 확인; 쓰기 요청은 보내지 않음): 담당자 추가·삭제, 숙소 설정 덮어쓰기, 청소 요청 SMS 발송, 일정 배정, `/api/ha/service`(허용 목록·인증 없이 HA 서비스 호출).
  1. **운영자 1명 비밀번호 로그인 → 서명된 HttpOnly·Secure·SameSite=Strict 쿠키**(12시간). 쿠키라서 브라우저가 알아서 보내므로 기존 fetch 호출은 거의 안 고친다 — 비밀이 번들에 들어가지 않는다.
  2. **보호 대상**: 청소 API 전부(아래 예외 제외), `ha/*`, `stats`, `events` 조회(GET), `monitoring`, `properties`, `camera/snapshot`, `ical`, `config`(iCal URL이 들어 있을 수 있음). **로그인 없이 열어 두는 것**: 청소 담당자 문자 링크 `c`·`d`(토큰), 구글 웹훅, 크론(기존 `CRON_SECRET`), Pi 이벤트 쓰기(기존 `PROPOS_PI_SECRET`), 날씨, 담당자 앱 `workers`.
  3. **단계적 적용 — `PROPOS_AUTH_MODE`**: `off`(기본, 동작 변화 없음) → `log`(통과시키되 로그인 없는 호출을 경고로 기록) → `enforce`(401). 코드를 배포해도 환경변수를 켜기 전에는 아무것도 바뀌지 않아 운영자가 갇힐 위험이 없다. enforce인데 비밀번호·서명키(16자 이상)가 없으면 **전부 거절**(설정 실수로 열리는 것보다 닫히는 쪽이 안전).
  4. **프런트**: `AuthGate`가 앱 전체를 감싼다. `/api/auth/me`가 `required:true & authenticated:false`면 로그인 화면, 어느 API든 401이 오면 로그인 화면으로 복귀. off/log이거나 인증 API가 없는 개발 서버면 그대로 열림.
- **스스로 리뷰하며 고친 것**: 처음 권장안("쓰기·SMS·스마트홈만 먼저 인증 + 읽기 응답에서 전화번호·토큰 제거")은 성립하지 않았다 — 브라우저에 박힌 키는 공개와 같고, 운영자 화면이 그 값을 편집에 쓰므로 로그인 없이는 둘 다 불가능. 로그인이 핵심이고 "응답에서 필드 제거"는 불필요(로그인한 운영자는 봐야 함)로 정정.
- **구현 제약**: Vercel Hobby 함수 12개 한도에 이미 걸려 있어(api 함수 파일 12개) 새 `api/auth` 파일을 만들지 않고 `api/config.js`가 `?action=`을 받게 하고 `vercel.json` rewrite(`/api/auth/:action`)로 연결. 로그인 시도 제한은 인스턴스별 메모리(5회/10분/IP) — 완전하지 않은 최선책이라 비밀번호는 충분히 길게.
- **버린 대안**: 공유 비밀키를 프런트에 두기(번들에서 꺼내 쓸 수 있어 무의미) / Vercel 배포 보호(유료 가능성·크론·웹훅·Pi 예외 처리 필요) / 읽기 응답 필드 제거만(위 이유).
- **구현**: `server/auth/operatorAuth.js`(순수 함수: 모드·토큰·쿠키·문지기·로그인 경로), 각 `api/*` 핸들러에 `guardOperator`, `api/config.js`·`vercel.json`(로그인 경로), `src/components/AuthGate.jsx`·`src/main.jsx`. 테스트 `tests/handler/s76.operator-auth.test.js`(36개: 모드별 동작·위조/만료 토큰·시도 제한·적용 범위 소스 계약). 실제 핸들러를 enforce로 호출해 보호 대상은 DB에 닿기 전 401, 문자 링크(`d`)는 통과, `/api/auth/me`는 열림을 확인.
- **켜는 법(운영자 작업)**: Vercel 환경변수 `PROPOS_ADMIN_PASSWORD`(길게), `PROPOS_SESSION_SECRET`(`openssl rand -hex 32`), 먼저 `PROPOS_AUTH_MODE=log`로 재배포해 어떤 호출이 로그인 없이 오는지 로그 확인 → 문제 없으면 `enforce`. 되돌리기는 값을 `off`로 바꾸고 재배포.
- **결정 당시 못 고친 노출의 현재 상태(2026-11-19, ②는 2026-11-22 갱신)**: ① `POST /api/events`는 RF-06에서 `PROPOS_PI_SECRET` 검사를 붙여 해결했다(비교는 RF-44에서 워처와 같은 해시·상수 시간 비교로 바꿨다 — 구글 웹훅·`CRON_SECRET`도 같이). ② `POST /api/workers/register`가 전화번호만으로 담당자의 푸시 토큰·이메일을 덮어쓰던 것은 2026-11-22 해결했다 — 살아 있는 토큰은 덮어쓰지 않고, 옛 토큰이 알림 서버에서 없어진 번호(평소 발송 실패로 표시됐거나 등록 때 시험 발송으로 확인)만 새 토큰을 받는다. 이메일은 등록으로 바뀌지 않는다(DEC-08·DEC-09, `docs/refactoring.md`). ③ `CRON_SECRET`은 운영·미리보기 환경에 설정된 것을 확인했지만, 코드가 값이 없으면 통과시키는 구조는 그대로다. ④ 이미 노출됐던 값의 재발급 고려는 유효하다.
- **재검토 시점**: enforce 전환 후 로그에서 로그인 없이 오는 정당한 호출자가 새로 발견되면 허용 목록에 추가.

## [D-032] 숙소 이름 변경이 FK에 막히던 결함 — ON UPDATE CASCADE + 레거시 고아 uid 정리 (2026-10-15 확정)
- **결정**: D-031 후속 정합성 점검에서, 최근(커밋 65266fb) 추가된 FK 5개(`events_property_fk`, `cleaning_jobs_property_fk`, `cleaning_jobs_reservation_fk`, `property_calendar_blockers_property_fk`, `property_reservations_property_fk`)가 기본값(NO ACTION)이라 D-016의 "이름 변경 = 한 트랜잭션 이전"을 어떤 순서로도 불가능하게 만든다는 걸 확인했다(의도가 아니라 누락 — 문서·코드 어디에도 rename을 막으려는 흔적 없음, FK의 원래 목적은 "신규 입력 시 숙소 존재 보장"). 아래로 고쳤다.
  1. 5개 FK 모두 `ON UPDATE CASCADE`(`ON DELETE`는 그대로 — 삭제 방어 유지). `renamePropertyId`는 레지스트리(부모)를 먼저 UPDATE하고 하위는 CASCADE에 맡기며, 보고하는 `moved` 행 수는 사전 집계값 기준.
  2. `renamePropertyId`의 이전 대상에 `property_reservations` 추가(예약 이력이 옛 이름에 남던 누락).
  3. 복합 FK `cleaning_jobs_reservation_fk`는 `DEFERRABLE INITIALLY DEFERRED` — CASCADE가 cleaning_jobs를 property_reservations보다 먼저 옮기기 때문에 검사를 트랜잭션 끝으로 미뤄야 한다(운영 DB 리허설에서 확인).
  4. 레거시 청소 작업 15건(파주201, 가리키는 예약이 `property_reservations`에 없음 — iCal이 지난 예약을 더 이상 주지 않아 복원 불가)은 이름 변경 시 키가 바뀌며 복합 FK에 걸려 변경 전체를 막는다. `reservation_uid`를 NULL로 비움.
  5. 운영 DB 적용 후 숙소 FK 4개 + 복합 FK 모두 `VALIDATE`(고아 행 0건 확인).
- **이유**: 사용자 요청 — 숙소 데이터 저장 구조의 정합성 개선(D-031 연장). 운영 DB 리허설(적용→파주201 임시 이름 변경→건수 비교→롤백)로 예약 16/청소 31/차단 75/이벤트 2건이 전부 따라옴을 확인한 뒤 실제 적용.
- **버린 대안**: 복합 FK 제거(방안 X) — 데이터를 안 건드리지만 "청소 작업은 존재하는 예약을 가리킨다"는 DB 보장이 사라짐 / DEFERRABLE만 적용 — 레거시 15건이 여전히 걸려 rename 실패(리허설 확인) / 레거시 행을 가짜 예약으로 채움 — 없는 데이터를 지어내는 것.
- **⚠️ 사고 기록(정직성)**: 레거시 15건의 원래 uid를 `source_ref`에 보존한다고 했으나, 해당 칸에 이미 `legacy:cleaning_job:<id>`가 있어 `COALESCE(source_ref, …)`가 기존 값을 유지하는 바람에 **uid가 보존되지 않고 운영 DB에서 유실**됐다(리허설은 rename 성공만 검증하고 보존 여부는 확인하지 않음). 복구는 Neon PITR만 가능. 영향: 청소 상태·날짜는 그대로, "어느 예약에서 생겼는지" 연결만 없음(mock/미수집 청소 정보라 사용자가 수용). 마이그레이션 파일은 `source_ref || ' | legacy_reservation_uid:' || uid`로 이어붙이도록 고쳤고 회귀 테스트 추가. 교훈: 데이터를 옮기는 마이그레이션 리허설은 "동작"뿐 아니라 "보존된 값"까지 단언할 것.
- **후속 — `monthly_summaries` 폐기 (같은 날)**: ERD 점검 중 "월별 요약만 있고 주/일은 왜 없나"를 계기로 확인 — 이 테이블은 리포트용 집계가 아니라 "90일 지난 events 압축 보관" 용도였고 아카이브 크론이 끝내 구현되지 않았다. 운영 DB 0행·변경 이력 0·FK/뷰/함수/트리거 의존 0·코드 읽기/쓰기 0(이름 변경 목록에만 있었음)을 확인하고 `DROP`(`data/migrate-drop-monthly-summaries.sql`, 행이 있으면 중단·CASCADE 없음). 일/주/월 리포트는 원래도 events·cleaning_jobs 원본에서 직접 계산. 재도입 시 읽기 경로(90일 이전은 이 테이블에서 읽기)까지 함께 설계할 것 — 아카이브만 먼저 만들면 과거 리포트가 비어 보인다.
- **후속 — 데이터 점검 정정과 검사 규칙 추가 (같은 날)**: 감사에서 "문제"로 보고했던 두 항목을 다시 따져 정정했다.
  1. `ASSIGNED`인데 담당자 없는 105건 — 문제가 아니었다. 데이터 계약(`dataSimulator.js` 검사)이 이미 "담당자 **또는** Google 이벤트 추적키 중 하나면 충분"이라고 정의하고 있고 시뮬레이터 작업은 후자를 채운다(둘 다 없을 때만 경고). 화면도 "담당자 미정"으로 폴백한다. REAL 작업 중 ASSIGNED는 0건. 고치지 않음 — 처음 "문제"로 부른 건 과잉 판단.
     - **2026-11-14 보완 (RF-05.4, 사용자 선택 "실제 데이터 검사만 강화")**: 실제 숙소(REAL)의 배정 완료는 담당자가 있어야 한다 — 구글 일정 번호만 있고 담당자가 없으면 검사가 경고(`REAL_ASSIGNED_CLEANER_MISSING`). 가상 숙소는 위 결론 그대로. **버린 안**: 가상 배정에 가상 담당자를 실제 담당자 목록에 넣어 연결(RF-05.2 후속안) — 가상 인물이 실제 담당자 목록·관리자 담당자 화면에 섞이고 운영 반영에 seed 실행이 필요하며 이 결론을 뒤집는다.
     - **2026-11-17 (RF-22, 사용자 위임)**: 같은 규칙을 저장 입구에도 적용 — 관리자 수동 배정 API(`PATCH /api/cleaning/jobs/:id` `ASSIGNED`)는 실제 숙소에 활동 중인 담당자가 없으면 400(비움·없는 번호·활동 중지). 화면·앱에서 부르는 곳은 없다. **버린 안**: 그대로 두기(문제가 생긴 뒤에야 검사가 경고) / 입구 제거(관리자 비상 수단까지 사라짐).
  2. 활성 예약 겹침 8쌍 — 시드가 쌓인 게 아니라(시드 1회, 2026-10-12) 목업 fixture의 "현재 숙박"과 "미래 예약 목록"이 겹치지 않게 보장되지 않아서 생김(SIMULATED 8개 숙소 한정). **처리하지 않기로 결정**: 예약 중복 방지는 Airbnb 책임이고 PROPOS는 iCal로 받아올 뿐이며(실숙소 파주201은 Airbnb 한 곳), 겹침 검사(`RESERVATION_OVERLAP`)를 만들었다가 목업 경고 8건이 진짜 경고를 가린다는 이유로 되돌렸다. 재검토 시점: iCal 동기화가 날짜 변경된 예약의 옛 행을 안 지우는 등 동기화 버그 정황이 생기면 그때 "동기화 버그 감지용"으로 재도입.
  3. `cleaning_jobs_status_check` 제약 VALIDATE 완료(허용 목록 밖 행 0건 재확인 후, `data/migrate-validate-status-check.sql`). 공개 스키마에 미검증 제약이 더 이상 없다.
- **ERD 자동 생성 (같은 날)**: `scripts/generate-erd.mjs`(`npm run erd`, `erd:check`)가 운영 DB 카탈로그에서 PlantUML(요약/전체)·draw.io(드래그 배치)를 생성. 구조·카디널리티는 규칙 도출, 설명·색·배치만 `scripts/erd.config.json`. `erd:check`가 DB와 달라지면 실패해 이번처럼 스키마 변경을 바로 잡는다.
- **구현**: `src/infrastructure/propertyRenameRepository.js`, `data/migrate-property-fk-cascade.sql`(신규), `data/schema-cleaning.sql`, `data/migrate-source-aware-data.sql`, `scripts/migrate-property-id-to-name.sql`. 테스트: `tests/integration/s74.property-rename-migrations.test.js`(현재 통합 시험), `tests/handler/s47.property-identity.test.js`(예약 테이블 반영). `npm test` 2196개 통과.
- **재검토 시점**: `data:check:db`의 "reservation_uid 없음" 경고 15건은 의도된 상태. 실제 청소 데이터를 가져오게 되면(예약 백필) 그때 재정리. D-031에서 보류했던 `api/cleaning/*` 미인증 노출은 D-033/D-034에서 해결했다.

## [D-031] 숙소 정보 저장 구조 — 정본/슬레이브 하이어라키 정리 + DB 무결성 보강 (2026-09-29 확정)
- **결정**: propos.com에서 실제 운영 숙소(파주201)가 안 보이고 재동기화하면 "이미 있다" 에러가 뜨던 사고를 계기로, 숙소 정보가 거치는 저장 구조 전체(브라우저 localStorage / 라즈베리파이 로컬 파일 / Postgres `property_cleaning_config`)를 중복·하이어라키·무결성·유니크·권한 관점에서 점검하고 아래 4가지를 고쳤다.
  1. **화면에 아예 안 보이던 문제**: `RoomStateApp.jsx` 마운트 시 숙소 설정 로드가 라즈베리파이(Cloudflare 터널 경유) → 이 브라우저 localStorage 순서로만 시도해서, 둘 다 없으면(새 브라우저/기기) 숙소를 알 방법이 없었다. `fetchCloudProperty()`(신규) — Postgres 청소 DB(`GET /api/cleaning/properties`, 파이/터널과 무관하게 항상 접속 가능)를 최후 폴백으로 추가.
  2. **DB에 유니크 제약이 없었다(근본 원인)**: `property_cleaning_config.name`에 애플리케이션 코드(저장 전 SELECT, check-then-act)만 있고 DB 레벨 제약이 없어 동시 요청 경쟁이나 그 코드를 거치지 않는 실수엔 무방비였다 — 실제로 "파주201"이라는 이름이 서로 다른 3개 property_id로 중복 등록돼 있던 사고(정리 완료, 별도 진행)가 정확히 이 결함의 산물. `ALTER TABLE property_cleaning_config ADD CONSTRAINT property_cleaning_config_name_unique UNIQUE (name)` 프로덕션에 적용 완료(`data/migrate-property-name-unique.sql`, `data/schema-cleaning.sql`도 신규 설치 기준으로 갱신). `api/cleaning/[...slug].js`의 `upsertProperty`가 이 제약 위반(23505)을 친절한 409(`NAME_TAKEN`)로 변환 — 기존 SELECT 검사는 그대로 두고(1차 방어), DB 제약을 최후 방어선(2차)으로 추가.
  3. **하이어라키 위반 — 이름을 바꿀 수 있는 화면이 몰래 하나 더 있었다**: 대시보드 ⚙설정 모달 말고 청소 관리 → "숙소" 탭(`CleaningManager.jsx`의 `PropertyPanel`)에도 이름 입력칸이 있었는데, 이쪽은 저장할 때 D-016의 이전(rename) 절차(`planPropertyIdentity`/`previous_property_id`)를 전혀 타지 않아 `property_id`와 `name`이 서로 어긋날 수 있었다. 이름 칸을 읽기 전용으로 바꾸고 "변경은 대시보드 ⚙설정에서" 안내 추가 — 식별자 변경은 이제 한 화면에서만 가능.
  4. **하이어라키 위반 — 정본을 슬레이브가 덮어씀**: D-014상 Postgres가 정본인데, 마운트 시 이 브라우저의 캐시값(체크아웃시각/청소시간/iCal)을 매번 무조건 Postgres에 다시 써넣고 있었다 — 청소 관리 화면에서 방금 바꾼 값이 다음 접속(특히 다른 기기 새로고침) 때 조용히 되돌아갈 수 있는 구조. 이미 이 이름으로 정규 등록돼 있고(`cloudRow.property_id === plan.config.id`) 옮길 이력도 없으면(`!plan.previousId`) 아무것도 쓰지 않고 대신 Postgres 값을 읽어 로컬 `cfg`를 갱신하도록 방향을 바로잡았다. 레거시 id 자동 이전(D-016)과 첫 등록(백필)은 기존대로 그대로 동작.
- **결정 당시 보류했던 것 — 현재는 D-033/D-034로 해결**: 당시 `api/cleaning/*` 전체가 인증 없이 공개돼 있었고 `GET /api/cleaning/properties`가 `host_phone`·Airbnb `ical_url`까지 반환했다. D-033이 로그인을, D-034가 운영자별 숙소 범위와 민감 필드 제한을 도입했다. 아래 이유·대안은 이 후속 작업 전의 사고 기록이다.
- **이유**: 사용자 요청 — "무결성, 유니크값, 여러시스템을 거치며 틀어지지 않을지, 원본 값은 한 곳에 있고 나머지는 슬레이브로써 값 수정 없이 레퍼런스만 하는지, 엄격한 하이어라키 관점에서 검토"
- **버린 대안**: 청소 관리 "숙소" 탭 자체를 없애거나 대시보드 설정과 완전히 통합 — 그 탭은 이름 외에 체크아웃시각/청소시간/host_phone/구글캘린더 등 대시보드 설정에 없는 고유 필드도 다루므로 화면 자체는 유지하고 이름만 읽기전용으로 좁힘 / 마운트 효과가 매번 Postgres에서 전체를 다시 받아오도록 완전히 재구성 — 레거시 id 자동 이전(백필) 경로까지 건드리면 위험이 커져, "이미 정규 등록+ 이전 불필요"일 때만 쓰기를 건너뛰는 최소 변경으로 좁힘.
- **구현**: `src/components/v2/RoomStateApp.jsx`(`fetchCloudProperty`/`cloudRowToConfig` 신규, 마운트 효과에 `alreadyCanonical` 분기), `src/components/v2/CleaningManager.jsx`(`PropertyPanel` 이름 필드 읽기전용화), `api/cleaning/[...slug].js`(`upsertProperty` 23505 처리), `data/schema-cleaning.sql`·`data/migrate-property-name-unique.sql`(UNIQUE 제약).
  - 테스트: `tests/handler/s68.property-cloud-fallback.test.js`(신규, 클라우드 폴백 + 마운트 효과 무결성 분기), `tests/handler/s69.property-identity-integrity.test.js`(신규, DB 제약·서버 23505 처리·PropertyPanel 읽기전용), `tests/handler/s47.property-identity.test.js`(등록 fetch 카운트 검사를 POST 전용으로 정밀화 — GET 폴백 추가로 기존 단순 카운트 검사가 깨져서 수정). 핵심 분기(`alreadyCanonical`)·읽기전용 필드 둘 다 뮤테이션으로 테스트가 실제로 깨지는 것까지 확인. `npm test` 전체 2147개 통과, `npx vite build` 정상. DB 마이그레이션은 적용 전 중복 이름 0건 재확인 후 프로덕션에 적용 완료.
- **재검토 시점**: 인증 계층은 D-033/D-034에서 반영 완료. 남은 노출은 D-033의 현재 상태와 `docs/refactoring.md` 사용자 결정 표를 따른다.

## [D-030] 모바일 — 운영 지표 표 줄바꿈/여백 수정 (2026-09-28 확정)
- **결정**: 운영 지표 표(`SharedMetricRow`/`EventMatrixPanel`, "완료" 섹션의 7행 표)가 모바일 폭에서 라벨이 여러 줄로 줄바꿈돼 세로쓰기처럼 보이던 문제를 고친다. 셋을 같이 고쳤다.
  1. `SharedMetricRow`에 `ROW_GRID_TEMPLATE_MOBILE`(`'1fr 38px 34px 54px 12px'`) 추가 — 데스크톱 템플릿(`64/50/76/16px`, 고정 칼럼 합 206px)보다 고정 칼럼 예산을 크게 줄여(합 138px) 라벨(1fr)에 더 넓은 폭을 준다. 건수·성공률·실패배지·화살표 글자 크기/패딩도 모바일에서 한 단계씩 축소.
  2. **진짜 버그**: `EventMatrixPanel`은 원래도 `isMobile` prop을 받고 있었지만 그걸 `SharedMetricRow`(행)에 전달을 안 하고 있었다 — 그래서 모바일에서도 항상 데스크톱 그리드로 렌더링되고 있었다. `isMobile`을 각 행에 전달하도록 수정(헤더 행도 같은 분기).
  3. **박스 패딩 겹침**: 진행 중 기간(이번 달/이번 주 등)은 `ActiveHybridPanel`이 "완료"/"예정" 섹션을 각각 테두리 박스로 감싸는데, 그 바깥(`ActiveHybridPanel` 자체 패딩) + 안(`EventMatrixPanel` 패딩) + 표 자체 박스 패딩까지 좌우로 3중으로 쌓여 있었다. `ActiveHybridPanel`의 모바일 패딩에서 좌우를 없애고(`'10px 0'`, 위아래만 유지), `EventMatrixPanel`의 바깥·안쪽 표 박스 패딩도 모바일에서 더 줄였다(`'16px 20px'`→`'10px 4px'`, `'0 14px'`→`'0 8px'`).
- **이유**: 사용자 지적 — "모바일 모드 브라우저로 들어가면, 운영지표가 세로쓰기처럼 나오고. 표의 배치가 형편없어져. 우측 작은 화살표들은 공간을 많이 차지하고 있어. 그리고 이 레포트를 감싸는 박스들은 여백없이 해도 좋겠어." 실제로 모바일 뷰포트(375px)로 확인해보니 라벨 하나가 2줄로 쪼개지는 게 다수였다(예: "게스트 맞이 준비"→"게스트 맞이"/"준비").
- **버린 대안**: 없음 — 사용자가 지적한 그대로가 실제 코드 버그(②)와 설계 미흡(①③)이었다.
- **구현**: `src/components/v2/reporting/SharedMetricRow.jsx`(`ROW_GRID_TEMPLATE_MOBILE` export, `isMobile` prop으로 그리드/폰트/패딩 분기), `src/components/v2/reporting/EventMatrixPanel.jsx`(행에 `isMobile` 전달 — 버그 수정, 헤더·바깥/안쪽 박스 패딩 모바일 분기), `src/components/v2/reporting/ActiveHybridPanel.jsx`(모바일 패딩 좌우 제거).
  - 테스트: `tests/handler/s66.mobile-report-layout.test.js`(신규, L2 — 모바일 그리드 템플릿이 데스크톱보다 좁음, `isMobile` 전달 여부, 패딩 값). `tests/unit/s62.operational-metrics-summary.test.js`의 기존 그리드 템플릿 단언들이 모바일 분기를 반영하도록 갱신. `EventMatrixPanel`이 `isMobile`을 행에 전달 안 하도록 되돌리는 뮤테이션을 줘서 테스트가 실제로 깨지는 것까지 확인. `npm test` 전체 2118개 통과, `npx vite build` 정상.
  - 브라우저로 직접 확인(Playwright, 375px 뷰포트, 콘솔 에러 0건): 이번 달(진행 중, `ActiveHybridPanel` 경유) — 수정 전 "게스트 맞이 준비"/"빈방 절전 유지"/"빈방 보안 유지" 등이 2줄로 줄바꿈되던 게 수정 후 7행 전부 한 줄로 표시됨을 스크린샷으로 확인. 지난달(과거, `EventMatrixPanel` 직접 렌더링)도 동일하게 확인. 데스크톱(1280px)은 기존과 동일하게 유지되는 것도 함께 확인(회귀 없음).
- **재검토 시점**: 없음(지적 사항 전부 반영 완료).

## [D-029] "발견된 패턴"을 ListView(주간 레포트)에도 적용 — 월/주 겸용으로 일반화 (2026-09-28 확정)
- **결정**: D-027/D-028(대시보드 월간 레포트의 "발견된 패턴" + 상세 팝업)을 ListView의 주간 레포트(이번주/지난주)에도 그대로 적용한다. 내용은 그 주 데이터 기준(REPEAT="이번 주 2번 이상", CONCENTRATION="이번 주 실패가 한 숙소에 쏠림", "지난달 대비"→**"지난주 대비"**, "N개월 연속"→**"N주 연속"**)으로 자동 치환된다.
- **먼저 검토한 결과(사용자 요청대로 구현 전에 확인)**: 4개 detect 함수(REPEAT/CONCENTRATION/MONTH_OVER_MONTH/CONSECUTIVE)는 원래도 `reportPeriod`를 불투명한 문자열로만 다뤄서 월/주 어느 쪽에도 실제로 종속되지 않았다 — 종속된 부분은 딱 두 곳(① CONSECUTIVE가 "바로 전 기간"을 계산하는 방식, ② 문장의 "이번 달"/"개월" 같은 단위 표현)뿐이었다. 그리고 **UI 레이어(SummaryBanner/InsightDrilldownSheet/DrilldownSheet/PropertyDetailView/RoomStateApp)는 이미 기간에 전혀 무관하게 동작해서 한 줄도 안 바꿔도 됐다** — `insights` prop이 배열이기만 하면 어느 기간 걸 넣든 그대로 렌더링된다. 유일한 블로커 없는 판단 포인트는 "주간 임계값을 월간과 같게 둘지"였는데, 한 주는 대략 한 달의 1/4 물량이라 별도 값을 쓰기로 결정(아래).
  - **바로잡은 오해**: D-027 문서에 "ListView·대시보드가 공유하는 `SelectedPropertyReport`"라고 적었던 건 틀렸다 — 실제로는 `PropertyListView.jsx`가 `SelectedPropertyReport`를 쓰지 않고 `SummaryBanner`/`ReportPanel`을 **직접** 자체 배선하고 있었다(대시보드만 `SelectedPropertyReport`를 씀). 그래서 이번 작업은 D-027/D-028에서 `SelectedPropertyReport.jsx`에 했던 것과 같은 배선을 `PropertyListView.jsx`에도 별도로 해야 했다.
- **주간 임계값(WEEKLY_INSIGHT_THRESHOLDS)은 월간과 다른 값**: 물량 기준(표본 수)은 비례해서 낮추고(CONCENTRATION.MIN_TOTAL_FAILURES 3→2, MONTH_OVER_MONTH의 MIN_CURRENT/PREVIOUS_TOTAL 5→3), %p 변화 기준은 오히려 높였다(MIN_DELTA_PP 10→15) — 표본이 적을수록 우연에 의한 흔들림 폭이 커지기 때문(예: 3건 중 1건 차이만으로도 33%p가 흔들릴 수 있음). "몇 번 이상 반복"(REPEAT.MIN_COUNT) · "몇 기간 연속"(CONSECUTIVE.MIN_STREAK)은 물량이 아니라 "한 번이 아니라 최소 두 번"이라는 질적 기준이라 월/주 동일(둘 다 2). D-018과 같은 원칙으로 제안값을 그대로 채택 — 운영해보고 조정.
- **버린 대안**: 없음 — 사용자가 "먼저 검토, 문제없으면 적용"으로 명확히 승인한 범위 그대로 구현. (참고: 월간 CONSECUTIVE·MOM 팝업에 "가장 크게 기여한 숙소" 추가하는 아이디어는 D-028의 재검토 시점에 남겨둔 채로 이번에도 손대지 않음 — 범위 밖.)
- **구현**:
  - `src/domain/insightDomain.js` — ① `WEEKLY_INSIGHT_THRESHOLDS`(신규, 위 값) 추가, `INSIGHT_THRESHOLDS.CONSECUTIVE.MIN_MONTHS`→**`MIN_STREAK`**로 이름 정정(월 전용 이름을 주에도 그대로 쓰면 혼란이라 제네릭하게). ② 4개 detect 함수 모두 세 번째 인자 `{ periodUnit='month', thresholds=INSIGHT_THRESHOLDS.XXX } = {}`를 추가(생략 시 기존 2-인자 호출과 100% 동일하게 동작 — 기존 테스트·호출부 전부 하위 호환), 결과 insight 객체에 `periodUnit` 필드를 붙임. ③ CONSECUTIVE의 "바로 전 기간" 계산을 `prevMonthKey`/`prevWeekKey`(신규, 월요일 'YYYY-MM-DD' 기준 -7일) 중 `periodUnit`에 따라 고르는 `prevPeriodKey`로 일반화. ④ evidence 필드를 기간 중립적인 이름으로 정정: `consecutiveMonths`→**`consecutivePeriods`**, `months`→**`periods`**, `monthlyCounts`→**`periodCounts`**(내부 항목도 `{month,...}`→`{period,...}`). `data.monthlyHistory`(입력 파라미터명)→**`data.periodHistory`**도 동일 이유로 정정. ⑤ `formatInsightSentence`가 `insight.periodUnit`을 보고 "이번 달"/"지난달"/"개월" vs "이번 주"/"지난주"/"주"를 고름, 새 `weekLabel(weekKey)`(월요일 'YYYY-MM-DD' → "9/22~9/28", **서수 아닌 날짜 범위** — D-017의 ReportPanel 제목 표기 관례와 통일) + `periodLabel(key, unit)`(export, insightActionGuideDomain도 재사용) 추가. ⑥ `buildWeeklyInsights(data, reportPeriod)`(신규) — `buildMonthlyInsights`와 완전히 같은 파이프라인, `WEEKLY_INSIGHT_THRESHOLDS`+`periodUnit:'week'`만 다름.
  - `src/domain/insightActionGuideDomain.js` — `TYPE_HINT`의 MONTH_OVER_MONTH/CONSECUTIVE 힌트만 "지난달"/"몇 달째" 문구가 박혀 있어 `TYPE_HINT_BY_UNIT`(month/week 두 버전)으로 분리(REPEAT/CONCENTRATION은 기간명 언급이 없어 공용 유지). `buildScopeComparisonRows`가 `insight.periodUnit`으로 "지난달"/"지난주" 라벨 분기, CONSECUTIVE 분기는 `periodCounts`/`period` 필드명 갱신 + `periodLabel` 재사용.
  - `src/application/reportingService.js` — 월간·주간 오케스트레이션의 중복을 없애려고 공유 헬퍼 2개를 뽑아냄: `computeAggregateMetricsForRange(db, {from,to}, propertyIds, logLabel)`(이벤트+청소잡 조회, 지표 계산 — 날짜 범위 계산 방식과 무관하게 동일), `buildInsightDetectorInputs(db, periodDataList, propertyIds)`(숙소별 분해 + REPEAT/CONCENTRATION/MOM/CONSECUTIVE 입력 조립 — 기존 `getMonthlyInsights` 안에 있던 로직을 그대로 옮긴 것, 동작 변경 없음). `computeAggregateMonthMetrics`는 이제 `monthsAgoRange` + 공유 헬퍼를 쓰는 얇은 래퍼. 새 `computeAggregateWeekMetrics(db, weekOffset, propertyIds, now)` — **month처럼 별도 "N주 전" 날짜함수를 새로 만들지 않고, 이미 있는 `periodForOffset('week', -n)` + `periodToDateRange`(D-017 주간 오프셋 시스템)를 그대로 재사용** — weekKey는 `toKstDateKey(from)`(그 주 월요일). 새 `getWeeklyInsights(period, {db, propertyIds, now})` — this_week/last_week에서만, 최근 4주(`INSIGHT_LOOKBACK_WEEKS`) 조회, `buildWeeklyInsights` 호출, `periodKey`(호출부 원래 기간 키) 부착까지 `getMonthlyInsights`와 완전히 같은 패턴.
  - `api/stats.js` — `getWeeklyInsights` import, `this_week`/`last_week`일 때 월간과 똑같은 자체 try/catch로 `result.insights` 채움(부가 분석 실패가 핵심 stats 응답을 죽이지 않게, D-027 코드리뷰 교훈 재사용).
  - `src/components/v2/PropertyListView.jsx` — `useReportingStats`에서 `insights` 구조분해, `handleSelectRoom(propertyId, occurredAt)`(occurredAt 있으면 day offset 계산해 `onSelectProperty(prop, dayOffset)`로 — `SelectedPropertyReport.jsx`의 것과 동일 패턴)를 `ReportPanel`·`SummaryBanner` 양쪽이 공유. `<SummaryBanner>`에 `insights`/`onSelectRoom`/`properties` 추가. `RoomStateApp.jsx`의 `onSelectProperty`는 D-028 때 이미 `(p, dayOffset)` 2-인자로 넓혀둬서 추가 변경 불필요.
  - `vite.config.mjs`(dev 전용) — 기존 `mockMonthlyInsights`가 옛 필드명(`month`/`monthlyHistory`)을 그대로 쓰고 있어서 이번 리네임으로 **CONSECUTIVE가 조용히 안 뜨는 회귀**가 생길 뻔한 걸 발견 → `period`/`periodHistory`로 갱신. 새 `mockWeeklyInsights`(실제 `buildWeeklyInsights` 재사용, 실제 목업 숙소 ID 사용 — `P012`/`P014`/`P008`은 `DEMO_ITEMS`(비월간 드릴다운 목업)에도 있는 숙소라 팝업이 실제 항목을 보여줌). `/api/stats` 핸들러가 `this_week`/`last_week`일 때 이걸 붙이도록 분기 추가.
  - 테스트: `tests/handler/s65.weekly-insights.test.js`(신규, L1 — `periodLabel`의 월/주 분기, 4개 detector의 `periodUnit` 태깅, CONSECUTIVE의 `prevWeekKey` 인접성 가드(연도 경계 포함), `WEEKLY_INSIGHT_THRESHOLDS`가 월간과 의도적으로 다름, `formatInsightSentence`/`describeInsightAction`/`buildScopeComparisonRows`의 week 문구 / L2 — `getWeeklyInsights` 오케스트레이션(고정 목업 이벤트로 결정적 검증, `s63`의 monthly 테스트와 같은 패턴), `api/stats.js`·`PropertyListView.jsx` 소스 계약). `tests/handler/s63.monthly-insights.test.js`·`s64.insight-drilldown.test.js` — evidence 필드 리네임(`month`→`period`, `consecutiveMonths`→`consecutivePeriods` 등)에 맞게 기존 픽스처·단언 갱신(로직 자체는 안 바뀌어서 전부 그대로 통과). `tests/handler/s45.report-scope-audit.test.js` — `PropertyListView.jsx`의 `<SummaryBanner>` JSX가 여러 줄로 바뀌면서 깨진 literal-substring 단언 하나를 정규식으로 교체(로직 아님, 순수 리팩터 흔적). `MIN_STREAK`/`prevWeekKey` 가드/`WEEKLY_INSIGHT_THRESHOLDS` 값 각각 뮤테이션으로 테스트가 실제로 깨지는 것까지 확인. `npm test` 전체 2112개 통과, `npx vite build` 정상.
  - 브라우저로 직접 확인(Playwright, 콘솔 에러 0건): ListView "이번주" — 요약 문장 바로 아래 "🔍 발견된 패턴 3건"(대시보드와 동일한 자리), 펼치면 "9/28~10/4 청소시간 준수 실패 2건 중 2건이 개포 L호에서 나왔어요." 등 **날짜범위(서수 아님)** 표기로 3문장 표시. CONCENTRATION(개포 L호) 클릭 → 실제 위반 1건("청소가 3시간 48분 걸렸어요", 09/08 23:30) + "해야 할 일" 정상 → 그 행 클릭 → **개포 L호(P012) 디테일뷰로 실제 전환, "20일 전"(정확히 9/8, occurred_at 기준)으로 정확히 진입**까지 전부 확인.
- **재검토 시점**: 월간 D-028의 재검토 시점(CONSECUTIVE/MOM 팝업에 기여 숙소 Top N 추가)이 그대로 주간에도 적용됨 — 나중에 하게 되면 월/주 양쪽 다 같이 고려. 주간 임계값 숫자는 실제 운영 데이터가 쌓이면 조정.
- **코드 리뷰 수정 5건 (2026-09-28, 같은 날 후속)**: 사용자 요청("월간. 주간. 오늘 구현한부분 아주 면밀히 테스트하고 엄격하게 검수하고 리뷰해")으로 /code-review xhigh(5개 병렬 에이전트, 서로 다른 각도)를 D-027~D-030 전체 diff에 돌려서 발견. 그중 검증까지 마친 5건.
  1. (실사용 버그) api/stats.js의 VALID_DRILLDOWN_PERIODS에 "this_week"가 빠져 있었다: ListView의 기본 화면인 "이번주"에서 REPEAT/CONCENTRATION 인사이트 팝업(D-028)을 열면 /api/stats/drilldown?period=this_week&...을 부르는데, 이 목록엔 "this_month"는 있으면서 "this_week"는 없어서 프로덕션에서 400이 났을 것이다(로컬 dev는 vite.config.mjs의 드릴다운 스텁이 기간 검증을 아예 안 해서 안 드러났음 — 오늘 낮에 브라우저로 확인한 것도 전부 dev 스텁 기준이라 이 버그를 못 잡았다). "this_week" 추가로 해결.
  2. (실사용 버그) InsightDrilldownSheet의 scope_comparison 팝업 제목이 항상 "— 전월 대비"로 고정: formatInsightSentence/describeInsightAction/buildScopeComparisonRows는 전부 periodUnit으로 문구를 분기하는데 이 팝업 제목 하나만 하드코딩돼 있었다 — 주간 MONTH_OVER_MONTH 팝업은 "전주" 대신 "전월"이라는 틀린 말을 했고, CONSECUTIVE(2점 비교가 아니라 N기간 추이)는 애초에 "대비"라는 표현 자체가 안 맞았다. describeScopeComparisonTitle(insight)(신규, insightActionGuideDomain.js)로 타입×단위 4가지 조합("전월 대비"/"전주 대비"/"월별 추이"/"주별 추이")을 계산해 교체.
  3. buildInsightDetectorInputs(숙소별 cleaning_jobs 집계)의 실패 로그가 logLabel 없이 찍히고 있었다 — 옆의 computeAggregateMetricsForRange는 정확히 이 이유로 logLabel을 받게 만들어놨는데 리팩터 도중 한 곳을 놓침. logLabel 매개변수를 추가하고 getMonthlyInsights/getWeeklyInsights 양쪽이 자기 이름을 넘기도록 수정.
  4. computeAggregateMetricsForRange가 서로 독립적인 이벤트 조회·청소잡 집계를 순차 await하고 있었다 — 월간·주간 오케스트레이션이 이 함수를 공유하게 되면서(이번 리팩터로) 이 비효율이 두 배로 반복되게 됨. Promise.all로 병렬화하되, 청소잡 쪽 실패는 .then/.catch로 감싸 {ok,jobs}/{ok,err} 형태로 변환해서 — Promise.all의 "하나라도 reject하면 전체 reject" 특성 때문에 청소잡 집계 실패가 이벤트 조회 결과까지 날려버리지 않게 함(기존 try/catch의 "청소 데이터만 null로 폴백" 의미를 그대로 유지).
  5. buildMonthlyInsights/buildWeeklyInsights가 4-detector 호출+rank+format 파이프라인을 각각 따로(거의 동일하게) 갖고 있었다 — 이 파일 맨 위 주석이 "periodUnit 옵션을 만든 이유가 월/주 로직이 갈라지지 않게 하려는 것"이라고 명시해놓고도, 정작 두 조립 함수 선에서는 그 목적이 완전히는 안 지켜지고 있었다(리뷰가 이 문서 자신의 모순을 짚어낸 경우). 내부 전용 buildInsights(data, reportPeriod, {periodUnit, thresholds})로 통합하고 두 export 함수는 그걸 부르는 한 줄로 축소.
  - 검토했지만 고치지 않은 것들(리뷰가 더 제시했으나, 낮은 심각도·기존 코드베이스 전반의 관례·더 큰 리팩터가 필요하다는 이유로 이번엔 보류): PropertyListView.jsx/SelectedPropertyReport.jsx의 handleSelectRoom 4줄 중복(공유 도메인 함수로 뽑을 수 있으나 이번 범위 밖), 기간 유효성 판단이 api/stats.js 안에 5곳(VALID_STATS_PERIODS 등)으로 흩어져 있는 구조적 문제(①번 버그의 근본 원인이지만 전체 재설계가 필요), pct() 퍼센트 계산이 4개 파일에 중복(metricRowDomain.js가 이미 pctColor를 갖고 있어 자연스러운 통합처가 있지만 사소함), SharedMetricRow/EventMatrixPanel의 모바일 그리드 템플릿 삼항식 중복(두 파일이 같은 디렉터리에서 같이 리뷰되므로 드리프트 위험이 상대적으로 낮음), buildMonthlyInsightSentences가 이제 프로덕션에서 안 쓰이는 것(의도된 공개 API로 남겨둠 — 문장만 필요한 향후 호출부를 위한 얇은 래퍼), SummaryBanner의 인사이트 행 버튼이 배경·테두리 없이 텍스트만 있는 것(CLAUDE.md "버튼=배경색+테두리+레이블 3가지" 규칙과 문자적으로는 안 맞지만, ViolationRow/FutureMatrixPanel의 Row/MonthlyCalendar의 여러 행 등 이 코드베이스의 모든 "목록 행 클릭" 요소가 이미 같은 스타일이라 이거 하나만 고치면 오히려 더 어긋남 — 전체적으로 다시 논의할 사안).
  - 구현: api/stats.js(VALID_DRILLDOWN_PERIODS에 "this_week"), src/domain/insightActionGuideDomain.js(describeScopeComparisonTitle 신규 export), src/components/v2/reporting/InsightDrilldownSheet.jsx(하드코딩 제거하고 위 함수 사용), src/application/reportingService.js(buildInsightDetectorInputs에 logLabel 추가, computeAggregateMetricsForRange를 Promise.all 기반으로 재작성), src/domain/insightDomain.js(비공개 buildInsights 헬퍼로 통합).
  - 테스트: tests/unit/s67.review-fixes.test.js(신규) — this_week 포함 여부, describeScopeComparisonTitle의 타입×단위 4콤보 + 생략 시 기본값, InsightDrilldownSheet가 실제로 그 함수를 쓰고 하드코딩 문자열이 안 남아있는지, logLabel 전달 소스 계약, computeAggregateMetricsForRange의 Promise.all·에러 격리 소스 계약, buildMonthlyInsights/buildWeeklyInsights가 정말 한 줄 위임인지 + 리팩터 전후 동작 동등성(같은 입력 → 같은 결과). 다섯 개 수정 전부 뮤테이션으로 테스트가 실제로 깨지는 것까지 확인, 그중 Promise.all 에러 격리는 실제 DB mock으로 "청소잡 조회가 5번 다 실패해도 이벤트 기반 인사이트는 정상 생성되고 에러 로그 5건이 올바른 caller 이름으로 찍히는지"까지 런타임으로 직접 실행해 확인. npm test 전체 2131개 통과, npx vite build 정상.
  - 브라우저로 직접 확인(Playwright, 콘솔 에러 0건): "이번주" 인사이트 중 CONSECUTIVE("청소 담당자 배정... 3주 연속") 클릭 → 팝업 제목이 이제 "청소 담당자 배정 — 주별 추이"로 정확히 뜨는 것 확인(수정 전엔 "청소 담당자 배정 — 전월 대비"로 틀리게 떴을 것).
- 재검토 시점: api/stats.js의 기간 유효성 판단을 한 군데로 모으는 재설계(리뷰가 지적한 근본 원인) — 이번 같은 "새 기간 추가했는데 한 리스트만 빠뜨림" 버그가 재발할 수 있는 구조라 언젠가 정리 필요.

## [D-028] "발견된 패턴" 한 건 클릭 → 상세 팝업(문제 내역+해야 할 일) → 디테일뷰 연결 (2026-09-28 확정)
- **결정**: D-027의 인사이트 문장 각각에 화살표(›)를 붙여, 누르면 기존 `DrilldownSheet`(딤 배경+바텀시트)를 재사용한 팝업이 뜬다. 팝업은 인사이트 모양에 따라 3가지 중 하나를 보여주고, 어떤 모양이든 하단에 "해야 할 일"(패턴 타입 힌트 + 지표 체크리스트, 고정 텍스트 규칙 — 추측·AI 판단 아님)을 고정으로 보여준다.
  - **property_items**(REPEAT/CONCENTRATION, 건별 드릴다운 가능한 6개 지표) — 기존 `/api/stats/drilldown` async 모드를 그대로 재사용해 그 숙소·그 지표의 실제 실패 목록(D-018 포맷)을 보여준다. 새 fetch 로직 불필요.
  - **property_no_history**(REPEAT/CONCENTRATION인데 지표가 `cleaning_assign`) — `cleaning_jobs`는 상태가 단일 컬럼이라(감사 이력 테이블 없음) 건별 과거 기록이 아예 없다. 있는 척 꾸미지 않고 "건별 상세 기록은 없어요, 표에서 집계 수치를 확인하세요"만 정직하게 보여준다.
  - **scope_comparison**(MONTH_OVER_MONTH/CONSECUTIVE, 숙소가 특정 안 됨) — 실패 목록 대신 기간별 비교 수치(MOM=지난달/이번달 2행, CONSECUTIVE=연속된 각 달 N행)를 보여준다.
- **디테일뷰 연결**: property_items 팝업의 행을 누르면(기존에도 있던 `onSelectRoom` 콜백) 실제로 화면이 PropertyDetailView로 전환되는 것까진 이미 배선돼 있었지만, 늘 "오늘"(dayOffset=0)로만 열렸다 — 그 위반이 실제로 일어난 날짜가 아니라. D-020이 캘린더→ListView 이동에서 이미 풀어놓은 것과 같은 패턴(`initialDayOffset`)을 `PropertyDetailView`에도 추가해서, 팝업 행의 발생 시각으로 그 날짜에 바로 진입하게 했다. `DrilldownSheet`의 `onSelectRoom`을 `(property_id, occurred_at)` 두 인자로 넓힌 것 하나로, 기존 D-018 위반 목록(7개 지표 표의 "실패 K건" 배지 클릭)도 같이 이 개선을 받는다(부수 효과 — 전에는 그것도 항상 "오늘"로 열렸음).
- **이유**: 사용자 지시 — "화살표 누르면 아래팝업창뜨는기능 있자나 그런식으로 구체적인 문제 내역과 해야할일을 상세하게 띄워주는게좋겠어" + "그 팝업의 상세데이터를 누르면 디테일뷰로 자연스럽게 연결가능할지도 검토하자". 기존 인사이트 문장(예: "9월 퇴실 후 절전 실패 4건 중 3건이 논현 E호에서 나왔어요")만으로는 "그래서 뭘 봐야 하는지"가 안 보였다.
- **버린 대안**: cleaning_assign도 억지로 목록을 만들어 보여주기 — 실제로 없는 이력 데이터를 지어내는 것과 같아 정직성 원칙(사용자 결정 계열, "합리적으로 판단"하지 않는다)에 어긋남 / MONTH_OVER_MONTH·CONSECUTIVE에도 "가장 심한 숙소 목록" 보여주기 — 이 두 타입은 애초에 숙소별로 나눈 데이터를 다시 계산해야 해서(현재 스코프 합산만 갖고 있음) 이번 라운드 범위 밖으로 미룸(재검토 시점 참고).
- **구현**:
  - `src/domain/insightDomain.js` — `detectMonthOverMonthInsights`의 evidence에 `currentNumerator/currentDenominator/previousNumerator/previousDenominator`(원본 건수), `detectConsecutiveInsights`의 evidence에 `monthlyCounts`(월별 건수, 과거→최근) 추가. 둘 다 순수 추가 필드라 기존 `s63` 테스트(문장·랭킹) 영향 없음. `buildMonthlyInsights(data, reportPeriod)`(신규, 구조화된 객체 배열 — type/propertyId/metricKey/evidence/sentence 전부 포함)를 추가하고, 기존 `buildMonthlyInsightSentences`는 이걸 `.map(i => i.sentence)`로 감싸는 얇은 래퍼로 변경(기존 호출부 동작 100% 동일).
  - `src/domain/insightActionGuideDomain.js`(신규) — `insightDrilldownShape(insight)`(3가지 모양 판정), `describeInsightAction(insight)`(타입 힌트 4종 + 지표 체크리스트 7종 조합), `buildScopeComparisonRows(insight)`(MOM 2행/CONSECUTIVE N행 비교 데이터). 전부 순수 함수.
  - `src/application/reportingService.js` — `getMonthlyInsights`가 `buildMonthlyInsights`(구조화 객체)를 쓰도록 변경, 각 인사이트에 `periodKey`(호출부가 준 원래 기간 키, 예: `"this_month"`) 추가. **버그이자 교훈**: 처음엔 `periodKey`를 안 붙이고 팝업이 `insight.reportPeriod`("2026-09" 같은 YYYY-MM 라벨)를 그대로 `/api/stats/drilldown`의 `period` 파라미터로 넘기게 짰다가, 그 API는 `"this_month"`/`"last_month"` 같은 이름만 이해해서 팝업이 실제로 데이터가 있는데도 항상 "실패 0건"으로 뜨는 걸 브라우저 확인 중 직접 발견 — `reportPeriod`(표시용 라벨)와 `periodKey`(API가 아는 기간 이름)를 분리해서 고침.
  - `src/components/v2/reporting/DrilldownSheet.jsx` — `onSelectRoom?.(item.property_id, item.occurred_at)`로 시그니처 확장(기존 단일 인자 호출부는 두 번째 인자를 그냥 무시하므로 하위 호환).
  - `src/components/v2/reporting/InsightDrilldownSheet.jsx`(신규) — 인사이트 하나 → 위 3가지 모양 중 알맞은 `DrilldownSheet` props로 변환해 렌더링. `ActionFooter`(해야 할 일 + property_no_history일 땐 숙소 이름도 표시), `ComparisonRow`(scope_comparison 행) 두 작은 서브컴포넌트 포함.
  - `src/components/v2/reporting/SummaryBanner.jsx` — 인사이트 각 줄이 이제 `<button>`(› 포함)이라 누르면 `openInsight` state가 채워지고 `InsightDrilldownSheet`가 뜬다. 새 prop `onSelectRoom`/`properties`(기본값 있어 기존 ListView/DetailView 호출부는 영향 없음).
  - `src/components/v2/reporting/SelectedPropertyReport.jsx` — `handleSelectRoom(propertyId, occurredAt)` 공용 함수 추가(occurredAt 있으면 `kstDayOffsetFromToday(toKstDateKey(occurredAt))`로 day offset 계산) — 기존 `ReportPanel`의 `onSelectRoom`과 새 `SummaryBanner`의 `onSelectRoom` 둘 다 이 함수 하나를 공유(로직 중복 없음).
  - `src/components/v2/PropertyDetailView.jsx` — 새 prop `initialDayOffset = null`, `dayOffset` state의 초기값을 `initialDayOffset ?? 0`으로 (PropertyListView의 기존 `initialDayOffset` 패턴과 동일).
  - `src/components/v2/RoomStateApp.jsx` — 새 state `detailDayOffset`(D-020의 `listDayOffset`과 같은 패턴). ListView·MonthlyView 두 `onSelectProperty` 핸들러 모두 `(p, dayOffset) => { setSelectedPropertyId(p.id); setDetailDayOffset(dayOffset ?? null); setView('detail'); }`로 확장(호출부가 dayOffset을 안 주면 항상 null로 리셋 — 이전 클릭의 날짜가 다음 클릭에 새어나가지 않게 함). `<PropertyDetailView initialDayOffset={detailDayOffset} .../>` 로 전달.
  - `vite.config.mjs`(dev 전용) — `mockMonthlyInsights`의 REPEAT/CONCENTRATION 예시 숙소를 가짜 이름("역삼 G호"/"파주201" 등 실제로 존재하지 않던 문자열)에서 **실제 목업 숙소 ID**(`P005`=논현 E호, `P003`=청담 C호, `P006`=신사 F호 — `MOCK_PROPERTIES`/`MONTHLY_DEMO_ISSUE_TEMPLATES`에 실제로 있는 숙소)로 교체. 가짜 이름을 쓰면 (a) `properties.find(id===propertyId)`가 실패해서 디테일뷰 연결 자체가 안 되고 (b) `/api/stats/drilldown` 목업도 그 이름을 몰라 빈 목록만 뜬다 — 실제 데이터로 바꿔서 dev에서 인사이트 summary·팝업·디테일뷰 세 화면이 서로 다른 말을 하지 않게 했다. 단, `monthlyDemoIssues`는 숙소당 항상 1건만 주는 구조라 인사이트가 주장하는 "3건" 등과 팝업에 뜨는 실제 건수는 다를 수 있음(D-020에 이미 있는 것과 같은 종류의 dev 전용 한계, 프로덕션은 실제 이벤트 수만큼 정확히 나옴) `mockMonthlyInsights`/`getMonthlyInsights` 둘 다 `periodKey`를 응답에 채움.
  - 테스트: `tests/unit/s64.insight-drilldown.test.js`(신규, L1 — `insightActionGuideDomain`의 3함수 + 2개 detector의 evidence 확장 필드 / L2 — `DrilldownSheet`·`PropertyDetailView`·`RoomStateApp`·`SelectedPropertyReport`·`SummaryBanner`·`InsightDrilldownSheet` 소스 계약, `periodKey` vs `reportPeriod` 혼동 방지 회귀 테스트 포함). `tests/handler/s63.monthly-insights.test.js`·`tests/unit/s53.property-name-display.test.js` — 구조화된 `insights` 배열·widened `onSelectRoom` 시그니처에 맞게 기존 단언 갱신. `insightDrilldownShape`의 cleaning_assign 예외 분기, `DrilldownSheet`의 occurred_at 전달 각각 뮤테이션으로 테스트가 실제로 깨지는 것까지 확인. `npm test` 전체 2088개 통과.
  - 브라우저로 직접 확인(Playwright, 콘솔 에러 0건): 대시보드 "이번달" → "발견된 패턴 3건" 펼침 → CONCENTRATION 문장(논현 E호) 클릭 → 팝업에 실제 위반 1건("퇴실 후에 조명·냉난방이 켜진 채로 감지됐어요", 09/20 12:00) + "해야 할 일" 텍스트 정상 표시 → 그 행 클릭 → **논현 E호(P005) 디테일뷰로 실제 전환, "8일 전"(정확히 9/20) 요약, 타임라인이 PM 12 지점까지 정확히 스크롤됨**까지 전부 확인.
- **재검토 시점**: MONTH_OVER_MONTH/CONSECUTIVE 팝업에도 "이 변화에 가장 크게 기여한 숙소 Top 2~3"을 추가하고 싶어지면, `getMonthlyInsights`가 지금은 REPEAT/CONCENTRATION용으로만 계산하는 숙소별 분해(`propertyMetricRows`)를 직전 달에도 추가로 계산해야 함(현재는 이번 달치만 숙소별로 나눔). dev mock의 "인사이트 건수 vs 팝업 실제 건수" 불일치는 실제 숙소·데이터가 늘면 자연히 해소됨(D-020 재검토 시점과 동일 성격).

## [D-027] 월간 레포트 "발견된 패턴" — 지표/숙소/기간 비교로 찾아낸 규칙 기반 인사이트 최대 3문장 (2026-09-28 확정)
- **결정**: 월간 레포트(ListView·대시보드가 공유하는 `SelectedPropertyReport`, this_month/last_month에서만) 요약 문장 바로 아래에, 기존 표에 이미 있는 숫자들 사이의 관계를 **정해진 규칙**으로 자동으로 찾아 최대 3문장까지 보여주는 "🔍 발견된 패턴 N건" 항목을 추가한다. 요약 문장(D-026)은 그대로 두고, 이건 그 **하부의 독립적인 펼침 항목**이다 — 기존 "자세히"(전체 표 펼치기) 토글과는 완전히 별개의 토글이라 서로 상태가 안 섞인다. 패턴이 하나도 없으면 항목 자체가 안 보인다(D-020과 같은 원칙 — 조용히 숨김).
  - **구현 범위(V1)**: 4종만 — **REPEAT**(같은 숙소·같은 지표가 이번 달에 2번 이상 반복), **CONCENTRATION**(한 지표의 이번 달 전체 실패 중 절반 이상이 한 숙소에 몰림, 총 실패 3건 이상·해당 숙소 2건 이상일 때만), **MONTH_OVER_MONTH**(지표 하나의 실패율이 지난달 대비 10%p 이상 변함, 이번달·지난달 모두 표본 5건 이상일 때만), **CONSECUTIVE**(같은 지표가 이번 달을 포함해 최근 달부터 끊기지 않고 2개월 이상 연속 실패).
  - **제외(사용자 결정)**: CO_OCCURRENCE(예: "절전도 안 되고 보안도 안 됨 — 같은 퇴실 건인가?")와 WORKER_CONCENTRATION(특정 청소 담당자에게 문제 집중)은 V1에서 뺐다. CO_OCCURRENCE는 "같은 생애주기 사건인지"를 신뢰성 있게 판별할 조인 키가 지금 데이터 구조엔 `post_checkout_energy`/`post_checkout_security` 한 쌍(퇴실 이벤트를 앵커로 삼는 `detectPostCheckoutFailures`)밖에 없어 범위가 좁고, WORKER_CONCENTRATION은 (a) events와 cleaning_jobs 사이에 조인 키 자체가 없고 (b) 실제 청소 담당자 배정 데이터가 현재 사실상 0건이라 두 가지 다른 이유로 막혀 있었다. 더 결정적으로, 느슨한 시간창 조인으로 담당자를 잘못 연결하면 **실제 사람 이름이 틀리게 문장에 나올 위험**이 있어 제외를 확정했다(사용자 지시: "사람 이름이 틀리게 나올 위험").
  - **이 기능의 성격**: 통계적 추론이나 AI 추천이 아니다. "합리적으로 판단"/"의미 있다고 판단" 같은 주관적 로직이 전혀 없고, 모든 발생 조건이 `INSIGHT_THRESHOLDS` 상수 하나로만 정의된다. 파이프라인은 `detect(타입별, threshold는 이미 적용됨) → dedupe → 결정적 정렬(타입 우선순위 고정, 가중치·AI-like score 없음) → 상위 3개`로 완전히 분리돼 있어, 나중에 순서나 임계값만 바꾸면 된다.
- **이유**: 사용자 요청 — "최종 산출물은 월간 리포트패널 Summary 영역에 표시할 최대 3개의 짧은 문장이다. 기존 지표를 요약하지 말고, 지표 간/숙소 간/기간 간 비교를 통해 새롭게 발견되는 패턴만 출력한다." 표는 이미 지표별 성공률을 다 보여주지만, "어느 숙소가 유독 반복되는지", "이번 달 vs 지난달이 어떻게 달라졌는지" 같은 건 사람이 표 여러 개를 직접 비교해야 알 수 있었다.
- **데이터 현황(중요, 재검토 근거)**: 실제 운영 중인 숙소는 파주201 1곳뿐이고, 라이브 프로덕션 DB 조회 결과 이벤트 원본이 2건, `monthly_summaries`는 0행, 실제 청소 담당자 배정도 0건이라 지금은 이 기능이 실제로 패턴을 찾아낼 만한 데이터가 거의 없다. 사용자 결정("데이터가 없는거면 어차피 mock데이터니 니가 채워넣으면되는거구")에 따라 기능 자체는 지금 완성하고, dev 스텁(`vite.config.mjs`)에 4종 전부가 자연스럽게 나오는 목업을 심어 화면에서 바로 확인할 수 있게 했다. 실제 숙소가 늘어 데이터가 쌓이면 별도 코드 변경 없이 그대로 동작한다.
- **버린 대안**: 새 분석 화면·상세 리포트로 따로 만들기 — 사용자가 명시적으로 "새로운 분석 화면이나 상세 리포트를 만드는 작업이 아니다"로 범위를 좁힘 / 인라인 아코디언으로 기존 "자세히" 안에 끼워 넣기 — 사용자가 "서머리의 하부 항목으로" 독립적으로 표현되길 원해 별도 토글로 분리 / CO_OCCURRENCE·WORKER_CONCENTRATION 포함 — 위 이유로 보류(별도 재검토 필요).
- **구현**:
  - `src/domain/insightDomain.js`(신규) — `INSIGHT_THRESHOLDS`, `detectRepeatInsights`/`detectConcentrationInsights`/`detectMonthOverMonthInsights`/`detectConsecutiveInsights`(4개 detector), `rankInsights`(dedupe + 타입 우선순위 CONCENTRATION>CONSECUTIVE>MONTH_OVER_MONTH>REPEAT + 상위 3개), `formatInsightSentence`(reportPeriod을 그대로 써서 "이번달/지난달" 하드코딩 없음), `buildMonthlyInsightSentences`(통합 진입점).
  - `src/domain/periodDomain.js` — `monthsAgoRange(n, nowMs)` 추가(이번 달 기준 n개월 전 KST 달력 월 범위 + `YYYY-MM` 키). 기존 이름 기간 시스템(`describePeriod`/`parseOffsetPeriod`)과 완전히 독립된 순수 추가 함수 — 기존 화면 어디에도 영향 없음(사이드이펙트 최소화를 위한 의도적 설계).
  - `src/infrastructure/cleaningJobRepository.js` — `queryCleaningJobCountsByProperty(db, range, propertyIds)` 추가(기존 `queryCleaningJobCounts`의 숙소별 GROUP BY 버전, REPEAT/CONCENTRATION용). 기존 함수는 그대로 둬서 다른 호출부(월간 요약 등) 영향 없음.
  - `src/application/reportingService.js` — `getMonthlyInsights(period, {db, propertyIds, now})` 추가. this_month/last_month가 아니면 DB 호출 없이 빈 배열. 최근 4개월(`INSIGHT_LOOKBACK_MONTHS`)치 스코프 합산 지표를 한 번씩만 조회해 MONTH_OVER_MONTH(현재·직전)와 CONSECUTIVE(전체 이력) 둘 다 재사용, 이번 달 이벤트만 별도로 숙소별로 나눠 REPEAT/CONCENTRATION 입력을 만든다. **"전체 숙소" 스코프(propertyIds=null)일 때 별도의 "숙소 목록" 테이블 조회를 새로 추가하지 않고, 이미 가져온 이번 달 이벤트에 실제로 등장한 property_id만 스코프로 삼는다** — 그 달에 기록이 전혀 없는 숙소는 REPEAT/CONCENTRATION 어느 쪽으로도 뽑힐 수 없어 조회할 이유가 없다는 판단(기존 `property_cleaning_config` 조회는 `api/cleaning/[...slug].js`·`api/cron/[...slug].js`에 인라인으로만 있고 재사용 가능한 저장소 함수가 없어, 새 의존성을 추가하는 대신 이미 있는 데이터에서 파생시키는 쪽을 택함). property_id는 D-016에 따라 그 자체가 표시 이름이라 별도 이름 조회 불필요.
  - `api/stats.js` — `getMonthlyInsights` import, this_month/last_month 응답에만 `result.insights` 추가(기존 `{period, stats, summary}`에 더해지는 필드, 다른 기간은 건드리지 않음).
  - `src/hooks/useReportingStats.js` — `insights: data.insights ?? []`로 노출(모든 상태 분기에 필드 추가).
  - `src/components/v2/reporting/SummaryBanner.jsx` — 새 prop `insights = []`(기본값이라 기존 호출부 — ListView/DetailView의 SummaryBanner — 영향 없음). "🔍 발견된 패턴 N건 ▾" 행 + 펼치면 문장 리스트, 기존 `expanded`(자세히) state와 별개인 `insightsExpanded` state로 독립 토글.
  - `src/components/v2/reporting/SelectedPropertyReport.jsx` — `useReportingStats`에서 `insights`를 구조분해해 `<SummaryBanner insights={insights}>`로 전달.
  - `vite.config.mjs`(dev 전용) — `/api/stats` 스텁에 `mockMonthlyInsights(period, nowMs)` 추가, 실제 `buildMonthlyInsightSentences`를 그대로 불러써서(D-026 dev 스텁 교훈과 같은 원칙 — 스텁이 문장 로직을 따로 만들면 production과 갈라짐) this_month/last_month에서 CONCENTRATION·CONSECUTIVE·MONTH_OVER_MONTH 3종이 자연스럽게 상위 3개로 뽑히는 목업 데이터 제공(REPEAT 후보도 같이 넣어 "임계값 이상 후보가 top3보다 많을 때 타입 우선순위로 걸러진다"는 랭킹 규칙까지 확인 가능).
  - 테스트: `tests/handler/s63.monthly-insights.test.js`(L1 — `monthsAgoRange`, 4개 detector 각각의 임계값 경계, `rankInsights`의 dedupe·타입 우선순위·limit, `formatInsightSentence`의 4개 타입 문장, `buildMonthlyInsightSentences` 통합 / L2 — `getMonthlyInsights`의 period 게이트·숙소 스코프 파생·DB 조합을 고정 목업 이벤트로 결정적으로 검증, `api/stats.js`·`useReportingStats.js`·`SummaryBanner.jsx`·`SelectedPropertyReport.jsx`의 소스 계약). 35개 테스트 전부 통과, `npm test` 전체 스위트(2063개) 회귀 없음 확인. period 게이트·CONCENTRATION 비율 조건·`SummaryBanner`의 `hasInsights` 가드 각각 뮤테이션을 줘서 테스트가 실제로 깨지는 것까지 확인.
  - `npx vite build` 정상 빌드 확인. 브라우저로 직접 확인(Playwright, 콘솔 에러 0건): 대시보드 "이번달" — 요약 문장 바로 아래 "🔍 발견된 패턴 3건" 펼침, 클릭 시 3문장(CONCENTRATION/CONSECUTIVE/MONTH_OVER_MONTH) 표시, "자세히"(전체 표) 토글과 독립적으로 열고 닫힘. "지난달" — 월 라벨이 8월로 정확히 밀려서 표시. "다음달"(미래) — 발견된 패턴 항목 자체가 안 보임(설계대로 this_month/last_month에서만 계산).
- **재검토 시점**: 실제 숙소·운영 데이터가 쌓이면 mock 목업을 걷어내고 실데이터로만 확인. CO_OCCURRENCE·WORKER_CONCENTRATION은 (a) 이벤트-청소잡 조인 키가 생기고 (b) 실제 담당자 배정 데이터가 쌓이면 재검토.
- **코드 리뷰 수정 3건 (2026-09-28, 같은 날 후속)**: 커밋·푸시 직후 `/code-review high`로 자체 검토해서 발견. 셋 다 브라우저 확인만으로는 드러나지 않는 종류(데이터 갭·장애 격리·지연시간)라 리뷰가 실제로 값을 한 사례.
  1. **CONSECUTIVE 과다 주장 버그(진짜 로직 버그)**: `monthlyHistory`는 그 달에 지표가 측정 불가(분모 0)면 그 달 행 자체가 통째로 빠질 수 있는데(`computeMeasurableMetrics`가 분모>0인 것만 담음), `detectConsecutiveInsights`는 배열에 있는 행만 보고 순서대로 이어붙였다 — 8월에 체크아웃이 0건이라 `cleaning_assign` 지표 자체가 없어도, 7월·9월에 실패가 있으면 "2개월 연속 실패 (7월, 9월)"라고 잘못 말할 수 있었다(실제로는 8월 데이터가 없을 뿐인데 "연속"이라고 과다 주장). `detectConsecutiveInsights`에 `expectedMonth`(달력상 바로 전달)를 계산해 실제로 인접한 달인지 확인하는 가드를 추가 — 중간에 달이 통째로 비면(측정 불가) 이어붙이지 않고 그 자리에서 끊긴 것으로 본다(과다 주장보다 과소 주장 쪽으로 보수적으로 판단, D-018과 같은 원칙).
  2. **부가 기능 실패가 전체 API를 500으로 만드는 문제**: `api/stats.js`가 `getMonthlyInsights` 호출을 try/catch 없이 그대로 await하고 있어서, 이 부가 분석(추가 DB 조회 여러 번)이 일시적으로 실패하면 이미 계산된 `stats`/`summary`까지 통째로 버려지고 응답 전체가 500이 됐다. `getStatsForPeriod` 내부의 `injectCleaningMetrics`(청소 지표 조회 실패 시 null로 폴백)나 `getMonthlyCalendarData`의 `queryCleaningIssueItems`(실패해도 빈 배열로 폴백)처럼, 부가 데이터는 실패해도 핵심 응답을 살리는 게 이 코드베이스의 기존 관례 — `getMonthlyInsights` 호출을 자체 try/catch로 감싸 실패 시 `insights: []`로 폴백하고 에러만 로그하도록 수정.
  3. **효율성**: `getMonthlyInsights`가 최근 4개월치를 `for` 루프로 순차 `await`하고 있었는데, 각 달은 서로 완전히 독립적인 조회(다른 달의 결과에 의존하지 않음)라 DB 왕복이 불필요하게 8번(4개월×이벤트+청소잡 2개 조회) 직렬화되고 있었다. `Promise.all`로 동시 실행하도록 교체(순서는 배열 인덱스로 그대로 보존).
  - **구현**: `src/domain/insightDomain.js`(`prevMonthKey` 헬퍼 추가, `detectConsecutiveInsights`에 `expectedMonth` 연속성 가드), `api/stats.js`(`getMonthlyInsights` 호출 try/catch 래핑), `src/application/reportingService.js`(월별 조회 루프를 `Promise.all`로 교체).
  - 테스트: `tests/handler/s63.monthly-insights.test.js`에 4건 추가(중간 달이 통째로 빠지는 경우 연속 불인정, 빠진 달 없는 진짜 연속 3개월은 정상 인정, 연도 경계를 넘는 연속, api/stats.js의 try/catch 소스 계약). 새 가드·try/catch 각각 뮤테이션으로 테스트가 실제로 깨지는 것까지 확인. `npm test` 전체 2067개 회귀 없음, `npx vite build` 정상, 로컬 `/api/stats` 재확인(콘솔 에러 0건, 기존 목업 시나리오 그대로 3문장 정상 출력).

## [D-026] "완료" 7개 운영 지표 — 요약 문장·표를 "담당자가 보고하는 느낌"으로 (2026-09-25 확정)
- **결정**: 과거/진행중 레포트("지난주/이번주/지난달/이번달" 등)의 "완료" 섹션 — 7개 운영 지표 표와 그 위 한 줄 요약 문장 — 을 시스템 필드명 직역("입실전 숙소 최적화율", "달성률" 등) 대신 사람이 실제로 보고하는 듯한 워딩으로 바꾼다. ListView(주/일)와 대시보드(월) 양쪽 다 적용 — 대시보드는 "지난달/이번달" 같은 과거/진행중 구간에만, "다음달"(미래)은 그대로.
  - **표**: 라벨을 짧게(입실전 숙소 최적화율→**게스트 맞이 준비**, 퇴실후 청소전 절전 적용률→**퇴실 후 절전**, 퇴실후 청소전 보안 적용률→**퇴실 후 보안**, 청소후 공실중 절전 적용률→**빈방 절전 유지**, 청소후 공실중 보안 적용률→**빈방 보안 유지**, 청소 시작~완료 시간 준수율→**청소시간 준수**, 청소 스케줄 할당 성공률→**청소 담당자 배정**). 헤더 "달성률"→**"성공률"**. 각 행은 "N/M건 · 성공률%"는 그대로 두고, **기준(90%) 미달일 때만** 빨간 "실패 K건" 배지를 덧붙인다(잘된 건 조용히, 문제만 눈에 띄게 — D-020과 같은 원칙).
  - **요약 문장**: "지난주 운영은 전반적으로 잘 됐어요. 다만 빈방 절전이 3번 새어나갔고, 퇴실 후 절전이 2번 안 됐고, 청소시간이 2번 기준을 벗어났어요. 이 항목들 확인해 주세요." 처럼 ① 전체 평가 한 줄 + ② "다만 ~" 뒤에 기준(90%) 미달 지표만 **지표마다 다른 동사**로(늦었다/안 됐다/새어나갔다/풀렸다/벗어났다 — 한 템플릿으로 뭉치지 않음) + ③ 실패 개수에 맞는 마무리("확인해 주세요"/"이 두 항목만 확인하면 됩니다"/"이 항목들 확인해 주세요"). 미달 지표가 없으면 "N개 모두 기준을 통과했어요."만. **측정 가능한 지표의 절반 넘게** 미달이면 "잘 됐다" 대신 "신경 쓸 부분이 있었어요"로 톤이 바뀐다(심각 등급, urgent 배너).
  - **표와 요약의 기준 통일(중요 버그 수정)**: 처음엔 표의 빨간 배지를 "실패 1건이라도 있으면" 조건으로 만들었다가, 브라우저로 확인하는 과정에서 **"7개 모두 기준을 통과했어요"(초록, 정상) 요약 바로 아래 표에는 7행 전부 빨간 배지가 붙어 있는 모순**을 발견했다 — 92%(1건 실패)는 요약 기준(<90%)으론 "통과"지만 배지 기준(실패>0)으론 "빨강"이었기 때문. 표 배지 기준을 요약과 똑같이 "90% 미만"으로 통일해서 해결(사용자가 최초 제시한 예시 표에서도 92% 행엔 배지가 없었음 — 그게 맞는 기준이었다). 드릴다운(›)은 배지와 무관하게 실패 1건이라도 있으면 그대로 가능.
  - **적용 범위(중요)**: 이 요약은 ListView·대시보드 **양쪽 다 실제로 쓰는 `generateSummary`(서버, `reportingService.js`) 안에서** 만들어진다 — 대시보드 쪽이 따로 쓰던 `issueSummary`(캘린더 "문제 N건" 배지 합계 기반, 7개 지표와 무관한 별개 집계)는 제거하고 `generateSummary`의 결과를 그대로 쓰도록 통일했다. 이제 두 화면이 완전히 같은 문장·같은 숫자 정의를 쓴다.
- **이유**: 사용자가 여러 턴에 걸쳐 실제 예시("지난주 운영은 전반적으로 잘 됐습니다. 다만 청소 후 빈방 절전이 12번 중 3번...")를 직접 다듬어 확정한 워딩·표 포맷을 그대로 반영. "직역된 지표명 + 딱딱한 %"보다 "무슨 일이 있었는지 한 줄로 바로 이해되는" 문장이 실제 운영자에게 더 유용하다는 판단.
- **부수 발견 — dev 스텁이 실제 로직과 따로 놀고 있었음**: 로컬(`npm run dev`)에서 브라우저로 확인하는데 화면에 옛날 문장("이번 달 20개 숙소 운영 문제 9건이 있었어요.")이 그대로 떠서 조사해보니, `vite.config.mjs`의 `/api/stats` dev 스텁이 **실제 DB 없이 화면만 확인하려고 만든 자체 요약 문장 로직**을 따로 갖고 있었다(`generateSummary`를 안 씀). 실제 서버(Vercel, production)는 `reportingService.js`를 그대로 쓰므로 프로덕션 동작 자체엔 문제 없었지만, dev 스텁이 낡아 있으면 로컬 확인이 계속 실제 동작과 어긋난다 — 스텁이 `summarizeOperationalMetrics`를 직접 불러 쓰도록 고쳐서 dev와 production이 같은 문장을 내게 맞췄다.
- **버린 대안**: 표 배지를 "실패 1건이라도 있으면" 유지 — 위에서 설명한 요약-표 모순 때문에 폐기 / 대시보드 요약에 anomalies(실시간 이상감지 건수)를 계속 반영 — 이 표가 다루는 7개 지표와 무관한 별개 신호라 판단, 다른 화면(상태칩 등)이 이미 보여줌.
- **구현**:
  - `src/domain/operationalMetricsDomain.js`(신규) — `computeOperationalMetrics(stats)`(7개 지표 라벨+분자+분모, 표·요약 공통 정의), `computeMeasurableMetrics`, `summarizeOperationalMetrics(period, stats)`(요약 문장, past/active 아니면 null), `PCT_GOOD`(=90, export).
  - `src/components/v2/reporting/EventMatrixPanel.jsx` — 인라인 METRICS 배열을 `computeOperationalMetrics`로 교체, 헤더 "성공률"로 변경, 행 key를 지표 key로.
  - `src/components/v2/reporting/SharedMetricRow.jsx` — 배지 조건 `pct < PCT_GOOD`(요약과 동일 기준)로.
  - `src/application/reportingService.js` — `generateSummary`의 this_week/last_week/this_month/last_month/yesterday/last_hour + 몇 주·며칠 전(과거) 분기에서 `summarizeOperationalMetrics` 우선 사용, `null`이면(운영 지표 데이터가 없는 얕은 stats) 기존 문장으로 폴백 — 기존 단위테스트(`s21`/`s49`, 최소 필드만 있는 픽스처)가 전부 이 폴백 경로를 타서 그대로 통과함.
  - `src/components/v2/reporting/SelectedPropertyReport.jsx` — `issueSummary`(캘린더 이슈 카운트 기반) 제거, `useReportingStats`가 주는 `summary`를 그대로 사용(다음 달만 `futureSummaryFor` 유지).
  - `src/components/v2/reporting/SummaryBanner.jsx` — `isUrgent()`에서 옛 `/운영 문제 [1-9]\d*건/` 정규식 제거, 새 심각 문구 `'신경 쓸 부분이'` 추가.
  - `vite.config.mjs`(dev 전용) — `/api/stats` 스텁이 과거/진행중 기간엔 `summarizeOperationalMetrics(period, stats)`을 직접 불러써서 production과 같은 문장을 내도록 수정.
  - 테스트: `tests/unit/s62.operational-metrics-summary.test.js`(신규, L1 도메인 함수 + L2 컴포넌트 배선), `tests/unit/s21.summary-sentence.test.js`(운영 지표 데이터가 있는 stats를 주면 새 문장이 나오는 걸 반영해 2건 갱신 — anomalies 필드가 이 요약엔 더 이상 영향 없음을 명시), `tests/browser/e2e/s40.dashboard.spec.js`(더 이상 유효하지 않은 "운영 문제 N건 == 캘린더 배지 합계" 단언 제거). "심각" 등급 임계값(과반)을 무력화하는 뮤테이션을 줘서 테스트가 실제로 깨지는 것까지 확인.
  - 브라우저로 직접 확인(Playwright, 콘솔 에러 0건): ListView 지난주 — 요약·표·배지 완전히 일치하는 실제 데이터로 확인. 대시보드 지난달(7행 모두 92%, 배지 없음, 요약 "모두 통과") / 이번달(6행 83~88%, 배지 있음, 요약 "신경 쓸 부분이 있었어요" + 3개 지표 호명) 둘 다 확인.
- **재검토 시점**: dev 스텁과 실제 서버 로직이 이런 식으로 또 갈라지지 않도록, 공유 가능한 요약/집계 로직은 앞으로도 `src/domain/`에 순수 함수로 두고 스텁이 직접 import해서 쓰는 패턴을 유지할 것.
- **후속 수정 — 요약 문장을 5단계 등급 + 실패 총건수로 단순화 (2026-09-25, 같은 날)**: 위 "다만 ~" 서술형 요약을 실제로 써보니 사용자가 "요약부분에 맨트가 상당히 장황하게 느껴진다"고 지적 — **"완벽해요"/"양호해요"/"보통이에요"/"조금 불안정해요"/"아주 불안정해요"** 5단계 등급 + **"(실패 00건)"** 형태로 바꿔 달라고 요청.
  - 등급은 표 하단 "안심지수"와 **완전히 같은 평균 점수 계산**(measurable 지표의 raw 비율 평균)을 재사용 — 요약의 등급과 표를 펼쳤을 때 보이는 안심지수 숫자가 항상 서로 맞아떨어진다. 컷오프: 90점 이상 양호해요 / 75점 이상 보통이에요 / 50점 이상 조금 불안정해요 / 그 미만 아주 불안정해요. **"완벽해요"는 평균 점수가 아니라 실패 총건수 0으로 직접 판정**한다 — 평균은 반올림되므로(예: 실패가 있어도 평균이 100으로 반올림될 여지) 평균 기준만 쓰면 "완벽해요 (실패 1건)" 같은 모순이 생길 수 있어서다.
  - "(실패 N건)"은 7개 지표의 실패 건수를 전부 더한 총합(지표별로 무슨 실패인지는 이제 요약 문장에 안 나옴 — 표에서 행별 배지로 확인). "다만 ~" 서술 절·지표별 동사(늦었다/안 됐다/새어나갔다 등)는 전부 제거.
  - urgent(빨간 배너) 판정 문구도 `'신경 쓸 부분이'` → `'불안정해요'`로 교체(조금/아주 불안정해요 둘 다 매칭 — 하위 두 단계, 평균 75점 미만).
  - 표(라벨·헤더·행별 실패 배지)는 이번 수정 대상이 아니고 그대로 유지 — 이번엔 요약 "문장"만 바꿨다.
  - **버린 대안**: 등급 임계값을 서술형 문장의 "과반 미달" 기준(질적 판단)과 다르게 새로 정의 — 표의 안심지수와 다른 기준을 쓰면 또 "요약과 표가 다른 말을 하는" 모순이 재발할 수 있어, 안심지수와 완전히 같은 평균 점수 계산을 그대로 재사용하는 쪽으로 확정.
  - **구현**: `src/domain/operationalMetricsDomain.js` — `summarizeOperationalMetrics`를 5단계 등급 로직으로 전면 교체(`FAIL_STEM` 서술 문구 제거), `PCT_GOOD`은 표 배지 기준으로 계속 사용(export 유지). `src/components/v2/reporting/SummaryBanner.jsx` — `isUrgent()` 문구 교체. 테스트: `tests/unit/s62.operational-metrics-summary.test.js` Section B 전면 재작성(경계값 90/75/50점 테스트 포함), `tests/unit/s21.summary-sentence.test.js` 3건 갱신. "완벽해요" 판정 가드를 무력화하는 뮤테이션으로 테스트가 실제로 깨지는 것까지 확인. 브라우저로 재확인(콘솔 에러 0건): 대시보드 이번달 "보통이에요 (실패 7건)", 지난달 "양호해요 (실패 7건)", ListView 지난주 "보통이에요 (실패 10건)".
- **버그 수정 4건 — 실사용(파주201) 중 발견 (2026-09-26)**: 사용자가 ListView에서 실제 숙소(파주201) 하나만 선택해 써보다가 4가지를 지적. 원인 조사 결과 진짜 로직 버그 2개, 배지 기준 재검토 1개(사용자가 D-026 당일 자신이 확정한 90% 기준을 실사용해 보고 재지적), 순수 CSS 정렬 버그 1개였다.
  1. **"이번주 ... 이상감지 undefined건이 있었어요"**: `vite.config.mjs`(dev 스텁)의 `ACTIVE_STATS`(this_week/this_month용 목업)에 애초부터 `anomalies` 필드가 없었다(PAST_STATS·FUTURE_STATS엔 있었는데 이것만 빠짐) — `summarizeOperationalMetrics`가 null을 반환하는 폴백 경로에서 `stats.anomalies`를 그대로 문자열에 꽂다 보니 `undefined`가 그대로 노출됨. `ACTIVE_STATS`에 `anomalies` 추가로 해결.
  2. **"체크인 0건 완료, 이상감지 0건이 있었어요"인데 배너가 빨간색**: 두 가지가 겹친 문제. (a) 위 폴백 문구 자체가 `stats.anomalies > 0` 여부를 안 가리고 무조건 "이상감지 N건이 있었어요"를 넣고 있었음(0건이어도) — `> 0`일 때만 그 문구를 쓰고 0이면 "이상 없었어요"로 분기하도록 수정. (b) 더 근본적으로, `SummaryBanner.isUrgent()`가 `'이상감지'`라는 부분 문자열만 봐서 **숫자가 몇이든** 무조건 urgent 처리하고 있었다 — 문장에 숫자가 얼마든 매칭되는 구조적 결함이라 언젠가 다시 터질 수 있는 문제. `/이상감지 [1-9]\d*건/`처럼 **1 이상일 때만** 매칭하는 정규식으로 바꿔 근본 수정(이전 "운영 문제 N건" 때도 같은 유형의 버그를 같은 방식으로 고친 적 있음 — 이번엔 '이상감지'에도 같은 원칙을 적용).
  3. **"게스트 맞이 준비 11/12건 92%인데 왜 실패 배지가 없냐"**: D-026 최초 구현 때 "요약 문장과 배지 기준을 통일해야 모순이 없다"는 이유로 배지를 "90% 미만일 때만"으로 바꿨었는데, 5단계 등급으로 바뀌면서 그 전제가 달라졌다 — "완벽해요"가 이제 평균이 아니라 **실패 총건수 0**을 직접 판정하므로, 배지를 "실패 1건이라도 있으면"으로 되돌려도 더 이상 모순이 안 생긴다(배지가 하나라도 뜨면 요약은 이미 "완벽해요"가 아님이 항상 보장됨). 사용자 지적("숫자가 비잖아")을 반영해 배지 기준을 `failCount > 0`으로 되돌림 — 결과적으로 사용자가 맨 처음 제시했던 원안("실패 있을 때만 빨간 배지")으로 돌아온 것.
  4. **"표 세로선이 안 맞아, 같은 항목끼리는 좌측에 맞춰야지"**: `SharedMetricRow`가 flex 행이라 배지·드릴다운 화살표가 "있는 행만" 요소로 추가되고, 유일한 `flex:1` 요소인 라벨이 행마다 다른 폭을 차지하면서 그 뒤의 건수·성공률 칼럼 시작 위치가 행마다 밀렸다(배지가 있으면 라벨이 좁아져 칼럼이 왼쪽으로, 없으면 라벨이 넓어져 칼럼이 오른쪽으로). flex → **CSS Grid 고정 칼럼 템플릿**(`ROW_GRID_TEMPLATE = '1fr 64px 50px 76px 16px'`)으로 교체, 각 칸에 `gridColumn` 명시(grid auto-placement가 빈 칸을 건너뛰지 않게). `EventMatrixPanel`의 헤더 행도 같은 템플릿을 import해서 써서 헤더·본문 칼럼까지 완전히 정렬.
  - **버린 대안**: 없음 — 전부 실제 버그(2,4번)이거나 사용자의 재지적을 그대로 반영(3번)한 것으로, 대안을 저울질할 사안이 아니었음.
  - **구현**: `vite.config.mjs`(ACTIVE_STATS에 anomalies 추가, 폴백 문구 0건 분기 추가), `src/components/v2/reporting/SummaryBanner.jsx`(`isUrgent` 정규식화), `src/components/v2/reporting/SharedMetricRow.jsx`(`showBadge = failCount > 0`, flex→grid 전면 재작성, `ROW_GRID_TEMPLATE` export), `src/components/v2/reporting/EventMatrixPanel.jsx`(헤더가 `ROW_GRID_TEMPLATE` 재사용), `src/domain/operationalMetricsDomain.js`(더 이상 안 쓰는 `PCT_GOOD` export 제거 — 배지가 다시 failCount 기준이 되며 사용처가 없어짐).
  - 테스트: `tests/unit/s62.operational-metrics-summary.test.js` 관련 섹션 재작성(그리드 템플릿·gridColumn 5칸 모두 확인, isUrgent 정규식 확인). 배지 조건·isUrgent 정규식 각각 뮤테이션으로 테스트가 깨지는 것까지 확인. `isUrgent()`는 실제 문장 4개(0건/양수건/등급문구 2종)로 직접 node 실행해 참/거짓 확인. 브라우저 + `/api/stats` 직접 호출(콘솔 에러 0건)로 단일 숙소(P001·P002·P005·P010·P015) this_week/last_week 응답에 더 이상 `undefined`나 무조건적 "이상감지" 문구가 없음을 확인, ListView 전체 숙소 선택 시 표의 건수·성공률·배지 칼럼이 모든 행에서 완전히 세로로 정렬됨을 스크린샷으로 확인.
- **재검토 시점**: 없음(전부 실제 버그 수정 완료).

## [D-025] 대시보드 월 네비게이터를 ListView와 같은 모양으로 맞추고 레포트 패널 위로 (2026-09-24 확정)
- **결정**: 대시보드(MonthlyView)의 "지난달/이번달/다음달" 버튼(`MonthlyViewFilter`)을 ListView(`ListViewFilter`)의 "지난주/이번주/다음주" 버튼과 **완전히 같은 치수·색**으로 바꾸고, D-024와 같은 이유로 **레포트 패널(`SelectedPropertyReport`) 위**로 옮긴다.
  - **스타일**: 기존엔 가운데 정렬된 고정폭 칩(테두리 반경 8, active 파랑 `#2563eb`)이었던 걸, ListView와 동일하게 `flex:1` 균등폭 필(테두리 반경 20), active는 진한 남색(`#1a202c`) 배경 + 흰 글자, 가운데("이번달")는 `isCenter` 강조(`#f8fafc` 배경 / `#374151` 글자, ListView의 "오늘"/"이번주"와 같은 취급)로 바꿨다. 대시보드엔 ListView의 주/일 같은 두 번째 축(바이너리 토글)이 없어 그 부분만 없고, 3버튼 자체는 동일.
  - **순서**: [상태 필터/요약] → **[네비게이터]** → **[레포트 패널]** → [숙소 선택 드롭다운] → [캘린더] 로 변경(기존은 레포트 패널이 먼저, 네비게이터가 그다음). 숙소 선택 드롭다운·캘린더 순서는 그대로 둠(사용자가 요청한 범위는 네비게이터↔레포트 패널 자리바꿈뿐).
- **이유**: 사용자가 D-024(ListView)를 보고 "대시보드도 똑같이"로 요청. 같은 근거(통제판 역할을 하는 네비게이터가 레포트 패널 바로 위에 있어야 "이 조작 → 이 레포트"가 한눈에 읽힘)가 대시보드에도 적용됨.
- **버린 대안**: 없음 — ListView 패턴을 그대로 이식.
- **구현**:
  - `src/components/v2/reporting/MonthlyViewFilter.jsx` — 버튼 스타일을 `ListViewFilter`의 "수평 네비게이터" 섹션과 동일한 리터럴로 교체 (`flex:1`, `borderRadius:20`, 색상·폰트 전부 일치). `data-testid="monthly-view-filter"`는 유지(다른 테스트가 의존).
  - `src/components/v2/MonthlyView.jsx` — `<MonthlyViewFilter/>` JSX를 `<SelectedPropertyReport/>` 보다 앞으로 이동.
  - `tests/browser/e2e/s40.dashboard.spec.js` — E2E-004의 레이아웃 순서 단언(`tops[0] < tops[1] < tops[2] < tops[3]`)을 새 순서(`monthFilter, report, propertySelect, calendar`)에 맞게 갱신. ⚠️ 이 테스트의 **다른** 단언(80번째 줄 근처, "레포트 요약 문장의 운영 문제 건수 == 캘린더 문제 배지 합계") 은 이번 변경과 무관하게 **이미 실패 중**이었다(같은 커밋을 그대로 `git stash`해서 재현 확인 — 날짜가 지나며 목업 데이터의 오늘 기준 이슈 집계가 드리프트하는 기존 결함으로 보임). 이번 작업 범위 밖이라 손대지 않음 — 별도 확인 필요.
  - 테스트: `tests/handler/s61.monthly-nav-style-reorder.test.js` (L2 — 스타일 리터럴 일치, `isCenter` 로직, JSX 순서). 순서를 되돌리는 뮤테이션을 줘서 테스트가 실제로 깨지는 것까지 확인. 레이아웃 순서는 실제 브라우저(Playwright)로 좌표 계산까지 직접 재현해 확인(`monthFilter.top(118) < report.top(163) < propertySelect.top(220) < calendar.top(268)`).
  - 브라우저로 직접 확인: 네비게이터 버튼 3개가 ListView와 동일한 필 모양·색으로 늘어나 있음, "지난달"/"다음달" 클릭 시 정상 동작(레포트·캘린더 갱신), "자세히" 펼치면 네비게이터 바로 아래 레포트, 그 아래 숙소 드롭다운, 그 아래 캘린더 순으로 보임.
- **재검토 시점**: `tests/browser/e2e/s40.dashboard.spec.js`의 사전 존재 결함(운영 문제 건수 불일치)을 언젠가 고쳐야 함 — 이번 작업과 별개.

## [D-024] ListView — 네비게이터를 레포트 패널 위로 올려 "레포트 ↔ 하이라이트 박스" 인접시킴 (2026-09-24 확정)
- **결정**: PropertyListView(ListView)의 세로 배치 순서를 [상태 필터 바] → [레포트 패널] → [네비게이터(주/일 + 지난주/이번주/다음주)] → [타임라인] 에서 [상태 필터 바] → **[네비게이터]** → **[레포트 패널]** → [타임라인(D-022 하이라이트 박스)] 로 바꾼다. 네비게이터가 더 이상 레포트 패널과 타임라인 사이에 끼지 않으므로, 레포트 패널의 아래쪽 경계가 타임라인(하이라이트 박스가 있는 간트 헤더) 위쪽 경계에 바로 이어진다.
- **이유**: D-022로 "레포트 기간 = 타임라인의 테두리 박스" 기능을 만들었지만, 사용자가 "타임라인에 표시된 구간이 레포트에 해당하는 기간이라는 게 직관적으로 와닿지 않는다"고 재지적. 색을 맞추는 것(D-022의 `TENSE_STYLE` 재사용)만으로는 사용자가 "이 테두리 색 = 저 레포트 배지 색"이라는 걸 스스로 알아채야 해서 약했다. 사용자가 직접 제안한 해법 — 네비게이터를 레포트 패널 위로 올리면, 레포트 패널과 하이라이트 박스가 물리적으로 맞닿아 "이 조작(네비게이터) → 이 레포트 → 저 구간(하이라이트 박스)"이 위에서 아래로 한 흐름으로 읽힌다. 색 매칭 같은 추론 없이 배치만으로 관계가 보인다는 게 핵심.
- **범위**: ListView만 적용. DetailView(세로 스크롤 타임라인)는 같은 방식을 적용해도 하이라이트 박스가 스크롤 위치(항상 화면 30% 지점 — "지금" 마커가 바닥에 안 붙게 하려는 기존 설계, D-023)에 있어 레포트 패널과 "딱 붙는" 효과가 안 난다는 점을 확인하고 사용자가 보류를 선택함. 나중에 디테일뷰까지 하려면 스크롤 위치를 하이라이트 박스 상단이 뷰포트 맨 위에 오도록 바꾸는 방안까지 같이 검토해야 함(과거 맥락이 안 보이게 되는 트레이드오프 있음).
- **버린 대안**: 하이라이트 박스에 기간 이름 라벨을 얹거나, 박스 밖을 흐리게(스포트라이트) 하는 방안도 제안했으나, 사용자가 그보다 먼저 이 배치 변경 아이디어를 제시해 채택 — 서로 배타적이지 않으니 이후에도 라벨/스포트라이트를 추가로 얹는 건 가능.
- **구현**: `src/components/v2/PropertyListView.jsx` — `<ListViewFilter .../>` JSX 블록을 `{noSelection ? (...) : (<SummaryBanner>...<ReportPanel/></SummaryBanner>)}` 블록보다 앞으로 이동. 로직 변경 없는 순수 JSX 순서 변경(두 블록 다 형제 관계라 상태·props 의존성 없음).
  - 테스트: `tests/handler/s60.list-nav-above-report.test.js` (L2 — 소스에서 `<ListViewFilter`, `{noSelection ? (`, `간트 헤더 + 목록 래퍼` 세 앵커의 등장 순서를 확인, 사이에 다른 블록이 안 끼었는지 확인). 원래 순서로 되돌리는 뮤테이션을 줘서 테스트가 실제로 깨지는 것까지 확인.
  - 브라우저로 직접 확인(Playwright): "오늘"(일 모드) — 네비게이터 바로 아래 레포트 배너, "자세히" 펼치면 레포트 패널(오늘 레포트) 바로 아래에 간트 헤더+하이라이트 박스가 곧바로 이어짐. "이번주"(주 모드)도 동일하게 확인.
- **재검토 시점**: DetailView에도 적용하기로 하면, 스크롤 위치를 30%-지점 방식에서 하이라이트 박스 상단 고정 방식으로 바꿀지 사용자와 다시 논의.

## [D-023] DetailView 세로 타임라인에도 레포트 기간 하이라이트 적용 (2026-09-24 확정)
- **결정**: D-022(ListView)와 같은 기능을 PropertyDetailView(숙소 상세, 일/시 바이너리 토글 — D-015)의 세로 타임라인에도 적용한다. "지금 보고 있는 레포트가 타임라인의 어느 구간인지" 테두리 박스로 표시 — 시제 색(과거=회색/진행중=초록/미래=파랑, `TENSE_STYLE`)과 오버레이 방식(최상단, `pointerEvents: none`)은 ListView와 동일.
  - DetailView 타임라인은 ListView와 달리 **세로 + 픽셀 좌표**다(가로 스크롤이 아니라 위아래 스크롤, 위치는 `hourPx`라는 화면 높이에서 계산되는 시간당 픽셀 값으로 정해짐). 그래서 좌표 계산 자체(퍼센트 vs 픽셀)는 재사용하지 않고, 이 컴포넌트에 이미 있던 다른 모든 요소(시간 마커, 상태 바, "지금" 마커)와 같은 방식(`(시각 - windowStart) / 3600000 * hourPx`)으로 로컬 계산한다. 대신 "그 기간이 정확히 어느 날짜/시각인지"를 구하는 부분(`periodToDateRange`)은 ListView와 완전히 같은 함수를 그대로 재사용한다.
  - 일 모드(전날/오늘/내일)는 그대로 동작. 시 모드(−1h/지금/+1h)에서 **"지금"은 하이라이트가 안 뜬다** — `ReportPanel`이 `tense==='now'`일 때 애초에 레포트 자체를 안 보여주므로(기존 동작), 보여줄 레포트가 없으면 하이라이트도 없는 게 맞다.
  - **부가 수정**: 시 모드의 "−1h"(`last_hour`)를 테스트해보니 하이라이트가 안 떴다 — `periodToDateRange`가 `next_hour`는 처리하면서 `last_hour`는 빠져 있었다(기존부터 있던 사각지대, `getPeriodRange`쪽엔 이미 있었지만 이 함수엔 없었음). `next_hour`(`[지금+1분, 지금+1시간+1분)`)와 대칭으로 `last_hour = [지금-1시간, 지금)`을 추가해서 맞췄다.
- **이유**: 사용자가 ListView 기능을 본 뒤 "디테일뷰에서도 똑같이" 요청. 같은 문제(레포트 기간과 타임라인 위치의 대응관계가 안 보임)가 DetailView에도 그대로 있었다.
- **버린 대안**: 없음 — ListView와 같은 시각 언어(색·오버레이 방식)를 그대로 따르되, 좌표 계산만 이 화면의 기존 방식(픽셀)에 맞춤.
- **구현**:
  - `src/domain/periodDomain.js` — `periodToDateRange`에 `last_hour` 분기 추가(`next_hour`와 대칭).
  - `src/components/v2/reporting/ReportPanel.jsx` — (D-022에서 이미 export한) `TENSE_STYLE` 재사용.
  - `src/components/v2/PropertyDetailView.jsx` — `periodRange = periodToDateRange(statsPeriod)`, `periodHighlightPx = {top, height}`(픽셀, `[0, containerHeight]`로 클램프, 창 밖이면 null)를 `useMemo`로 계산. "지금" 마커 바로 위(렌더 순서상 먼저 — 지금 선이 그 위에 그대로 보이도록)에 `left:0, right:0`(가로 전체 폭) 테두리 박스 렌더링, `zIndex: 40`(이 화면의 기존 최고값인 청소 배정 인디케이터 35보다 위), `pointerEvents: 'none'`.
  - 테스트: `tests/unit/s59.detail-period-highlight.test.js` (L1: `periodToDateRange('last_hour')`가 `next_hour`와 대칭인지, `'now'`는 여전히 null인지. L2: 컴포넌트 배선·zIndex·렌더 순서·창 밖 처리 확인). `last_hour` 분기를 제거하는 뮤테이션을 줘서 테스트가 실제로 깨지는 것까지 확인.
  - 브라우저로 직접 확인(Playwright): 오늘(초록, 정확히 그날 자정~자정 경계), 내일(파랑, 9/25 자정부터), 과거(회색), −1h(회색, 지금 기준 정확히 1시간 전부터), +1h(파랑, 지금부터 1시간), 지금(하이라이트 없음 — ReportPanel도 안 보임)을 모두 확인.
- **재검토 시점**: 없음(요청대로 구현 완료).

## [D-022] ListView 타임라인에 현재 레포트 기간을 테두리 박스로 하이라이트 (2026-09-24 확정)
- **결정**: PropertyListView(ListView)에서 주/일 모드로 타임라인을 옮기면 그 위치에 맞는 레포트(D-017: "타임라인 위치를 그대로 따른다")가 뜨는데, 정작 타임라인 위에는 그 기간이 정확히 어디부터 어디까지인지 표시가 없었다. 그 기간(주 모드=해당 주 7일, 일 모드=그 하루)을 헤더~숙소 목록 전체를 관통하는 **테두리 박스**로 하이라이트한다.
  - 색은 ReportPanel의 시제 색(`TENSE_STYLE`)을 그대로 재사용 — **과거=회색(#475569) / 진행중=초록(#065f46) / 미래=파랑(#1e40af)**. 레포트 패널 헤더 바로 위에 있는 "🔄 이번 주 레포트" 같은 배지와 같은 색이라 별도 설명 없이도 "저 박스가 저 레포트를 가리키는구나"를 바로 알 수 있다.
  - 박스는 "지금" 세로선(가장 앞에 오버레이되는 기존 마커)과 같은 방식으로 구현 — `position: absolute`, `top:0, bottom:0`으로 헤더+숙소 목록 전체를 관통, `zIndex`를 가장 높게 줘서 맨 앞에 오버레이. 안은 아주 옅은(투명도 낮은) 같은 색 tint만 깔아 간트 바가 그대로 비치게 하고, `pointerEvents: none`으로 체크박스·숙소 클릭·드래그를 가로채지 않게 함.
  - 기간이 현재 보이는 타임라인 창을 완전히 벗어나면(너무 먼 과거/미래로 드래그) 박스를 아예 그리지 않는다. 창에 일부만 걸치면 보이는 부분만큼만 잘라서 그린다.
- **이유**: 사용자가 타임라인을 드래그해서 위치를 옮기면 레포트 기간도 D-017 규칙대로 같이 바뀌는데, 그 대응관계가 시각적으로 전혀 드러나지 않아 "지금 레포트가 정확히 며칠~며칠을 말하는 건지" 직관적으로 알기 어려웠다(사용자 지시: "레포트가 가리키는 기간이 어디인지 직관적으로 타임라인에서 보이지가 않아"). 특히 주 모드는 드래그 위치가 요일과 정확히 7일 배수로 안 맞아도 "가장 가까운 주"로 스냅되므로(D-017), 그 스냅된 정확한 7일 구간을 눈으로 확인할 수 있어야 한다.
- **버린 대안**: 없음 — 사용자가 제시한 방향(레포트와 통일성 있는 색의 테두리, 최상단 오버레이)을 그대로 구현.
- **구현**:
  - `src/domain/periodDomain.js` — `periodToWindowHighlight(period, windowStart, windowMs, nowMs)` 추가. `periodToDateRange`로 기간의 실제 날짜 범위를 구해 타임라인 창 기준 퍼센트 좌표(`{left, width}`)로 변환, 창 밖이면 `null`, 걸치면 `[0,100]`으로 클램프. UI 컴포넌트 안에 좌표 계산 로직을 두지 않고(CLAUDE.md 2-3: 화면↔비즈니스 로직 분리) 순수 함수로 분리해서 테스트 가능하게 함.
  - `src/components/v2/reporting/ReportPanel.jsx` — 기존 지역 상수 `TENSE_STYLE`을 `export`로 바꿔 다른 화면이 재사용할 수 있게 함.
  - `src/components/v2/PropertyListView.jsx` — `periodHighlight = periodToWindowHighlight(statsPeriod, windowStart, windowMs)`를 `useMemo`로 계산, "지금" 세로선 바로 옆에 테두리 박스 렌더링(`periodStyle.label` 색 2px 테두리 + 같은 색 5% 투명도 배경, `zIndex: 25`, `pointerEvents: 'none'`).
  - 테스트: `tests/unit/s58.period-highlight.test.js` (L1: `periodToWindowHighlight`의 좌표 계산·클램프·null 처리, L2: 컴포넌트 배선·시제 색 재사용·pointerEvents 확인). "창 밖이면 null" 가드를 일부러 제거하는 뮤테이션을 줘서 테스트가 실제로 깨지는 것까지 확인.
  - 브라우저로 직접 확인(Playwright): 대시보드 캘린더에서 "체류 7"(오늘) 클릭 → ListView 일 모드, 오늘(9/24) 칸에 초록 테두리 박스가 정확히 그 하루만큼 표시됨. 주 모드로 전환 시 이번 주(9/21~9/27) 전체에 초록 박스, "다음주" 클릭 시 파란 박스가 다음 주(9/28~10/4)로 정확히 이동, "지난주"를 두 번 눌러 2주 전으로 가면 회색 박스가 그 주(9/14~9/20)를 정확히 감싸는 것을 확인. 체크박스·숙소 클릭 등 다른 인터랙션에 방해 없음을 확인.
- **재검토 시점**: 없음(요청대로 구현 완료).

## [D-021] 대시보드 "이번달" 캘린더는 칸 단위로 과거/미래 포맷이 섞인다 (2026-09-24 확정)
- **결정**: 대시보드 캘린더의 "이번달" 탭에서, **오늘 이전** 날짜 칸은 기존처럼 그날의 "문제"(이상 감지) 배지를 보여주고, **오늘(포함)부터 월말까지**는 "다음달" 탭과 완전히 같은 포맷(체류/공실/입실/퇴실, 청소 배정 완료·미배정 — D-020)을 보여준다. "지난달"/"다음달"은 지금처럼 탭 전체가 한 포맷 그대로다. 즉 "어느 탭을 보고 있는가"가 아니라 "그 칸의 날짜가 지났는가"로 포맷을 정한다.
- **이유**: 이번달 탭은 과거(이미 지난 날)와 미래(아직 안 지난 날)가 한 화면에 같이 있는 유일한 탭이다. 지난 날은 실제로 무슨 일이 있었는지(문제 유무)를 보는 게 맞고, 아직 안 지난 날(오늘 포함)은 앞으로 뭐가 예정돼 있는지(체류/공실/입실/퇴실/청소배정)를 보는 게 맞다 — 사용자가 "이번달 캘린더에서 지금 이후의 값은 다음달 캘린더의 포멧으로 보여줘야지"로 명시적으로 요청.
- **버린 대안**: 이번달 탭 전체를 문제 배지 포맷 또는 미래 포맷 하나로 통일 — 지난 날엔 "체류/공실/청소배정" 같은 예정 정보가 의미 없고, 아직 안 지난 날엔 "그날 무슨 문제가 있었는지"를 알 수 없다(아직 안 일어났으므로). 탭 단위 이분법으로는 이번달 하나로 두 요구를 동시에 만족시킬 수 없어 칸 단위로 내림.
- **구현**:
  - `src/components/v2/reporting/MonthlyCalendar.jsx` — 기존 `isFutureMonth = statsPeriod === 'next_month'`(탭 단위)를 `cellIsFuture(cell) = cell.key >= nowMarker.dateKey`(칸 단위, `YYYY-MM-DD` 문자열 사전식 비교)로 교체. 두 렌더링 분기(미래 포맷 블록 / "문제" 배지)를 각각 `cellIsFuture(cell)`·`!cellIsFuture(cell)`로 전환.
  - `needsFutureData = statsPeriod === 'this_month' || statsPeriod === 'next_month'`(데이터 요청 범위 — 지난달은 그대로 제외)로 확장. 청소 배정 조회 기간 파라미터를 고정값 `'next_month'`에서 `statsPeriod` 그대로 사용하도록 변경(이번달이면 `this_month`로 요청).
  - `futureRange`도 `periodToRemainingRange(statsPeriod)`로 일반화 — `this_month`면 기존 `periodToRemainingRange`의 계약대로 "지금(호출 시각) ~ 월말"만, `next_month`면 월 전체.
  - 숙소 하나만 선택했을 때의 간트 막대(`stateSegments`)도 `this_month`일 땐 지난 실제 이벤트(`getGanttSegments`/`data.stateSegments`) + 오늘 이후 예약 예측(`buildFutureReservationSegments`)을 이어 붙이도록 확장(기존엔 `next_month`만 예측 막대를 그렸음).
  - 로딩/에러 상태(`displayLoading`/`displayError`), 칸 최소 높이(`minHeight`)도 `needsFutureData` 기준으로 통일.
  - 테스트: `tests/handler/s57.calendar-this-month-mixed.test.js` (L1: `periodToRemainingRange('this_month')`가 "지금부터"임을 재확인 + `buildFutureCalendarDays`가 오늘만 포함하고 어제는 제외함을 확인. L2: 위 소스 계약 전체를 정규식으로 검증, `isFutureMonth` 식별자가 완전히 제거됐는지도 확인). `needsFutureData`를 `next_month`로 되돌리는 뮤테이션을 줘서 테스트가 실제로 깨지는 것까지 확인함.
  - 브라우저로 직접 확인(Playwright): 이번달 탭에서 오늘 이전 날짜는 기존 날짜 숫자 + 문제 배지, 오늘엔 "지금" 마커와 함께 미래 포맷("체류 7 · 공실 13")이 같이 뜸, 오늘 이후 날짜는 체류/공실/입실/퇴실/청소배정 완료·미배정까지 다음달과 동일하게 표시, 미래 포맷 칸에서 "체류" 클릭 시 ListView로 정확한 날짜 오프셋·OCCUPIED 필터로 이동, "청소 배정 완료" 팝업에서 담당자 이름 표시, 과거 칸의 "문제" 팝업도 그대로 동작함을 확인.
- **재검토 시점**: 없음(요청대로 구현 완료). 향후 캘린더에 세 번째 시간대 구분(예: "이번주"처럼 더 세분화된 탭)이 추가되면 `cellIsFuture`/`needsFutureData` 같은 칸 단위 판단 패턴을 그대로 재사용할 것.

## [D-020] 대시보드 캘린더 칸의 체류/공실/입실/퇴실/청소배정을 각각 누를 수 있게 (2026-09-24 확정)
- **결정**: 대시보드(현황 대시보드) "다음달" 캘린더의 각 날짜 칸에 있는 값들을 각각 클릭 가능하게 만든다.
  - **체류 N** — 누르면 **ListView로 이동**해서 그 날짜(일 단위 오프셋)로 타임라인을 열고, "체류중" 필터를 적용한다.
  - **공실 N** — 같은 방식으로 ListView 이동 + "공실" 필터.
    - ListView의 이 필터는 그 특정 날짜의 예약 기준 점유 여부다 (`currentState`가 아님 — 미래 날짜엔 현재 상태를 쓸 수 없다). 캘린더가 이미 계산해 둔 그 날의 체류/공실 숙소 ID 목록을 그대로 넘겨써서, ListView가 다시 계산하지 않는다(한 곳에서만 계산 = 캘린더와 ListView 숫자가 항상 일치).
    - 이 날짜 지정 필터는 "체류중"/"공실" 칩에서만 적용되고, 그 세션(ListView를 벗어날 때까지) 동안 유지된다. 다른 칩(전체/청소중/입실전)을 누르면 평소처럼 현재 상태 기준으로 돌아간다.
  - **입실 N / 퇴실 N** — 팝업(DrilldownSheet)으로 그날 입실/퇴실하는 숙소 이름 목록.
  - **"청소 N" 한 줄** → **"청소 배정 완료 M" (일반 텍스트, 하이라이트 없음) · "청소 미배정 K" (빨간 배경 강조)** 두 줄로 분리.
    - **청소 배정 완료** 클릭 → 팝업으로 숙소별 **청소 담당자 이름** 목록.
    - **청소 미배정** 클릭 → 팝업으로 "배정 요청중 N건 / 수동배정 필요 N건 / 청소 계획 없음 N건"(아래 참고). 각 줄을 또 누르면(0건이면 안 눌림) 그 상태의 숙소별 상세 목록으로 팝업이 전환된다(D-018 형식 — 신호등 색, 급한 순. "청소 계획 없음"은 숙소 이름만).
- **버그 수정 (2026-09-24, 같은 날 후속) — "퇴실 6건인데 배정완료 1건이면 나머지는?"**: 처음 구현은 미배정 = 배정요청중 + 수동배정필요 였는데, 이건 **청소 잡이 아예 안 만들어진 체크아웃**을 빼먹는다(그날 체크아웃하는데 `cleaning_jobs` 행 자체가 없는 경우 — 실서비스에서도 캘린더 동기화가 늦거나 MONTHLY_BATCH 발동 전이면 생길 수 있음). 그래서 그 5건이 배정완료에도 미배정에도 안 잡혀 조용히 사라져 보였다(로직 문제). 개발 목업 데이터는 청소 잡을 체크아웃과 무관하게 임의 날짜로 만들고 있어서 이 문제가 실제보다 훨씬 두드러져 보였다(데이터 문제도 같이 있었음).
  - **로직 수정**: `classifyDayCleaningItems`에 **noJob**(그날 체크아웃하는데 잡이 없는 숙소) 분류 추가. **미배정 = 배정요청중 + 수동배정필요 + noJob** — 이제 "청소 배정 완료 + 청소 미배정"이 항상 "퇴실 N"과 같다.
  - **목업 데이터 수정**: dev 스텁의 청소 잡 `checkout_at`을 임의 날짜 대신 그 숙소의 **실제 예약 체크아웃**에서 가져오도록, 그리고 한 숙소가 두 분류(예: 배정완료·배정요청중)에 동시에 뽑혀 체크아웃 1건에 잡이 2개 생기지 않도록(숙소당 잡 최대 1개) 고쳤다. 브라우저로 달력 26일 전부를 훑어 "청소 배정 완료 + 청소 미배정 == 퇴실"이 다 맞는지 직접 확인함.
  - ⚠️ **레포트 패널(FutureMatrixPanel, D-019)에도 같은 유형의 차이가 있다** — "청소배정" 헤드라인의 배정완료/미배정 합계가 "퇴실예정" 건수와 다를 수 있다고 D-019에 이미 적어뒀다. 그건 **월 전체 합계**라 이번처럼 하루 단위로 정확히 맞추기가 더 어렵고, 사용자가 이번에 지적한 건 캘린더 화면이라 레포트 패널은 그대로 뒀다. 같은 방식(noJob)으로 맞추길 원하면 별도 작업 필요. → **ACT-14(2026-11-10)로 해결**: 레포트도 퇴실 날짜마다 같은 분류(`classifyDayCleaningItems`)를 더해 캘린더 칸 합계와 같다.
- **목업 숙소 청소 상태 — 다양하되 대부분(80%)은 배정완료 (2026-09-24, 같은 날 두 번째·세 번째 후속)**:
  1차: "실제로 201호만 운영 중이고 나머지(P001~P020)는 화면 확인용 목업이라, 목업 숙소가 배정요청중/실패/재요청 같은 가짜 경고를 보여주면 실제 운영과 무관한 노이즈가 된다"는 지적으로 **전부 ASSIGNED**로 만들었다가,
  2차: "모든 걸 배정완료로 해달라는 말을 정정 — 상태를 다양하게 하되 거의 80%는 배정완료로"로 바뀜 → **체크아웃(숙소+날짜)마다 80% 배정완료 / 10% 배정요청중 / 5% 배정실패 / 5% 배정요청필요(취소)**로 확률 분포를 줘서 최종 확정. 매 요청마다 값이 바뀌면 화면 확인이 어려우므로 진짜 난수 대신 `property_id+체크아웃시각` 문자열 해시로 0~99 값을 만들어 **같은 조건이면 항상 같은 결과**가 나오게 했다(새로고침해도 안 바뀜).
  - 이 변경은 **`vite.config.mjs`(로컬 dev 스텁)에만 적용**했다 — 프로덕션은 실제 Postgres `cleaning_jobs`를 그대로 읽으므로 "목업"이라는 개념이 서버에 없다. ⚠️ 다만 프로덕션에 P001~P020 목업 숙소가 그대로 노출된다면, 그 숙소들은 실제 `cleaning_jobs` 행이 전혀 없어 모든 체크아웃이 "청소 계획 없음"(빨강)으로 보일 것이다 — 이것도 노이즈가 될 수 있으니, 목업 숙소를 프로덕션 화면에서 아예 빼거나 청소 배정 계산에서 제외할지는 **별도로 확인 필요** (이번 요청은 로컬 dev 확인 기준으로만 처리함).
  - 10월 3·12·13일에 "청소 배정 완료"가 안 보인다는 지적도 같이 확인했는데, 이 세 날짜는 **그날 체크아웃이 0건**이라 정상이다(3일·13일은 입실도 0, 12일은 입실 4·퇴실 0) — 청소할 게 없으니 안 보이는 게 맞다. "미배정 없으면 배정완료를 일반 텍스트로"는 이미 그렇게 돼 있고(D-020 본문), 체크아웃이 있는 날에는 전부 "청소 배정 완료 N"(또는 미배정과 함께)이 정상 표시됨을 브라우저로 확인함.
- **이유**: 캘린더가 숫자만 보여주고 그 뒤에 어떤 숙소가 있는지 알 수 없었다. 특히 체류/공실은 "그 날짜에 이 상태인 숙소들을 보고 싶다"는 요청이라 캘린더 안에서 끝내지 않고 ListView(타임라인 전체 그림)로 보내는 게 맞다고 판단. 청소 배정 완료/미배정은 하이라이트 여부로 "볼 필요 없는 정보 vs 신경 써야 하는 정보"를 구분해 달라는 요청이었고, 숫자가 퇴실 건수와 안 맞는 건 눈에 보이는 실제 버그였다. 목업 숙소의 가짜 경고는 실제 운영(파주201 1곳)을 살피는 데 방해가 되는 노이즈라 없앴다.
- **버린 대안**: 체류/공실도 캘린더 안에서 팝업으로 숙소 이름만 나열 — 사용자가 명시적으로 "Listview의 해당 날짜로 가고, 필터 적용"을 요청함(팝업이 아니라 화면 전환) / ListView 필터를 손대지 않고 새 화면을 따로 만들기 — 기존 타임라인·선택·레포트가 이미 있는 화면을 재사용하는 게 더 맞음 / noJob을 "수동배정 필요"에 합치기 — 잡이 아예 없는 건 아직 시스템이 자동으로 처리할 여지가 있어(배치 미발동 등) "지금 당장 사람이 나서야 함"과는 다르다고 판단해 별도 분류로 둠 / 목업 숙소를 전부 배정 완료로 고정 — 상태 다양성을 유지하되 결정적 80/10/5/5 분포를 쓰는 최종안으로 대체.
- **구현**:
  - `src/domain/monthlyCalendarDomain.js` — `buildFutureCalendarDays`가 날짜별 `occupiedPropertyIds`/`vacantPropertyIds`/`checkInPropertyIds`/`checkOutPropertyIds`도 함께 반환(기존엔 개수만). `classifyDayCleaningItems(items, checkOutPropertyIds)`(배정완료/배정요청중/수동배정필요/**noJob**), `kstDayOffsetFromToday(dateKey, now)`(캘린더 날짜 → ListView의 일 단위 오프셋) 추가.
  - `src/components/v2/reporting/MonthlyCalendar.jsx` — `DayStat`(0건이면 안 눌림, 일반 텍스트), `CleaningDaySummary`(배정완료=DayStat 재사용/하이라이트 없음, 미배정=빨간 배경 pill), `SimpleListRow`, `AssignedCleanerRow`, `StatRow` 추가. `futurePopup` 상태로 입실/퇴실/배정완료/미배정/배정요청중/수동배정필요/**청소계획없음** 7종 팝업 관리. 새 prop `onNavigateToList(dayOffset, occupancy, {occupied, vacant})`.
  - `src/components/v2/MonthlyView.jsx` → `src/components/v2/RoomStateApp.jsx` — `onNavigateToList`가 `listFilter`/`listDayOffset`/`listJumpIds` 세 state를 채우고 `view='list'`로 전환. 기존 상단 상태칩(`onSelectStatus`)은 이 둘을 `null`로 초기화해 서로 안 섞이게 함.
  - `src/components/v2/PropertyListView.jsx` — 새 prop `initialDayOffset`(mount 시 `windowOffset` 초기값 + `listMode='day'`), `initialOccupantIds`(mount 시 한 번만 고정하는 `dayOccupantIds`). `filtered`·상단 칩 개수 계산 모두 `dayOccupantIds`가 있고 필터가 OCCUPIED/VACANT일 때 그걸 우선 사용.
  - `api/cleaning/[...slug].js` — `getCleaningStats`의 items 쿼리에 `LEFT JOIN cleaners`로 `cleaner_name` 추가(배정완료 목록의 담당자 이름용).
  - `vite.config.mjs`(dev 전용) — `/api/cleaning/stats` 목업이 그 숙소의 **모든** 실제 예약 체크아웃마다 잡을 만들되, `roll100(property_id+체크아웃시각)` 해시값으로 상태를 정한다(80% ASSIGNED / 10% PENDING / 5% ESCALATED / 5% CANCELLED, `STATUS_TABLE`). base 숫자(`assigned`/`requesting`/`failed`/`needsRequest`)는 항상 `items`에서 그대로 센다.
  - 테스트: `tests/unit/s56.calendar-day-actions.test.js`.
- **재검토 시점**: 레포트 패널의 noJob 반영은 ACT-14에서 완료했다. 프로덕션에 목업 숙소가 노출된다면 청소 계획 없음(빨강) 노이즈를 어떻게 뺄지 결정 필요. ListView 진입점이 더 늘어나면(예: DetailView에서도 날짜 지정 이동) `dayOccupantIds` 계산을 공용 도메인 함수로 옮기는 걸 고려.

## [D-015] 통계 UI 시간 계층 구조 (2026-08-08 확정)
- **결정**: List View = 주/일 바이너리 토글, Detail View = 일/시 바이너리 토글
- **이유**: 각 단위가 데이터이자 필터 역할 동시 수행. 모드가 명확히 구분되어 인지 부하 최소화.
- **월 단위(현재)**: `MonthlyView`가 지난달·이번달·다음달 캘린더와 레포트를 제공한다. List View=주/일, Detail View=일/시라는 이 결정의 바이너리 토글 자체는 그대로다.
- **버린 대안**: 단일 타임라인에 모든 필터 나열 → 현재/과거/미래 맥락이 섞여 혼란

## [D-016] 숙소 식별자 = ListView에 표시되는 숙소 이름 (2026-09-19 확정)
- **결정**: `property_id`는 숙소 리스트에 표시되는 이름(예: `파주 201`). 화면(`liveProperty.id`), 청소 DB(`property_cleaning_config`·`cleaning_jobs`·`property_calendar_blockers`), 이벤트(Pi 워처 `areaName`)가 같은 이름을 키로 쓴다.
  - 이름을 바꾸면 키가 바뀌므로 서버가 이력을 새 이름으로 **한 트랜잭션**에서 이전한다 (`POST /api/cleaning/properties`의 `previous_property_id` → `renamePropertyId`). 대상 이름이 이미 다른 숙소로 등록돼 있으면 409, 아무것도 옮기지 않는다.
  - 레거시 `prop_<시각>` id는 앱 첫 로드 때 같은 경로로 자동 이전 (재실행 안전). 수동 확인·실행용 SQL: `scripts/migrate-property-id-to-name.sql`.
  - 이름 규칙: 쉼표 불가(`property_ids` 구분자와 충돌), 제어문자 불가, 60자 이하, 중복 불가. D-035 이후 새 이름·변경 이름에는 따옴표·역슬래시·중괄호도 금지한다(규칙 도입 전 저장된 이름을 그대로 두고 다른 설정만 저장하는 경우는 허용).
- **이유**: 이벤트가 이미 `areaName`(=이름)으로 쌓이고 HA 영역 조회도 같은 이름을 쓴다. 화면 `LIVE_001` / 청소 DB `prop_<시각>` / 이벤트 이름이 제각각이라 숙소를 선택하면 서버가 0을 돌려주던 문제(R10)를 없앤다.
- **버린 대안**: 바뀌지 않는 별도 ID(`prop_<시각>`) 유지 + 이름은 표시용 — 이름 변경에는 안전하지만 이벤트 키(areaName)·HA 연동까지 바꿔야 해서 채택하지 않음 (사용자 결정).
- **주의**: 이름 = HA 영역 이름이므로 이름을 바꾸면 HA 영역도 같은 이름이어야 한다 (기존과 동일). 목업 숙소 ID(`P001`…)는 서버에 데이터가 없어 유지.
- **구현**: `src/domain/propertyIdentityDomain.js`, `src/infrastructure/propertyRenameRepository.js`, `api/cleaning/[...slug].js`(upsertProperty), `RoomStateApp.jsx`. 테스트: `tests/handler/s47.property-identity.test.js`.
- **재검토 시점**: 실숙소가 여러 개가 되어 이름 변경·중복이 잦아질 때.

## [D-017] 레포트 기간은 타임라인 위치를 그대로 따른다 + 취소된 청소는 재배정 요청 (2026-09-19 확정)
- **결정 1 — 기간**: ListView에서 타임라인을 2주 뒤로 넘기면 "다음 주" 레포트가 아니라 **2주 뒤 주**의 정보를 보여준다. 주 모드는 가장 가까운 주(…, 2주 전, 지난주, 이번 주, 다음 주, 2주 뒤, …), 일 모드는 그 날(…, 어제, 오늘, 내일, 2일 뒤, …). 숙소 상세(일 모드)도 그 날 그대로.
  - 기존 이름(`last_week`·`next_week`·`tomorrow` 등)은 그대로 두고, 그 밖의 오프셋만 `weeks_ahead_2`·`weeks_ago_3`·`days_ahead_2`·`days_ago_5`로 표기 (`periodForOffset` / `parseOffsetPeriod`).
  - 제목은 "2주 뒤 레포트 · 9/28~10/4"처럼 날짜 범위를 함께 표시 (몇 번째 주인지 헷갈리지 않게).
- **결정 2 — 청소 취소**: 청소가 취소(CANCELLED)되면 다시 배정을 요청해야 하므로 미래 레포트의 **"배정 요청 필요"**로 센다 ("배정 요청중"·"배정 실패"와 섞지 않음).
- **이유**: 화면이 보고 있는 시점과 레포트 시점이 어긋나면(2주 뒤를 보는데 다음 주 숫자) 운영자가 잘못된 정보로 판단한다. 취소된 청소를 무시하면 청소자 없이 퇴실일을 맞게 된다.
- **버린 대안**: 지난주/이번 주/다음 주 3단계로 뭉개기(±4일 임계값) — 2주 이상 넘기면 틀린 기간이 표시됨.
- **구현**: `src/domain/periodDomain.js`(기간 규칙), `reportingDomain.getPeriodRange`, `reportingService`(요약·미래 판정), `api/stats`·`api/stats/drilldown`(기간 허용), `PropertyListView`·`PropertyDetailView`·`ReportPanel`. 테스트: `tests/handler/s49.period-offsets.test.js`.

## [D-019] 미래 레포트(FutureMatrixPanel) 8줄 접기 + 세부는 팝업, 청소배정은 별도 섹션 (2026-09-24 확정)
- **적용 화면**: `FutureMatrixPanel` 하나를 ListView("다음주"/"내일" 등)와 **대시보드(현황 대시보드) "다음달" 탭**이 함께 쓴다 (`ReportPanel`이 `describePeriod(period).tense === 'future'`일 때 분기) — 사용자가 이 요청을 한 화면은 대시보드 쪽이었다.
- **결정**: 예약/청소배정/점유예측 8줄(체크인예정·체크아웃예정·배정완료·배정요청필요·배정요청중·배정실패·공실예정·체류예정)을 5개 기본 헤드라인으로 접는다. DEC-05 이후 퇴실과 맞지 않는 살아 있는 청소 작업이 있을 때만 **"퇴실 없는 청소"** 행이 추가된다. 세부는 **팝업(DrilldownSheet, 딤 배경 + 바텀시트)** 으로 본다 — 인라인 아코디언 아님.
  - **체크인 예정 N건**, **퇴실예정 N건** — 각자 한 줄씩 **순차적으로**(위아래로, 나란히 아님), 클릭 없음, 청소 배정 숫자와 절대 섞이지 않는다. (1차 구현에서 퇴실예정 안에 청소 배정을 끼워 넣었다가 분리 요청 → 그다음 나란히 한 줄로 합쳤다가 "순차적으로"로 다시 되돌림)
  - **배정완료 N건**, **미배정 N건** — 완전히 별도 섹션("청소배정"), 이것도 각자 한 줄씩. 미배정은 0보다 크면 빨간색(기존 관례 유지), 누르면 팝업이 뜬다.
    - **미배정 팝업** = **배정 요청중 / 수동배정 필요 / 청소 계획 없음** 세 줄(배정완료는 위에 이미 보이므로 팝업엔 넣지 않는다). ACT-14가 캘린더 칸과 같은 분류로 통일했다.
    - **수동배정 필요** = 기존 "배정 실패"(ESCALATED) + "배정 요청 필요"(CANCELLED, D-017)를 하나의 숫자로 합친 것 — 운영자 입장에선 둘 다 "내가 직접 사람을 구해야 하는 것"이라 하나로 묶었다.
    - **배정 요청중**과 **수동배정 필요** 둘 다 0건이면 안 눌리고, 0건이 아니면 눌러서(팝업 전환) 숙소별 상세 목록을 본다 — 두 목록 모두 같은 방식(D-018 형식: 신호등 색 또는 회색, 급한/가까운 순 정렬).
      - 배정 요청중 상세는 **회색(info)** 뿐이다 — 아직 시스템이 정상적으로 자동 진행 중인 상태라 급하다고 표시하지 않는다. 줄 문장은 `cleaning_jobs.status`를 그대로 보여주지 않고 "담당자를 찾고 있어요" 같은 문장으로 옮긴다(`describeCleaningIssue('requesting', …)`, 내부 상태명 노출 금지 원칙).
      - 배정 요청중 상세는 서버를 더 부르지 않고 `/api/cleaning/stats?items=true`가 이미 주는 `items`(전체 잡, 상태 포함)를 진행 중 상태로 걸러서 만든다.
    - ~~청소배정 숫자는 예약 줄의 퇴실예정 건수와 다를 수 있다 — 체크아웃은 예약(iCal)에서, 청소배정은 실제로 `cleaning_jobs`가 만들어진 것만 세기 때문(아직 잡이 안 만들어진 체크아웃도 있음). 둘을 억지로 맞추지 않는다.~~ → **ACT-14(2026-11-10, 11-05 승인)로 대체**: 잡이 없는 퇴실도 "청소 계획 없음"으로 미배정에 넣어 배정완료 + 미배정 = 퇴실예정, 캘린더 칸 합계와도 같다(같은 함수 `summarizeFutureCleaning`). **DEC-05(2026-11-11)**: 퇴실 하나에 잡 하나를 맞춘다 — 퇴실과 맞지 않는 살아 있는 잡은 배정 숫자에서 빼고 "퇴실 없는 청소"로 따로 보이고, 같은 숙소·같은 날의 예약 여러 건은 입실·퇴실 1건(커밋 `dc6f7e0` ACT-14·`1fe72c1` DEC-05).
  - **공실률 NN%** — 기존 "공실 예정"/"체류 예정" 두 줄을 하나로 합친 것. 누르면 숙소별 공실률이 높은 순서로 10개씩 보이고, 숙소 행을 누르면 상세 화면으로 간다. % 값 자체는 기존 `vacancyRate`와 동일하다.
- **이유**: 한 화면에 8줄이 다 펼쳐져 있어 복잡함. 점진적 공개 원칙(CLAUDE.md 2-4)에 맞게 접고, 필요할 때만 팝업으로 보게 함 (사용자 지시, 같은 날 다섯 차례 수정 끝에 확정).
- **보류 — 기기 준비 상태**: "입실예정 클릭 → 장치문제/장치상태" 표시도 제안됐으나 **이번엔 보류**. 실제 스마트기기가 연결된 숙소가 현재 파주201 하나뿐이라 나머지 19개는 값을 지어내야 화면이 채워짐 (사용자 결정: 지금은 빼고 나머지 둘만 먼저).
  - ⚠️ 재검토 시 참고: `src/domain/futureReportDomain.js`에 이미 `assessDeviceReadiness(haStates, now)`(오프라인 > 무응답 24h초과 > 배터리 20%미만 우선순위) 함수가 **테스트까지 완료된 채로 존재하지만 어떤 화면에도 연결돼 있지 않다** (`tests/unit/s39.future-report.test.js`). `GET /api/ha/all-states` 엔드포인트도 있음. 처음부터 새로 만들 필요 없이 이미 있는 걸 연결하기만 하면 됨 — 다만 지금은 HA 인스턴스가 1개(파주201)뿐이라 다른 숙소는 여전히 목업값이 필요.
- **버린 대안**: 8줄을 그대로 두고 색만 정리 — 화면이 여전히 복잡함 / 체크인·퇴실을 한 줄에 나란히 — "순차적으로"가 더 읽기 편하다는 피드백으로 되돌림 / 퇴실예정 안에 청소 배정 요약을 끼워 넣기 — 두 가지 다른 숫자(예약 vs 실제 잡)가 한 줄에 섞여 오해를 부름 / 배정완료·미배정을 한 줄에 괄호로 합치기 — 각자 줄로 나누고 싶다는 피드백으로 분리 / 미배정 팝업에 배정완료도 같이 보여주기 — 위에 이미 보이는 값을 반복할 필요 없음 / 세부를 인라인 아코디언으로 펼치기 — 화면에 있는 다른 모든 상세보기가 팝업(DrilldownSheet)이라 이질적임 (1~3차 시도, 같은 날 모두 폐기).
- **구현**: `src/components/v2/reporting/FutureMatrixPanel.jsx`(`Row`/`StatRow`, 미배정·공실률·수동배정·요청중·청소계획없음·퇴실없는청소 팝업 상태), `src/domain/monthlyCalendarDomain.js`(`summarizeFutureCleaning`), `src/domain/violationDetailDomain.js`(`buildManualCleaningRows`·`buildNoJobRows`·`buildOrphanCleaningRows`). 테스트: `tests/unit/s55.future-panel-collapse.test.js`, `tests/handler/s112.cleaning-plan-unified.test.js`.
- **재검토 시점**: 실숙소가 2곳 이상이 돼서 기기 상태 데이터가 의미 있어질 때 — "입실예정" 클릭 상세 추가.

## [D-018] 레포트 상세 목록의 한 줄 = 숙소 이름 · 구어체 한 줄 설명 · 시간, 심각도는 색으로만 (2026-09-21 확정)
- **결정**: 레포트에서 건수를 누르면 뜨는 목록의 각 줄은 [신호등 점] [숙소 이름] [무슨 문제가 어떻게 있었는지 구어체 한 줄] [시간 ›]. 심각도는 글자·막대·요약 칩·기준 안내 없이 **줄의 색**(빨강 = 심각 / 주황 = 주의 / 초록 = 가벼움 / 회색 = 등급 없음)으로만 알리고, 색이 심한 건이 위로 오게 정렬한다.
  - 청소 시간 초과: 기준(3시간) 초과분 — 30분 미만 초록 / 30~60분 주황 / 60분 이상 빨강. "청소가 3시간 48분 걸렸어요 (기준 3시간보다 48분 더)"
  - 공실 에너지낭비: 켜져 있던 시간 — 1시간 미만 초록 / 1~3시간 주황 / 3시간 이상 빨강. "빈 숙소인데 전기가 2시간 10분 동안 켜져 있었어요" (꺼진 기록이 없으면 "…12일째 꺼진 기록이 없어요", 지금까지 경과로 색 결정)
  - 미래 배정 실패·요청 필요: 체크아웃까지 24시간 이내 빨강 / 그 밖 주황 — **초록은 쓰지 않는다**(문제가 있는데 초록이면 괜찮아 보임). "체크아웃이 2일 뒤인데 청소할 사람을 못 구했어요 (5명 중 2명 거절, 3명 무응답)"
  - 퇴실후 절전·보안, 청소후 보안, 입실전 최적화는 **등급을 나누지 않는다**(회색) — 건마다 크기를 재는 값이 없어서. 무슨 일이 있었는지만 문장으로 ("퇴실하고 12분 뒤에 조명·냉난방이 켜진 채로 감지됐어요")
- **이유**: "숙소 이름·날짜"만 보이면 어느 건이 심한지 알 수 없다. 그렇다고 등급 글자·막대·칩을 얹으면 오히려 읽을 게 많아진다 — 신호등 색이면 설명 없이 한눈에 판단된다 (사용자 지시).
- **버린 대안**: 심각·주의·경미 글자 태그 + 수치 막대 + 요약 칩 + 기준 안내 문구 + 경미한 줄 흐리게(1차 구현, 같은 날 폐기) / 모든 지표에 억지로 등급 붙이기 — 근거 없는 등급은 오판을 부른다.
- **주의**: 기준값(분·시간)은 제안값을 그대로 채택한 것 — 운영해 보고 조정 (`src/domain/violationDetailDomain.js` 상단 상수 한 곳). 색만으로 알리므로 문장에도 시간·인원 같은 사실은 그대로 남긴다.
- **구현**: `src/domain/violationDetailDomain.js`(문장·색 근거·정렬), `src/domain/metricDrilldownDomain.js`(앞뒤 이벤트 짝짓기), `reporting/ViolationRow.jsx`, `DrilldownSheet.jsx`, `FutureMatrixPanel.jsx`, `api/cleaning/[...slug].js`. 테스트: `tests/handler/s54.violation-detail.test.js`.

## [D-004] alert() → Toast 교체
- **결정**: `window.Toast` 전역 객체로 모든 alert 대체
- **이유**: 보안 감사 지적 + UX 개선. textContent로 XSS 차단.
- **구현 위치**: `src/utils/toast.js`

## [D-005] 라이트 테마 전환
- **결정**: 전체 색상 CSS 토큰 기반 라이트 테마 (`src/styles/main.css`)
- **이유**: 사용자 요청 — "가시성과 직관성이 부족해보임"
- **폰트**: Nunito + DM Sans + DM Mono
- **다크 색상 절대 재사용 금지**: `#02080d`, `#030f18`, `#0a1f2e`, `#00d4ff`, `#00ff88`

## [D-006] Node.js 내장 테스트 러너
- **결정**: Jest/Vitest 대신 `node:test` 사용. 현재 실행 엔진은 `package.json` 기준 Node.js 24.x.
- **이유**: 의존성 없음. CI에서 `npm test`로 바로 실행.
- **실행**: `npm test` → 운영 주소 요청 차단용 `tests/helpers/productionFetchTrap.js`를 먼저 불러온 뒤 `node --test tests/contract/*.test.js tests/unit/*.test.js tests/handler/*.test.js tests/functional/*.test.js`(2026-11-30 TCR-03에서 수준별 폴더로 나눔 — 경위는 `refactoring_TC.md`)
- **저장 폴더 격리 (2026-09-19)**: 감시 프로그램(`server/occupancyWatcher.js`)·숙소 저장소(`server/propertiesStore.js`)는 `PROPOS_DATA_DIR`로 저장 폴더를 바꾼다. 이 모듈을 쓰는 테스트는 `tests/helpers/isolateDataDir.js`를 **가장 먼저** import 한다 — 안 그러면 테스트가 실제 `data/monitoring-*.json`(운영 중 감시 기록)을 덮어쓴다. `tests/handler/s50.test-data-isolation.test.js`가 강제한다.

## [D-008] Vite + src 단일 소스 오브 트루스
- **결정**: Vite 빌드 시스템 채택. `src/`가 정본. `dist/`는 빌드 산출물.
- **이유**: ESM import/export, HMR, 정상적인 빌드 파이프라인 필요.
- **배포 흐름**: `src/` 수정 → `npm run build` → `dist/` 자동 생성
- **버린 대안**: 단일 HTML 수동 편집 → 규모 커지면서 유지 불가

## [D-009] Config 공개/비공개 분리
- **결정**: 브라우저 공개 설정(`src/config/publicConfig.js`)과 Node 비공개 설정(`src/config/privateConfig.js`)을 분리
- **이유**: 정적 프런트 번들에 HA 토큰을 포함하면 민감정보가 그대로 노출됨
- **버린 대안**: 단일 config 파일에 토큰 포함 → 번들 노출 위험

## [D-011] HA 토큰 git 제외
- **결정**: `src/config/propos.config.json`을 `.gitignore`에 추가, git untrack
- **이유**: HA Long-Lived Access Token이 평문으로 포함됨 — git 히스토리에 남으면 안 됨
- **운영**: 로컬 파일(`src/config/propos.config.json`) 또는 환경변수(`PROPOS_HA_BASE_URL`, `PROPOS_HA_WS_URL`, `PROPOS_HA_TOKEN`)로 주입, 브라우저는 `src/config/propos.public.json`만 번들에 포함
- **재검토**: Vercel 환경변수로 전환 시 이 파일 구조 전면 교체

## [D-012] 브라우저 직접 HA 호출 금지
- **결정**: 브라우저는 Home Assistant를 직접 호출하지 않고 `/api/ha/*`만 사용
- **이유**: 토큰 노출 방지, 배포 환경별 보안 경계 일관화, UI 로직과 HA 인증 분리
- **구현 위치**: `src/infrastructure/haBrowserClient.js`, `server/haProxy.js`, `api/ha/*`
- **버린 대안**: 브라우저 번들에서 Bearer 토큰으로 HA REST/WebSocket 직접 호출

## [D-014] 데이터 저장 계층 분리 (2026-08-04 확정)
- **결정**: Vercel Postgres(진실 원천) + KV(캐시) + Blob(스냅샷 첨부) 3계층 분리
- **이유**: 히스토리 추적성·무결성 확보. 각 저장소를 특성에 맞게 사용.
- **설계 정본**: `docs/data-storage-design.md`
- **핵심 규칙**:
  - 쓰기 순서 고정: Postgres → KV → Blob → Slack
  - `@vercel/*` 패키지는 `api/` 폴더에서만 import (`src/` 금지 — Vite 빌드 오류)
  - `PROPOS_SLACK_WEBHOOK` 포함 모든 저장소 자격증명은 Vercel 환경변수만
  - 이벤트 타입 정본: `src/config/eventTypes.js` (Pi + Vercel 공유)
  - device_time = 표시·비즈니스 기준 / server_time = 삽입 순서 보장용
- **버린 대안**: Supabase 별도 도입 → Vercel 내장 스토리지로 충분
- **버린 대안**: Pi JSON 파일만 → Pi 장애 시 히스토리 접근 불가
- **현재 상태(2026-11-19, 결정 기록은 보존)**: Blob 계층은 구현되지 않았다(2026-11-19 확인: 의존성·`blob_url`을 쓰는 코드 없음). 운영의 Pi 이벤트 수신(`POST /api/events/write`)은 Postgres → 이상 기록 → 필요한 것만 Slack이고 KV를 쓰지 않는다. `src/application/eventService.js`의 Postgres → KV → Slack은 운영에서 닿지 않는 기본 주소 `POST /api/events`에서만 쓴다(2026-12-10 확인). CCTV 사진은 HA의 `/config/www/snapshots`에 있고 Pi 워처와 `/api/camera/snapshot`이 중계한다(D-035). DB 접속 라이브러리는 `@vercel/postgres`가 아니라 `pg`. 저장소 SDK인 `@vercel/kv`는 `api/`에서만 import하지만, 브라우저용 `@vercel/analytics/react`는 `src/main.jsx`에서 쓴다. 위 "핵심 규칙"의 Blob 단계와 포괄적인 `@vercel/*` 문구는 이 상태로 읽는다 — 서버 전용 규칙은 `CLAUDE.md` 코드 규칙이 정본.

## [D-010] 시나리오 레지스트리 경량화
- **결정**: `docs/scenarios.yaml`에 `entry_function` 추가, `content_keys` 제거
- **이유**: content_keys는 다이어그램/소스와 3중 중복이었고 기계 검증 없음. entry_function은 verify:scenarios가 source + diagram 양쪽 검증.
- **버린 대안**: s0X-interface-definitions / s0X-module-boundary 10개 파일 → 삭제
- **버린 대안**: docs/scenario-index.md + generate-scenario-index.mjs → 삭제

---

## 역사 섹션 (폐기된 결정 — 재제안 금지)

## [D-001] ~~단일 HTML 배포~~ → 폐기 (D-008로 대체)
- **당시 결정**: 빌드 없이 `index.html` 1개로 배포 (Netlify Drop)
- **폐기 이유**: Vite + src 구조(D-008)로 전환하면서 더 이상 유효하지 않음
- **현재**: `npm run build`로 `dist/` 생성, Netlify/Vercel에 배포

## [D-002] ~~Babel standalone CDN~~ → 폐기 (D-008로 대체)
- **당시 결정**: `<script type="text/babel">` 방식으로 브라우저 내 트랜스파일
- **폐기 이유**: Vite + @vitejs/plugin-react 채택으로 빌드 타임 트랜스파일로 전환
- **현재**: 표준 JSX, ESM import/export 사용 가능

## [D-003] ~~CSP 메타태그 제거~~ → 역사 기록
- **당시 결정**: Netlify Drop에서 CDN 차단으로 CSP 메타태그 삭제
- **현재(2026-11-21)**: Report-Only 운영 확인과 차단 smoke를 거쳐 `vercel.json`이 모든 응답에 `Content-Security-Policy`를 붙인다(같은 사이트·Clarity·구글 폰트만 허용, 스타일만 인라인 허용). 같은 정책의 화면 위반 0과 허용 목록 밖 출처 차단을 `tests/browser/smoke/app.smoke.spec.js`, `tests/unit/s133`이 확인한다.
- **재검토**: 새 외부 스크립트·폰트·이미지·연결 출처를 추가할 때 정책을 넓히기 전에 smoke와 운영 화면에서 필요한 출처인지 확인.

## [D-007] ~~개발/배포 분리 수동 구조~~ → 폐기 (D-008로 대체)
- **당시 결정**: `src/` 편집 후 `dist/index.html`에 수동 인라인 반영
- **폐기 이유**: Vite 도입으로 빌드가 자동화됨

## [D-013] 뷰 페르소나 구분 (2026-07-11 확정)
- **결정**: Admin 뷰(구 v1)와 PropertyManager 뷰(구 v2/rsm)를 별도 페르소나로 분리
- **Admin 뷰**: 시스템 장애 모니터링. CommandCenter, HomeAssistant, OperationsPortal. **유지 여부 미결정.**
- **PropertyManager 뷰**: 개별 숙소 상태 파악. RoomStateApp → Dashboard/List/Detail. **현재 활성 개발.**
- **버린 대안**: v1/v2 UI 버전 토글로 같은 앱에서 전환 → 페르소나가 다른 것이라 구분이 맞음

---

## 새 결정 추가 템플릿
```
## [D-XXX] 제목
- **결정**:
- **이유**:
- **버린 대안**:
- **재검토 시점**:
```
