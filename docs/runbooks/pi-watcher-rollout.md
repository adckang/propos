# Pi watcher 수동 배포 절차

> 대상: Pi watcher 런타임 파일을 직접 배포하는 운영자
>
> 이 작업은 **Mac 로컬 터미널**과 **Pi SSH 터미널**을 번갈아 사용한다. 각 단계의 정상 결과를 확인한 뒤 다음 단계로 진행한다. 명령을 한꺼번에 자동 실행하지 않는다.

## 이 문서의 범위

Git/Vercel 배포만으로 바뀌지 않는 `/config/propos`의 watcher 런타임 파일을 직접 교체할 때 사용한다. 다음 순서를 지킨다.

1. 로컬 버전과 Pi 운영 상태 확인
2. Pi 복구본 생성
3. Mac에서 Pi로 필요한 파일만 전송
4. 해시 확인 후 원자적으로 교체
5. watcher 한 개만 재시작
6. 상태·로그 확인
7. Pi 릴리스 기록 갱신

화면·API·DB 배포 절차는 이 문서의 범위가 아니다.

## 터미널 구분

| 표시 | 실행 장소 | 구분 방법 |
| --- | --- | --- |
| **[Mac]** | 저장소가 있는 Mac 로컬 터미널 | 경로가 `/Users/.../propos-project-v2` |
| **[Pi]** | `ssh root@PI_LAN_ADDRESS`로 접속한 터미널 | 운영 경로가 `/config/propos` |

`cd /config/propos`가 실패하면 Mac 터미널에서 실행한 것이다. 그 명령은 Pi SSH 터미널에서 다시 실행한다.

Pi의 대화형 셸에서 `set -e`를 직접 켜 두지 않는다. 읽기 전용 검증 하나가 실패해도 SSH 접속 자체가 닫힐 수 있다. 이 문서의 엄격 실행 블록은 `( ... )` 서브셸 안에서만 `set -eu`를 사용한다.

## 시작 전에 정할 값

- Pi의 현재 LAN 주소
- 반영할 작업 ID와 소스 커밋 전체 값
- 교체하거나 새로 추가할 런타임 파일 목록
- 각 새 파일의 SHA-256
- 새 롤아웃 디렉터리 이름: `작업ID-UTC시각-짧은커밋`
- Pi 비공개 환경파일의 `PROPOS_EVENT_API_URL` — 전체 운영 수신 주소 `https://www.proposonline.com/api/events/write`. 코드 기본값은 없으며 값이 없거나 다른 경로면 큐만 보존하고 전송하지 않는다

예시:

```text
Pi 주소: 192.168.45.76
작업: RF-30
소스 커밋: 052aed670b202614d8c30749af451b6654ac5db1
롤아웃: /config/propos/.rollout/rf30-20261121T065635Z-052aed6
```

명령의 `REPLACE_WITH_...` 값은 실행 전에 실제 값으로 바꾼다. 이 문구가 하나라도 남아 있으면 명령을 실행하지 않는다.

## 1. 배포 전 확인

### 1-1. [Mac] 로컬 버전과 변경 파일 확인

```bash
cd /Users/kimjinsol/Downloads/propos-project-v2
SOURCE_COMMIT='REPLACE_WITH_FULL_COMMIT'
FILE_1='REPLACE_WITH_RELATIVE_PATH'
FILE_2='REPLACE_WITH_RELATIVE_PATH'

git status --short
git rev-parse HEAD
git rev-parse origin/main
git show --stat --oneline "$SOURCE_COMMIT"
shasum -a 256 "$FILE_1" "$FILE_2"
```

확인할 것:

- 반영할 코드가 `HEAD`에 포함돼 있다.
- 기존 사용자 파일과 관계없는 변경은 건드리지 않는다.
- 이후 Pi에서 확인할 새 파일 해시를 기록한다.

### 1-2. [Pi] 기존 파일·프로세스·상태 확인

```bash
cd /config/propos
date -Iseconds
EXISTING_FILE_1='REPLACE_WITH_RELATIVE_PATH'
EXISTING_FILE_2='REPLACE_WITH_RELATIVE_PATH'

for file in "$EXISTING_FILE_1" "$EXISTING_FILE_2"; do
  if [ -f "$file" ]; then
    sha256sum "$file"
  else
    echo "MISSING $file"
  fi
done
pgrep -af "node .*occupancy-watcher-standalone.mjs"

(
  set -a
  . ./.env.watcher
  set +a

  curl -fsS \
    -H "x-pi-secret: $PROPOS_PI_SECRET" \
    http://127.0.0.1:3001/api/monitoring/state |
  node -e 'let x="";process.stdin.on("data",d=>x+=d).on("end",()=>{const s=JSON.parse(x);console.log(JSON.stringify({roomState:s.roomState,wsConnected:s.wsConnected,isReplaying:s.isReplaying,preparation:s.preparation,eventDeliveryConfigured:s.eventDeliveryConfigured,eventDeliveryPending:s.eventDeliveryPending,eventDeliveryRejectedCount:s.eventDeliveryRejectedCount,statePersistenceFailed:s.statePersistenceFailed,lastError:s.lastError??null},null,2))})'
)
```

다음 조건이면 배포를 멈추고 원인을 먼저 확인한다.

- watcher가 없거나 두 개 이상 실행 중
- `wsConnected`가 `false`
- `isReplaying`이 `true`
- `preparation.run.status`가 `PREPARING`(지금 준비 중) — 끝난 준비(`COMPLETED`·`FAILED`·`CANCELLED`·`SKIPPED`)도 기록이 남으니 그것만으로는 멈추지 않는다
- `eventDeliveryConfigured`가 `false`
- 대기·거절 이벤트가 있음
- `statePersistenceFailed`가 `true`
- `lastError`가 있음

객실 상태가 `OCCUPIED`여도 상태가 안정적이고 위 조건이 모두 정상이라면 파일 교체와 짧은 재시작은 가능하다. 장치 제어·가짜 이벤트·운영 POST 시험은 하지 않는다.

## 2. [Pi] 복구 지점 만들기

롤아웃 경로는 이번 작업에 맞게 새로 정한다.

```bash
(
  set -eu
  cd /config/propos
  ROLLOUT=/config/propos/.rollout/REPLACE_WITH_ROLLOUT_NAME
  umask 077
  mkdir -p "$ROLLOUT/incoming"

  cp -p scripts/occupancy-watcher-standalone.mjs \
    "$ROLLOUT/occupancy-watcher-standalone.mjs.before"
  cp -p .propos-release.json \
    "$ROLLOUT/propos-release.json.before"

  sha256sum "$ROLLOUT"/*.before
  stat -c '%a %U:%G %n' "$ROLLOUT" "$ROLLOUT/incoming"
)
```

교체할 기존 파일과 릴리스 기록을 백업한다. 파일별로 원래 경로를 알아볼 수 있는 이름을 쓴다.

새로 추가하는 파일은 기존 파일이 없다는 사실을 작업 메모에 남긴다. 없는 파일을 백업하려고 만들지는 않는다.

정상 기준:

- 롤아웃 디렉터리와 `incoming`이 `700 root:root`
- 백업 파일 해시가 배포 전 확인한 기존 해시와 같음

## 3. [Mac] 새 파일 전송

Pi SSH 애드온은 SCP/SFTP 서브시스템을 제공하지 않을 수 있다. 다음 오류가 나면 SCP를 반복하지 않는다.

