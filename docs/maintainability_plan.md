# PROPOS 유지보수 구조 개선 계획

> 작성: 2026-12-21 (Asia/Seoul) · 상태: MP-0~MP-6 완료 — MP-5(2026-12-22)는 정리 뒤 커밋을 같은 스크립트·변형 검사로 다시 쟀다. 청소 배정 규칙을 바꿀 때 고칠 코드 자리가 16곳에서 1곳으로 줄었고, 시험이 못 잡는 자리는 10곳에서 2곳(가상 데이터·데모)이 됐다([6.5절](#mp-remeasure)). 같은 날 정본을 작업봇 영역으로 옮겼다([MP-Q5](#mp-open)). MP-7 후보 여섯을 찾았고([3.3절](#mp-candidates)), 그중 하나는 석 달 남아 있던 결함이라 바로 고쳤다. K1(후속 처리 두 벌)부터 정리한다([MP-Q6](#mp-open)). 전체 요청 3시간 넘김을 공용 함수 하나로 모았다([MP-Q7](#mp-open)) — 고칠 코드 자리 2곳→1곳, 화면 쪽에서 살아남던 변형 둘이 이제 잡힌다([3.3절](#mp-candidates)). K2·K3 정리 전을 쟀고, 같은 날 SQL을 공용 조각 하나로·요청 상태 묶음을 정본 모듈 하나로 모았다([MP-Q8](#mp-open)) — 고칠 코드 자리 같은 날 3곳→1곳, 요청 중 4곳→1곳. 정리 뒤를 쟀다 — 스무 변형 중 살아남은 둘(보내기 직전 끝난 청소 확인, 정리 전부터)은 시험을 더해 이제 잡힌다([3.3절](#mp-candidates)). MP-6(2026-12-23): 결정 기록을 목차와 봇 지도 영역별 본문으로 나눠 매 세션 읽히는 맥락이 412줄 → 139줄([MP-Q9](#mp-open)). K7(청소 일정을 만드는 세 곳) 정리 전을 쟀다 — 예약 가져오기가 새 일정을 청소 의무에 잇는지는 어느 시험도 보지 않는다. 같은 날 일정을 만드는 곳을 예약 가져오기 하나로 모으고 정리 뒤를 쟀다 — 고칠 코드 자리 3곳 → 1곳, 살아남던 그 하나는 시험을 더해 이제 잡힌다([3.3절](#mp-candidates)). K8(운영자 Slack 출구)은 Pi와 같이 쓰는 파일 때문에 범위를 서버가 보내는 둘로 좁혔고([MP-Q10](#mp-open)), 정리 전을 쟀다 — 서버 Slack을 보내는 네 곳 중 가리는 곳은 하나이고, 이벤트·기기 알림의 제한 시간은 빼도 잡는 시험이 없다. 같은 날 둘을 서버 출구 하나로 모으고 시험을 더했다 — 서버 Slack 코드 자리 3곳 → 1곳, 정리 뒤 변형 9개를 모두 시험이 잡는다([3.3절](#mp-candidates)). K7 뒤에 찾은 쓰지 않는 iCal 체크아웃 파서 셋은 시험과 함께 지웠다([MP-Q11](#mp-open)). 봇 지도의 남은 △ 연결에서 이상 기준값이 Pi와 서버에 따로 적힌 것(K9)을 더 찾았다 — 서버 쪽만 바꿔도 시험이 모두 통과한다([MP-Q12](#mp-open)). 같은 날 서버가 Pi 감지기의 값을 불러 쓰게 하고(`2eeb9cb`) 정리 뒤를 쟀다 — 기준값 코드 자리 6개 파일 → 3개 파일, 정리 뒤 변형 10개를 모두 시험이 잡는다([3.3절](#mp-candidates)). 여러 파일이 쓰는 표까지 읽어 더 찾은 후보는 없다(남은 K4·K6은 조건부)  
> 목적: AI와 함께 PROPOS를 고쳐 나갈 때 ① 바꿀 곳을 빨리 찾고 ② 기존 기능을 깨지 않게, 봇 다섯을 기준으로 코드의 경계를 정리한다. 정리 전후는 같은 스크립트로 재 비교한다  
> 정본 관계: 봇·하위 기능·인터페이스·경계 규약은 [봇 지도](../documentation_traceability.md), 봇 이름과 봇마다 대신하는 일은 [actor_ui_scenarios.md 2.5절](../actor_ui_scenarios.md#virtual-actors), 대체율은 [field_manager_replacement.md](../field_manager_replacement.md). 이 문서는 **할 일·진행·측정**만 갖는다. 경위는 커밋 메시지에  
> 상위 문서: [design_overview.md](../design_overview.md) · 검색 키워드: `MP-` `구조 관찰 지표` `효과 측정` `규칙이 적힌 자리` `규칙 보호` `배정됨`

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
| MP-1 | 정리 전 모습을 잰다 — 구조 관찰 지표, 규칙이 적힌 자리, 규칙 보호(변형 검사) | 커밋 `21987a7`의 숫자와 변형 결과가 [6절](#mp-results)에 있다(세는 도구는 s187이 지킨다) | 완료 · 2026-12-21 |
| MP-2 | 청소 "배정됨"의 뜻을 정하고, 기획(문서)과 구현을 대조한다 | 질문 넷의 뜻과 정본이 정해진다([MP-Q1](#mp-open)) | 완료 · 2026-12-21 ([3.2절](#mp-assigned)) |
| MP-3 | MP-2에서 정한 뜻을 시험으로 지킨다. 실패 조건으로 올리는 것은 사용자와 합의한 구체적 규칙만, 하나씩. 봇 지도에 없는 파일을 모두 분류하지 않는다 — 문제가 확인된 경계부터. 출발점은 [6.2절](#mp-protect)에서 바꿔도 시험이 못 잡은 자리 | 정한 뜻마다 시험이 있다. 변형 검사에서 살아남은 변형은 이유를 설명할 수 있다 | 완료 · 2026-12-22 (청소 배정 규칙) — ② s188·④ s181 경계 사례(2026-12-21), ① 시험이 없던 자리에 시험(12-22, [6.4절](#mp-protect-mp4)). 살아남은 변형 둘은 가상 데이터·데모라 청소 완료를 만들지 않는다([6.5절](#mp-remeasure)) |
| MP-4 | 청소 배정 리팩터링: 방안 제안 → 사용자 선택 → 구현 | 정한 뜻마다 정본이 한 곳이고, 모든 시험이 통과한다. 구조 관찰 지표는 비교만 하고 목표로 삼지 않는다 | 완료 · 2026-12-22 — 안 쓰는 함수 둘을 지웠다(12-21). 따로 적은 목록 13곳을 공용 값으로 모으고, 청소 통계 API 숫자 칸을 지웠다([MP-Q4](#mp-open), [6.4절](#mp-protect-mp4)) |
| MP-5 | MP-4 뒤에 같은 스크립트와 같은 변형 검사로 다시 잰다 | [6절](#mp-results)에 한 줄 | 완료 · 2026-12-22 — 커밋 `202b502`([6.1절](#mp-results) 표·[6.5절](#mp-remeasure)). 정본은 작업봇 영역으로 옮겼다([MP-Q5](#mp-open)) |
| MP-6 | AI가 문서를 찾는 길을 고친다. 예: 결정 기록은 관련 작업을 할 때만 읽히게 한다 | 항상 읽히는 맥락의 줄 수가 줄고, 기존 규칙 시험은 통과한다 | 완료 · 2026-12-23 — 결정 기록을 목차(`.claude/rules/decisions.md`, 매 세션)와 봇 지도 영역별 본문 파일 넷(`decisions-rpt`·`-rec`·`-auth`·`-base.md`, 그 영역의 파일을 다룰 때)으로 나눴다([MP-Q9](#mp-open)). 항상 읽히는 맥락 412줄(약 94KB) → 139줄(약 17KB). 목차·본문·봇 지도의 대조는 [s191](../tests/contract/s191.decision-rules.test.js) |
| MP-7 | 다른 규칙·봇으로 넓힐지는 MP-5 결과를 보고 정한다. 넓히면 그 규칙을 봇 지도 3.4절에 올리고 같은 방식으로 잰다 | — | 진행 — 2026-12-22 사용자: 후보만 찾아 보고한다. 후보 여섯([3.3절](#mp-candidates)), K1부터([MP-Q6](#mp-open)). 정리 전을 쟀고([3.3절](#mp-candidates)) 넘김을 공용 함수로 모으고(`bdb2289`, [MP-Q7](#mp-open)) 정리 뒤를 쟀다([3.3절](#mp-candidates)). K2·K3 정리 전을 쟀고 같은 날 SQL과 요청 상태 묶음을 모으고(`ef558d6`, [MP-Q8](#mp-open)) 정리 뒤를 쟀다([3.3절](#mp-candidates)). 봇 지도의 ✗ 연결 둘에서 후보 K7·K8을 더 찾았고 둘 다 정리하기로 했다([MP-Q10](#mp-open)). K7 정리 전을 쟀고 일정을 만드는 곳을 예약 가져오기 하나로 모으고(`4a14d0e`) 정리 뒤를 쟀다([3.3절](#mp-candidates)). K8은 범위를 서버가 보내는 둘로 좁혀([MP-Q10](#mp-open)) 정리 전을 쟀고 이벤트·기기 점검 알림을 서버 출구 하나로 모으고(`c503afb`) 정리 뒤를 쟀다([3.3절](#mp-candidates)). K7 뒤에 찾은 쓰지 않는 iCal 체크아웃 파서 셋은 시험과 함께 지웠다([MP-Q11](#mp-open)). 남은 △ 연결에서 이상 기준값 두 벌(K9)을 더 찾았고([MP-Q12](#mp-open)) 정리 전을 재고 서버가 Pi 감지기의 값을 불러 쓰게 하고(`2eeb9cb`) 정리 뒤를 쟀다([3.3절](#mp-candidates)). 여러 파일이 쓰는 표까지 읽어 더 찾은 후보는 없다 — 남은 K4는 요청 단계를 바꿀 때, K6은 보류 |

MP-6 출발점(2026-12-21): 매 세션 항상 읽히는 맥락은 `CLAUDE.md` 78줄과 `.claude/rules/decisions.md` 334줄, 합쳐 412줄(약 94KB)이다. `CLAUDE.md`의 절대 규칙은 이미 [s166](../tests/contract/s166.code-rules.test.js)이 강제한다.

MP-6 결과(2026-12-23): `CLAUDE.md` 78줄(9,410바이트) + 목차 61줄(7,833바이트) = 139줄(17,243바이트). 세는 법: `CLAUDE.md`와, `.claude/rules/`에서 `paths:` 머리말이 없는 파일의 줄 수·바이트 수(머리말이 있는 파일은 그 경로의 파일을 다룰 때만 읽힌다 — [Claude Code 문서](https://code.claude.com/docs/en/memory)). 결정 본문 35개는 원문 글자 그대로 옮겼다. 셸로 파일을 고치면 본문이 자동으로 읽히지 않아서, 목차 머리에 "결정에 닿는 일을 제안·변경하기 전에는 본문 파일을 직접 연다"를 적었다.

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

<a id="mp-assigned"></a>

### 3.2 청소 "배정됨" — 기획과 구현 대조, 결정 (MP-2)

2026-12-21 코드 16곳(6.1절 `WRK.4.1`)과 기획 문서를 대조했다. **기본 뜻은 하나다: 담당자가 정해진 청소 = 상태가 배정 완료(`ASSIGNED`)나 청소 완료(`COMPLETED`).** 실제 숙소에서 배정 완료로 바꾸는 길은 캘린더 배정과 관리자 직접 배정 둘뿐이고, 둘 다 담당자를 함께 넣는다(RF-22). 담당자 없는 배정 완료는 가상 숙소의 옛 데이터뿐이다(D-032). 이 뜻을 쓰는 질문은 넷이다. 같은 날 사용자가 ②·④와 안 쓰는 코드를 추천안대로 정했다.

| 질문 | 맡은 봇 · 쓰는 곳 | 대조할 때 코드 | 기획 | 정한 것 · 지키는 시험 |
| --- | --- | --- | --- | --- |
| ① 지금 담당자가 정해져 있나 | 작업봇 · Pi로 보내는 청소 일정(담당자 미감지 판정 대상), 거절 링크, 절차 점검, 미래 레포트·캘린더, 숙소 상세 | 지금 상태로 본다. 여러 파일이 같은 목록을 따로 적는다 | 같다 | 그대로. 정본은 `ASSIGNED_STATUSES`([cleaningAssignedStatus.js](../src/domain/cleaningAssignedStatus.js), 작업봇 `WRK.4` — [MP-Q5](#mp-open)). 따로 적은 13곳을 이 값으로 모았다(MP-4, [6.4절](#mp-protect-mp4)) |
| ② 청소 시작 시각에 담당자가 없었나 — 문제 기록 | 작업봇 · [`recordUnassignedAtStart()`](../server/cleaning/_problems.js) | 시작 시각이 아니라 점검할 때(아침·저녁, 청소 목록을 열어 두면 1분마다)의 상태로 봤다. 주석은 "상태 이력이 없어서"라고 적었지만 배정 이력은 이미 있었다(RF-25) | 시작 시 미배정은 문제(DEC-08·RF-32), 취소도 미배정(DEC-14·15) | 배정 이력에서 시작 시각까지의 마지막 기록으로 본다. 시작 전 기록이 없으면 미배정. 이력 수집 전 청소는 점검할 때의 상태. [s188](../tests/integration/s188.cleaning-unassigned-at-start-history-sql.test.js) |
| ③ 체크인 12시간 전부터 언제까지 비어 있었나 — 이상 | 작업봇 · [`reconcileCleaningUnassignedAnomalies()`](../server/cleaning/_unassignedAnomalies.js) | 배정 이력으로 본다. 이력의 "배정됨"은 기본 뜻에 담당자가 있는 것까지 본다 | 같다(DEC-24·RF-25) | 그대로. 정본은 배정 이력. [s152](../tests/integration/s152.rf25-cleaning-unassigned-detector-sql.test.js) |
| ④ 지난 기간 배정률 — 레포트 "청소 담당자 배정" | 레포트봇 · [`queryCleaningJobCounts()`](../src/infrastructure/cleaningJobRepository.js) | 취소된 청소를 분모에서 뺐다 | 지표 표는 "취소 제외"였다. 그러나 DEC-14·15는 취소를 문제 1건으로, 미래 레포트는 "수동배정 필요"로 센다(D-017·D-019) | 퇴실이 남은 날 취소한 청소도 미배정으로 센다. 퇴실이 없어진 날은 세지 않는다(DEC-39). [report-architecture.md](report-architecture.md) 지표 7도 고쳤다. [s181](../tests/integration/s181.report-checkout-gone-sql.test.js) |

어긋났던 곳은 셋이다.

- **④ 같은 청소가 화면마다 다르게 보였다.** 운영자가 다음 주 화요일 퇴실 청소를 취소하고 다시 배정하지 않았다. 다음 주 레포트에는 "미배정 1건 · 수동배정 필요"로 보인다. 그 주가 지나면 캘린더 그날 칸에 "청소 미배정(취소)" 문제가 보인다. 그런데 지난주 레포트의 "청소 담당자 배정"은 이 청소를 세지 않았다 — 다른 청소가 모두 배정됐다면 실패 0건이었다.
- **② 시작 뒤에 배정되면 기록이 없었다.** 12시 청소 시작에 담당자가 없었고, 운영자가 14시에 직접 배정했다. 청소 목록을 열어 두지 않았다면 다음 점검은 저녁 22시이고, 그때는 배정돼 있으므로 "청소 시작 시 담당자 없음"이 남지 않았다. 배정 이력에는 12시부터 14시까지 비어 있었다는 기록이 있다.
- **안 쓰는 코드를 시험이 지켰다.** 미래 주간 배정 분류(`classifyCleaningAssignments`, futureWeekDomain.js 122줄의 복사본이 여기 있었다)와 배정 집계(`computeCleaningStats`)는 시험만 불렀다. 실제 미래 레포트·캘린더는 `summarizeFutureCleaning`을 쓴다. 6.2절의 S05를 잡은 시험은 쓰이지 않는 함수를 지킨 것이었다.

정한 것(2026-12-21 사용자, [MP-Q1](#mp-open)):

- **②** 배정 이력으로 판단한다. 버린 안: 점검할 때의 상태 — 시작 뒤 배정이 기록되지 않는다.
- **④** 퇴실이 남은 날 취소한 청소는 미배정으로 센다. 취소가 있던 기간의 배정률이 낮아진다. 버린 안: 취소를 빼기 — 같은 청소가 화면마다 다르게 보인다.
- **안 쓰는 코드**는 지우고 그 시험도 정리했다. 복사본도 함께 없어졌다. 취소 → 수동배정 필요(D-017)는 실제 화면 함수로 s56·s112가 본다. 버린 안: 남겨 두고 복사본만 합치기.

반영하며 코드 리뷰로 더 정한 것(같은 날):

- ② 시작 시각까지의 마지막 기록이 퇴실 의무가 닫힌 기록(퇴실 시각 변경·예약 취소)이면 건너뛰고 그 앞의 기록을 본다. 닫힌 기록은 배정 여부를 말하지 않는다. 운영 DB에 이런 청소가 3건 있었다.
- ② 시작 시각의 상태는 이 청소의 작업 번호가 붙은 기록에서 찾는다(2·3차 리뷰). 오늘 11시 청소가 비어 있는 채로 10시에 체크아웃 시각을 바꾸면 옛 의무가 닫힌다. 11시가 지나 예약 가져오기가 새 의무를 만들어 청소를 잇고, 13시에 배정된다. 새 의무의 기록은 모두 시작 뒤다. 지금 의무만 보면 이력이 없는 옛 청소처럼 지금 상태(배정)로 봐서 남지 않았다. 거꾸로 옛 의무에서 시작 전에 배정되고, 이어진 뒤 취소된 청소는 잘못 남았다. 새 의무가 시작 전에 생기고 청소는 시작 뒤에야 이어지면, 새 의무의 "생김(미배정)" 기록이 옛 의무의 배정을 덮었다. 배정(캘린더·관리자)·취소·의무 잇기는 모두 작업 번호와 함께 이력에 남고, 작업 번호가 없는 기록은 의무가 생기고 닫힌 기록뿐이다. 그래서 작업 번호의 기록만 보고, 이 청소에 이력은 있는데 시작 전 작업 번호 기록이 없으면 그때 미배정이었다고 본다.
- ② 배정 완료인데 담당자가 없는 실제 청소는 시작 때 미배정으로 본다 — 이력의 "배정됨"은 담당자가 있어야 하고(③과 같다), 이력을 처음 모을 때 이런 청소는 미배정으로 옮겨 적었다. 문제 이름("청소 시작 시 담당자 없음")과도 맞다. 관리자 직접 배정·캘린더 배정 모두 담당자를 넣어서(RF-22) 새로 생기지 않고, 운영 DB에도 0건이다.
- ② 이력 수집 전 청소는 지금 상태로 본다. 이력이 아예 없는 청소(퇴실 의무 번호 없음)와, 이력을 처음 모을 때(2026-11-24) 그때 상태를 옮겨 적은 기준선(`MIGRATION_BASELINE`) 하나뿐인 청소다. 기준선은 배정 변경이 아니다 — 처음 고친 규칙은 이것을 이력으로 세어, 운영 DB의 옛 청소 12건을 "시작 때 미배정"으로 봤다(점검 범위인 이틀 밖이라 기록은 생기지 않는다).
- ④ 같은 숙소·같은 날 청소 작업이 둘 이상인 드문 날도 지난 배정률과 지난 캘린더 문제 목록은 작업마다 센다. 둘이 같은 숫자를 보여 준다. 미래 레포트는 그날 작업 하나를 고른다(DEC-05). 1차 리뷰 뒤 지난 기간에도 하루 하나를 고르는 규칙을 넣었다가 되돌렸다 — 2차 리뷰에서 캘린더 문제 목록과 어긋나고, 고르는 작업이 범위 밖이거나 퇴실이 없어진 작업일 때 틀린다는 지적이 나왔다. 운영 DB에 이런 날은 0건이고, 같은 퇴실에 작업이 하나뿐이도록 막은 뒤(DEC-28)로는 새로 생기기 어렵다.
- ④ 예약 기록이 아예 없는 날은 DEC-39대로 퇴실이 남은 날로 본다 — 그날 취소한 청소도 미배정이다. 캘린더 문제 목록도 그렇게 센다.
- 운영 DB(2026-12-21, 읽기 전용): 지난 실제 청소 중 퇴실이 남은 것 32건, 그중 취소 0건 — ④로 지금 화면 숫자는 바뀌지 않는다. 같은 날 작업이 둘 이상인 날과 예약 기록 없는 날의 취소는 0건. 이력이 없는 옛 청소는 14건(②는 지금 상태로 본다). 시작 시각이 지난 실제 청소 34건에서 ②의 판단은 점검할 때의 상태로 본 판단과 모두 같다 — 새로 문제가 되거나 빠지는 청소가 없다.

②의 한계(같은 날 리뷰, 고치지 않음 — 둘 다 운영 0건):

- 캘린더 배정 기록의 시각은 시스템이 배정을 처리한 시각이다. 담당자가 10시 반에 11시 일정을 캘린더에 넣었어도 알림(웹훅)을 놓쳐 11시 20분 동기화에서야 배정되면 시작 때 미배정으로 남는다 — 점검할 때의 상태로 보던 전에는 남지 않았다. ③ 이상도 같은 시각을 쓴다. 운영 원칙("그 스케줄 안에서 기대한 일을 감지·처리했는가")과도 맞다 — 시작 때 시스템은 담당자를 몰랐다.
- 퇴실 의무가 없는 동안의 배정은 이력에 남지 않는다 — 이력은 의무별이고 의무 칸이 필수라, 기록 함수가 의무 없는 배정을 버린다(RF-25). 월간 일괄 작업과 `syncJobs`는 의무 없이 청소를 만들고 예약 가져오기가 나중에 의무를 잇는다. 그 사이에 배정되고 시작 뒤에야 의무가 이어지면 시작 때 미배정으로 남는다(③ 이상도 이 동안의 배정을 모른다). 운영 DB의 의무 없는 실제 청소 15건은 모두 이력 수집 전에 만든 것이고, 의무 잇기 기록 2건은 모두 시작 전이다. 고치려면 이력 표를 바꿔야 해서(DB) 이번 범위 밖이다. 2026-12-23 K7에서 의무 없이 청소를 만들던 두 길을 지워([3.3절](#mp-candidates)) 새 청소는 만들 때부터 의무에 이어진다.

MP-4(2026-12-22 사용자가 방안 선택 — [MP-Q4](#mp-open)): ① 따로 적은 목록을 공용 값으로 모았다. 화면이 읽지 않는 청소 통계 API(`/api/cleaning/stats`)의 숫자 칸(전체·배정·요청중·실패·미배정)은 숫자를 세는 쿼리째 지웠다 — 6.2절 S13 자리다. 둘 다 [6.4절](#mp-protect-mp4).

<a id="mp-candidates"></a>

### 3.3 다른 규칙 후보 (MP-7)

2026-12-22 사용자가 "후보만 찾아 보고"를 골랐다. 청소 상태 글자를 직접 해석하는 21개 파일(3.1절)에서 상태 글자가 나오는 90곳을 읽었다(읽기만). 상태 글자는 열 개(요청 전·1~3순위 요청 중·전체 요청 중·전체 재알림·배정 실패·배정 완료·청소 완료·취소)이고, 코드는 그중 몇 개를 묶은 목록으로 묻는다. 같은 묶음이나 같은 처리를 여러 곳이 따로 적은 것이 아래다.

| 후보 | 뜻 · 책임 봇 | 적힌 곳 | 근거 · 바꾸면 생기는 일 | 추천 순서 |
| --- | --- | --- | --- | --- |
| K1 후속 처리 두 벌 | 보내지 못한 첫 요청 다시 보내기 · 1~3순위 1시간 넘김 · 전체 요청 3시간 뒤 배정 실패(작업봇 `WRK.2`) | 아침·저녁 정기 작업(`api/cron` cleaning-followup, 여덟 단계)과 청소 일정 목록을 열어 두면 1분마다 도는 화면 후속 처리(`api/cleaning` `runFollowupChecks`, 그중 세 단계)가 따로 적는다 | 2026-09 BUG-001(CRITICAL — 1~3순위가 답하지 않은 청소가 전체 요청 직후 배정 실패) 수정이 정기 작업에만 들어가고 화면 쪽에는 석 달 남아 있었다. 2026-12-22 읽다가 찾아 고쳤다(커밋 `a53457b`, [s189](../tests/integration/s189.bulk-escalation-start-sql.test.js)가 두 곳을 지킨다). 그때 코드 리뷰가 찾은 남은 틈(전체 알림 기록 없이 전체 요청 단계에 들어간 청소는 3시간 넘김에 안 걸림)도 두 곳에 같이 있다 — 체크인 12시간 전 미배정 이상이 운영자에게 넘긴다 | 1 — 세 단계를 공용 함수 하나로 모으고 두 곳이 부른다 |
| K2 같은 날 요청 하나 | 담당자 한 명에게 같은 날 요청은 하나만(작업봇 `WRK.2`) | `server/cleaning/_dispatch.js` 237(1~3순위 고르기)·260(전체 요청 대상), `server/cleaning/_initialDelivery.js` 108(보내기 직전 다시 확인) — 같은 SQL 셋 | "같은 날"을 한국 날짜로 바꿀 때(RF-51, 커밋 `f12f102`) 셋을 함께 고쳤다. 하나를 빠뜨리면 1순위 요청은 막히는데 전체 요청은 같은 사람에게 간다 | 2 |
| K3 "요청 중" 묶음 | 담당자를 구하는 중 = 요청 전·1~3순위·전체 요청·재알림 | 들어가는 목록: `src/domain/monthlyCalendarDomain.js` 280. 빼는 목록(배정 완료·청소 완료·배정 실패·취소가 아닌 것): K2의 셋과 `server/cleaning/_initialDelivery.js` 77 | 새 "끝난" 상태가 생기면 빼는 목록 넷을, 새 요청 단계가 생기면 들어가는 목록을 고쳐야 한다. 두 꼴이 섞여 있어 한쪽만 고치기 쉽다 | 2와 함께 |
| K4 요청 단계 묶음 | 1~3순위 / 전체 요청·재알림 | 단계 전환표 `server/cleaning/_dispatch.js` 120. 1~3순위: `api/cleaning` 611(거절 링크)·`server/cleaning/_initialDelivery.js` 207(1시간 넘김). 전체 단계: `api/cleaning` 401·410·614·622, `api/cron` 534·543, `server/cleaning/_workerRequests.js` 8 | 요청 단계를 하나 더하면(예: 4순위·두 번째 재알림) 열 곳 가까이 고친다. 지금 계획된 단계 변경은 없다 | 3 |
| K5 같은 이름 다른 뜻 | — | `src/domain/cleaningProcessCheckDomain.js` 16의 `REQUESTING`은 배정 실패를 넣고 요청 전을 뺀다(요청이 나간 청소 — 칸이 열려 있어야 한다). K3의 `REQUESTING_CLEANING_STATUSES`와 이름이 같다. 미배정·살아 있는 청소(K3 + 배정 실패)는 `src/domain/cleaningCancelDomain.js` 10·`server/cleaning/_calendarAssign.js` 42가 따로 적는다 | "요청 중"을 고치라는 요청을 받은 AI가 이름이 같은 두 목록을 헷갈린다 | K3를 정할 때 이름도 |
| K6 상태를 사람 말로 | — | 청소 관리 표·절차 점검·캘린더 문제 이름·레포트 목록·퇴실 사라짐 알림·청소 시간 변경 알림이 상태마다 문구를 따로 정한다 | 화면마다 다른 말이 의도일 수 있고, 고치면 화면 문구가 바뀐다 | 보류 |
| K7 청소 일정 만들기 세 곳 | 퇴실마다 생긴 청소 의무 → 청소 일정(일정봇 → 작업봇, 봇 지도 `SCH>WRK.2` ✗) | ① 예약 가져오기 `server/cleaning/_icalSync.js` 126 — 청소 의무를 잇고, 의무가 없으면 만들지 않는다 ② 15일 월간 작업 `api/cron` 290 — 같은 예약 캘린더를 따로 받아 다음 달 일정을 만든다 ③ `POST /api/cleaning/jobs` `api/cleaning` 484 — 관리자 전용, 부르는 화면·스크립트가 없다. ②·③은 의무를 잇지 않는다 | 아침 작업은 예약을 먼저 가져오므로(RF-20) ②는 대부분 "이미 있음"으로 건너뛰고, 먼저 만들어도 다음 예약 가져오기가 의무를 잇는다 — 운영 DB의 실제 일정은 옛 레거시 15건(D-032) 말고 모두 이어져 있다(2026-12-23 읽기 전용 조회). 일정을 만드는 규칙을 바꾸면 세 곳을 고쳐야 하고 ②·③을 빠뜨리기 쉽다 — K1과 같은 모양이다 | 4 |
| K8 운영자 알림 출구 | 사람이 판단할 일을 넘긴다(봇 지도 `*>ALR` ✗) | 서버 Slack을 보내는 곳이 둘이다 — `server/cleaning/_slack.js` `postSlack`(청소·정기 작업: 보내기 전 가리기, 할 일 링크, 제한 시간 없음)과 `server/slackNotifier.js`의 셋(이벤트·입실 준비·기기: 가리기 없음, 제한 시간 5·10초, 설정 확인 방법이 서로 다름). Pi는 HA 앱 알림을 따로 보낸다 | 가리기 규칙([error_observability.md 7.4](../error_observability.md#target-masking))은 청소·정기 작업 Slack에만 들어갔다. 지금 셋의 문장은 숙소 이름·이벤트 링크·기기 이름이라 새는 값은 없지만, 새 알림을 어느 쪽에 붙이느냐에 따라 가리기가 달라진다. 그대로 가리면 이벤트 링크(경로 있는 주소)가 지워지므로 링크는 가리기 뒤에 붙여야 한다. Pi 출구는 서버에 닿지 못할 때의 길이라 합칠 대상이 아니다 | 5 |
| K9 이상 기준값 두 벌 | 이상 신호의 기준 — 소음 65dB·3분, 빈방에 기기 가동 30분, 기기 꺼짐 30분. Pi 감지기가 재고 서버가 정본 사건으로 기록한다(봇 지도 `STA>REC.1` △) | Pi 감지기 `src/application/noiseAnomalyDetector.js` 11·12 · `vacantEnergyAnomalyDetector.js` 11 · `deviceOfflineAnomalyDetector.js` 5와 서버 `server/noiseAnomalies.js` 11·12 · `vacantEnergyAnomalies.js` 11 · `deviceOfflineAnomalies.js` 11이 같은 숫자를 따로 적는다. 서버는 Pi가 보낸 기준이 자기 값과 다르면 그 기록을 거절한다. 실내 환경 센서만 서버가 Pi 감지기의 값을 불러 쓴다(`server/guestComplaintAnomalies.js` 3) | 기준을 바꾸라는 요청에 한쪽만 고치면 시험은 통과하고 운영에서 그 이상 기록이 모두 거절된다 — 서버 소음 기준과 서버 시험의 숫자만 65→70으로 바꾸고 돌려 보니 `npm test` 4010개·통합 255개가 모두 통과했다(Pi는 그대로 65를 보낸다). 시험은 두 쪽을 각자 숫자로 고정할 뿐, Pi 감지기가 만든 기록을 서버에 넣어 보는 시험이 없다. 서버가 Pi 감지기의 값을 불러 쓰면 Pi 파일은 바뀌지 않는다 | 6 |

- 한 상태만 비교하는 나머지 자리는 대부분 상태를 바꾸는 자리(배정·취소·되돌리기)이거나 "지금 배정 완료(아직 하지 않은 청소)"를 묻는 자리라 뺐다. 예: 전날 알림은 아직 하지 않은 청소에 보내므로 `ASSIGNED`만 본다.
- 읽다가 고친 것: K1의 결함(위), `monthlyCalendarDomain.js` 주석이 MP-4에서 지운 통계 SQL을 가리키던 것.
- 고르면 그 규칙을 봇 지도 3.4절에 올리고, 4절처럼 정리 전 숫자와 변형 검사를 먼저 잰다.
- K7·K8은 2026-12-23에 더 찾았다 — K1~K3·K5를 정리하고 K4·K6이 조건부로 남은 뒤, 봇 지도 [3.1절](../documentation_traceability.md#interfaces) 판정이 ✗인 두 연결(`SCH>WRK.2`·`*>ALR`)을 읽었다(코드 읽기와 운영 DB 읽기 전용 조회만). 어느 것을 정리할지는 [MP-Q10](#mp-open).
- K9는 같은 날 더 찾았다 — 봇 지도 [3.1절](../documentation_traceability.md#interfaces) 판정이 △인 연결 일곱 중 K8로 정리한 `*>ALR`을 뺀 여섯을 읽었다(코드 읽기와 운영 DB 읽기 전용 조회만). 나머지 다섯은 지금 정리할 후보가 아니다.
  - `WRK>SCH.5` 배정 결과는 다음 전송(아침 8시·밤 10시 정기 작업, 화면을 열 때) 때 Pi에 닿는다. 그날 아침 전송 뒤 청소 시작 전에 배정이 바뀌면 그날 "배정된 청소에 담당자가 보이지 않음" 판정이 빠질 수 있다. 운영 DB의 배정 변경 14건(2026-11-28~12-22) 중 그 사이에 바뀐 것은 0건이다. 당일 수동 배정이 잦아지면 다시 본다.
  - `WRK>SCH.4` 칸을 여는 함수는 하나이고, 부르는 곳마다 여는 때가 다를 뿐이다. `*>REC`는 봇마다 자기 표에 쓴다. `STA>DEV.5`는 입실 준비 [PREP-07](pre-stay-optimization.md#prep-todo)의 일이었다 — 2026-12-23 두 봇으로 나눠 ✓가 됐다(`ad1e2c5`).
  - `REC>RPT` 두 경로는 서로 다른 것을 읽는다. 미래 레포트는 "퇴실 없는 청소"를 브라우저의 예약 목록으로 가리고, 서버는 DB 규칙(`checkoutGoneSql`)으로 가린다. 둘은 예약 기록이 아예 없는 청소에서만 갈리는데, K7 뒤로는 예약 없이 청소가 만들어지지 않는다. 운영 DB에서 앞으로의 실제 청소 중 이런 것은 1건이다(2026-08 생성, 예약 번호·청소 의무 없음, 배정 실패) — 운영 데이터라 고치지 않고 운영자에게 알렸다.
  - 어느 것을 정리할지는 [MP-Q12](#mp-open).
- 같은 날 마지막으로 여러 파일이 쓰는 표를 읽었다(관찰 도구의 "표에 직접 쓰는 곳" — 담당자·알림 기록·캘린더 칸 막기). 셋 다 지금 정리할 후보가 아니다. 봇 지도의 ✗·△ 연결과 여러 파일이 쓰는 표까지 읽어 MP-7에서 더 찾은 후보는 없다 — 남은 K4는 요청 단계를 바꿀 때, K6은 보류.
  - 담당자 표의 "앱 토큰이 죽었다" 표시는 두 곳(발송 실패, 앱 재등록 때 알림 서버 확인)이 같은 조건(그 토큰일 때만 — 남의 살아 있는 토큰을 죽었다고 적으면 번호를 가로챌 수 있다, DEC-09)으로 쓰고, 시험 넷(s25·s26·s33·s137)이 두 곳의 SQL을 그대로 고정한다.
  - 구글 캘린더 칸 막기는 세 곳(일괄 막기, 15일 월간 작업, 취소 뒤 다시 막기)이지만 막을 날을 고르는 규칙은 `cleaningDaysToKeepOpen` 한 곳이고, 세 곳은 "구글에 만들고 DB에 적는" 두 줄을 따로 쓸 뿐이다. 알림 기록 표는 곳마다 다른 단계(첫 요청·재알림·거절·보낸 길)를 적는다.

**K1 정리 전(2026-12-22, 커밋 `ec4498e`).** 규칙 `WRK.2.1`(전체 요청 3시간 뒤 배정 실패)을 봇 지도 [3.4절](../documentation_traceability.md#rule-owners)에 올리고, 관찰 도구에 글자 모양(`INTERVAL '3 hours'`)을 더했다. 코드 2줄(2개 파일)·시험 2줄(2개 파일)·문서 6줄(2개 파일)이다(문서 중 둘은 BUG-001을 고친 기록, 둘은 청소 요청 상태 그림). 두 벌에서 같은 자리 여섯씩을 한 곳씩 바꾸고 `npm test`와 `npm run test:integration`을 돌렸다. 바꾸지 않았을 때는 모두 통과했다.

| 바꾼 것 | 화면 후속 처리 `api/cleaning/[...slug].js` | 정기 작업 `api/cron/[...slug].js` |
| --- | --- | --- |
| 3시간 → 4시간 | 403 — TC-WRK-BULK-ESCALATION-SQL(통합) | 535 — TC-WRK-BULK-ESCALATION-SQL(통합) · TC-WRK-CLEANING-FOLLOWUP-HANDLER · TC-REC-SOURCE-AWARE-DATA-CONTRACT |
| 전체 요청 첫 발송 기준(`tier='BULK'`)을 뺌 | 399 — TC-WRK-BULK-ESCALATION-SQL(통합) | 531 — TC-WRK-BULK-ESCALATION-SQL(통합) · TC-WRK-CLEANING-FOLLOWUP-HANDLER |
| 후보에서 재알림 보낸 청소(`BULK_REMINDED`)를 뺌 | 401 — **없음** | 534 — TC-WRK-CLEANING-FOLLOWUP-HANDLER · TC-SCH-VANISHED-RESERVATIONS-SQL(통합) · TC-REC-REAL-ONLY-SQL(통합) |
| 넘기기 직전 상태 확인을 뺌(그사이 배정된 청소도 넘김) | 410 — **없음** | 543 — TC-WRK-CLEANING-FOLLOWUP-HANDLER |
| 퇴실 확인을 뺌 | 407 — TC-SCH-VANISHED-RESERVATIONS | 540 — TC-SCH-VANISHED-RESERVATIONS · TC-SCH-VANISHED-RESERVATIONS-SQL(통합) · TC-WRK-CLEANING-FOLLOWUP-HANDLER |
| 알림 문구를 바꿈 | 417 — TC-WRK-BULK-ESCALATION-SQL(통합) | 553 — TC-WRK-CLEANING-FOLLOWUP-HANDLER |

- 같은 규칙인데 지키는 정도가 다르다. 정기 작업 쪽은 여섯 모두 잡히고, 화면 쪽은 둘이 살아남는다. 화면 쪽은 이날 s189를 더하기 전에는 퇴실 확인 하나만 잡혔다.
- 2026-12-22 사용자가 [MP-Q7](#mp-open) 추천안 둘을 골랐다. 넘김 한 단계를 `server/cleaning/_dispatch.js`의 `escalateExpiredBulkRequests`로 모으고 두 곳이 부른다(정기 작업의 단계 순서·응답 모양은 그대로, 숙소 설정 읽기·알림이 실패해도 남은 넘김을 계속). 리뷰가 찾은 틈도 닫았다 — 전체 요청에서 요청 기록을 하나도 못 남기면 받을 사람이 없을 때와 같이 바로 배정 실패로 넘긴다.

**K1 정리 뒤(2026-12-22, 커밋 `bdb2289`).** 같은 방법으로 쟀다. 코드 1줄(1개 파일)·시험 2줄(2개 파일)·문서 7줄(2개 파일)이다(문서 하나는 이번에 설계 문서에 더한 줄). 정리 전 여섯 변형을 공용 함수 한 곳에서 다시 하고, 새로 생긴 자리(두 곳의 호출, 실패해도 계속 넘기기, 요청 기록을 못 남긴 전체 요청)도 바꿨다. 바꾸지 않았을 때는 모두 통과했다.

| 바꾼 것 | 자리 | 실패한 시험 |
| --- | --- | --- |
| 3시간 → 4시간 | `_dispatch.js` 336 | TC-WRK-BULK-ESCALATION-SQL(통합) · TC-WRK-CLEANING-FOLLOWUP-HANDLER · TC-REC-SOURCE-AWARE-DATA-CONTRACT |
| 전체 요청 첫 발송 기준(`tier='BULK'`)을 뺌 | 332 | TC-WRK-BULK-ESCALATION-SQL(통합) · TC-WRK-CLEANING-FOLLOWUP-HANDLER |
| 후보에서 재알림 보낸 청소를 뺌 | 334 | TC-WRK-BULK-ESCALATION-SQL(통합) · TC-WRK-CLEANING-FOLLOWUP-HANDLER · TC-SCH-VANISHED-RESERVATIONS-SQL(통합) · TC-REC-REAL-ONLY-SQL(통합) |
| 넘기기 직전 상태 확인을 뺌 | 344 | TC-WRK-BULK-ESCALATION-SQL(통합) · TC-WRK-CLEANING-FOLLOWUP-HANDLER |
| 퇴실 확인을 뺌 | 341 | TC-SCH-VANISHED-RESERVATIONS · TC-SCH-VANISHED-RESERVATIONS-SQL(통합) · TC-WRK-CLEANING-FOLLOWUP-HANDLER |
| 알림 문구를 바꿈 | 351 | TC-WRK-BULK-ESCALATION-SQL(통합) · TC-WRK-CLEANING-FOLLOWUP-HANDLER |
| 숙소 설정 읽기가 실패하면 멈춤 | 349 | TC-WRK-BULK-ESCALATION-SQL(통합) |
| 알림이 실패하면 멈춤 | 353 | TC-WRK-BULK-ESCALATION-SQL(통합) |
| 화면 후속 처리가 부르지 않음 | `api/cleaning` 396 | TC-WRK-BULK-ESCALATION-SQL(통합) · TC-WRK-CLEANING-DELIVERY-RESULTS · TC-WRK-CLEANING-DISPATCH |
| 정기 작업이 넘긴 수를 응답에 더하지 않음 | `api/cron` 528 | TC-WRK-BULK-ESCALATION-SQL(통합) · TC-WRK-CLEANING-FOLLOWUP-HANDLER · TC-SCH-VANISHED-RESERVATIONS-SQL(통합) · TC-REC-REAL-ONLY-SQL(통합) |
| 정기 작업이 부르지 않음 | `api/cron` 528 | TC-WRK-BULK-ESCALATION-SQL(통합) · TC-WRK-CLEANING-FOLLOWUP-HANDLER · TC-WRK-CLEANING-DELIVERY-RESULTS · TC-REC-SOURCE-AWARE-DATA-CONTRACT · TC-WRK-CLEANING-FCM-PUSH · TC-SCH-VANISHED-RESERVATIONS-SQL(통합) · TC-REC-REAL-ONLY-SQL(통합) |
| 요청 기록을 못 남겨도 "요청 중"으로 둠(받을 수 있는 사람 수로 판단) | `_dispatch.js` 290 | TC-WRK-CLEANING-INITIAL-DELIVERY(통합) |
| 요청 기록을 못 남긴 날 앱 연결 없는 담당자가 있으면 배정 실패 알림을 빼먹음 | `_dispatch.js` 301 | **없음** → 시험을 더했다(TC-WRK-CLEANING-INITIAL-DELIVERY, 더한 뒤 이 변형을 잡는다) |
- 정리 전 화면 쪽에서 살아남던 둘(재알림 보낸 청소, 넘기기 직전 상태 확인)이 이제 잡힌다. 넘김이 한 곳이라 두 벌을 맞출 일이 없다.
- 열세 변형 중 처음에 살아남은 것은 하나(새로 쓴 요청 기록 규칙의 알림 조건)였다. 앱이 연결된 담당자와 안 된 담당자가 함께 있는 날 요청 기록을 못 남기면, 앱 연결 확인 줄만 가고 "사람을 구하라"는 배정 실패 줄이 빠진다. 시험을 더해 지금은 잡힌다.

**K2·K3 정리 전(2026-12-22).** 규칙 `WRK.2.2`(같은 날 요청 하나)·`WRK.2.3`("요청 중" = 끝난 네 상태가 아닌 청소)를 봇 지도 [3.4절](../documentation_traceability.md#rule-owners)에 올리고 관찰 도구에 글자 모양을 더했다(같은 날 비교 SQL, 네 상태를 한 줄에 함께 적은 목록). `WRK.2.2`는 코드 3줄(2개 파일)·시험 0·문서 1줄(1개 파일), `WRK.2.3`은 코드 4줄(2개 파일)·시험 0·문서 0이다. 요청 단계를 하나씩 적는 목록은 다섯 곳이다 — 요청 중 여섯(`monthlyCalendarDomain.js` `REQUESTING_CLEANING_STATUSES`), 거기에 배정 실패를 더한 것(`cleaningCancelDomain.js` 취소할 수 있는 상태, `_calendarAssign.js` 캘린더 배정 대상 SQL), 요청 전을 빼고 배정 실패를 더한 것(`cleaningProcessCheckDomain.js` `REQUESTING` — K5), 열 개 전체(`dataSimulator.js` 데이터 검사). 모양이 제각각이라 세지 않고 변형 검사에만 넣었다(DB 상태 제약도 열 개를 적는다). 커밋 `7e18e06`의 작업 사본에서 한 자리씩 바꿨고, 바꾸지 않았을 때는 모두 통과했다.

| 바꾼 것 | `_dispatch.js` 236·237(1~3순위 고르기) | `_dispatch.js` 259·260(전체 요청 대상) | `_initialDelivery.js` 107·108(보내기 직전) |
| --- | --- | --- | --- |
| 같은 날 조건을 뺌(날짜와 무관하게 바쁨) | TC-WRK-SAME-DAY-KOREAN-DATE-SQL · TC-WRK-CLEANING-INITIAL-DELIVERY · TC-SCH-RESERVATION-CHANGES-SQL · TC-SCH-VANISHED-RESERVATIONS-SQL | TC-WRK-SAME-DAY-KOREAN-DATE-SQL · TC-WRK-CLEANING-INITIAL-DELIVERY | 왼쪽과 같은 넷 |
| 한국 날짜 대신 UTC 날짜로 비교 | TC-WRK-SAME-DAY-KOREAN-DATE-SQL | TC-WRK-SAME-DAY-KOREAN-DATE-SQL | TC-WRK-SAME-DAY-KOREAN-DATE-SQL |
| 끝난 상태에서 배정 실패를 뺌 | TC-WRK-SAME-DAY-KOREAN-DATE-SQL | TC-WRK-SAME-DAY-KOREAN-DATE-SQL | TC-WRK-SAME-DAY-KOREAN-DATE-SQL |
| 끝난 상태에서 취소를 뺌 | TC-WRK-SAME-DAY-KOREAN-DATE-SQL | TC-WRK-SAME-DAY-KOREAN-DATE-SQL | TC-WRK-SAME-DAY-KOREAN-DATE-SQL |

(모두 통합 시험.) 나머지 두 자리:

| 바꾼 것 | 자리 | 실패한 시험 |
| --- | --- | --- |
| 보내기 직전 "이미 끝난 청소" 확인에서 배정 실패 또는 취소를 뺌 | `_initialDelivery.js` 77 | **없음**(둘 다) |
| 요청 단계 목록에서 재알림 단계를 뺌 | `monthlyCalendarDomain.js` 282 | TC-RPT-CALENDAR-DAY-ACTIONS |
| 취소할 수 있는 상태에서 재알림 단계를 뺌 | `cleaningCancelDomain.js` 11 | TC-WRK-CANCEL-BUTTON |
| 캘린더 배정 대상 SQL에서 재알림 단계를 뺌 | `_calendarAssign.js` 42 | TC-WRK-CLEANING-CALENDAR-WEBHOOK |
| 절차 점검의 "요청이 나간 청소"에서 재알림 단계를 뺌 | `cleaningProcessCheckDomain.js` 16 | **없음** — 재알림한 청소의 칸이 막혀도 "요청이 나갔는데 칸이 막혀 있어요"가 안 나온다 |
| 데이터 검사의 상태 열 개에서 재알림 단계를 뺌 | `dataSimulator.js` 17 | **없음** — 재알림한 청소를 "상태가 잘못됐습니다"로 잘못 경고한다 |

- 세 곳의 같은 SQL은 한 통합 시험(s140)이 모두 지킨다 — RF-51에서 세 곳을 같이 고치며 만든 시험이다. 다만 새 자리를 하나 더 만들고 그 시험에 넣지 않으면 지켜지지 않는다.
- `_initialDelivery.js` 77이 살아남는 까닭: 보내는 함수는 요청 단계의 청소만 넘겨받는다(`advanceJob`). 그 사이 DB의 청소가 끝났으면 77이 멈추고, 77이 놓쳐도 바로 다음 줄("상태가 바뀜")이 멈춘다. 보내지 않는 것은 같고 수동 발송 화면에 돌려주는 까닭 코드만 달라진다. 보호의 빈틈이 아니라 겹친 확인이다.
- 단계를 하나씩 적는 목록 다섯 중 둘(절차 점검, 데이터 검사)은 재알림 단계를 빠뜨려도 어떤 시험도 실패하지 않는다. 새 요청 단계를 더할 때 빠뜨리기 쉬운 자리다.
- 2026-12-22 사용자가 [MP-Q8](#mp-open) 추천안 셋을 골랐다. 같은 날 SQL은 `server/cleaning/_initialDelivery.js`의 `sameDayRequestSql` 조각 하나를 세 곳이 부르고, 요청 상태 묶음은 `src/domain/cleaningRequestStatus.js` 하나에 둔다(요청 중 여섯·끝난 넷, 나머지는 둘에서 만듦). 절차 점검의 `REQUESTING`은 뜻대로 `REQUEST_SENT_STATUSES`(요청이 나간 청소)가 됐다. 동작·화면 문구는 그대로다. 시험이 없던 두 자리(절차 점검·데이터 검사)에 시험을 더했고, 정리 전 코드에서 재알림 단계를 빼면 둘 다 실패하는 것을 확인했다.

**K2·K3 정리 뒤(2026-12-23, 커밋 `ef558d6`).** 같은 방법으로 쟀다. `WRK.2.2`는 코드 1줄(1개 파일)·시험 0·문서 1줄(1개 파일), `WRK.2.3`은 코드 1줄(1개 파일)·시험 2줄(2개 파일)·문서 0이다 — 시험 2줄 중 하나(s72)는 상태 열 개를 두 줄로 적은 목록의 둘째 줄이 글자 모양에 걸린 것이다. 정리 전 변형을 공용 조각·정본 모듈 한 곳에서 다시 하고, 새로 생긴 자리(조각을 부르는 세 곳, 정본에서 만든 묶음을 쓰는 다섯 곳)도 바꿨다. 바꾸지 않았을 때는 모두 통과했다.

| 바꾼 것 | 자리 | 실패한 시험 |
| --- | --- | --- |
| 같은 날 조건을 뺌(날짜와 무관하게 바쁨) | `_initialDelivery.js` 78(조각) | TC-WRK-SAME-DAY-KOREAN-DATE-SQL · TC-WRK-CLEANING-INITIAL-DELIVERY · TC-SCH-RESERVATION-CHANGES-SQL · TC-SCH-VANISHED-RESERVATIONS-SQL(모두 통합) |
| 한국 날짜 대신 UTC 날짜로 비교 | 78 | TC-WRK-SAME-DAY-KOREAN-DATE-SQL(통합) |
| 조각의 끝난 상태에서 배정 실패를 뺌 | 79 | TC-WRK-SAME-DAY-KOREAN-DATE-SQL(통합) |
| 조각의 끝난 상태에서 취소를 뺌 | 79 | TC-WRK-SAME-DAY-KOREAN-DATE-SQL(통합) |
| 1~3순위 고르기가 조각을 쓰지 않음(늘 안 바쁨) | `_dispatch.js` 233 | TC-WRK-SAME-DAY-KOREAN-DATE-SQL(통합) |
| 전체 요청 대상이 조각을 쓰지 않음 | `_dispatch.js` 249 | TC-WRK-SAME-DAY-KOREAN-DATE-SQL · TC-WRK-CLEANING-INITIAL-DELIVERY(통합) |
| 보내기 직전 다시 확인이 조각을 쓰지 않음 | `_initialDelivery.js` 120 | TC-WRK-SAME-DAY-KOREAN-DATE-SQL · TC-WRK-CLEANING-INITIAL-DELIVERY(통합) |
| 보내기 직전 "이미 끝난 청소" 확인에서 배정 실패 또는 취소를 뺌 | `_initialDelivery.js` 91 | **없음**(둘 다) → 시험을 더했다(TC-WRK-CLEANING-INITIAL-DELIVERY, 더한 뒤 둘 다 잡는다) |
| 정본 요청 중 여섯에서 재알림 단계를 뺌 | `cleaningRequestStatus.js` 13 | TC-WRK-REQUEST-STATUS · TC-RPT-CALENDAR-DAY-ACTIONS · TC-WRK-CANCEL-BUTTON · TC-WRK-CLEANING-CALENDAR-WEBHOOK · TC-WRK-CLEANING-PROCESS-CHECK · TC-REC-DATA-SIMULATOR |
| 정본 끝난 넷에서 배정 실패를 뺌 | 18 | TC-WRK-REQUEST-STATUS · TC-REC-DATA-SIMULATOR · TC-WRK-SAME-DAY-KOREAN-DATE-SQL(통합) |
| 열 개 전체에서 끝난 넷을 뺌 | 21 | TC-WRK-REQUEST-STATUS · TC-REC-DATA-SIMULATOR |
| 아직 담당자가 없는 청소에서 배정 실패를 뺌 | 24 | TC-WRK-REQUEST-STATUS · TC-WRK-CANCEL-BUTTON · TC-WRK-CLEANING-CALENDAR-WEBHOOK |
| 요청이 나간 청소에서 배정 실패를 뺌 | 27 | TC-WRK-REQUEST-STATUS · TC-WRK-CLEANING-PROCESS-CHECK |
| 요청이 나간 청소에 요청 전을 넣음 | 27 | TC-WRK-REQUEST-STATUS |
| 캘린더 칸 동작이 쓰는 묶음에서 재알림 단계를 뺌 | `monthlyCalendarDomain.js` 281 | TC-RPT-CALENDAR-DAY-ACTIONS |
| 취소 버튼이 쓰는 묶음에서 재알림 단계를 뺌 | `cleaningCancelDomain.js` 13 | TC-WRK-CANCEL-BUTTON |
| 캘린더 배정 대상 SQL에서 재알림 단계를 뺌 | `_calendarAssign.js` 43 | TC-WRK-CLEANING-CALENDAR-WEBHOOK |
| 절차 점검이 쓰는 묶음에서 재알림 단계를 뺌 | `cleaningProcessCheckDomain.js` 18 | TC-WRK-CLEANING-PROCESS-CHECK |
| 데이터 검사가 쓰는 묶음에서 재알림 단계를 뺌 | `dataSimulator.js` 17 | TC-REC-DATA-SIMULATOR |

- 고칠 코드 자리가 같은 날 3곳 → 1곳(조각), 요청 중 4곳 → 1곳(정본)이다. 정리 전 어떤 시험도 실패하지 않던 절차 점검·데이터 검사 자리가 이제 잡힌다(정리 커밋에서 더한 시험).
- 스무 변형 중 처음에 살아남은 것은 둘, 보내기 직전 "이미 끝난 청소" 확인이다(정리 전에도 살아남았다 — 위 까닭). 지금 흐름에서는 보내는 함수가 요청 단계의 청소만 넘겨받아(`advanceJob`, 수동 발송도 요청 전만) 바로 다음 줄이 같이 멈춘다. 다만 나중에 끝난 청소를 그대로 넘기는 호출이 생기면 이 줄만 남는다. 끝난 네 상태로 바로 불러도 보내지 않는다는 시험을 더해 지금은 잡힌다.

**K7 정리 전(2026-12-23, 커밋 `d6739f5`).** 규칙 `SCH.3.1`(청소 일정은 청소 의무 하나에 하나 — 예약 가져오기가 만든다)을 봇 지도 [3.4절](../documentation_traceability.md#rule-owners)에 올리고 관찰 도구에 글자 모양을 더했다(일정을 새로 만드는 SQL의 "없으면 만든다" 줄 — 시험이 미리 넣는 데이터는 세지 않는다). 코드 3줄(3개 파일)·시험 0·문서 4줄(4개 파일)이다. 세 곳에서 같은 뜻의 자리를 하나씩 바꿨다. 커밋 `d6739f5`의 작업 사본에서 했고, 바꾸지 않았을 때는 모두 통과했다.

| 바꾼 것 | ① 예약 가져오기 `_icalSync.js` | ② 15일 월간 작업 `api/cron` | ③ 관리자 일괄 등록 `api/cleaning` |
| --- | --- | --- | --- |
| 일정을 만들지 않음 | 재지 않음 | TC-WRK-JOB-DISPATCH-TIME · TC-SCH-MONTHLY-RESERVATION-CONTRACT · TC-SCH-MONTHLY-RESERVATION-SQL(통합) · TC-SCH-CLEANING-DAY-SLOTS-SQL(통합) | TC-WRK-JOB-DISPATCH-TIME |
| 그날 다른 시각의 일정을 보지 않음(퇴실 하나에 일정 둘) | TC-WRK-JOB-DISPATCH-TIME · TC-SCH-CHECKOUT-TIME-CHANGE-SQL(통합) | TC-WRK-JOB-DISPATCH-TIME | TC-WRK-JOB-DISPATCH-TIME |
| 요청 시각이 청소 2주 전이 아니라 "지금" | TC-WRK-JOB-DISPATCH-TIME · TC-SCH-RESERVATION-CHANGES-SQL · TC-SCH-CLEANING-DAY-SLOTS-SQL(통합) | TC-WRK-JOB-DISPATCH-TIME · TC-SCH-MONTHLY-RESERVATION-CONTRACT | TC-WRK-JOB-DISPATCH-TIME |
| 새 일정을 청소 의무에 잇지 않음 | **없음** | 원래 잇지 않는다 | 원래 잇지 않는다 |
| 이미 있던 일정을 지금 의무에 다시 잇지 않음 | TC-WRK-JOB-DISPATCH-TIME · TC-SCH-CHECKOUT-TIME-CHANGE-SQL(통합) | 단계가 없다 | 단계가 없다 |

- ②·③은 시험 파일 하나(s114 — 핸들러를 가짜 DB로 실행)가 주로 지킨다. ③은 부르는 화면·스크립트가 없어 운영에서 닿지 않는다.
- 청소 의무를 잇는 곳은 ①뿐인데, ①이 새 일정에 의무를 넣지 않아도 어느 시험도 실패하지 않는다. 다음 예약 가져오기가 "이미 있음" 길에서 의무가 빈 일정을 잇기 때문에, 시험이 마지막에 보는 상태는 같다. 그 사이(다음 가져오기까지 — 아침·밤, 화면이 열려 있으면 15분)의 배정은 이력에 남지 않는다. 위 "퇴실 의무가 없는 동안" 줄과 같은 빈틈이다. 정리 뒤를 잴 때 시험을 더한다.
- ③의 요청 시각 변형 때 s184(화면이 부르는 예약 가져오기)도 한 번 실패했다. ③과 닿지 않는 시험이고, 그 변형을 둔 채 세 번 다시 돌려 모두 통과해 소음으로 뺐다.
- 2026-12-23 사용자가 [MP-Q10](#mp-open) 추천안을 골랐다 — ②의 일정 만들기 단계와 ③ 주소를 지워 일정을 만드는 곳을 ① 하나로 둔다. 칸 막기·요청 시각 잡기는 그대로다.
- 같은 날 정리했다. 15일 월간 작업은 예약 피드를 받지 않고 일정을 만들지 않는다(아침 작업이 이 단계 전에 예약을 가져온다). `POST /api/cleaning/jobs`는 404다. 월간 Slack 요약에서 "일정 N건 생성"·"일정 생성 실패"가, 응답에서 `jobsCreated`·`jobsFailed`가 빠졌다. 다시 생기지 않게 시험을 더했다 — 월간 작업이 피드를 받지 않고 일정을 만들지 않는다(s114·s28·통합 s158·s71), 지운 주소는 404(s32), 일정을 만드는 곳은 예약 가져오기·백필·시뮬레이션 시드뿐(s114). 정리 전 코드에서 모두 실패하는 것을 확인했다. 월간 작업의 피드 읽기만 보던 s118 두 파일은 지웠다.

**K7 정리 뒤(2026-12-23, 커밋 `4a14d0e`).** 같은 방법으로 쟀다. 코드 1줄(1개 파일)·시험 0·문서 1줄(1개 파일 — 봇 지도의 그 연결 줄이 지운 주소를 적는다)이다. 남은 한 곳(예약 가져오기)에서 정리 전 네 변형을 다시 했다. 바꾸지 않았을 때는 모두 통과했다.

| 바꾼 것 | 자리 | 실패한 시험 |
| --- | --- | --- |
| 그날 다른 시각의 일정을 보지 않음 | `_icalSync.js` 124 | TC-WRK-JOB-DISPATCH-TIME · TC-SCH-CHECKOUT-TIME-CHANGE-SQL(통합) |
| 요청 시각이 청소 2주 전이 아니라 "지금" | 120 | TC-WRK-JOB-DISPATCH-TIME · TC-SCH-RESERVATION-CHANGES-SQL · TC-SCH-CLEANING-DAY-SLOTS-SQL(통합) |
| 새 일정을 청소 의무에 잇지 않음 | 131 | **없음**(정리 전과 같다) → 시험을 더했다(TC-SCH-CLEANING-DAY-SLOTS-SQL, 더한 뒤 잡는다) |
| 이미 있던 일정을 지금 의무에 다시 잇지 않음 | 137 | TC-WRK-JOB-DISPATCH-TIME · TC-SCH-CHECKOUT-TIME-CHANGE-SQL(통합) |

- 고칠 코드 자리가 3곳 → 1곳이다. 월간 작업·일괄 등록 쪽 여섯 변형은 자리가 없어졌다 — 그 길이 다시 생기면 정리 커밋에서 더한 시험(s114·s28·s32·통합 s158·s71)이 실패한다.
- 네 변형 중 살아남은 것은 하나, 새 일정을 의무에 잇지 않는 변형이다(정리 전에도 살아남았다 — 위 까닭). 예약을 가져온 직후 새 일정이 그 퇴실의 청소 의무에 이어졌는지 보는 줄을 s158에 더해 지금은 잡힌다.
- 읽다가 찾은 것: `server/cleaning/_calendar.js`의 `parseCheckoutsFromIcal`(주석은 "월간 배치용")·`parseAllFutureCheckouts`("Gmail 웹훅 즉시 재폴링용")와 둘이 쓰는 `parseIcalCheckouts`는 운영 코드에서 부르는 곳이 없다 — 시험(s28의 파서 묶음, s29)만 부른다. 예약은 `src/domain/room-state/icalParser.js`로 읽는다(예약 가져오기·화면 동기화·백필). 2026-12-23 사용자 확정으로 지웠다([MP-Q11](#mp-open)) — 함수 셋과 그것만 보던 시험 17개(s28의 11개, s29 파일의 6개)를 지우고, 서버·스크립트가 예약 캘린더를 `icalParser.js`로만 읽는지 s114가 지킨다(지우기 전 코드에서 실패를 확인했다).

**K8 정리 전(2026-12-23, 커밋 `86e40c1`).** 규칙 `ALR.1.1`(운영자 Slack은 보내기 전에 가린다 — 보내는 곳마다 챙긴다)을 봇 지도 [3.4절](../documentation_traceability.md#rule-owners)에 올리고 관찰 도구에 글자 모양을 더했다(Slack 웹훅으로 보내는 줄 — 시험은 `fetch`를 가짜로 바꿔 세지 않는다). 코드 4줄(2개 파일)·시험 1줄(1개 파일 — 운영 Slack에 실제로 보내는 live 시험)·문서 25줄(9개 파일 — 어느 출구가 무엇을 보내고 가리는지 적은 줄)이다. 보내는 네 곳에서 같은 뜻의 자리를 하나씩 바꿨다. 커밋 `86e40c1`의 작업 사본에서 했고, 바꾸지 않았을 때는 모두 통과했다.

| 바꾼 것 | ① 청소·정기 작업 `postSlack` | ② 이벤트 `notifyEvent` | ③ 기기 점검 `notifyDeviceAlert` | ④ Pi 입실 준비 `notifyPreparationSafety` |
| --- | --- | --- | --- | --- |
| 가리기를 뺌 | TC-RUNTIME-REQUEST-CONTEXT · TC-RUNTIME-RUNBOOK-LINKS | 원래 가리지 않는다 | 원래 가리지 않는다 | 원래 가리지 않는다 |
| 링크가 사라짐(①은 `할 일:` 링크까지 가림, ②는 이벤트 링크를 뺌) | TC-AUTH-TOKEN-HEALTH · TC-RUNTIME-RUNBOOK-LINKS | TC-DEV-SENSOR-PRECHECK | 링크가 없다 | 링크가 없다 |
| 제한 시간을 뺌(②는 부른 쪽이 준 5초를 넘기지 않음) | 원래 없다 | **없음** | **없음** | **없음** |
| 웹훅 설정이 없을 때를 보내기 실패와 구분하지 않음 | 원래 구분하지 않는다 | 원래 구분하지 않는다 | TC-DEV-HANDOFF-WIRING | 원래 구분하지 않는다 |

- 가리기는 ①에만 있다. ②·③은 서버(`api/events`)가 보내는데도 가리지 않는다. 지금 문장(숙소 이름·정해진 설명·기기 이름·증상·할 일)에는 가릴 값이 없다 — 운영 DB 읽기 전용 조회로 정비 항목 1건·기기 이름 17개·숙소 22개를 가려 봐도 한 글자도 바뀌지 않았다. 다만 ③의 증상·할 일은 점검과 기기 대장이 만든 글이라 오류 원문이 끼면 그대로 나간다.
- ②·③의 제한 시간(5초 — Pi 요청 제한 10초 안에 답한다)을 빼도 잡는 시험이 없다. ③은 어느 시험도 진짜 함수를 부르지 않는다(이벤트 API 시험은 가짜로 바꾼다).
- ④는 Pi에서 돈다(Pi 워처 진입 파일에서 닿는 파일). 여기서 ①을 부르면 서버 전용 로그 모듈까지 Pi 파일이 되어 Pi로 보내는 파일 목록이 늘고(s173 계약이 막는다) 사람이 Pi 파일을 바꿔야 한다. 그래서 2026-12-23 사용자와 범위를 좁혔다 — ②·③만 ①을 거치게 하고 ④는 그대로 둔다([MP-Q10](#mp-open)).
- 같은 날 정리했다. ②·③을 `server/cleaning/_slack.js`로 옮겨 ①을 부르게 하고, ①에 가린 뒤 붙이는 링크(`link`)와 제한 시간(`signal`)을 더했다. 웹훅 주소는 보낼 때 읽는다(③의 "설정 없음" 판단과 같은 때). 제한 시간(②는 부른 쪽의 5초, ③은 5초)·"설정 없음" 답(③은 다시 보내지 않는다)·Slack 문장은 그대로다. 보내기에 실패하면 예외 대신 "못 보냄"을 돌려준다 — 부른 쪽은 전처럼 "전달되지 않음"을 남기고(③은 알림 표시를 되돌려 다음 점검이 다시 보낸다), 원인은 ①이 로그로 남긴다. `slackNotifier.js`에는 ④만 남았다 — Pi로 보내는 파일 목록은 그대로(37개)이고 Pi에 있는 옛 파일도 그대로 돈다. 시험을 더했다 — ②·③의 가리기·링크·제한 시간·"설정 없음"(s173), 서버에서 웹훅으로 보내는 곳은 ①과 ④뿐(s173 계약), ④의 제한 시간(s99). s99 말고는 정리 전 코드에서 실패하는 것을 확인했다(s99는 지금 동작을 지키는 시험이라 정리 전에도 통과하고, 제한 시간을 빼면 실패한다).

**K8 정리 뒤(2026-12-23, 커밋 `c503afb`).** 같은 방법으로 쟀다. 코드 2줄(2개 파일 — 서버 출구 `postSlack`과 Pi 출구 하나)·시험 1줄(live 시험)·문서 25줄(9개 파일)이다. 문서 줄은 줄지 않았다 — 어느 출구가 무엇을 보내는지 적은 줄이라 지우지 않고 고쳐 썼다(봇 지도 그림의 IF-EXT08 이름표는 빠지고 레포트 설계 문서의 파일 목록 한 줄이 늘었다). 정리 전 일곱 변형을 새 자리에서 다시 하고, 출구가 받는 링크·제한 시간을 바꾸는 둘을 더했다. 바꾸지 않았을 때는 모두 통과했다.

| 바꾼 것 | 자리 | 실패한 시험 |
| --- | --- | --- |
| 서버 출구가 가리지 않음(청소·정기 작업·이벤트·기기 모두) | `_slack.js` `postSlack` | TC-RUNTIME-REQUEST-CONTEXT · TC-RUNTIME-RUNBOOK-LINKS |
| `할 일:` 링크까지 가림 | `postSlack` | TC-AUTH-TOKEN-HEALTH · TC-RUNTIME-RUNBOOK-LINKS |
| 이벤트 링크까지 가림(새로 더함) | `postSlack` | TC-DEV-SENSOR-PRECHECK · TC-RUNTIME-REQUEST-CONTEXT |
| 이벤트 알림에 링크가 없음 | `notifyEvent` | TC-DEV-SENSOR-PRECHECK · TC-RUNTIME-REQUEST-CONTEXT |
| 출구가 제한 시간을 넘기지 않음(새로 더함) | `postSlack` | TC-RUNTIME-REQUEST-CONTEXT |
| 이벤트 알림의 제한 시간을 넘기지 않음 | `notifyEvent` | TC-RUNTIME-REQUEST-CONTEXT |
| 기기 알림에 제한 시간이 없음 | `notifyDeviceAlert` | TC-RUNTIME-REQUEST-CONTEXT |
| 기기 알림이 웹훅 설정 없음을 보내기 실패와 구분하지 않음 | `notifyDeviceAlert` | TC-DEV-HANDOFF-WIRING · TC-RUNTIME-REQUEST-CONTEXT |
| Pi 입실 준비 안전 알림에 제한 시간이 없음 | `slackNotifier.js` `notifyPreparationSafety` | TC-DEV-PREPARATION-ADAPTERS |

- 서버 Slack을 보내는 코드 자리가 3곳(`postSlack`·`notifyEvent`·`notifyDeviceAlert`) → 1곳(`postSlack`)이다. 가리기를 빼면 이제 이벤트·기기 알림 시험도 함께 실패한다.
- 정리 전에 살아남던 제한 시간 변형 셋(이벤트·기기·Pi)은 정리 커밋에서 더한 시험(s173·s99)이 잡는다. 살아남은 변형이 없다.

**K9 정리 전(2026-12-23, 커밋 `322f97f`).** 규칙 `STA.4.1`(이상 기준값 — 소음 65dB 초과 3분, 빈방에 기기 가동 30분, 기기 꺼짐 30분)을 봇 지도 [3.4절](../documentation_traceability.md#rule-owners)에 올리고 관찰 도구에 글자 모양을 더했다(기준값 상수를 숫자로 적은 줄과 시험이 숫자로 고정한 줄 — 이름으로 불러 쓰는 줄은 세지 않는다). 코드 8줄(6개 파일 — Pi 감지기 셋, 서버 셋)·시험 4줄(3개 파일)·문서 2줄(2개 파일)이다. 두 쪽에서 같은 자리를 하나씩 바꿨다. 커밋 `322f97f`의 작업 사본에서 했고, 바꾸지 않았을 때는 모두 통과했다.

| 바꾼 것 | Pi 감지기 | 서버 |
| --- | --- | --- |
| 소음 기준 65→70dB | TC-STA-NOISE-DETECTOR | TC-STA-NOISE-DETECTOR · TC-STA-NOISE-DETECTOR-SQL |
| 소음 지속 3→4분 | TC-STA-NOISE-DETECTOR | TC-STA-NOISE-DETECTOR · TC-STA-NOISE-DETECTOR-SQL |
| 빈방 기기 가동 30→45분 | TC-STA-VACANT-ENERGY-DETECTOR | TC-STA-VACANT-ENERGY-DETECTOR · TC-STA-VACANT-ENERGY-DETECTOR-SQL |
| 기기 꺼짐 30→45분 | TC-STA-DEVICE-OFFLINE-DETECTOR | TC-STA-DEVICE-OFFLINE-DETECTOR · TC-STA-DEVICE-OFFLINE-DETECTOR-SQL |
| 서버 소음 기준과 서버 시험의 숫자를 함께 65→70(K9를 찾을 때 한 복사본) | 그대로 65 | **없음** — `npm test` 4010개·통합 255개 통과 |

- 한 자리씩 바꾸면 모두 잡힌다 — 시험이 두 쪽을 각자 숫자로 고정하기 때문이다. 그러나 기준을 바꾸는 일은 그쪽 코드와 그쪽 시험을 함께 바꾸는 일이라, 다른 쪽을 빠뜨려도 시험은 모두 통과한다. Pi 감지기가 만든 기록을 서버에 넣어 보는 시험이 없다 — 이벤트 API 시험은 서버의 이상 처리 함수를 가짜로 바꾸고, 통합 시험은 기준을 숫자로 적은 기록을 넣는다.
- 운영에서 어긋나면(코드로 읽은 것): 서버의 기준 확인은 일반 오류를 던져 이벤트 API가 500으로 답한다(원래 이벤트 줄은 그 전에 저장된다). Pi는 400·422만 "다시 보내도 같은 거절"로 따로 두고 넘어가고, 그 밖의 실패는 대기열 맨 앞에 두고 다시 보낸다([오류·관측 ERR-C07](../error_observability.md)과 같은 규칙). 그래서 그 이상 기록 하나가 뒤의 모든 기록(퇴실·청소·입실 준비·다른 이상)을 막는다. 따로 둔 기록이나 막힌 대기열은 Pi 상태의 숫자로만 보이고 운영자에게 알리지 않는다. 기준값을 한 곳에 두면 코드에서 갈라지지는 않지만, 기준을 바꾼 뒤 Pi 파일을 옮기기 전까지는 서버와 Pi가 다를 수 있다 — 이때 어떻게 답할지는 정리 뒤에 따로 묻는다.
- 같은 날 정리했다. 서버 세 파일(`server/noiseAnomalies.js`·`vacantEnergyAnomalies.js`·`deviceOfflineAnomalies.js`)이 Pi 감지기의 상수를 불러 쓴다 — 실내 환경 센서(`guestComplaintAnomalies.js`)와 같은 방식이다. 서버가 내보내던 같은 이름의 상수는 부르는 곳이 없어 뺐다. Pi 파일·숫자·동작·알림 문구는 그대로이고, Pi로 보내는 파일 목록도 그대로다. 시험을 더했다 — 서버 세 파일이 숫자를 따로 적지 않고 Pi 감지기에서 불러 쓴다(s153·s154·s155 핸들러, 정리 전 코드에서 실패하는 것을 확인), Pi 감지기가 만든 발생 기록이 서버의 기준 확인을 지난다(같은 핸들러 시험에서 가짜 DB로 — `npm test`가 본다 — 와 s153·s154·s155 통합에서 실제 DB로). 리뷰에서 처음 쓴 "숫자를 따로 적지 않는다" 검사의 글자 모양이 상수 이름 가운데에서 걸리지 않는 것을 찾아 고쳤다.

**K9 정리 뒤(2026-12-23, 커밋 `2eeb9cb`).** 같은 방법으로 쟀다. 코드 4줄(3개 파일 — Pi 감지기 셋)·시험 4줄(3개 파일)·문서 2줄(2개 파일)이다. 서버 세 파일은 이름으로 불러 쓰므로 세지 않는다. 정리 전의 Pi 쪽 넷을 다시 하고, 정리를 되돌리는 두 가지(서버가 숫자를 다시 따로 적음, 서버의 기준 확인에 숫자를 직접 씀)를 세 파일마다 더했다. 커밋 `2eeb9cb`의 작업 사본에서 했고, 바꾸지 않았을 때는 모두 통과했다(`npm test` 4016개·통합 258개).

| 바꾼 것 | 자리 | 실패한 시험 |
| --- | --- | --- |
| 소음 기준 65→70dB | Pi `noiseAnomalyDetector.js` | TC-STA-NOISE-DETECTOR · TC-STA-NOISE-DETECTOR-SQL |
| 소음 지속 3→4분 | Pi `noiseAnomalyDetector.js` | TC-STA-NOISE-DETECTOR · TC-STA-NOISE-DETECTOR-SQL |
| 빈방 기기 가동 30→45분 | Pi `vacantEnergyAnomalyDetector.js` | TC-STA-VACANT-ENERGY-DETECTOR · TC-STA-VACANT-ENERGY-DETECTOR-SQL |
| 기기 꺼짐 30→45분 | Pi `deviceOfflineAnomalyDetector.js` | TC-STA-DEVICE-OFFLINE-DETECTOR · TC-STA-DEVICE-OFFLINE-DETECTOR-SQL |
| 서버가 소음 기준을 따로 적음(70dB) | 서버 `noiseAnomalies.js` | TC-STA-NOISE-DETECTOR · TC-STA-NOISE-DETECTOR-SQL |
| 서버가 빈방 기준을 따로 적음(45분) | 서버 `vacantEnergyAnomalies.js` | TC-STA-VACANT-ENERGY-DETECTOR · TC-STA-VACANT-ENERGY-DETECTOR-SQL |
| 서버가 기기 꺼짐 기준을 따로 적음(45분) | 서버 `deviceOfflineAnomalies.js` | TC-STA-DEVICE-OFFLINE-DETECTOR · TC-STA-DEVICE-OFFLINE-DETECTOR-SQL |
| 서버 소음 기준 확인에 숫자를 직접 씀(70) | 서버 `noiseAnomalies.js` | TC-STA-NOISE-DETECTOR · TC-STA-NOISE-DETECTOR-SQL |
| 서버 빈방 기준 확인에 숫자를 직접 씀(45) | 서버 `vacantEnergyAnomalies.js` | TC-STA-VACANT-ENERGY-DETECTOR · TC-STA-VACANT-ENERGY-DETECTOR-SQL |
| 서버 기기 꺼짐 기준 확인에 숫자를 직접 씀(45) | 서버 `deviceOfflineAnomalies.js` | TC-STA-DEVICE-OFFLINE-DETECTOR · TC-STA-DEVICE-OFFLINE-DETECTOR-SQL |

- 기준값 코드 자리가 6개 파일 → 3개 파일(Pi 감지기만)이다. 기준을 바꾸는 일은 Pi 감지기 한 곳과 그 시험을 고치는 일이 됐다.
- Pi 숫자를 바꾸면 이제 통합 시험도 실패한다 — 서버가 Pi 값을 따르므로, 숫자로 적은 기록을 넣는 통합 시험이 거절을 본다. 정리 전에 살아남던 "한쪽만 고침"은 서버 쪽에 숫자가 없어 생기지 않고, 숫자를 다시 적으면(위 여섯) `npm test`만으로도 잡힌다. 살아남은 변형이 없다.
- 남는 것: 기준을 바꾼 뒤 Pi 파일을 옮기기 전까지는 서버와 Pi가 다를 수 있고, 그때 서버는 500으로 답해 Pi 대기열을 막았다(정리 전 두 번째 줄). 코드 자리 문제가 아니라 어긋났을 때 어떻게 답할지의 문제라 따로 물었다 — 2026-12-23 사용자: 그 기록만 따로 둔다. 서버가 422로 답해 Pi는 그 기록만 따로 두고 다음 기록을 보내고, 밤 결산에 `events.write 422 이상 기준이 Pi와 달라요` 한 줄이 붙는다([오류·관측 DEC-41](../error_observability.md#err-todo-rules)). 리뷰에서 그 사이 거절된 닫는 기록·발생 기록 뒤의 한계를 찾았고(Pi 감지기가 서버 답을 기다리는 채로 남는다), 기준을 바꿀 일이 생기면 먼저 정할 일로 [오류·관측 10.1](../error_observability.md#err-todo-now)에 두었다.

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
- 변형 검사는 한 자리에 2~3분쯤 걸려서 `npm test`에 넣지 않는다. 저장소 밖 작업 사본(`git worktree`)에서 돌리고 결과를 6절에 적는다. 바꾼 자리와 바꾼 값도 6절에 그대로 적어, 같은 커밋에서 다시 돌릴 수 있게 한다.
- 작업 사본을 여러 개 동시에 돌리지 않고 차례로 돌린다. 2026-12-22에 넷을 동시에 돌렸더니 통합 시험(PGlite)이 서로 다퉈, 혼자 2분쯤인 통합 시험이 19분쯤 걸렸다.
- 한계
  - 이 숫자는 구조와 변경 범위를 볼 뿐이다. 사람이나 AI가 실제로 더 빨리, 덜 틀리게 고치는지를 직접 재지는 않는다.
  - 글자 모양으로 찾으므로 다르게 적은 곳(예: 12시간을 `43200000`으로)은 놓친다.
  - 변형 검사는 그 자리를 바꿨을 때 시험이 실패하는지만 본다. 시험이 기대하는 뜻이 맞는지는 보지 않는다.

<a id="mp-open"></a>

## 5. 정할 것

| 번호 | 정할 것 | 추천 | 상태 |
| --- | --- | --- | --- |
| MP-Q1 | **청소 "배정됨"의 뜻.** 기본 정의는 네 곳이 같다(`ASSIGNED`·`COMPLETED`). 하지만 묻는 질문이 다르다. ① 지금 배정됐나: Pi로 보내는 일정. ② 시작 시각에 미배정이었나: `_problems.js`. 취소는 미배정으로 세고, 퇴실이 사라진 청소는 뺀다. ③ 체크인 12시간 전부터 언제까지 비어 있었나: 배정 이력. ④ 기간 배정률: 취소는 뺀다. ①~③은 작업봇, ④는 레포트봇의 일이다. 덧붙여, `_problems.js` 주석은 "상태 이력이 없어 점검할 때의 상태로 판단한다"고 적혀 있다. 하지만 배정 이력 표(`cleaning_assignment_history`)는 이미 있다. 봇 지도 [BND-01](../documentation_traceability.md#bnd-01)의 판정 줄은 "세 곳"으로 적혀 있다 | [3.2절](#mp-assigned): ①·③ 그대로, ② 배정 이력으로, ④ 퇴실이 남은 날의 취소는 미배정으로. 안 쓰는 코드는 지운다 | 확정 · 2026-12-21 사용자 — 추천안 모두 |
| MP-Q2 | 효과를 AI 세션 실험으로 잴까 | — | 종료 · 2026-12-21 사용자: 매번 AI를 돌리는 것은 비효율적이고 일관되지 않다. 스크립트·정해 둔 글자 모양·변형 검사로 정확하게 잰다([4절](#mp-measure)) |
| MP-Q3 | 구조 숫자를 실패 조건에서 관찰용으로 바꾼 것, 2.1절의 최소 변경 원칙. 2026-12-21 Codex 검토를 받아 바꿨다 | 그대로 둔다 | 확정 · 2026-12-21 사용자 |
| MP-Q4 | **MP-4 방안.** "배정됨 = 배정 완료·청소 완료" 목록을 코드 13곳(코드 7·SQL 6)이 따로 적는다. 그중 5곳은 바꿔도 실패하는 시험이 없다. 청소 통계 API는 화면이 읽지 않는 숫자 칸을 돌려주는데, 서버·데모·정한 규칙(취소도 미배정)이 서로 다르다 | 전부 공용 값으로 — 코드는 `ASSIGNED_STATUSES`, SQL은 그 값에서 만든 조각. 시험 없는 자리에 시험을 더한다. 숫자 칸은 지운다. 버린 안: 코드만 모으고 SQL은 그대로 / 시험만 더하기 / 숫자 칸을 규칙에 맞춰 남기기 | 확정 · 2026-12-22 사용자 — 추천안 모두 |
| MP-Q5 | **"배정됨" 정본의 자리.** 정본 `ASSIGNED_STATUSES`·`ASSIGNED_STATUSES_SQL`만 든 `cleaningStatsDomain.js`를 봇 지도는 레포트봇(`RPT.1`)에 둔다. 그런데 [BND-01](../documentation_traceability.md#bnd-01)은 배정 여부를 작업봇이 정한다고 약속한다. MP-4 뒤 작업봇 코드 둘이 레포트봇 파일에서 자기 규칙을 읽는다 — 방향이 거꾸로다([6.5절](#mp-remeasure)) | 작업봇 영역(`WRK.4`)으로 옮기고 이름을 뜻에 맞게 바꾼다(예: `cleaningAssignedStatus.js`). 코드 import 10곳·시험 4개·문서 3개를 고친다. Pi 워처가 부르는 `monitoringReservationDomain.js`도 이 파일을 부르지만 아직 Pi에 보내지 않았으므로 지금 옮기는 비용이 가장 적다. 버린 안: 공통 기반(`REC`)으로 — 직접 부르기 숫자는 줄지만 BND-01(주인 = 작업봇)과 어긋난다 / 봇 지도 칸만 옮기기 — 통계라는 파일 이름이 뜻과 어긋난 채 남는다 / 그대로 두기 | 확정 · 2026-12-22 사용자 — 추천안. [cleaningAssignedStatus.js](../src/domain/cleaningAssignedStatus.js)(`WRK.4`) |
| MP-Q6 | **MP-7 어느 후보부터.** [3.3절](#mp-candidates)의 여섯 후보 중 무엇을 정리할까. K1(후속 처리 두 벌)은 실제로 결함이 한쪽에만 남았던 곳이다 | K1부터 — 세 단계를 공용 함수 하나로 모으고 두 곳이 부른다. 그다음 K2·K3(같은 날 요청 하나·요청 중 묶음)를 함께. K4는 단계를 바꿀 일이 생길 때, K6은 보류. 버린 안: 여섯을 한 번에(변경이 커서 리뷰·되돌리기가 어렵다) / 아무것도 안 함(K1처럼 한쪽만 고치는 일이 다시 생긴다) | 확정 · 2026-12-22 사용자 — K1부터. 규칙 `WRK.2.1`로 봇 지도 3.4절에 올리고 정리 전을 쟀다([3.3절](#mp-candidates)) |
| MP-Q7 | **K1 방안.** 전체 요청 3시간 뒤 배정 실패를 정기 작업과 화면 후속 처리가 따로 적는다. 화면 쪽은 변형 둘이 살아남는다([3.3절](#mp-candidates)). 덧붙여 코드 리뷰가 찾은 틈: 전체 담당자에게 보내려다 요청 기록 저장이 모두 실패하면, 아무도 요청을 받지 못했는데 청소는 "요청 중"으로 남고 3시간 넘김에도 걸리지 않는다 — 체크인 12시간 전에야 미배정 이상이 운영자에게 간다 | 넘김 한 단계를 공용 함수 하나로(`server/cleaning/_dispatch.js`). 두 곳이 그것을 부르고, 정기 작업의 단계 순서·응답 모양은 그대로. 알림·숙소 설정 읽기가 실패해도 남은 넘김을 계속한다(지금 화면 쪽과 같다). 틈은 요청 기록을 하나도 못 남기면 바로 배정 실패로 넘긴다 — 받을 수 있는 담당자가 없을 때와 같은 규칙. 버린 안: 세 단계를 통째로 묶기(정기 작업 단계 순서가 바뀌고, 나머지 둘은 이미 공용 함수를 부른다) / 화면 후속 처리 없애기(정기 작업은 하루 두 번이라 넘김이 반나절까지 늦다) / 그대로 두고 시험만 | 확정 · 2026-12-22 사용자 — 추천안 둘 다. 넘김은 `escalateExpiredBulkRequests` 하나, 요청 기록을 못 남긴 전체 요청은 바로 배정 실패([3.3절](#mp-candidates)) |
| MP-Q8 | **K2·K3 방안.** 담당자 한 명에게 같은 날 요청은 하나라는 SQL이 세 곳에 같은 글자로 있고, "요청 중"을 끝난 네 상태를 빼는 꼴로 네 곳·요청 단계를 적는 꼴로 한 곳이 따로 적는다([3.3절](#mp-candidates)). 지금은 통합 시험 하나(s140)가 SQL 셋을 지키지만 새 자리를 만들면 그 시험에도 넣어야 지켜진다. 새 "끝난" 상태가 생기면 빼는 꼴 넷을, 요청 단계를 하나 더하면(4순위·두 번째 재알림) 단계를 하나씩 적는 목록 다섯과 DB 상태 제약을 같이 고쳐야 한다. 그중 하나는 이름이 같은 다른 뜻이다(K5) | ① 같은 날 SQL은 공용 조각 하나(`server/cleaning/_initialDelivery.js`)를 세 곳이 부른다. ② 작업봇 영역에 모듈 하나(`src/domain/cleaningRequestStatus.js`)를 두고 "요청 중" 여섯과 "끝난" 넷을 적고, 나머지 묶음(요청 중 + 배정 실패, 요청이 나간 청소, 열 개 전체)은 그 둘에서 만든다 — 요청 중·끝난이 열 개를 빠짐없이 겹치지 않게 나누는지 DB 상태 제약과 대조하는 시험을 붙인다. 빼는 꼴 넷과 단계를 적는 목록 다섯이 그것을 쓴다. 시험이 없는 두 자리(절차 점검·데이터 검사)에 시험을 더한다. K5의 같은 이름(`cleaningProcessCheckDomain.js` `REQUESTING` — 요청이 나간 청소, 배정 실패 포함)은 뜻대로 이름만 바꾼다. 동작·화면 문구는 그대로. 버린 안: 그대로 두고 시험만(새 자리가 생기면 다시 빠진다) / DB 뷰·함수로(DB 변경) / 열 상태를 속성 표 하나로(단계·끝남·배정 — 지금 질문에 비해 크다) | 확정 · 2026-12-22 사용자 — 추천안 셋(공용 조각 하나로·모듈 하나에서 만들기·뜻대로 이름 바꾸기) |
| MP-Q9 | **MP-6 — 결정 기록을 언제 읽게 할까.** 매 세션 항상 읽히는 맥락은 `CLAUDE.md` 78줄과 `.claude/rules/decisions.md` 334줄, 합쳐 412줄(약 94KB)이다(2026-12-23 다시 셈, 출발점과 같다). 결정 기록 중 약 170줄은 레포트 화면(D-015·D-017~D-030), 약 55줄은 숙소·DB(D-014·D-016·D-031·D-032), 약 40줄은 로그인·운영자 범위(D-033~D-035)다 — 청소 배정 코드를 고칠 때도 셋을 모두 읽는다. Claude Code 공식 문서([memory](https://code.claude.com/docs/en/memory)): 규칙 파일에 `paths:` 머리말이 없으면 `CLAUDE.md`처럼 시작할 때 읽히고, 있으면 그 경로의 파일을 Read·Write·Edit 하거나 `cat`·`head`로 볼 때 읽힌다. 셸로 고치면(`sed -i`) 읽히지 않고, 대화를 줄이면(compaction) 다시 그 파일을 볼 때까지 빠진다. `CLAUDE.md`의 `@` 가져오기는 함께 읽히므로 줄지 않는다. 같은 문서는 `CLAUDE.md`를 200줄 아래로, 일부 코드에만 필요한 지시는 경로 규칙으로 두라고 권한다 | ① 결정 기록을 주제별 규칙 파일 셋(레포트 화면·숙소 DB·로그인 범위)으로 나누고, 각각 `paths:`로 관련 코드·문서에만 붙인다. ② 항상 읽히는 쪽에는 결정마다 한 줄(번호·제목·버린 대안)만 남긴다 — 파일을 열지 않고 대화로 제안할 때도 버린 안을 다시 내지 않게. 기반 결정(D-001~D-013, 대부분 `CLAUDE.md` 코드 규칙과 겹친다)은 이 목록에 둔다. ③ 숫자는 스크립트로 센다 — 항상 읽히는 줄 수(`paths:` 없는 규칙 파일 + `CLAUDE.md`). 기대: 412줄 → 약 130줄. 결정 본문은 지우지 않고 옮기기만 한다. 한계: 셸로 읽고 고치는 작업에서는 경로 규칙이 안 읽힐 수 있다. 버린 안: 그대로 둔다(작업과 무관한 결정을 매번 읽는다) / 결정 기록을 문서 폴더로 옮기고 "필요할 때 읽어라" 한 줄만 둔다(AI가 지시를 따르는지에 달렸다) / `@` 가져오기(맥락이 줄지 않는다) / 지난 결정을 지운다(버린 안을 다시 제안하게 된다) | 확정 · 2026-12-23 사용자 — 추천안. 사용자 보탬: 기존의 목차·가이드 문서(지도 `design_overview.md`, 봇 지도 `documentation_traceability.md`, 문서 계획 `doc_plan.md`)를 기준으로 판단해 정리한다 → 나누는 기준을 봇 지도 4절 "근거 규칙" 칸(어느 봇 줄이 어느 결정을 근거로 적었나)으로, 파일마다 읽히는 경로를 그 줄의 코드 칸으로 정했다. 그래서 셋이 아니라 넷이다 — 레포트봇(RPT), 기록(REC·SCH.1), 권한·기기 접근(AUTH·DEV.1·2·6), 봇 지도 밖 기반(D-001~D-013 중 남은 것). 결과는 MP-6 줄 |
| MP-Q10 | **MP-7 다음 후보 — K7·K8을 정리할까.** [3.3절](#mp-candidates). K7: 청소 일정을 만드는 곳이 셋이고 둘(15일 월간 작업의 일정 만들기, 쓰지 않는 `POST /api/cleaning/jobs`)은 청소 의무를 잇지 않는다 — 지금 실제 피해는 없다. K8: 서버 Slack을 보내는 곳이 둘이고 한쪽만 가린다 | ① K7 — 일정을 만드는 곳을 예약 가져오기 하나로: 월간 작업에서 일정 만들기 단계를 지우고(칸 막기·요청 시각은 그대로) 쓰지 않는 `POST /api/cleaning/jobs`를 지운다. 월간 Slack 요약에서 "일정 N건 생성"·"일정 생성 실패"가 빠진다. 버린 안: 세 곳이 부르는 공용 함수(②·③은 ①과 같은 일을 하는 다른 길일 뿐이라 남길 까닭이 없다) / 그대로(일정에 칸이 늘면 빠뜨린다). ② K8 — 서버 Slack 보내기를 `postSlack` 하나로: `slackNotifier.js`의 셋이 이 함수를 부르게 하고(가리기 뒤에 링크를 붙이는 길을 더함), 각자의 제한 시간·"설정 없음" 답은 그대로 둔다. Slack 문장은 바뀌지 않는다. 버린 안: Pi 출구까지 합치기(서버에 닿지 못할 때의 길) / 그대로(새 알림마다 가리기가 갈린다). 순서: K7 → K8, 하나씩 정리 전·뒤를 잰다 | 확정 · 2026-12-23 사용자 — 추천안 둘 다(K7 한 곳으로 모으기, K8 가리는 쪽 하나로). K7부터 규칙 `SCH.3.1`로 봇 지도 3.4절에 올리고 정리 전을 쟀고, 일정을 만드는 곳을 예약 가져오기 하나로 모았고(`4a14d0e`) 정리 뒤를 쟀다([3.3절](#mp-candidates)). K8은 정리를 시작하며 `slackNotifier.js`가 Pi 워처도 같이 쓰는 파일인 것을 확인했다 — 셋 모두 `postSlack`을 부르게 하면 Pi로 보내는 파일 목록이 늘고 Pi 파일을 사람이 바꿔야 한다. 2026-12-23 사용자 — 서버가 보내는 둘(이벤트·기기 점검)만 `postSlack`을 거치게 하고, Pi의 입실 준비 안전 알림은 그대로 둔다(버린 안: 셋 다 + Pi에 가리기 파일 하나 더 보내기 / K8 하지 않기). 규칙 `ALR.1.1`로 정리 전을 쟀고, 서버가 보내는 둘을 `postSlack`으로 모았고(`c503afb`) 정리 뒤를 쟀다([3.3절](#mp-candidates)) |
| MP-Q11 | **쓰지 않는 iCal 체크아웃 파서를 지울까.** [3.3절](#mp-candidates) K7 정리 뒤에 찾았다. 예약을 읽는 길은 `icalParser.js` 하나인데, `_calendar.js`에 체크아웃만 뽑는 파서 셋(`parseIcalCheckouts`와 그것을 감싼 둘)이 부르는 곳 없이 남아 있고 시험 두 묶음이 그것을 지킨다. 예약 읽기를 고치라는 요청을 받은 AI가 이쪽을 고칠 수 있다 | 지운다 — 함수 셋과 그것만 보는 시험(s28의 파서 묶음, s29 파일과 시험 목록 한 줄). 동작·화면·운영 데이터는 바뀌지 않는다. 버린 안: 그대로 둔다(예약을 읽는 길이 둘로 보인다) | 확정 · 2026-12-23 사용자 — 지운다. 같은 날 지웠다 — 함수 셋, 시험 17개(s28의 파서 묶음 11개, s29 파일 6개와 시험 목록 한 줄). 서버·스크립트가 예약 캘린더를 `icalParser.js`로만 읽는지 지키는 시험을 s114에 더했다 |
| MP-Q12 | **이상 기준값을 한 곳에 둘까(K9).** [3.3절](#mp-candidates). 소음·빈방 기기 가동·기기 꺼짐 기준이 Pi 감지기와 서버에 따로 적혀 있고, 서버는 다르면 기록을 거절한다. 한쪽만 고치면 시험은 통과하고 운영에서 기록이 사라진다 | 서버 세 파일이 Pi 감지기의 값을 불러 쓴다(실내 환경 센서와 같은 방식). Pi 파일과 동작은 바뀌지 않는다. 규칙을 봇 지도 3.4절에 올리고 정리 전·뒤를 잰다. 시험: Pi 감지기가 만든 기록을 그대로 서버에 넣어 받아들이는지 본다. 버린 안: 새 공용 기준 파일(Pi로 보내는 파일이 하나 늘어 사람이 옮겨야 한다) / 그대로 둔다(기준을 바꿀 때 한쪽을 빠뜨리면 그 이상 기록이 모두 거절된다) | 확정 · 2026-12-23 사용자 — 추천안(서버가 Pi 감지기의 값을 불러 쓴다). 규칙 `STA.4.1`로 정리 전을 쟀고, 서버 세 파일이 Pi 감지기의 값을 불러 쓰게 했고(`2eeb9cb`) 정리 뒤를 쟀다([3.3절](#mp-candidates)) |

<a id="mp-results"></a>

## 6. 측정 결과

같은 커밋이면 다시 재도 같은 숫자가 나온다. 정리 뒤 커밋을 다시 재면 6.1절 표에 줄을 더하고, 변형 검사는 절을 새로 둔다(6.5절).

### 6.1 구조 관찰 지표와 규칙이 적힌 자리

2026-12-21 정리 전 커밋 `21987a7`을 풀어 현재 관찰 스크립트(`node scripts/check-structure.mjs --root <풀어 둔 폴더>`)로 측정한 값이다. 정리 뒤 커밋 `202b502`(MP-4 끝)도 같은 방법으로 쟀다(2026-12-22, MP-5 — 읽는 법은 [6.5절](#mp-remeasure)).

| 조건 | 구조 지표(직접 부르기·상태 파일·표 쓰기) | 규칙 | 코드(줄·파일) | 시험(줄·파일) | 문서(줄·파일) |
| --- | --- | --- | --- | --- | --- |
| 정리 전 `21987a7` | 15·24·36 | WRK.6.1 | 4·1 | 4·2 | 11·7 |
| 정리 전 `21987a7` | 15·24·36 | WRK.4.1 | 16·11 | 8·5 | 6·5 |
| 정리 뒤 `202b502` | 19·21·36 | WRK.6.1 | 4·1 | 5·2 | 11·7 |
| 정리 뒤 `202b502` | 19·21·36 | WRK.4.1 | 1·1 | 9·6 | 6·5 |
| K1 정리 전 `ec4498e` | 20·21·36 | WRK.2.1 | 2·2 | 2·2 | 6·2 |
| K1 정리 뒤 `bdb2289` | 20·21·36 | WRK.2.1 | 1·1 | 2·2 | 7·2 |
| K2·K3 정리 전 `7e18e06` | 20·21·36 | WRK.2.2 | 3·2 | 0·0 | 1·1 |
| K2·K3 정리 전 `7e18e06` | 20·21·36 | WRK.2.3 | 4·2 | 0·0 | 0·0 |
| K2·K3 정리 뒤 `ef558d6` | 21·22·36 | WRK.2.2 | 1·1 | 0·0 | 1·1 |
| K2·K3 정리 뒤 `ef558d6` | 21·22·36 | WRK.2.3 | 1·1 | 2·2 | 0·0 |
| K7 정리 전 `d6739f5` | 21·22·36 | SCH.3.1 | 3·3 | 0·0 | 4·4 |
| K7 정리 뒤 `4a14d0e` | 21·22·36 | SCH.3.1 | 1·1 | 0·0 | 1·1 |
| K8 정리 전 `86e40c1` | 21·22·36 | ALR.1.1 | 4·2 | 1·1 | 25·9 |
| K8 정리 뒤 `c503afb` | 21·22·36 | ALR.1.1 | 2·2 | 1·1 | 25·9 |
| K9 정리 전 `322f97f` | 21·22·36 | STA.4.1 | 8·6 | 4·3 | 2·2 |
| K9 정리 뒤 `2eeb9cb` | 21·22·36 | STA.4.1 | 4·3 | 4·3 | 2·2 |
| 입실 준비 나눈 뒤 `ad1e2c5` | 23·22·36 | — | — | — | — |

입실 준비를 두 봇으로 나눈 뒤([PREP-07](pre-stay-optimization.md#prep-todo), 2026-12-23) 직접 부르기 +2는 나눠서 생긴 연결이다 — 상태봇 컨트롤러 → 기기봇 컨트롤러(`STA>DEV.5` 연결 자체)와 기기봇 규칙 → 상태봇의 구간 길이(`PREPARATION_MAX_LEAD_MS`, 120분을 한 곳에 두려고). 나누기 전에는 두 파일이 두 봇 모두의 것이라 세지 않았다.

K2·K3 정리 뒤 구조 지표가 하나씩 는 것은 새 정본 모듈 때문이다 — 직접 부르기 +1(`monthlyCalendarDomain.js` → `cleaningRequestStatus.js`), 상태 파일 +1(그 모듈). `WRK.2.3` 시험 2줄 중 s72 줄은 상태 열 개 목록의 둘째 줄이 글자 모양에 걸린 것이다(관찰은 실패 조건이 아니다).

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
- `WRK.4.1`: 16곳 중 10곳은 바꿔도 실패하는 시험이 없다. 예를 들어 `cleaningJobRepository.js` 38줄은 레포트 "청소 담당자 배정" 지표의 분자다. 여기서 `COMPLETED`를 빼면 끝난 청소가 배정 실패로 세어지는데도, 이를 잡는 시험이 없다. 뜻이 아직 정해지지 않았으므로([MP-Q1](#mp-open)) 지키는 시험은 MP-2 뒤 MP-3에서 더한다. 이 목록이 MP-3의 출발점이다. 그 뒤(같은 날) 결정을 반영했다([3.2절](#mp-assigned)) — 아래 6.3절.

<a id="mp-protect-after"></a>

### 6.3 결정 반영 뒤 변형 검사 (2026-12-21)

[3.2절](#mp-assigned)의 결정과 코드 리뷰 지적을 반영한 작업 트리에서 했다. S05 자리는 쓰이지 않는 함수라 지웠다. 바꾼 자리마다 관련 시험 파일만 돌렸다. 바꾼 열세 곳 모두 시험이 실패했다.

| 번호 | 바꾼 자리 | 바꾼 것 | 실패한 시험 |
| --- | --- | --- | --- |
| A1 | `src/infrastructure/cleaningJobRepository.js:40` (6.2절 S02) | 배정에서 `COMPLETED`를 뺌 | TC-RPT-CHECKOUT-GONE-SQL |
| A2 | `src/infrastructure/cleaningJobRepository.js:69` (S03) | 배정에서 `COMPLETED`를 뺌 | TC-RPT-CHECKOUT-GONE-SQL |
| A3 | `src/infrastructure/cleaningJobRepository.js:96` (S04) | 문제에서 `COMPLETED`를 뺌 | TC-RPT-CHECKOUT-GONE-SQL |
| A4 | `src/infrastructure/cleaningJobRepository.js:39` | 분모에서 취소를 다시 뺌 | TC-RPT-CHECKOUT-GONE-SQL |
| A5 | `src/infrastructure/cleaningJobRepository.js:68` | 분모에서 취소를 다시 뺌 | TC-RPT-CHECKOUT-GONE-SQL |
| A6 | `server/cleaning/_problems.js:69` | 배정 이력을 보지 않고 지금 상태로 | TC-WRK-CLEANING-UNASSIGNED-AT-START-SQL(통합) · TC-STA-CLEANING-PROBLEMS |
| A7 | `server/cleaning/_problems.js:65` | 시작 시각이 아니라 점검 시각까지의 이력 | TC-WRK-CLEANING-UNASSIGNED-AT-START-SQL(통합) · TC-STA-CLEANING-PROBLEMS |
| A8 | `server/cleaning/_problems.js:73` (S09) | 이력 수집 전 청소에서 `COMPLETED`를 뺌 | TC-STA-CLEANING-PROBLEMS |
| A9 | `server/cleaning/_problems.js:65` | 퇴실 의무가 닫힌 기록도 시작 시각의 상태로 봄 | TC-WRK-CLEANING-UNASSIGNED-AT-START-SQL(통합) · TC-STA-CLEANING-PROBLEMS |
| A10 | `server/cleaning/_problems.js:65` | 작업 번호 대신 지금 퇴실 의무의 기록으로 | TC-WRK-CLEANING-UNASSIGNED-AT-START-SQL(통합) · TC-STA-CLEANING-PROBLEMS |
| A11 | `server/cleaning/_problems.js:65` | 지금 의무의 작업 번호 없는 기록(의무 생김)도 봄 | TC-WRK-CLEANING-UNASSIGNED-AT-START-SQL(통합) · TC-STA-CLEANING-PROBLEMS |
| A12 | `server/cleaning/_problems.js:72` | 시작 전 기록이 없으면 지금 상태로 | TC-WRK-CLEANING-UNASSIGNED-AT-START-SQL(통합) · TC-STA-CLEANING-PROBLEMS |
| A13 | `server/cleaning/_problems.js:72` | 기준선도 배정 변경으로 셈 | TC-WRK-CLEANING-UNASSIGNED-AT-START-SQL(통합) · TC-STA-CLEANING-PROBLEMS |

`WRK.4.1`이 적힌 코드 자리는 15곳이고, 그중 7곳(6.2절 S06·S07·S10·S11·S13·S15·S16)은 지키는 시험이 없다. ①을 공용 값으로 모으는 MP-4에서 다룬다 — 아래 6.4절. 위 표의 A1~A5·A8 자리는 그 뒤 공용 값을 쓴다.

<a id="mp-protect-mp4"></a>

### 6.4 공용 값으로 모은 뒤 (MP-4, 2026-12-22)

[MP-Q4](#mp-open) 결정대로 코드 13곳이 공용 값을 쓴다. 코드는 `ASSIGNED_STATUSES.has(…)`, SQL은 그 값에서 만든 `ASSIGNED_STATUSES_SQL`(`('ASSIGNED','COMPLETED')`)이다. 둘 다 `cleaningStatsDomain.js`에 있었다 — 같은 날 [MP-Q5](#mp-open)로 [cleaningAssignedStatus.js](../src/domain/cleaningAssignedStatus.js)(작업봇)로 옮겼다. 통계 API 숫자 칸(S13)은 지웠다 — 화면은 작업 목록으로 센다(`summarizeFutureCleaning`). 그 숫자는 서버·데모·정한 규칙(취소도 미배정)이 서로 다르게 셌다. 이제 응답은 운영·데모 모두 목록 셋(전체·배정 실패·재요청)과 출처뿐이고, TC-REC-CLEANING-DEMO-CONTRACT·TC-REC-CLEANING-DEMO-CONTRACT-SQL(통합)·TC-DEMO-CLEANING-STATS·TC-SCH-CLEANING-DAY-SLOTS-SQL(통합)이 그 모양을 본다. 지난 마이그레이션 SQL 파일(`data/`)은 그때 적은 그대로 둔다. Pi 워처가 불러오는 `monitoringReservationDomain.js`가 이 파일을 새로 불러오므로, 그 파일을 Pi로 보낼 때 함께 보내야 한다([Pi 반영 절차](runbooks/pi-watcher-rollout.md) 끝 절 — 코드 리뷰 지적).

바꾸기 전에 시험이 없던 자리에 시험을 더했다. 각 자리에서 `COMPLETED`를 빼면 그 시험이 실패하는 것을 확인했다.

| 시험이 없던 자리 | 더한 시험 |
| --- | --- |
| S06 Pi로 보내는 청소 일정 — 워처가 이 값으로 담당자 미감지를 판정한다 | TC-STA-SCHEDULED-CLEANING — 청소 완료도 배정 |
| S07 절차 점검 | TC-WRK-CLEANING-PROCESS-CHECK — 청소 완료도 "배정 완료" |
| S10·S11 새 퇴실 의무로 잇는 기록 — 시작 시 담당자 없음 판단의 근거 | TC-SCH-CHECKOUT-TIME-CHANGE-SQL(통합) — 청소 완료를 이으면 담당자와 함께 배정 |
| S15 가상 데이터·S16 데모 | 없음 — 둘 다 청소 완료를 만들지 않아 시험이 닿지 않는다. 공용 값으로 바꿔도 동작은 같다 |

바꾼 뒤 정본 한 곳에서 `COMPLETED`를 빼면 실패하는 시험: TC-STA-SCHEDULED-CLEANING · TC-WRK-CLEANING-PROCESS-CHECK · TC-WRK-CLEANING-DECLINE · TC-STA-CLEANING-PROBLEMS · TC-RPT-CALENDAR-DAY-ACTIONS · TC-REC-DATA-SIMULATOR · TC-SCH-RESERVATION-HISTORY-TIMELINE · TC-RPT-CHECKOUT-GONE-SQL(통합) · TC-SCH-CHECKOUT-TIME-CHANGE-SQL(통합).

<a id="mp-remeasure"></a>

### 6.5 정리 뒤 다시 잰 결과 (MP-5, 2026-12-22)

커밋 `202b502`(MP-4 끝)를 6.1·6.2절과 같은 방법으로 쟀다. 변형 검사는 그 커밋의 작업 사본에서 한 자리씩 바꾸고 `npm test`와 `npm run test:integration`을 모두 돌렸다. 바꾸지 않았을 때는 둘 다 모두 통과했다. 6.2절의 자리를 다시 바꿨고, S05(MP-2)·S13(MP-4)은 지운 자리라 없다. 공용 값을 쓰는 자리는 "공용 값 대신 `'ASSIGNED'` 하나만"으로 바꿨다 — 6.2절의 "`COMPLETED`를 뺌"과 같은 뜻이다.

| 번호 | 6.2절 | 바꾼 자리 | 바꾼 것 | 실패한 시험 |
| --- | --- | --- | --- | --- |
| H1 | H1 | `server/cleaning/_unassignedAnomalies.js:18` | 12 → 13시간 | TC-WRK-CLEANING-UNASSIGNED-DETECTOR-SQL(통합) |
| H2 | H2 | `server/cleaning/_unassignedAnomalies.js:134` | `'12 hours'` → `'13 hours'` | TC-WRK-CLEANING-UNASSIGNED-DETECTOR-SQL(통합) |
| H3 | H3 | `server/cleaning/_unassignedAnomalies.js:45·46` | 문구의 12시간 → 13시간 | TC-WRK-CLEANING-UNASSIGNED-DETECTOR · TC-WRK-CLEANING-UNASSIGNED-DETECTOR-SQL(통합) |
| C0 | S08 | `src/domain/cleaningStatsDomain.js:7` (정본) | `COMPLETED`를 뺌 | 9개 — [6.4절](#mp-protect-mp4) 마지막 줄과 같다 |
| U01 | S01 | `src/data/dataSimulator.js:221` | 공용 값 대신 `'ASSIGNED'` | TC-REC-DATA-SIMULATOR |
| U02 | S02 | `src/infrastructure/cleaningJobRepository.js:41` | 같음 | TC-RPT-CHECKOUT-GONE-SQL(통합) |
| U03 | S03 | `src/infrastructure/cleaningJobRepository.js:70` | 같음 | TC-RPT-CHECKOUT-GONE-SQL(통합) |
| U04 | S04 | `src/infrastructure/cleaningJobRepository.js:97` | 같음 | TC-RPT-CHECKOUT-GONE-SQL(통합) |
| U06 | S06 | `src/domain/monitoringReservationDomain.js:81` | 같음 | TC-STA-SCHEDULED-CLEANING |
| U07 | S07 | `src/domain/cleaningProcessCheckDomain.js:101` | 같음 | TC-WRK-CLEANING-PROCESS-CHECK |
| U09 | S09 | `server/cleaning/_problems.js:74` | 같음 | TC-STA-CLEANING-PROBLEMS |
| U10 | S10 | `server/cleaning/_icalSync.js:152` | 같음 | TC-SCH-CHECKOUT-TIME-CHANGE-SQL(통합) |
| U11 | S11 | `server/cleaning/_icalSync.js:154` | 같음 | TC-SCH-CHECKOUT-TIME-CHANGE-SQL(통합) |
| U12 | S12 | `api/cleaning/[...slug].js:604` | 같음 | TC-WRK-CLEANING-DECLINE |
| U14 | S14 | `src/domain/monthlyCalendarDomain.js:286` | 같음 | TC-RPT-CALENDAR-DAY-ACTIONS · TC-SCH-SCREEN-RESERVATION-SYNC |
| U15 | S15 | `src/data/dataSimulator.js:395` | 같음 | **없음** |
| U16 | S16 | `src/application/demoReportingService.js:340` | 같음 | **없음** |
| P1 | — | `src/components/v2/PropertyDetailView.jsx:650` | 같음 | TC-SCH-RESERVATION-HISTORY-TIMELINE |
| P2 | — | `src/components/v2/PropertyDetailView.jsx:956` | 같음 | TC-SCH-RESERVATION-HISTORY-TIMELINE |

- **규칙 보호.** 6.2절에서 시험이 못 잡던 10곳 중 지운 S13을 빼면 7곳(S02·S03·S04·S06·S07·S10·S11)이 이제 잡힌다. 남은 둘(U15·U16)은 가상 데이터와 데모다. 둘 다 청소 완료를 만들지 않아 시험이 닿지 않는다 — 공용 값을 쓰든 `'ASSIGNED'`만 보든 동작이 같다(6.4절). P1·P2는 MP-4 전에도 정본을 쓰던 자리라 6.2절에 없었다.
- **고칠 자리.** "배정됨"의 뜻을 바꿀 때 고칠 코드 자리가 16곳(11개 파일)에서 1곳(정본)으로 줄었다. 정본 하나를 바꾸면 9개 시험이 실패한다. 시험 자리는 8줄·5개 파일에서 9줄·6개 파일로 늘었다 — 시험은 정본과 따로 기대값을 적는다(4절).
- **구조 관찰(15·24·36 → 19·21·36).** 상태 글자를 직접 해석하는 파일은 셋 줄었다(`futureWeekDomain.js`·`monitoringReservationDomain.js`·`cleaningJobRepository.js`). 직접 부르기는 넷 늘었고, 모두 정본 파일 `cleaningStatsDomain.js`를 부른다 — `_icalSync.js`(일정봇 `SCH.1`)·`monitoringReservationDomain.js`(일정봇 `SCH.5`)·`_problems.js`·`cleaningProcessCheckDomain.js`(둘 다 작업봇 `WRK.6`). 봇 지도가 이 파일을 레포트봇(`RPT.1`)에 두기 때문이다. BND-01은 배정 여부를 작업봇이 정한다고 약속하므로, 작업봇 코드 둘이 레포트봇 파일에서 자기 규칙을 읽는 모양이다.
- **옮기면(모의).** 봇 지도 사본에서 이 파일을 `WRK.4`로 옮기고 같은 스크립트로 재면 직접 부르기는 20이다. 기록(15)보다 늘어난 다섯 곳은 일정봇 둘(`_icalSync.js`·`monitoringReservationDomain.js`)과 레포트봇 셋(`cleaningJobRepository.js`·`monthlyCalendarDomain.js`·`demoReportingService.js`)이고, 모두 주인(작업봇)에게 묻는 방향이다. 다른 봇의 공개 값을 읽는 것은 허용된다(2.1절). 숫자는 하나 늘지만 숫자는 목표가 아니다(3.1절). 같은 날 사용자 결정([MP-Q5](#mp-open))으로 옮겼다 — `cleaningAssignedStatus.js`. 옮긴 뒤 같은 스크립트로 재면 직접 부르기는 모의와 같다.
- 처음 돌릴 때 `npm test`가 61초 걸렸다. 로그 가리기의 이메일 검사가, 시험이 data: 주소로 부른 코드의 긴 호출 위치 줄(30만 자쯤)에서 글자 수의 제곱만큼 걸렸다. 결과는 같게 두고 빠르게 고쳤다(19초, 커밋 `be57df3`).
