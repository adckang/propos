# PROPOS 유지보수 구조 개선 계획

> 작성: 2026-12-21 (Asia/Seoul) · 상태: MP-0 완료, MP-1 측정 결과 기록 중([6절](#mp-results)). 다음은 MP-2 청소 "배정됨"의 뜻([MP-Q1](#mp-open))  
> 목적: AI와 함께 PROPOS를 고쳐 나갈 때 ① 바꿀 곳을 빨리 찾고 ② 기존 기능을 깨지 않게, 봇 다섯을 기준으로 코드의 경계를 정리한다. 정리 전후는 같은 스크립트로 재 비교한다  
> 정본 관계: 봇·하위 기능·인터페이스·경계 규약은 [봇 지도](../documentation_traceability.md), 봇 이름과 봇마다 대신하는 일은 [actor_ui_scenarios.md 2.5절](../actor_ui_scenarios.md#virtual-actors), 대체율은 [field_manager_replacement.md](../field_manager_replacement.md). 이 문서는 **할 일·진행·측정**만 갖는다. 경위는 커밋 메시지에  
> 상위 문서: [design_overview.md](../design_overview.md) · 검색 키워드: `MP-` `구조 관찰 지표` `효과 측정` `규칙이 적힌 자리` `규칙 보호`

---

<a id="mp-why"></a>

## 1. 왜 하나

새 AI 세션이 PROPOS를 고칠 때 먼저 막히는 곳은 "이 규칙의 뜻을 어디서 정하나"다. 예를 들어 청소가 "배정됐나"를 묻는 곳은 네 곳이고, 곳마다 조건이 조금씩 다르다. 취소된 청소를 미배정으로 세는 곳도 있고 빼는 곳도 있으며, 퇴실이 사라진 청소를 빼는 곳도 있다([MP-Q1](#mp-open)). 이 뜻을 바꾸는 요청이 오면 네 곳을 같은 방향으로 고쳐야 한다. 그런데 한 곳을 빠뜨려도 시험은 모두 통과할 수 있다. 반대로 한 파일 안에 모여 있는 규칙은 값 하나를 바꾸면 끝나므로 구조를 바꿀 까닭이 없다. 이 계획은 앞의 경우처럼 실제로 뜻이 흩어진 곳만 다룬다.

| 목표 | 확인 방법 |
| --- | --- |
| 규칙마다 책임 봇, 정본(규칙의 뜻을 정하는 곳), 보호 장치(정본을 따라 지키는 곳)가 있다 | 봇 지도 4절·[3.3 경계 규약](../documentation_traceability.md#boundaries)·[3.4 여러 곳에 적힌 규칙](../documentation_traceability.md#rule-owners) |
| 봇끼리 허용된 인터페이스로만 협업한다 | 합의한 구체적 규칙의 시험(MP-3). [구조 관찰 지표](#mp-baseline)는 비교용이고 실패 조건이 아니다 |
| 기존 기능을 깨지 않는다 | 전체 시험과 시나리오 시험 |
| 규칙 하나를 바꿀 때 고칠 코드 자리가 적고, 남은 자리는 시험이 지킨다 | [효과 측정](#mp-measure) — 같은 스크립트와 변형 검사를 정리 전후 커밋에 돌린다 |

<a id="mp-principles"></a>

## 2. 원칙과 근거

### 2.1 정한 원칙 (2026-12-21 사용자와 합의)

- 액터는 두 종류다. 사람은 화면에서 일을 시작하고, 봇은 시각·사건·맡긴 요청으로 깨어나 백엔드에서 일한다. 봇은 "다음에 무엇을 할지"(정책)를 정한다.
- 업무 객체(숙소·예약·청소 작업 등)는 항상 지켜야 할 규칙과 데이터를 가진다. 함수·클래스·DB 제약 중 그 규칙에 맞는 모양으로 만든다. 운영자와 작업봇은 같은 배정 기능을 쓴다.
- 업무는 사건·정책·명령·업무 객체·바깥·보기의 여섯 가지 말로 적는다(Event Storming의 용어). 코드는 캡슐화한다. 내부는 숨기고 공개된 함수로만 쓴다.
- 금지하는 것은 셋이다. 남의 내부를 건드리는 것, 같은 규칙을 여러 곳에서 따로 판단하는 것, 허락 없이 데이터를 바꾸는 것. 다른 봇의 공개 함수를 부르는 것은 괜찮다. Pi와 서버는 기록을 남기면서 주고받는다.
- 뜻을 먼저 정하고, 코드를 합치는 일은 그다음에 한다(MP-2 → MP-4).
- 구조를 바꿀 때는 방안을 제안하고, 사용자가 고르면, 그때 구현한다. 한 번에 다시 쓰지 않는다.
- 대체율 계산 방식(빈도·시간·등급, 코드·운영·실물)은 그대로 둔다.
- 유지보수를 개선하는 일에도 최소 변경을 지킨다. 맞는 문서가 있으면 거기에 적는다. 모듈은 책임을 나눠야 할 때만 만든다. 실패 조건은 합의한 구체적 규칙만 둔다. 리팩터링은 문제가 확인된 영역부터 한다([MP-Q3](#mp-open), 2026-12-21 사용자 확정).
- 효과는 결정적으로 잰다. 같은 커밋이면 언제 돌려도 같은 숫자가 나오는 스크립트·정해 둔 글자 모양·변형 검사로 잰다. AI 세션을 돌려 비교하는 실험은 하지 않는다 — 비용이 들고 같은 조건에서도 결과가 달라진다([MP-Q2](#mp-open), 2026-12-21 사용자 결정). 측정을 위해 따로 유지보수해야 하는 장치(범용 규칙 장부, 문서 해석기)는 만들지 않는다.

### 2.2 근거

| 이 계획에서 하는 일 | 근거 | 한계 |
| --- | --- | --- |
| 합의한 규칙은 문서에만 두지 않고 시험·검사 도구로 강제한다(MP-3). 구조 숫자는 관찰한다(3.1) | OpenAI 하네스 엔지니어링(2026-02): 지시 파일은 짧은 지도로 두고, 규칙은 맞춤 린터와 구조 시험으로 강제한다. Böckeler(2026-04): 미리 주는 안내와 사후에 잡아내는 검사를 함께 둔다 | 사례 보고 |
| 시험 통과만 믿지 않는다 | NITR: 수정의 13.3%가 시험은 통과했지만 구조 검사에서 실패했다 | C++ 21건, 표본이 작다 |
| 모든 시험이 통과하는 상태를 지킨다 | SWE-Maintain: 유지보수 점수가 5.6%p 떨어졌다. 하지만 모든 시험이 통과한 상태에서는 차이가 없었다(+2.3, 95% 신뢰구간이 0을 포함). 논문 결론은 "부채는 주로 실패한 채 남은 시험에 있다" | 벤치마크 과제 기준 |
| 리팩터링 전에 계획을 세운다 | CodeTaste(ICML 2026): 무엇을 고칠지 정해 주지 않은 과제에서, AI가 고른 리팩터링이 사람의 선택과 일치한 비율은 7.9%였다. 계획 단계를 따로 두면 15.1%로 거의 두 배가 됐다 | 발표 자료의 수치는 모델 하나(GPT-5.2) 기준 |
| 문서 길이를 줄이는 것보다, 필요할 때 읽히게 한다 | Evaluating AGENTS.md: 지시 문서의 길이와 성공률은 관계가 없었다 | 파이썬 저장소 12개 |
| 중복을 계속 치운다 | GitClear 2025: 복사·붙여넣기 줄이 8.3%에서 12.3%로 늘었고, 옮긴 줄(리팩터링의 지표)은 약 25%에서 10% 미만으로 줄었다 | 관측된 상관관계 |
| 경계를 느슨하게, 변경을 작게 | DORA 2025: AI는 이미 있는 강점과 약점을 키운다. 느슨한 결합과 작은 배치가 효과를 키운다 | 설문 기반 상관관계, 인과가 아니다 |
| 합격·불합격 신호(시험)를 준다 | Claude Code 공식 가이드 | — |
| 변형 검사로 시험이 결함을 가려내는지 본다. 100%를 목표로 삼지는 않는다 | Just et al., FSE 2014: 변형 검사의 결과는 실제 결함을 찾는 능력과 관계가 있다 | — |

**증거가 약한 것.** 모듈로 나누는 것 자체가 AI의 코드 생성을 낫게 한다는 증거는 약하다(Revisiting Modularity, EMNLP 2024 Findings). OOP나 "깊은 모듈"이 AI에게 유리하다는 통제 연구는 찾지 못했다. Event Storming 용어를 고른 것도 근거가 아니라 판단이다. 그래서 정리 전후를 숫자로 비교하되, 그 숫자가 AI의 유지보수 성능을 직접 재는 것은 아니라는 한계를 함께 적는다([4절](#mp-measure)). 타입 제약 생성 연구(PLDI 2025)는 코드를 생성하는 도중에 제약을 거는 기법이다. 그래서 TypeScript를 도입하는 효과로 넓혀 읽지 않는다.

**출처.** [OpenAI — Harness engineering](https://openai.com/index/harness-engineering/) · [Böckeler — Harness engineering (martinfowler.com)](https://martinfowler.com/articles/harness-engineering.html) · [NITR (arXiv 2603.27745)](https://arxiv.org/abs/2603.27745) · [SWE-Maintain (arXiv 2610.14768)](https://arxiv.org/abs/2610.14768) · [CodeTaste (ICML 2026)](https://proceedings.mlr.press/v306/thillen26a.html) · [Evaluating AGENTS.md (arXiv 2602.11988)](https://arxiv.org/abs/2602.11988) · [GitClear 2025 (DevClass 기사)](https://www.devclass.com/ai-ml/2025/02/20/ai-is-eroding-code-quality-states-new-in-depth-report/1626250) · [DORA 2025](https://dora.dev/dora-report-2025/) · [Claude Code Best practices](https://code.claude.com/docs/en/best-practices) · [Just et al. FSE 2014](https://homes.cs.washington.edu/~mernst/pubs/mutation-effectiveness-fse2014-abstract.html) · [Revisiting Modularity (arXiv 2407.11406)](https://arxiv.org/abs/2407.11406) · [Type-Constrained Code Generation (arXiv 2504.09246)](https://arxiv.org/abs/2504.09246)

<a id="mp-phases"></a>

## 3. 단계

| 단계 | 하는 일 | 끝난 기준 | 상태 |
| --- | --- | --- | --- |
| MP-0 | 이 계획 문서 | 문서와 등록 | 완료 · 2026-12-21 |
| MP-1 | 정리 전 모습을 잰다 — 구조 관찰 지표, 규칙이 적힌 자리, 규칙 보호(변형 검사) | 커밋 `21987a7`의 숫자와 변형 결과가 [6절](#mp-results)에 있다(세는 도구는 s187이 지킨다) | 관찰 지표 기록 완료 · 변형 결과 기록 중 |
| MP-2 | 청소 "배정됨"의 뜻을 정하고, 기획(문서)과 구현을 대조한다 | 질문 넷의 뜻과 정본이 정해진다([MP-Q1](#mp-open)) | 대기 |
| MP-3 | MP-2에서 정한 뜻을 시험으로 지킨다. 실패 조건으로 올리는 것은 사용자와 합의한 구체적 규칙만, 하나씩. 봇 지도에 없는 파일을 모두 분류하지 않는다 — 문제가 확인된 경계부터. 출발점은 [6.2절](#mp-protect)에서 바꿔도 시험이 못 잡은 자리 | 정한 뜻마다 시험이 있다. 변형 검사에서 살아남은 변형은 이유를 설명할 수 있다 | 대기 |
| MP-4 | 청소 배정 리팩터링: 방안 제안 → 사용자 선택 → 구현 | 정한 뜻마다 정본이 한 곳이고, 모든 시험이 통과한다. 구조 관찰 지표는 비교만 하고 목표로 삼지 않는다 | 대기 |
| MP-5 | MP-4 뒤에 같은 스크립트와 같은 변형 검사로 다시 잰다 | [6절](#mp-results)에 한 줄 | 대기 |
| MP-6 | AI가 문서를 찾는 길을 고친다. 예: 결정 기록은 관련 작업을 할 때만 읽히게 한다 | 항상 읽히는 맥락의 줄 수가 줄고, 기존 규칙 시험은 통과한다 | 대기. 지시 파일을 바꾸므로 사용자 확인을 받는다 |
| MP-7 | 다른 규칙·봇으로 넓힐지는 MP-5 결과를 보고 정한다. 넓히면 그 규칙을 봇 지도 3.4절에 올리고 같은 방식으로 잰다 | — | 대기 |

MP-6 출발점(2026-12-21): 매 세션 항상 읽히는 맥락은 `CLAUDE.md` 78줄과 `.claude/rules/decisions.md` 334줄, 합쳐 412줄(약 94KB)이다. `CLAUDE.md`의 절대 규칙은 이미 [s166](../tests/contract/s166.code-rules.test.js)이 강제한다.

<a id="mp-baseline"></a>

### 3.1 구조 관찰 지표 (MP-1)

봇 영역끼리 서로의 안을 얼마나 건드리는지 세 가지로 센다. **관찰용이다. 숫자가 늘어도 시험은 실패하지 않는다.**

| 종류 | 세는 것 | 무엇의 후보인가 | 2026-12-21 |
| --- | --- | --- | --- |
| 봇 영역끼리 직접 부르기 | 한 봇 영역의 코드 파일이 다른 봇 영역의 코드 파일을 import 하는 곳. 봇 영역은 봇 지도 4절의 코드 칸에서 읽는다. 공통 기반(REC·AUTH·ALR·CLK)을 거치는 것과, 두 영역이 함께 가진 파일 사이의 import는 세지 않는다 | 남의 내부를 건드리는 곳 | 15 |
| 청소 작업 상태 값을 직접 해석하는 파일 | `src/`·`server/`·`api/`에서 청소 작업에만 쓰는 상태 글자(`ASSIGNED`·`ESCALATED`·`NOTIFYING_*`·`BULK_REMINDED`)가 따옴표째 나오는 파일. `PENDING`·`COMPLETED`·`CANCELLED`는 다른 기록도 쓰는 글자라 세지 않는다 | 같은 규칙을 여러 곳에서 따로 판단하는 곳 | 24 |
| 표에 직접 쓰는 곳 | SQL의 `INSERT INTO`·`UPDATE`·`DELETE FROM`으로 [ERD](../myPlantUML/propos-db-erd-full.uml)에 있는 표에 쓰는 (표, 파일) 쌍 | 허락 없는 데이터 변경 | 36 (그중 `cleaning_jobs`는 7개 파일) |

- 실패 조건으로 쓰지 않는 까닭은 두 가지다.
  - 센 것은 위반이 아니라 후보다. 다른 봇의 공개 함수를 부르는 것은 허용된다(2.1). 그런데 늘어날 때마다 실패시키면 AI가 시험을 통과하려고 쓸모없는 중간 함수를 만들 수 있다.
  - 숫자를 줄이는 것도 목표가 아니다. 여러 일을 한 파일에 합치면 숫자는 줄지만 유지보수는 나빠진다.
- 쓰는 곳은 두 군데다. 정리 전후를 잴 때([4절](#mp-measure))와 리팩터링 방안을 비교할 때, `node scripts/check-structure.mjs`로 2026-12-21 기록([tests/structure-baseline.json](../tests/structure-baseline.json))과 비교한다. s187은 도구가 맞게 세는지만 지킨다.
- 실패 조건은 사용자와 합의한 구체적 규칙만, 하나씩 시험으로 둔다(MP-3).
- 직접 부르기 15곳을 2026-12-21에 읽어 보니 성격이 달랐다. 공통 기반에 있어야 할 도구가 봇 영역에 있는 곳이 8곳, 다른 봇에게 정당하게 묻는 곳이 6곳, 인터페이스 표와 어긋나는 곳이 1곳(`_icalSync.js` → `_dispatch.js`)이었다.
- 한계: 글자 모양으로 찾는다. 그래서 주석 속 글자도 센다(2026-12-21 기준으로 주석에서만 잡힌 파일은 0개). 아래는 못 본다.
  - 함수 인자나 DB 표를 거쳐 생기는 결합
  - 변수로 만든 SQL 표 이름
  - DB 함수를 거친 쓰기. 배정 이력 표는 `record_cleaning_assignment_history()`로 쓰므로 세지 않는다

  봇 지도 4절에 없는 코드 파일은 어느 영역에도 속하지 않으므로 "직접 부르기"에서 세지 않는다. 2026-12-21 기준으로 234개 중 100개이고, 화면·진입점·v1 데모가 대부분이다. 이 파일들을 모두 분류하지는 않는다(MP-3).

<a id="mp-measure"></a>

## 4. 효과 측정

**방식.** 정리 전 커밋 `21987a7`(이 계획의 문서·도구가 들어가기 전)과 정리 후 커밋에 **같은 스크립트를 돌려** 숫자를 비교한다. 같은 커밋이면 언제 누가 돌려도 같은 숫자다. AI 세션을 돌리는 실험은 하지 않는다([MP-Q2](#mp-open)).

| 무엇을 | 어떻게 | 무엇을 보나 |
| --- | --- | --- |
| 구조 관찰 지표 세 가지 | `node scripts/check-structure.mjs`. 다른 커밋은 `git archive <커밋> \| tar -x -C <폴더>`로 풀고 `--root <폴더>`를 붙인다 | [3.1절](#mp-baseline) |
| 같은 규칙이 적힌 자리 | 같은 명령(`--list`를 붙이면 파일:줄까지). 봇 지도 [3.4절](../documentation_traceability.md#rule-owners)의 규칙마다 정해 둔 글자 모양으로 코드·시험·문서를 따로 센다 | 코드에서 정본 밖에 같은 뜻을 적은 자리가 줄었나 |
| 규칙 보호 | 변형 검사. 같은 뜻이 적힌 코드 자리를 한 곳씩 바꾸고 `npm test`와 `npm run test:integration`을 돌려 어느 시험이 실패하는지 본다 | 바꿔도 시험이 못 잡는 자리 — 규칙을 고칠 때 빠뜨려도 모르는 곳 |

- 코드·시험·문서는 더하지 않는다. 시험은 정본과 따로 기대값을 적어야 정본이 틀렸을 때 잡는다. 운영 문서도 운영자가 읽을 기준값을 적어야 할 수 있다. 정본 하나로 모으는 것은 코드 쪽 일이다.
- 숫자가 늘거나 문서와 어긋나도 시험은 실패하지 않는다(관찰용). 실패 조건은 합의한 구체적 규칙에만 둔다(MP-3).
- 변형 검사는 한 자리에 3분쯤 걸려서 `npm test`에 넣지 않는다. 저장소 밖 작업 사본(`git worktree`)에서 돌리고 결과를 6절에 적는다. 바꾼 자리와 바꾼 값도 6절에 그대로 적어, 같은 커밋에서 다시 돌릴 수 있게 한다.
- 한계
  - 이 숫자는 구조와 변경 범위를 볼 뿐이다. 사람이나 AI가 실제로 더 빨리, 덜 틀리게 고치는지를 직접 재지는 않는다.
  - 글자 모양으로 찾으므로 다르게 적은 곳(예: 12시간을 `43200000`으로)은 놓친다.
  - 변형 검사는 그 자리를 바꿨을 때 시험이 실패하는지만 본다. 시험이 기대하는 뜻이 맞는지는 보지 않는다.

<a id="mp-open"></a>

## 5. 정할 것

| 번호 | 정할 것 | 추천 | 상태 |
| --- | --- | --- | --- |
| MP-Q1 | **청소 "배정됨"의 뜻.** 기본 정의는 네 곳이 같다(`ASSIGNED`·`COMPLETED`). 하지만 묻는 질문이 다르다. ① 지금 배정됐나: Pi로 보내는 일정. ② 시작 시각에 미배정이었나: `_problems.js`. 취소는 미배정으로 세고, 퇴실이 사라진 청소는 뺀다. ③ 체크인 12시간 전부터 언제까지 비어 있었나: 배정 이력. ④ 기간 배정률: 취소는 뺀다. ①~③은 작업봇, ④는 레포트봇의 일이다. 덧붙여, `_problems.js` 주석은 "상태 이력이 없어 점검할 때의 상태로 판단한다"고 적혀 있다. 하지만 배정 이력 표(`cleaning_assignment_history`)는 이미 있다. 봇 지도 [BND-01](../documentation_traceability.md#bnd-01)의 판정 줄은 "세 곳"으로 적혀 있다 | MP-2에서 질문마다 뜻과 정본을 제안한다 | 대기 |
| MP-Q2 | 효과를 AI 세션 실험으로 잴까 | — | 종료 · 2026-12-21 사용자: 매번 AI를 돌리는 것은 비효율적이고 일관되지 않다. 스크립트·정해 둔 글자 모양·변형 검사로 정확하게 잰다([4절](#mp-measure)) |
| MP-Q3 | 구조 숫자를 실패 조건에서 관찰용으로 바꾼 것, 2.1절의 최소 변경 원칙. 2026-12-21 Codex 검토를 받아 바꿨다 | 그대로 둔다 | 확정 · 2026-12-21 사용자 |

<a id="mp-results"></a>

## 6. 측정 결과

같은 커밋이면 다시 재도 같은 숫자가 나온다. MP-5에서 정리 뒤 커밋을 재면 표마다 줄을 더한다.

### 6.1 구조 관찰 지표와 규칙이 적힌 자리

2026-12-21 정리 전 커밋 `21987a7`을 풀어 현재 관찰 스크립트(`node scripts/check-structure.mjs --root <풀어 둔 폴더>`)로 측정한 값이다.

| 조건 | 구조 지표(직접 부르기·상태 파일·표 쓰기) | 규칙 | 코드(줄·파일) | 시험(줄·파일) | 문서(줄·파일) |
| --- | --- | --- | --- | --- | --- |
| 정리 전 `21987a7` | 15·24·36 | WRK.6.1 | 4·1 | 4·2 | 11·7 |
| 정리 전 `21987a7` | 15·24·36 | WRK.4.1 | 16·11 | 8·5 | 6·5 |

<a id="mp-protect"></a>

### 6.2 규칙 보호 — 변형 검사 (2026-12-21)

커밋 `b6e8b2d`의 작업 사본에서 했다(아래 자리의 코드는 `21987a7`과 같다). 한 자리씩 바꾸고 `npm test`와 `npm run test:integration`을 모두 돌렸다. 바꾸지 않았을 때는 둘 다 모두 통과했다. 바꾼 자리는 6.1절 숫자를 센 글자 모양으로 찾은 코드 자리 전부다. 실패한 시험은 [시험 목록](../tests/tc-registry.yaml)의 id이고, (통합)은 통합 시험이다.

| 번호 | 규칙 | 바꾼 자리 | 바꾼 것 | 실패한 시험 |
| --- | --- | --- | --- | --- |
| H1 | `WRK.6.1` | `server/cleaning/_unassignedAnomalies.js:18` | 12 → 13시간 | **없음** → 경계 시험을 더한 뒤 TC-WRK-CLEANING-UNASSIGNED-DETECTOR-SQL(통합) |
| H2 | `WRK.6.1` | `server/cleaning/_unassignedAnomalies.js:134` | `'12 hours'` → `'13 hours'` | **없음** → 경계 시험을 더한 뒤 TC-WRK-CLEANING-UNASSIGNED-DETECTOR-SQL(통합) |
| H3 | `WRK.6.1` | `server/cleaning/_unassignedAnomalies.js:45·46` | 문구의 12시간 → 13시간 | TC-WRK-CLEANING-UNASSIGNED-DETECTOR · TC-WRK-CLEANING-UNASSIGNED-DETECTOR-SQL(통합) |
| S01 | `WRK.4.1` | `src/data/dataSimulator.js:220` | `COMPLETED`를 뺌 | TC-REC-DATA-SIMULATOR |
| S02 | `WRK.4.1` | `src/infrastructure/cleaningJobRepository.js:38` | `COMPLETED`를 뺌 | **없음** |
| S03 | `WRK.4.1` | `src/infrastructure/cleaningJobRepository.js:67` | `COMPLETED`를 뺌 | **없음** |
| S04 | `WRK.4.1` | `src/infrastructure/cleaningJobRepository.js:94` | `COMPLETED`를 뺌 | **없음** |
| S05 | `WRK.4.1` | `src/domain/futureWeekDomain.js:122` | `COMPLETED`를 뺌 | TC-RPT-FUTURE-WEEK-REPORT |
| S06 | `WRK.4.1` | `src/domain/monitoringReservationDomain.js:80` | `COMPLETED`를 뺌 | **없음** |
| S07 | `WRK.4.1` | `src/domain/cleaningProcessCheckDomain.js:16` | `COMPLETED`를 뺌 | **없음** |
| S08 | `WRK.4.1` | `src/domain/cleaningStatsDomain.js:7` | `COMPLETED`를 뺌 | TC-RPT-SHARED-COMPONENTS · TC-SCH-RESERVATION-HISTORY-TIMELINE |
| S09 | `WRK.4.1` | `server/cleaning/_problems.js:57` | `COMPLETED`를 뺌 | TC-STA-CLEANING-PROBLEMS |
| S10 | `WRK.4.1` | `server/cleaning/_icalSync.js:151` | `COMPLETED`를 뺌 | **없음** |
| S11 | `WRK.4.1` | `server/cleaning/_icalSync.js:153` | `COMPLETED`를 뺌 | **없음** |
| S12 | `WRK.4.1` | `api/cleaning/[...slug].js:603` | `COMPLETED`를 뺌 | TC-WRK-CLEANING-DECLINE |
| S13 | `WRK.4.1` | `api/cleaning/[...slug].js:659` | `COMPLETED`를 뺌 | **없음** |
| S14 | `WRK.4.1` | `src/domain/monthlyCalendarDomain.js:285` | `\|\| … === 'COMPLETED'`를 뺌 | TC-RPT-CALENDAR-DAY-ACTIONS |
| S15 | `WRK.4.1` | `src/data/dataSimulator.js:394` | `\|\| … === 'COMPLETED'`를 뺌 | **없음** |
| S16 | `WRK.4.1` | `src/application/demoReportingService.js:339` | `\|\| … === 'COMPLETED'`를 뺌 | **없음** |

- `WRK.6.1`: 12시간이라는 값을 지키는 시험이 없었다. 기존 시험은 다음 체크인이 10·11시간 뒤라서, 기준이 12시간이든 13시간이든 결과가 같았다. 지킨 것은 알림 문구뿐이었다. 같은 파일 안에서도 상수(발생 시각)와 SQL(후보 고르기)이 12시간을 따로 적는다. 이 규칙은 이미 합의된 규칙(RF-25·DEC-24)이라 경계 시험을 바로 더했다. TC-WRK-CLEANING-UNASSIGNED-DETECTOR-SQL의 세 번째 시험이 체크인까지 12시간 29분 남았을 때는 열지 않는지, 열면 발생 시각이 체크인 12시간 전인지 본다. 상수와 SQL을 각각 11시간과 13시간으로 바꾼 변형 넷을 모두 잡는다.
- `WRK.4.1`: 16곳 중 10곳은 바꿔도 실패하는 시험이 없다. 예를 들어 `cleaningJobRepository.js` 38줄은 레포트 "청소 담당자 배정" 지표의 분자다. 여기서 `COMPLETED`를 빼면 끝난 청소가 배정 실패로 세어지는데도, 이를 잡는 시험이 없다. 뜻이 아직 정해지지 않았으므로([MP-Q1](#mp-open)) 지키는 시험은 MP-2 뒤 MP-3에서 더한다. 이 목록이 MP-3의 출발점이다.