```text
subsystem request failed on channel 0
scp: Connection closed
```

그때는 일반 SSH 연결로 tar 스트림을 보낸다. 아래는 서로 다른 디렉터리의 파일 두 개를 평평하게 전송하는 예다.

```bash
REPO=/Users/kimjinsol/Downloads/propos-project-v2
PI_HOST='REPLACE_WITH_PI_LAN_ADDRESS'
ROLLOUT_NAME='REPLACE_WITH_ROLLOUT_NAME'
SERVER_FILE='REPLACE_WITH_SERVER_FILE_BASENAME'
SCRIPT_FILE='REPLACE_WITH_SCRIPT_FILE_BASENAME'

tar -cf - \
  -C "$REPO/server" \
  "$SERVER_FILE" \
  -C "$REPO/scripts" \
  "$SCRIPT_FILE" |
ssh "root@$PI_HOST" \
  "tar -xf - -C /config/propos/.rollout/$ROLLOUT_NAME/incoming"
```

SSH 비밀번호는 Mac 터미널에 직접 입력한다. 채팅·문서·로그에 남기지 않는다.

## 4. [Pi] 전송 파일 검증

```bash
cd /config/propos
ROLLOUT=/config/propos/.rollout/REPLACE_WITH_ROLLOUT_NAME
FILE_1='REPLACE_WITH_INCOMING_BASENAME'
FILE_2='REPLACE_WITH_INCOMING_BASENAME'

sha256sum \
  "$ROLLOUT/incoming/$FILE_1" \
  "$ROLLOUT/incoming/$FILE_2"
stat -c '%a %U:%G %n' \
  "$ROLLOUT/incoming/$FILE_1" \
  "$ROLLOUT/incoming/$FILE_2"
```

두 해시가 [Mac]에서 기록한 값과 정확히 같아야 한다. tar 전송 뒤 소유자가 `UNKNOWN:dialout`처럼 보여도 내용이 잘못된 것은 아니다. 다음 설치 단계에서 `root:root`로 지정한다.

## 5. [Pi] 파일을 원자적으로 교체

먼저 숨김 임시 파일로 설치한 뒤 같은 파일시스템 안에서 `mv`한다. 대상별로 명령을 명시해 엉뚱한 경로를 덮어쓰지 않는다.

```bash
(
  set -eu
  cd /config/propos
  ROLLOUT=/config/propos/.rollout/REPLACE_WITH_ROLLOUT_NAME
  INCOMING_1='REPLACE_WITH_INCOMING_BASENAME'
  INCOMING_2='REPLACE_WITH_INCOMING_BASENAME'
  TARGET_1='REPLACE_WITH_TARGET_RELATIVE_PATH'
  TARGET_2='REPLACE_WITH_TARGET_RELATIVE_PATH'
  TEMP_1="$(dirname "$TARGET_1")/.rollout-$(basename "$TARGET_1")"
  TEMP_2="$(dirname "$TARGET_2")/.rollout-$(basename "$TARGET_2")"

  install -o root -g root -m 0644 \
    "$ROLLOUT/incoming/$INCOMING_1" \
    "$TEMP_1"
  mv "$TEMP_1" "$TARGET_1"

  install -o root -g root -m 0644 \
    "$ROLLOUT/incoming/$INCOMING_2" \
    "$TEMP_2"
  mv "$TEMP_2" "$TARGET_2"
)
```

JavaScript 파일이면 재시작 전에 구문과 최종 해시를 확인한다.

```bash
TARGET_1='REPLACE_WITH_TARGET_RELATIVE_PATH'
TARGET_2='REPLACE_WITH_TARGET_RELATIVE_PATH'

node --check "$TARGET_1"
node --check "$TARGET_2"
sha256sum "$TARGET_1" "$TARGET_2"
stat -c '%a %U:%G %n' "$TARGET_1" "$TARGET_2"
```

구문 검사나 해시가 실패하면 재시작하지 않는다.

## 6. [Pi] watcher 한 개만 재시작

재시작 직전 PID와 로그 줄 위치를 롤아웃 디렉터리에 기록한다.

```bash
(
  set -eu
  cd /config/propos
  ROLLOUT=/config/propos/.rollout/REPLACE_WITH_ROLLOUT_NAME
  WATCHER_PATTERN='^node --env-file=/config/propos/[.]env[.]watcher --network-family-autoselection-attempt-timeout=1000 /config/propos/scripts/occupancy-watcher-standalone[.]mjs$'

  set -- $(pgrep -f "$WATCHER_PATTERN")
  [ "$#" -eq 1 ] || {
    echo "ABORT: watcher count=$#"
    exit 1
  }

  OLD_PID="$1"
  BEFORE_LINES="$(wc -l < watcher.log)"
  printf '%s\n' "$OLD_PID" > "$ROLLOUT/old-pid"
  printf '%s\n' "$BEFORE_LINES" > "$ROLLOUT/watcher-log-lines-before-restart"

  kill "$OLD_PID"

  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if ! kill -0 "$OLD_PID" 2>/dev/null; then
      break
    fi
    sleep 1
  done

  if kill -0 "$OLD_PID" 2>/dev/null; then
    echo "ABORT: old watcher still running PID=$OLD_PID"
    exit 1
  fi

  # 다시 켜기 반복(아래 "워처가 죽으면 저절로 다시 켜기")이 있으면 반복이 10초 뒤 새 파일로 다시 켠다 — 또 켜면 워처가 둘이 된다
  if pgrep -f 'while \[ ! -f /config/propos/[.]watcher-stop' >/dev/null; then
    sleep 15
  else
    sh scripts/start-watcher.sh
    sleep 3
  fi

  set -- $(pgrep -f "$WATCHER_PATTERN")
  [ "$#" -eq 1 ] || {
    echo "START_FAILED: watcher count=$#"
    exit 1
  }

  NEW_PID="$1"
  [ "$NEW_PID" != "$OLD_PID" ] || {
    echo "START_FAILED: PID unchanged"
    exit 1
  }

  printf 'OLD_PID=%s\nNEW_PID=%s\nLOG_FROM_LINE=%s\n' \
    "$OLD_PID" "$NEW_PID" "$((BEFORE_LINES + 1))"
)
```

`start-watcher.sh` 자체가 시작 전에 15초 기다리므로(반복이 있으면 반복이 10초 뒤 다시 켜므로) 명령이 잠시 멈춘 것처럼 보여도 중단하지 않는다.

정상 기준:

- 새 PID 한 개만 표시됨
- 새 PID가 기존 PID와 다름
- `START_FAILED` 또는 초기화 오류가 없음

## 7. [Pi] 재시작 후 검증

### 7-1. 프로세스와 상태

1-2와 같은 명령으로 프로세스가 한 개인지와 `/api/monitoring/state`를 다시 확인한다. 객실 상태는 재시작 전과 같아야 하고 다음 값이 정상이어야 한다.

- `wsConnected: true`
- `isReplaying: false`
- `preparation.run`이 `null`이거나 `status`가 `PREPARING`이 아님(재시작 전에 준비 중이었으면 새 워처가 첫 판단에서 실패로 닫는다)
- `eventDeliveryPending: 0`
- `eventDeliveryRejectedCount: 0`
- `statePersistenceFailed: false`
- `lastError: null`

### 7-2. 이번 재시작 뒤 로그만 확인

```bash
cd /config/propos
ROLLOUT=/config/propos/.rollout/REPLACE_WITH_ROLLOUT_NAME
FROM="$(cat "$ROLLOUT/watcher-log-lines-before-restart")"
FROM="$((FROM + 1))"
tail -n +"$FROM" watcher.log
```

확인할 것:

- HTTP 서버가 `:3001`에서 시작됨
- watcher 인증 모드가 `차단`이며 공유키 누락 경고가 없음
- 엔티티 맵 초기화 성공
- WebSocket 연결·HA 인증·구독 성공
- 새 코드가 추가한 로그 형식이 실제로 보임

로그 형식 변경을 배포한 경우, 기존 프로세스가 종료하며 남긴 마지막 줄은 옛 형식일 수 있다. 새 PID의 시작 로그부터 새 형식인지 확인한다.

## 8. [Pi] 릴리스 기록 갱신

모든 검증이 끝난 뒤에만 `/config/propos/.propos-release.json`을 갱신한다. Pi의 Git HEAD는 실제 배포 버전의 근거로 쓰지 않는다.

반드시 기록할 값:

- 소스 커밋 전체 값과 짧은 값
- 작업 ID
- 롤아웃 디렉터리
- 이전 PID와 새 PID
- 변경한 파일 목록과 최종 SHA-256
- 재시작 시각
- 확인한 객실 상태·WebSocket·큐·오류 상태
- 이전 배포 커밋

기존 JSON을 읽어 확인한 뒤 임시 파일에 새 JSON을 쓰고 `rename`하는 작업별 Node 명령을 사용한다. 기존 `stages` 배열은 지우지 않고 새 단계를 뒤에 추가한다. 갱신 후에는 다음을 실행한다.

```bash
cd /config/propos
ROLLOUT=/config/propos/.rollout/REPLACE_WITH_ROLLOUT_NAME

node -e 'JSON.parse(require("node:fs").readFileSync(".propos-release.json","utf8"));console.log("release json ok")'
cp -p .propos-release.json "$ROLLOUT/propos-release.json.after"
stat -c '%a %U:%G %n' .propos-release.json
sha256sum .propos-release.json
cat .propos-release.json
```

`.propos-release.json`에는 비밀값을 넣지 않는다.

## 9. 실패 시 복구

재시작 실패나 상태 회귀가 있으면 새 기능을 더 확인하려 하지 말고 기존 파일로 되돌린다.

1. 현재 watcher PID가 한 개인지 확인한다.
2. 새 watcher를 종료한다. 다시 켜기 반복이 있으면 먼저 `touch /config/propos/.watcher-stop` — 안 그러면 반복이 10초 뒤 아직 되돌리지 않은 새 파일로 다시 켠다.
3. `*.before` 파일을 원래 경로의 임시 파일로 `install`한 뒤 `mv`한다.
4. 이번에 **새로 추가한 파일만** 제거한다.
5. `propos-release.json.before`를 원래 위치로 복원한다.
6. `rm -f /config/propos/.watcher-stop` 후 `sh scripts/start-watcher.sh`로 다시 시작한다.
7. 프로세스·상태·로그를 다시 확인한다.

예시:

```bash
cd /config/propos
ROLLOUT=/config/propos/.rollout/REPLACE_WITH_ROLLOUT_NAME

install -o root -g root -m 0644 \
  "$ROLLOUT/occupancy-watcher-standalone.mjs.before" \
  scripts/.occupancy-watcher-standalone.mjs.rollback
mv scripts/.occupancy-watcher-standalone.mjs.rollback \
  scripts/occupancy-watcher-standalone.mjs

install -o root -g root -m 0644 \
  "$ROLLOUT/propos-release.json.before" \
  .propos-release.json.rollback
mv .propos-release.json.rollback .propos-release.json
```

제거할 파일과 복원할 파일은 해당 롤아웃 기록을 보고 명시한다. 와일드카드나 디렉터리 전체 삭제를 사용하지 않는다.

## 10. 보안과 기록 원칙

- 공유해도 되는 값: 파일 해시, PID, 파일 권한, 롤아웃 경로, 비밀값이 없는 릴리스 JSON, 선별한 상태 요약
- 공유하면 안 되는 값: SSH 비밀번호, 개인키, `.env.watcher` 내용, `PROPOS_PI_SECRET`, HA 토큰, 캘린더 주소
- `.env.watcher`는 `source`만 하고 `cat`하지 않는다.
- `scripts/start-watcher.sh`를 저장소 사본으로 덮어쓰지 않는다. Pi에서 현재 사용하는 기동 방식과 환경파일 인자를 보존한다. 고치는 것은 아래 "워처가 죽으면 저절로 다시 켜기"의 node 한 줄뿐이다.
- 전체 저장소를 Pi에 복사하지 않고 승인된 런타임 파일만 교체한다.
- 직접 LAN에 연결돼 있으면 Tailscale은 필요 없다.
- 사용자 파일·Pi 설정·상태 파일은 배포 대상이 아니면 수정하지 않는다.

<a id="watcher-auto-restart"></a>

## 워처가 죽으면 저절로 다시 켜기 · Pi 강건성 (DM-Q4, 한 번 — [기기 13절 12번](../device_maintenance.md#dm-q4))

지금 워처는 애드온 초기 명령이 `start-watcher.sh`를 불러 `setsid node … &`로 한 번 켤 뿐이라, 프로그램이 죽으면 사람이 다시 켤 때까지 멈춰 있다. 층별 살아 있음이 5분 안에 알려 주지만, 저절로 돌아오면 사람이 갈 일도 없다. 기기 제어가 아니라 우리 프로그램을 다시 켜는 것이다.

1. **[Pi] node 한 줄을 반복으로 바꾼다.** Pi의 `/config/propos/scripts/start-watcher.sh`에서 워처를 켜는 줄(`setsid node --env-file=/config/propos/.env.watcher … occupancy-watcher-standalone.mjs >> … &`) **하나만** 아래로 바꾼다. 파주201 Pi는 이 명령이 줄 끝 `\`로 두 줄(`… occupancy-watcher-standalone.mjs \` / `  >> /config/propos/watcher.log 2>&1 &`)에 이어져 있었다 — 두 줄을 함께 바꾼다(2027-01-02, 바꾼 뒤 모양은 아래와 같다). 앞의 `sleep 15`·다른 줄은 그대로 둔다. 바꾸기 전에 `cp scripts/start-watcher.sh scripts/start-watcher.sh.before-loop`로 사본을 둔다.

   ```sh
   setsid sh -c '
     while [ ! -f /config/propos/.watcher-stop ]; do
       node --env-file=/config/propos/.env.watcher --network-family-autoselection-attempt-timeout=1000 /config/propos/scripts/occupancy-watcher-standalone.mjs >> /config/propos/watcher.log 2>&1
       echo "[start-watcher] 워처가 끝남($?) — 10초 뒤 다시 켬 $(date "+%Y-%m-%dT%H:%M:%S%z")" >> /config/propos/watcher.log
       sleep 10
     done' > /dev/null 2>&1 &
   ```

   - node 인자는 지금 Pi가 쓰는 것과 같아야 한다(6절 `WATCHER_PATTERN`과 같은 줄). 다르면 바꾸지 말고 멈춘다.
   - 바꾼 뒤 6절을 그대로 돌린다 — 아직 반복이 없으니 6절이 바뀐 `start-watcher.sh`로 켜고, 그 뒤로는 반복이 있는지 보고 스스로 맞춘다(반복이 다시 켠다).
   - **일부러 멈출 때**(복구·점검): `touch /config/propos/.watcher-stop` 한 뒤 워처를 끝낸다 — 반복도 함께 끝난다. 다시 켤 때는 `rm /config/propos/.watcher-stop` 후 `sh scripts/start-watcher.sh`. 이 파일이 남아 있으면 Pi를 다시 켜도 워처가 켜지지 않는다.
   - 확인: 6절의 `WATCHER_PATTERN`으로 찾은 워처가 한 개, `pgrep -f 'while \[ ! -f /config/propos/[.]watcher-stop'` 이 한 개. 층별 살아 있음 주소가 5층까지 정상.
2. **[HA 화면] 애드온이 죽어도 다시 켜지게.** 설정 → 애드온 → **Cloudflared**와 워처를 띄우는 **SSH 애드온** 각각에서 "부팅 시 시작(Start on boot)"과 "Watchdog"을 켠다. Watchdog은 애드온이 죽으면 HA가 다시 켠다(SSH 애드온이 다시 켜지면 초기 명령이 워처도 다시 켠다).
3. **전원이 돌아오면 저절로 다 켜지는지 한 번 본다.** 다음에 Pi를 다시 켤 일이 있을 때(정전·재부팅), 사람이 손대지 않고 층별 살아 있음이 5층까지 정상으로 돌아오는지 본다. Pi는 전원이 들어오면 스스로 켜지고, HA·애드온·워처가 차례로 켜진다.

<a id="home-beacon"></a>

## 집 안 신호 — HA 본체가 5분마다 서버에 보내기 (DM-Q5, 한 번 — [기기 13절 13번](../device_maintenance.md#dm-q5))

터널이 끊기면 서버는 집 안을 볼 수 없다. HA 본체(애드온과 따로 돈다)가 5분마다 "살아 있음 + Cloudflared·SSH 애드온 상태 + 워처 응답"을 서버에 보내면, 층별 확인·정기 작업이 "Pi·HA·집 인터넷은 살아 있어요 — 터널 애드온이 꺼져 있어요"와 "Pi 전원이나 집 인터넷"을 가른다. **기기를 켜고 끄지 않는다** — HA가 자기 상태를 읽어 보내기만 한다. 전부 HA 화면에서 사람이 한다(15분쯤).

먼저 [위 절](#watcher-auto-restart)의 2번(애드온 "부팅 시 시작"·Watchdog)을 해 둔다 — 아래 5번에서 HA를 다시 시작해야 할 수도 있다.

1. **애드온 실행 상태 엔터티를 켠다.** 설정 → 기기 및 서비스 → **Home Assistant Supervisor** → 기기 목록에서 **Cloudflared**를 연다 → 엔터티 중 "실행 중(Running)" 이진 센서가 꺼져(비활성) 있으면 켠다. **Advanced SSH & Web Terminal**도 똑같이 한다. 두 엔터티 ID를 적어 둔다(보통 `binary_sensor.…_running`).
2. **(선택) HA 켜진 시각.** 설정 → 기기 및 서비스 → 통합 추가 → **Uptime** → `sensor.uptime`이 생긴다. 없으면 아래에서 그 줄이 `unknown`을 보내고 서버는 무시한다.
3. **공유키를 `secrets.yaml`에 넣는다.** 파일 편집기(또는 SSH)로 `/config/propos/.env.watcher`의 `PROPOS_PI_SECRET` 값을 `/config/secrets.yaml`에 `propos_pi_secret: <그 값>`으로 옮긴다. 값은 화면 캡처·대화·Slack에 붙여 넣지 않는다(워처와 같은 키다 — 새 비밀값을 만들지 않는다).
4. **`/config/configuration.yaml`에 두 덩이를 붙인다.** 이미 `rest:`·`rest_command:`가 있으면 그 아래에 항목만 더한다. `<…>`를 바꾼다 — 숙소 이름은 그 Pi가 맡은 숙소 하나(예: 대시보드에 보이는 이름 그대로).

   ```yaml
   rest:
     - resource: http://127.0.0.1:3001/api/monitoring/state   # 같은 Pi 의 워처에 묻는다(읽기만)
       headers:
         x-pi-secret: !secret propos_pi_secret
       scan_interval: 120
       timeout: 5
       sensor:
         - name: propos_watcher_local
           # 답하면 ok · 키가 틀려 거절(401 {"error":…})하면 rejected · 답이 없으면 사용할 수 없음(unavailable)
           value_template: "{{ 'rejected' if value_json is defined and value_json.error is defined else 'ok' }}"

   rest_command:
     propos_home_beacon:
       url: https://www.proposonline.com/api/events/home-beacon
       method: POST
       headers:
         x-pi-secret: !secret propos_pi_secret
       content_type: application/json
       timeout: 10
       payload: >-
         {"property": "<숙소 이름>",
          "tunnel": "{{ states('<Cloudflared 실행 중 엔터티>') }}",
          "ssh": "{{ states('<SSH 애드온 실행 중 엔터티>') }}",
          "watcher": "{{ 'fail' if is_state('sensor.propos_watcher_local', 'unavailable') else states('sensor.propos_watcher_local') }}",
          "haStartedAt": "{{ states('sensor.uptime') }}"}
   ```

5. **다시 읽는다.** 개발자 도구 → YAML → **설정 확인**이 통과하면, 다시 읽기 목록의 **REST 엔터티**·**RESTful 명령**을 누른다. 목록에 없으면 HA를 다시 시작한다(1번 절의 Watchdog을 켠 뒤 — 다시 시작 뒤 애드온이 돌아오게).
6. **자동화를 만든다.** 설정 → 자동화 → 새로 만들기 → 오른쪽 위 ⋮ → YAML로 편집 → 아래를 붙여 저장한다.

   ```yaml
   alias: PROPOS 집 안 신호
   description: 5분마다, 그리고 HA가 켜질 때 서버에 살아 있음과 애드온·워처 상태를 보낸다(기기 제어 없음)
   mode: single
   triggers:
     - trigger: time_pattern
       minutes: /5
     - trigger: homeassistant
       event: start
   actions:
     - if:
         - condition: template
           value_template: "{{ trigger.platform == 'homeassistant' }}"
       then:
         - delay: "00:01:00"   # 막 켜졌을 때는 애드온 상태가 자리 잡게 1분 기다린다
     - action: rest_command.propos_home_beacon
   ```

7. **확인.** 5분 뒤 층별 확인 주소(UptimeRobot에 넣은 주소)를 브라우저로 연다 — `pis[0].home`의 `signal`이 `fresh`이고, `tunnel`·`ssh`가 HA 애드온 화면의 실행 상태와 같으면 된다(`on`/`off`). 터널이 끊겨 있는 동안이면 2층 `reason`이 "Pi·HA·집 인터넷은 살아 있어요 — …"로 바뀐다. `watcher`가 `ok`여야 한다 — `rejected`면 HA가 워처에 물을 때 키가 거절됐다(`secrets.yaml`의 값이 `.env.watcher`와 다르다), `fail`이면 HA 센서가 "사용할 수 없음"(보통 워처가 답하지 않는다), `unknown`이면 센서 값이 아직 없거나 그 밖의 값이다. 처음 한 번은 개발자 도구 → 상태에서 `sensor.propos_watcher_local`의 원래 값과 층별 확인의 `watcher`를 나란히 대조한다. `home`이 `{"signal":"none"}`이면 아직 한 번도 안 왔다 — 자동화 기록(추적)에서 rest_command 결과를 본다(401이면 키가 다르다, 404면 숙소 이름이 다르다).

- 주의: 자동화·`rest_command`를 지우거나 이름을 바꾸면 신호가 조용히 멈춘다 — 층별 확인 주소의 `home.signal`이 `lost`로 보이지만 알림은 가지 않는다([기기 15절](../device_maintenance.md#limits)).
- 되돌리기: 자동화를 끄거나 지우고, 4번의 두 덩이와 `secrets.yaml`의 한 줄을 지운다. 서버는 일주일 뒤 "받은 적 없음"으로 돌아간다.

<a id="ssh-auto-restart"></a>

## SSH 애드온 자동 재시작 · "PROPOS 점검 중" 스위치 (0-0j, 한 번 — [기기 13절 14번](../device_maintenance.md#dm-q6-decided))

2027-01-01처럼 SSH 애드온이 "시작됨"인 채 멈춰 워처가 뜨지 못하면, HA가 **조건을 모두 볼 때만 SSH 애드온을 한 번** 다시 시작한다. 숙소 기기는 켜고 끄지 않는다 — 다시 시작하는 것은 SSH 애드온 하나이고, Cloudflared는 건드리지 않는다. 감시 멈춤 알림은 지금처럼 바로 간다.

HA가 다시 시작하는 조건(하나라도 아니면 하지 않는다):

| 조건 | HA가 보는 것 |
| --- | --- |
| 같은 Pi 안에서 물어도 워처가 10분 넘게 무응답 | `sensor.propos_watcher_probe`가 `000 exit=7`(연결 거절)·`000 exit=28`(5초 안에 답 없음)인 채 10분 |
| SSH 애드온이 켜진 채 준비되지 않음 | 애드온 실행 상태는 `on`, `sensor.propos_ssh_port`는 `closed`(평소 `open`) — 사람이 끈 애드온은 켜지 않는다 |
| 일부러 멈춘 것이 아님 | `sensor.propos_stop_flag`가 `none`(`.watcher-stop`이 있거나 읽지 못하면 보류) |
| 사람이 점검 중이 아님 | `input_boolean.propos_maintenance`("PROPOS 점검 중")가 꺼짐 |
| 이 멈춤에 처음 · 한 시간에 한 번 · 하루 세 번 | 시도 표시가 꺼짐(워처가 5분 답하면 풀린다) · 마지막 재시작이 1시간 전 · 오늘 횟수 < 3 |
| 묻는 방법이 맞음 | 아무도 없는 포트(3999)에 물으면 `000 exit=7` |

다시 시작하기 전에 시도를 집 안 신호로 서버에 남긴다. 돌아오면 다시 정상 Slack 끝에 "· HA가 재시작"이 붙고, 한 번 해도 안 되면 그다음은 사람이 맡는다.

1. **[HA Terminal] 한 줄을 붙여 넣는다.** 공개 저장소의 스크립트를 받아 돌린다(비밀값은 들어 있지 않다 — 공유키는 Pi의 `.env.watcher`에서 그때그때 읽는다).

   ```sh
   curl -fsSL https://raw.githubusercontent.com/adckang/propos/main/scripts/ha-auto-restart-setup.sh -o /config/propos/ha-auto-restart-setup.sh && sh /config/propos/ha-auto-restart-setup.sh
   ```

   - 끝에 **붙였어요**가 나오면 된다. `configuration.yaml.before-0-0j` 사본이 생기고, 0-0h 시험 센서 덩이는 지워지고(같은 값을 새 이름으로 잰다), `probe-test.sh`가 `probe.sh`로 바뀐다.
   - **멈춤:**으로 시작하는 줄이 나오면 설정은 바뀌지 않았다 — 그 줄을 그대로 알린다(이미 있는 `input_boolean:` 같은 최상위 줄과 합쳐야 하는 경우 등). HA 설정 확인이 통과하지 않으면 스크립트가 스스로 되돌린다.
2. **[HA 화면] 다시 읽는다.** 개발자 도구 → YAML → **모든 YAML 구성** 다시 읽기. `PROPOS 점검 중` 엔터티가 안 보이면 HA를 다시 시작한다(애드온·숙소 기기는 그대로다).
3. **[HA 화면] 근거가 찍히는지 본다.** 개발자 도구 → 템플릿에 아래를 붙인다. 1~2분 뒤 기대값: `200 exit=0 · open · none · 401 exit=0 · 000 exit=7` / `점검 중 off · 시도 off · 오늘 0 · 자동화 on`.

   ```jinja
   {{ states('sensor.propos_watcher_probe') }} · {{ states('sensor.propos_ssh_port') }} · {{ states('sensor.propos_stop_flag') }} · {{ states('sensor.propos_self_wrongkey') }} · {{ states('sensor.propos_self_closed') }}
   점검 중 {{ states('input_boolean.propos_maintenance') }} · 시도 {{ states('input_boolean.propos_ssh_restart_tried') }} · 오늘 {{ states('counter.propos_ssh_restart_today') }} · 자동화 {{ states.automation | selectattr('attributes.id', 'eq', 'propos_ssh_auto_restart') | map(attribute='state') | first | default('없음') }}
   ```

4. **"PROPOS 점검 중"을 한 번 켰다 끈다**(0-0h ⑤). 설정 → 기기 및 서비스 → 엔터티에서 `PROPOS 점검 중`을 찾아 켠다. 곧바로 집 안 신호가 가서 층별 확인 주소의 `pis[0].home`에 `maintenance: on`과 `maintenanceAt`이 보인다. 끄면 `off`로 돌아간다. 5분 뒤 `probe` ok · `sshPort` open · `stopFlag` none · `autoRestart` on · `selfTest` ok인지도 같은 곳에서 본다.

쓰는 법:

- **HA에 들어와 SSH 애드온·워처를 직접 볼 때는 먼저 "PROPOS 점검 중"을 켠다.** 켜 두면 HA가 SSH 애드온을 다시 시작하지 않는다(터미널이 끊기지 않게). 잊어도 켠 지 2시간 뒤 저절로 꺼진다. 자주 쓰면 개요 대시보드에 카드로 둔다.
- `.watcher-stop`은 워처를 일부러 멈출 때 쓰는 표시이고, "PROPOS 점검 중"은 사람이 보고 있다는 표시다 — 둘 다 자동 재시작을 막는다.
- 자동화 기록(추적)에서 `PROPOS SSH 자동 재시작`이 언제 어떤 조건에서 멈췄는지 볼 수 있다.
- 되돌리기: `cp /config/configuration.yaml.before-0-0j /config/configuration.yaml` 후 2번처럼 다시 읽는다(또는 HA 다시 시작). 자동 재시작만 잠시 끄려면 자동화 `PROPOS SSH 자동 재시작`을 끈다 — 서버에 `autoRestart: off`로 보이고, 감시 멈춤 할 일은 사람 문장으로 돌아간다.
- 아직 못 본 것: 실제로 멈춘 SSH 애드온을 다시 켜 복구까지 가는지(다음 실제 장애에서 본다, [기기 15절](../device_maintenance.md#limits)).

## RF-30 실제 완료 기록

2026-11-21에 이 절차의 기준이 된 RF-30 배포를 수행했다.

| 항목 | 결과 |
| --- | --- |
| 코드 커밋 | `052aed670b202614d8c30749af451b6654ac5db1` |
| 변경 파일 | `server/logTimestamps.js`, `scripts/occupancy-watcher-standalone.mjs` |
| 복구 경로 | `/config/propos/.rollout/rf30-20261121T065635Z-052aed6` |
| PID | `1983 → 2608` |
| 상태 | `OCCUPIED / GOOD_CONDITION`, WebSocket 정상, 준비 실행·대기 이벤트·오류 없음 |
| 로그 | 새 PID의 시작 로그 7줄 모두 KST 타임스탬프 확인 |
| Pi 릴리스 | `.propos-release.json`이 커밋 `052aed6`과 두 파일 해시를 기록 |

이 표는 당시 결과 기록이다. 다음 배포에서는 현재 상태와 새 값을 다시 확인한다.

## 기기 점검 2단계 반영 (DEV.4)

[기기 유지보수 12.1](../device_maintenance.md#todo-now)의 "2 기록"을 Pi에 올린다. 위 1~9절 절차를 그대로 쓰고, 이 절은 이번 반영에서 정할 값만 적는다.

- **보낼 파일 6개**: 바뀌는 2개 `server/occupancyWatcher.js`, `server/haProxy.js` + Pi에 처음 가는 4개 `server/deviceHealthRunner.js`, `src/domain/deviceCheckRunDomain.js`, `src/domain/deviceHealthDomain.js`, `src/domain/deviceBatteryDomain.js`(뒤의 둘은 1단계 규칙 파일). 각자 저장소와 같은 상대 경로(`/config/propos/server/…`, `/config/propos/src/domain/…`)에 설치한다. 1~5절 예시는 두 파일이지만 같은 방식으로 6개를 나열한다.
- **새 환경변수 없음**: 이미 쓰는 `PROPOS_EVENT_API_URL`(`…/api/events/write`)과 `PROPOS_PI_SECRET`로 같은 서버의 `/api/events/device-health`·`/api/events/device-registry`를 부른다.
- **순서**: 서버 코드가 운영에 먼저 배포돼 있어도, Pi가 먼저여도 된다. 서버 경로가 아직 없으면 Pi는 실행 결과를 파일 대기열(최대 48개)에 남겨 두고 1분마다 다시 보낸다. 서버가 먼저면 Pi 반영 전까지 아침·저녁 정기 작업이 "점검 기록이 한 번도 오지 않았어요"(DM-18) 항목을 열어 둔다 — 2단계에는 알림이 없다.
- **[Pi] 불러오는 파일이 모두 있는지 먼저 확인**: 워처는 33개 파일을 불러온다. 그중 이미 Pi에 있어야 할 29개가 아래 목록이다. 하나라도 없으면 재시작 뒤 워처가 뜨지 않는다. 없는 파일이 나오면(예: 소음·빈방·기기 오프라인 감지기 — [refactoring.md 3절 4번](../refactoring.md)) 이번 반영에 함께 넣는다.

```bash
cd /config/propos
for f in scripts/occupancy-watcher-standalone.mjs server/deviceActionExecutor.js server/logTimestamps.js \
  server/monitoringEventHandler.js server/occupancyWatcher.js server/preparationAdapters.js server/propertiesStore.js \
  server/slackNotifier.js server/watcherAuth.js server/weatherService.js server/haProxy.js \
  src/application/deviceOfflineAnomalyDetector.js src/application/environmentSensorAnomalyDetector.js \
  src/application/noiseAnomalyDetector.js src/application/occupancyMonitor.js src/application/preStayOptimizationController.js \
  src/application/sensorEventGenerator.js src/application/suspicionTracker.js src/application/vacantEnergyAnomalyDetector.js \
  src/config/eventTypes.js src/config/monitoringThresholds.js src/config/privateConfig.js \
  src/domain/device-control/deviceRoles.js src/domain/device-control/stateActions.js src/domain/deviceMaintenanceDomain.js \
  src/domain/monitoringReservationDomain.js src/domain/preStayOptimizationDomain.js src/domain/room-state/roomStateDomain.js \
  src/domain/sensorHealthDomain.js; do [ -f "$f" ] || echo "없음: $f"; done; echo "확인 끝"
```

(처음 보내는 4개는 목록에서 뺐다. 바뀌는 2개는 이미 있어야 하므로 목록에 있다.)

- **재시작 뒤 확인(7절에 더해)**: `/api/monitoring/state`의 `deviceHealth`에서
  - `configured: true`
  - 1~2분 뒤 `lastRun`이 생기고(`kind`는 `hourly`, 그날 07:30이 지났고 아직 안 돌았으면 `daily`), `registryEntries: 17`
  - `outboxPending: 0` — 0이 아니면 서버로 못 보내고 있다. 로그의 `[DeviceHealth]` 줄을 본다
- **서버 쪽 확인**: 운영 DB의 `device_check_runs`에 파주201 실행 기록이 매시 한 줄씩 쌓인다. 일부러 워처를 2시간 넘게 멈추면 다음 아침·저녁 정기 작업이 DM-18 항목을 연다.
- **되돌리기**: 9절 그대로. 서버에 쌓인 기록은 지우지 않아도 된다 — Pi가 멈추면 DM-18 항목이 열릴 뿐이다.

## 기기 점검 3단계 반영 (넘기기)

[기기 유지보수 12.1](../device_maintenance.md#todo-now)의 "3 넘기기"를 Pi에 올린다. 위 1~9절 절차를 그대로 쓰고, 이 절은 이번 반영에서 정할 값만 적는다. **2단계를 아직 올리지 않았으면 두 단계를 한 번에 올린다** — 아래 "보낼 파일"에 2단계 6개를 더하고(겹치는 `occupancyWatcher.js`·`deviceHealthRunner.js`는 이번 판 하나만), 2단계의 확인도 함께 한다.

- **보낼 파일 7개**: 바뀌는 4개 `server/occupancyWatcher.js`, `server/deviceHealthRunner.js`, `src/domain/sensorHealthDomain.js`, `src/config/eventTypes.js`(알림 이름 문구만) + Pi에 처음 가는 3개 `server/heartbeat.js`, `src/domain/deviceHandoffDomain.js`, `src/domain/deviceCauseDomain.js`(1단계 원인표 파일). `server/slackNotifier.js`도 이번에 바뀌었지만 서버만 쓰는 함수를 더한 것이라 Pi에는 보내지 않아도 된다.
- **새 환경변수 1개(선택)**: `PROPOS_HEARTBEAT_URL` — 외부 하트비트 서비스가 준 신호 주소(`https://`만 받는다). 비워 두면 하트비트만 꺼지고 나머지는 그대로 돈다. 층별 확인([기기 12.1](../device_maintenance.md#todo-now) 0-0d)을 켰으면 없어도 된다 — 워처·HA만 멈춘 것도 층별 확인이 5분 안에 안다. Pi 비공개 환경파일(`.env.watcher`)에만 넣고, 주소를 채팅·문서·로그에 남기지 않는다(주소를 아는 사람은 누구나 "살아 있음" 신호를 보낼 수 있다). 워처도 이 주소를 로그에 찍지 않는다.
- **하트비트 서비스 설정(사람)**: healthchecks.io 같은 "신호가 끊기면 알려 주는" 서비스에 점검 하나를 만든다.
  - 주기 5분, 유예 10분 안팎 — 워처는 HA에 연결돼 있을 때만 5분마다 신호를 보낸다. Pi가 꺼지거나, 집 인터넷이 끊기거나, 워처가 죽거나, HA 연결이 끊기면 신호가 멈춘다.
  - 알림 받을 곳(이메일·Slack·문자 등)은 사람이 고른다. PROPOS는 알림 내용을 보내지 않는다 — 내용 없는 접속 한 번뿐이다.
- **순서**: Vercel(서버)이 먼저여도, Pi가 먼저여도 된다.
  - 서버가 먼저면: Pi 반영 전까지 아침 브리핑에 `🔧 기기 점검이 아직 시작되지 않았어요` 한 줄이 나온다. 점검 기록을 한 번도 받지 않은 숙소에는 "감시 멈춤" 지금 바로 1회(DM-17·18)를 보내지 않는다. 대신 Pi 반영과 무관하게, 워처가 응답하지 않거나 HA에 붙어 있지 않으면 아침 브리핑·밤 결산 맨 위에 `⚠ … 감시가 멈춰 있어요` 한 줄이 붙는다([기기 유지보수 13절 10번](../device_maintenance.md#decisions)) — Pi를 다시 켠 뒤 다음 브리핑에서 이 줄이 사라지면 서버가 Pi에 닿는다는 뜻이다.
  - Pi가 먼저면: 옛 서버는 응답에 알림 목록(`alerts`)이 없으므로 Pi가 전할 알림이 없다. 대장 응답에 `openItems`가 없으면 사전 점검 합류가 비어 있을 뿐이다.
- **[Pi] 불러오는 파일이 모두 있는지 먼저 확인**: 워처는 이제 36개 파일을 불러온다. 이미 Pi에 있어야 할 33개가 아래 목록이다(2단계 목록 29개 + 2단계에서 보낸 4개). 2단계를 함께 올리는 중이면 2단계의 처음 보내는 4개(`deviceHealthRunner.js`·`deviceCheckRunDomain.js`·`deviceHealthDomain.js`·`deviceBatteryDomain.js`)가 "없음"으로 나와도 정상이다 — 이번에 같이 보낸다.

```bash
cd /config/propos
for f in scripts/occupancy-watcher-standalone.mjs server/deviceActionExecutor.js server/logTimestamps.js \
  server/monitoringEventHandler.js server/occupancyWatcher.js server/preparationAdapters.js server/propertiesStore.js \
  server/slackNotifier.js server/watcherAuth.js server/weatherService.js server/haProxy.js server/deviceHealthRunner.js \
  src/application/deviceOfflineAnomalyDetector.js src/application/environmentSensorAnomalyDetector.js \
  src/application/noiseAnomalyDetector.js src/application/occupancyMonitor.js src/application/preStayOptimizationController.js \
  src/application/sensorEventGenerator.js src/application/suspicionTracker.js src/application/vacantEnergyAnomalyDetector.js \
  src/config/eventTypes.js src/config/monitoringThresholds.js src/config/privateConfig.js \
  src/domain/device-control/deviceRoles.js src/domain/device-control/stateActions.js src/domain/deviceMaintenanceDomain.js \
  src/domain/monitoringReservationDomain.js src/domain/preStayOptimizationDomain.js src/domain/room-state/roomStateDomain.js \
  src/domain/sensorHealthDomain.js src/domain/deviceCheckRunDomain.js src/domain/deviceHealthDomain.js \
  src/domain/deviceBatteryDomain.js; do [ -f "$f" ] || echo "없음: $f"; done; echo "확인 끝"
```

(처음 보내는 3개는 목록에서 뺐다. 바뀌는 4개는 이미 있어야 하므로 목록에 있다.)

- **재시작 뒤 확인(7절과 2단계 확인에 더해)**:
  - `/api/monitoring/state`의 `deviceHealth.precheckItems` — 대장을 읽은 뒤(1~2분) 파주201의 A급 할 일 항목 수. 0이어도 정상이다(할 일이 없다는 뜻).
  - 하트비트를 켰으면: 워처가 HA 인증을 마치는 순간 첫 신호가 가므로, 재시작 뒤 1분 안에 하트비트 서비스 화면에 신호가 보인다. 워처 로그에 `[Heartbeat]` 실패 줄이 없어야 한다(실패는 연속 실패의 처음 한 번만 찍힌다). `PROPOS_HEARTBEAT_URL 이 https 주소가 아니라 하트비트를 껐어요` 줄이 있으면 주소를 고쳐 다시 시작한다.
  - 하트비트 알림이 실제로 오는지 보려면 워처만 15분 멈췄다가 다시 켠다(6절의 재시작 방법). **이 시험은 손님이 없는 날에 한다** — 워처가 멈춘 동안 입실·퇴실 감지와 사전 점검도 멈춘다.
- **이 반영으로 생기는 알림(모두 알림이지 기기 제어가 아니다)**:
  - Slack + HA 앱 "지금 바로 1회": 감시 멈춤(DM-17·18) 항목이 열릴 때 한 번, 복구될 때 "다시 정상" 한 번. 안전 기기(연기감지기) 끊김·위험 배터리·떼어짐이 체류 중이거나 24시간 안에 입실이 있을 때 한 번. HA 앱 알림은 Pi가 서버 응답을 받아 HA 알림(`persistent_notification`·`notify.*`)으로 전한다. Slack이 실패하면 다음 매시 점검 때 다시 간다.
  - 하루 전·2시간 전 사전 점검 알림에 "기기 정비 N건" 줄이 붙는다(A급 기기의 할 일 항목, 추정 원인 포함). 그 순간 HA 상태로 이미 돌아온 기기의 끊김·떼어짐 줄은 빠진다.
- **되돌리기**: 9절 그대로. 하트비트를 껐다 켜려면 `PROPOS_HEARTBEAT_URL`을 비우고 워처만 재시작한다. 서버에 쌓인 기록과 정비 항목의 알림 표시(이력)는 지우지 않아도 된다 — 같은 항목에 알림을 다시 보내지 않게 하는 기록이다.

## 기기 점검 4단계 반영 (사전 점검 직전 다시 읽기)

[기기 유지보수 12.1](../device_maintenance.md#todo-now)의 "4 화면·레포트" 가운데 Pi 쪽 한 가지다. 기기 관리 화면에서 운영자가 항목을 "조치함"·"보류"로 바꾸면, 지금 Pi는 다음 매시 대장을 다시 읽을 때까지 그 항목을 사전 점검 알림에 넣는다. 이번 판은 하루 전·2시간 전 사전 점검을 보내기 직전에 서버 목록을 한 번 더 읽는다(못 읽으면 매시 받아 둔 목록으로 그대로 보낸다, 최대 요청 제한 시간만큼 늦는다). 점검을 "한 것"으로 남기는 것은 읽은 뒤 보내기 바로 전이라, 읽는 동안 워처가 재시작돼도 그 점검을 빠뜨리지 않는다. 위 1~9절 절차를 그대로 쓴다. **2·3단계를 아직 올리지 않았으면 함께 올린다** — 겹치는 파일은 이번 판 하나만 보낸다.

- **보낼 파일 3개(모두 바뀌는 파일, 새 파일 없음)**: `server/occupancyWatcher.js`, `server/deviceHealthRunner.js`, `src/domain/deviceHandoffDomain.js`(화면과 같이 쓰려고 함수 이름을 밖으로 낸 것 — Pi 동작은 같다).
- **새 환경변수 없음.** 기기를 켜거나 끄는 코드는 없다 — 서버에서 목록을 읽기만 한다.
- **순서**: 서버(Vercel)와 Pi 어느 쪽이 먼저여도 된다. 대장 읽기 경로(`GET /api/events/device-registry`)는 3단계와 같다.
- **[Pi] 불러오는 파일 확인**: 3단계 절의 확인 명령 그대로다(불러오는 파일 목록이 바뀌지 않았다).
- **재시작 뒤 확인**: 3단계 확인과 같다. 사전 점검이 돌 때 서버를 못 읽으면 워처 로그에 `[DeviceHealth] 기기 대장을 못 읽었어요 — 남긴 대장으로 점검해요` 한 줄이 남고 알림은 그대로 간다.
- **되돌리기**: 9절 그대로 옛 세 파일로 바꾸고 워처만 재시작한다.

<a id="bring-along"></a>

## 함께 보낼 파일 — 코드 정리로 생긴 것 (2026-12-22)

- 2026-12-22(유지보수 계획 MP-4)부터 `src/domain/monitoringReservationDomain.js`가 `src/domain/cleaningAssignedStatus.js`를 불러온다(MP-4 때 이름은 `cleaningStatsDomain.js`, 같은 날 MP-Q5로 작업봇 영역에 옮기며 바꿨다). 청소 "배정됨"(배정 완료·청소 완료) 목록 하나만 든 파일이고, 다른 파일을 불러오지 않는다. 워처가 불러오는 파일은 37개가 된다.
- Pi 동작은 같다. 바뀐 함수(`pickCurrentCleaning`)는 서버가 Pi로 보낼 청소 일정을 고를 때만 쓴다. 그래서 이것만으로 Pi에 보낼 필요는 없고, 위 2~4단계의 보낼 파일에도 들지 않는다.
- 앞으로 `monitoringReservationDomain.js`를 Pi로 보내는 반영이 있으면 `cleaningAssignedStatus.js`를 처음 가는 파일로 함께 보낸다. 빠뜨리면 재시작 뒤 워처가 뜨지 않는다(불러올 파일 없음). 그 반영의 "불러오는 파일 확인" 목록에도 더한다.
- 2026-12-23(입실 준비 [PREP-07](../pre-stay-optimization.md#prep-todo))부터 입실 준비 코드가 상태봇·기기봇 둘로 나뉘었다. `src/application/preStayOptimizationController.js`가 `src/application/preStayDeviceController.js`를 불러오고, `src/domain/preStayOptimizationDomain.js`와 컨트롤러가 `src/domain/preStayPreparationWindow.js`를 불러온다. 워처가 불러오는 파일은 39개가 된다.
- 입실 준비 파일을 Pi로 보낼 때(PREP-07 1번)는 넷을 함께 보낸다 — 바뀌는 `preStayOptimizationController.js`·`preStayOptimizationDomain.js`와 처음 가는 `preStayDeviceController.js`·`preStayPreparationWindow.js`. 하나라도 빠지면 재시작 뒤 워처가 뜨지 않는다. 그 반영의 "불러오는 파일 확인" 목록에도 더한다. 입실 준비 기록(상태 파일의 `preparation`)은 모양이 같아 그대로 읽힌다. 워처(`occupancyWatcher.js`)가 부르는 이름도 그대로라, 기기 2~4단계와 따로 올려도 된다.
- 기기 2~4단계만 올리고 입실 준비 파일을 보내지 않으면 Pi의 옛 두 파일이 그대로 돈다 — 그때는 새 두 파일을 보내지 않는다.
- 2026-12-27(같은 날 교대 청소 끝·웰컴, [PREP-07](../pre-stay-optimization.md#prep-todo) 3번)부터 `server/occupancyWatcher.js`가 `server/deviceActionExecutor.js`의 `executeActionsForCurrentState`와 `src/domain/device-control/stateActions.js`의 `LATE_WELCOME_ACTIONS`를 불러온다. 이 판의 `occupancyWatcher.js`를 보낼 때는 두 파일을 함께 보낸다 — 옛 두 파일이 남으면 재시작 뒤 워처가 뜨지 않는다(없는 이름). 같이 바뀐 `src/application/suspicionTracker.js`(청소 끝 → 입실 순서)와 `src/application/preStayDeviceController.js`(1번의 넷 중 하나)도 함께 보낸다. 새 파일은 없어 불러오는 파일 수(39개)는 그대로다. `occupancyWatcher.js`는 기기 2~4단계에도 들어 있으니 셋(기기 2~4단계·PREP-07 1번·3번)을 한 번에 올린다. 같은 날 [PREP-Q2](../pre-stay-optimization.md#prep-q2)(담당자가 나가기 전의 입실 준비는 냉난방만)로 `src/application/occupancyMonitor.js`도 바뀌었다 — 워처가 그 `awaitingCleanerExit`를 읽으니 함께 보낸다(3번의 여섯 파일). 옛 `occupancyMonitor.js`가 남아도 워처는 뜨지만 그 값이 없어 준비가 예전처럼 조명·환풍기를 끈다.
- 같은 날 [PREP-Q3](../pre-stay-optimization.md#prep-q3)(재시작 뒤 감지 이어 가기, 담당자가 나가기 전엔 빈방 절전도 하지 않음)로 `src/application/sensorEventGenerator.js`와 `src/application/vacantEnergyAnomalyDetector.js`도 바뀌었다 — 3번은 여덟 파일이다. 새 `occupancyMonitor.js`는 새 `suspicionTracker.js`·`sensorEventGenerator.js`·`vacantEnergyAnomalyDetector.js`를 부르니 넷을 함께 보낸다 — 새 `occupancyMonitor.js`만 가면 워처가 뜨지 않고(만들 때 없는 이름을 부른다), 옛 빈방 에너지 감지기가 남으면 담당자를 기다리는 동안 판단마다 오류가 나 그동안 감지가 멈춘다. 반대로 옛 `occupancyMonitor.js`가 남으면 워처는 뜨지만 문·움직임 감지를 이어 가지 않고 빈방 절전도 예전처럼 돈다. 새 파일은 없어 불러오는 파일 수(39개)는 그대로다. 옛 상태 파일은 그대로 읽힌다 — 감지 중인 값이 없으면 처음부터 본다.
- 2026-12-29([기기 13절 11번](../device_maintenance.md#dm-q3), DM-Q3)부터 `server/occupancyWatcher.js`의 상태 조회(`GET /api/monitoring/state`)에 켜진 시각 둘이 더 실린다 — `hostBootedAt`(Pi가 켜진 시각, OS 가동 시간으로 계산)과 `watcherStartedAt`(워처 프로그램이 켜진 시각). 서버가 멈췄다 돌아온 Pi를 보고 "전원이 꺼졌었음 / 워처만 다시 시작 / 인터넷·터널"을 가르는 데 쓴다. Node 내장 `node:os`만 더 불러오므로 새 파일은 없고 불러오는 파일 수(39개)는 그대로다. 옛 워처가 남아도 서버는 그대로 돈다 — "왜 멈췄나" 한 문장만 빠진다. 이 판의 `occupancyWatcher.js`는 위 기기 2~4단계·PREP-07과 같은 파일이니 한 번에 올린다. 확인: 재시작 뒤 7-1의 상태 조회에 `hostBootedAt`·`watcherStartedAt`이 보이고, `watcherStartedAt`이 방금 재시작한 시각이다.
