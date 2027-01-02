/**
 * s167 — 배터리 규칙 B1~B6 (docs/device_maintenance.md 9절)과 실제 사고 재현.
 *
 * 실제 사고 재현은 HA 장기 통계에서 읽은 파주201 기기 세 대의 하루값으로 "그날 기록까지 보면 규칙이 언제 걸리는가"를 확인한다.
 *   - 현관 문 센서: 새 규칙은 10/4(바닥 12일 전)에 정비 목록 — 옛 기준(그 순간 값 20% 미만)은 10/13(바닥 3일 전)
 *   - 현관 움직임 센서: 6/28 뒤 배터리 값 끊김을 7/1에 잡는다 — 연결이 끊긴 10/30보다 4개월 앞
 *   - 연기감지기: 하루 최저 46%처럼 흔들리는 값으로 경고하지 않는다
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BATTERY_RULES, batteryAccelerationRule, batteryDeclining, batteryDrainRule, batteryForecastRule, batteryLevelRule, batteryLifeRule,
  batterySilenceRule, batterySwapDay, dailyBatteryLevels, lastBatteryAt, medianSlopePerDay, normalizeBatteryStage, recentBatteryLevel,
} from '../../src/domain/deviceBatteryDomain.js';
import {
  DOOR_SENSOR_BATTERY, MOTION_SENSOR_BATTERY, SMOKE_DETECTOR_BATTERY, dailyMeanSamples, dailyMinSamples,
} from '../helpers/deviceIncidentSeries.js';
import { kst } from '../helpers/testTime.js';

const flagged = r => r.verdict === 'warn' || r.verdict === 'action';
/** 하루하루 그날 기록까지 넣어 보며 규칙이 처음 걸리는 날(KST). */
function firstFlaggedDay(rows, evaluate, { from = '0000', to = '9999', toSamples = dailyMeanSamples, when = flagged } = {}) {
  for (const [day] of rows) {
    if (day < from || day > to) continue;
    const upTo = rows.filter(([d]) => d <= day);
    const outcome = evaluate(toSamples(upTo), kst(`${day}T23:59`));
    if (when(outcome)) return { day, outcome };
  }
  return null;
}
const daily = (values, startDay = '2026-10-01') => values.map((value, i) => {
  const d = new Date(`${startDay}T12:00:00+09:00`);
  d.setTime(d.getTime() + i * 86_400_000);
  return { at: d.toISOString(), value };
});

describe('실제 사고 재현 — 현관 문 센서(10/16 바닥)', () => {
  const level = (samples, now) => batteryLevelRule({ samples, now });

  test('B1 안전선: 10/4에 정비 목록(주의)에 오른다 — 바닥(10/16)까지 12일', () => {
    const hit = firstFlaggedDay(DOOR_SENSOR_BATTERY, level, { to: '2026-10-24' });
    assert.equal(hit.day, '2026-10-04');
    assert.equal(hit.outcome.verdict, 'warn');
    assert.equal(hit.outcome.level, 48.8);
  });

  test('옛 기준(그 순간 값 20% 미만)은 10/13에야 걸린다 — 새 규칙이 9일 먼저', () => {
    const oldRule = DOOR_SENSOR_BATTERY.find(([, , min]) => min < 20);
    const bottom = DOOR_SENSOR_BATTERY.find(([, mean]) => mean < 5);
    assert.equal(oldRule[0], '2026-10-13');
    assert.equal(bottom[0], '2026-10-16');
  });

  test('B4 급락: 10/6에 "끝이 가까워요" — 100%에서 천천히 줄던 8월에는 헛경고하지 않는다', () => {
    const hit = firstFlaggedDay(DOOR_SENSOR_BATTERY, (samples, now) => batteryAccelerationRule({ samples, now }), { to: '2026-10-24' });
    assert.equal(hit.day, '2026-10-06');
    assert.ok(hit.outcome.ratio >= BATTERY_RULES.ACCEL_RATIO);
  });

  test('B3 예측: 다음 청소를 모르면(14일) 10/7에 조치 필요 — 20%에 닿기 전', () => {
    const hit = firstFlaggedDay(DOOR_SENSOR_BATTERY, (samples, now) => batteryForecastRule({ samples, now }), { to: '2026-10-24' });
    assert.equal(hit.day, '2026-10-07');
    assert.equal(hit.outcome.verdict, 'action');
    assert.ok(hit.outcome.reachesOn < '2026-10-24');
  });

  test('B2 위험선은 10/15 — 새 규칙 셋(B1·B4·B3)이 모두 그보다 먼저 걸린다', () => {
    const hit = firstFlaggedDay(DOOR_SENSOR_BATTERY, level, { to: '2026-10-24', when: r => r.verdict === 'action' });
    assert.equal(hit.day, '2026-10-15');
  });

  test('새 배터리(10/25) 뒤에는 어느 규칙도 걸리지 않는다', () => {
    const evaluate = (samples, now) => {
      const fresh = samples.filter(s => s.at >= '2026-10-25');
      return [batteryLevelRule({ samples: fresh, now }), batteryAccelerationRule({ samples: fresh, now }), batteryForecastRule({ samples: fresh, now })]
        .find(flagged) ?? { verdict: 'ok' };
    };
    assert.equal(firstFlaggedDay(DOOR_SENSOR_BATTERY, evaluate, { from: '2026-10-25' }), null);
  });
});

describe('실제 사고 재현 — 현관 움직임 센서(6/28 뒤 배터리 값 끊김, 10/30 연결 끊김)', () => {
  const last = lastBatteryAt(dailyMeanSamples(MOTION_SENSOR_BATTERY));

  test('마지막 배터리 값은 6/28', () => {
    assert.equal(MOTION_SENSOR_BATTERY.at(-1)[0], '2026-06-28');
  });

  test('B6: 7/1 아침 점검에 주의, 7/6에 조치 필요 — 연결이 끊긴 10/30보다 4개월 앞', () => {
    const at = day => batterySilenceRule({ lastBatteryAt: last, now: kst(`${day}T07:30`) }).verdict;
    assert.equal(at('2026-06-30'), 'ok');
    assert.equal(at('2026-07-01'), 'warn');
    assert.equal(at('2026-07-05'), 'warn');
    assert.equal(at('2026-07-06'), 'action');
  });

  test('한계: 하루 평균이 50% 근처라(100과 5~10%를 오감) B1은 걸리지 않는다 — B6이 잡는다', () => {
    assert.equal(firstFlaggedDay(MOTION_SENSOR_BATTERY, (samples, now) => batteryLevelRule({ samples, now })), null);
    assert.ok(MOTION_SENSOR_BATTERY.filter(([day]) => day >= '2026-06-25').every(([, , min]) => min <= 10));
  });
});

describe('실제 사고 재현 — 연기감지기(값이 흔들림)', () => {
  test('3일 중앙값으로 보면 10/20~12/5 내내 정상이다', () => {
    assert.equal(firstFlaggedDay(SMOKE_DETECTOR_BATTERY, (samples, now) => batteryLevelRule({ samples, now })), null);
  });

  test('하루 최저값으로 보면 9일이나 50% 이하 — 그 방식이면 헛경고였다', () => {
    const lowDays = SMOKE_DETECTOR_BATTERY.filter(([, , min]) => min <= BATTERY_RULES.SAFETY_PCT).map(([day]) => day);
    assert.equal(lowDays.length, 9);
    assert.ok(lowDays.includes('2026-12-05'));
    const naive = firstFlaggedDay(SMOKE_DETECTOR_BATTERY, (samples, now) => batteryLevelRule({ samples: samples.slice(-1), now }), { toSamples: dailyMinSamples });
    assert.equal(naive.day, '2026-11-04');
  });

  test('B4 급락도 걸리지 않는다(이전 30일에 줄지 않았다)', () => {
    assert.equal(firstFlaggedDay(SMOKE_DETECTOR_BATTERY, (samples, now) => batteryAccelerationRule({ samples, now })), null);
  });
});

describe('B1·B2 배터리 수준 — 경계값', () => {
  const now = kst('2026-10-03T23:00');
  const three = v => daily([v, v, v]);

  test('50.1% 정상 · 50% 주의 · 20.1% 주의 · 20% 조치 필요', () => {
    assert.equal(batteryLevelRule({ samples: three(50.1), now }).verdict, 'ok');
    assert.equal(batteryLevelRule({ samples: three(50), now }).verdict, 'warn');
    assert.equal(batteryLevelRule({ samples: three(20.1), now }).verdict, 'warn');
    assert.equal(batteryLevelRule({ samples: three(20), now }).verdict, 'action');
  });

  test('3일 중앙값 — 하루만 튄 낮은 값은 무시한다', () => {
    assert.equal(recentBatteryLevel(daily([60, 46, 62]), now), 60);
    assert.equal(batteryLevelRule({ samples: daily([60, 46, 62]), now }).verdict, 'ok');
  });

  test('3일보다 오래된 값은 보지 않는다 — 최근 값이 없으면 측정 불가', () => {
    const old = daily([10, 10, 10], '2026-09-01');
    assert.equal(batteryLevelRule({ samples: old, now }).verdict, 'unmeasurable');
  });

  test('하루에 여러 값이면 그날의 중앙값', () => {
    const samples = [10, 90, 95].map((value, i) => ({ at: `2026-10-03T0${i + 1}:00:00+09:00`, value }));
    assert.deepEqual(dailyBatteryLevels(samples).map(d => [d.dayKey, d.value]), [['2026-10-03', 90]]);
  });

  test('KST 날짜로 나눈다 — UTC 15:30(= KST 다음 날 00:30)은 다음 날', () => {
    const levels = dailyBatteryLevels([{ at: '2026-10-02T15:30:00Z', value: 40 }]);
    assert.equal(levels[0].dayKey, '2026-10-03');
  });

  test('0~100 밖·숫자 아님은 버린다', () => {
    const samples = [{ at: '2026-10-03T12:00:00+09:00', value: 'unavailable' }, { at: '2026-10-03T13:00:00+09:00', value: 140 }, { at: 'x', value: 50 }];
    assert.deepEqual(dailyBatteryLevels(samples), []);
  });

  test('단계형: 높음 정상 · 중간 주의 · 낮음 조치 필요(HA high/middle/low)', () => {
    assert.equal(batteryLevelRule({ stage: 'high', now }).verdict, 'ok');
    assert.equal(batteryLevelRule({ stage: 'middle', now }).verdict, 'warn');
    assert.equal(batteryLevelRule({ stage: 'low', now }).verdict, 'action');
    assert.equal(batteryLevelRule({ stage: '중간', now }).verdict, 'warn');
    assert.equal(batteryLevelRule({ stage: 'unavailable', now }).verdict, 'unmeasurable');
    assert.equal(normalizeBatteryStage(' LOW '), 'low');
  });
});

describe('B3 예측 — 다음 교체 기회와 비교', () => {
  const now = kst('2026-10-14T23:00');
  const falling = daily([74, 72, 70, 68, 66, 64, 62, 60, 58, 56, 54, 52, 50, 48]); // 하루 2%씩, 최근 3일 52·50·48 → 중앙값 50%

  test('3일 중앙값 50%·하루 2%씩 → 20%까지 15일 — 다음 청소가 14일 뒤면(+2일 여유 = 16일) 조치 필요, 13일 뒤면(15일) 정상', () => {
    const r = batteryForecastRule({ samples: falling, now, nextNeedAt: new Date(now.getTime() + 13 * 86_400_000) });
    assert.equal(r.daysLeft, 15);
    assert.equal(r.verdict, 'ok');
    assert.equal(batteryForecastRule({ samples: falling, now, nextNeedAt: new Date(now.getTime() + 14 * 86_400_000) }).verdict, 'action');
  });

  test('다음 청소를 모르면 14일로 본다', () => {
    assert.equal(batteryForecastRule({ samples: falling, now }).needDays, BATTERY_RULES.DEFAULT_NEED_DAYS);
  });

  test('줄지 않으면 정상, 하루값 5일 미만이면 측정 불가', () => {
    assert.equal(batteryForecastRule({ samples: daily(Array(14).fill(80)), now }).verdict, 'ok');
    assert.equal(batteryForecastRule({ samples: daily([60, 58, 56, 54], '2026-10-11'), now }).verdict, 'unmeasurable');
  });

  test('튀는 값 하루는 기울기를 흔들지 않는다(중앙값 기울기)', () => {
    const points = [[0, 80], [1, 79], [2, 78], [3, 5], [4, 76], [5, 75]].map(([day, value]) => ({ day, value }));
    assert.equal(medianSlopePerDay(points), -1);
  });
});

describe('배터리 교체 감지(DM-Q9 ①) — 교체선(앞 하루값 3개의 가운데 값 + 30%p)을 넘고 뒤 3개도 그 위면 그날부터 본다', () => {
  const swapOn = (samples, now) => batterySwapDay({ samples, now });
  const upTo = (rows, day) => dailyMeanSamples(rows.filter(([d]) => d <= day));
  const every = (samples, now) => [batteryLevelRule({ samples, now }), batteryAccelerationRule({ samples, now }), batteryForecastRule({ samples, now })]
    .find(flagged) ?? { verdict: 'ok' };

  test('실제 재현 — 문 센서 10/25 새 배터리: 걸러 내지 않은 전체 기록으로도 10/25부터 어느 규칙도 걸리지 않는다(전에는 그날 0.6%로 조치 필요)', () => {
    assert.equal(swapOn(upTo(DOOR_SENSOR_BATTERY, '2026-10-25'), kst('2026-10-25T23:59')), '2026-10-25');
    assert.equal(firstFlaggedDay(DOOR_SENSOR_BATTERY, every, { from: '2026-10-25' }), null);
    assert.equal(batteryLevelRule({ samples: upTo(DOOR_SENSOR_BATTERY, '2026-10-25'), now: kst('2026-10-25T23:59') }).level, 100);
  });

  test('실제 기록에서 헛 교체 없음 — 움직임 센서(100과 50·10을 오감)·연기감지기(흔들림)·문 센서 10/24까지', () => {
    for (const [rows, last] of [[MOTION_SENSOR_BATTERY, '9999'], [SMOKE_DETECTOR_BATTERY, '9999'], [DOOR_SENSOR_BATTERY, '2026-10-24']]) {
      for (const [day] of rows.filter(([d]) => d <= last)) assert.equal(swapOn(upTo(rows, day), kst(`${day}T23:59`)), null, day);
    }
  });

  test('DM-Q9 장면 — 15%를 오후에 갈아 그날 하루 평균이 47%: 다음 날 3일 중앙값이면 47% 주의(다시 열림), 교체 감지로 정상', () => {
    const now = kst('2026-10-05T23:00');
    const samples = daily([15, 15, 15, 47, 100]);
    assert.equal(swapOn(samples, now), '2026-10-04', '섞인 날(47%)이 이미 교체선(45%) 위라 그날부터');
    assert.equal(batteryLevelRule({ samples, now }).verdict, 'ok');
    assert.equal(recentBatteryLevel(samples, now), 73.5);
    assert.equal(batteryForecastRule({ samples, now }).verdict, 'unmeasurable', '교체 뒤 하루값이 5일 모일 때까지 예측하지 않는다');
    const late = daily([15, 15, 15, 20, 100]);
    assert.equal(swapOn(late, now), '2026-10-05', '밤늦게 갈아 그날 평균이 20%면 다음 날부터');
    assert.equal(recentBatteryLevel(late, now), 100);
  });

  test('40%가 넘는 배터리를 낮에 갈아도 잡는다 — 섞인 날(73%)이 다음 날 비교를 막지 않는다(가운데 값과 비교)', () => {
    const now = kst('2026-10-05T23:00');
    const samples = daily([47, 47, 47, 73, 100]);
    assert.equal(swapOn(samples, now), '2026-10-05');
    assert.equal(batteryForecastRule({ samples: daily([...Array(10).fill(47), 73, 100], '2026-09-24'), now }).verdict, 'unmeasurable', '옛 배터리의 47%를 예측에 섞지 않는다');
  });

  test('30%p 경계 — 직전 3일 최고 40%에서 70%면 교체, 69.9%면 아니다(3일 중앙값 40% 그대로)', () => {
    const now = kst('2026-10-04T23:00');
    assert.equal(batteryLevelRule({ samples: daily([40, 40, 40, 70]), now }).level, 70);
    assert.equal(batteryLevelRule({ samples: daily([40, 40, 40, 69.9]), now }).level, 40);
  });

  test('다시 내려가면 교체가 아니다 — 낮은 배터리가 하루 100%를 보낸 것', () => {
    const now = kst('2026-10-05T23:00');
    assert.equal(swapOn(daily([15, 15, 15, 100, 15]), now), null);
    assert.equal(batteryLevelRule({ samples: daily([15, 15, 15, 100, 15]), now }).verdict, 'action');
  });

  test('직전 3일에 그만큼 높은 값이 이미 있었으면(값이 오가는 기기) 교체가 아니다 — 낮은 배터리를 가리지 않는다', () => {
    const now = kst('2026-10-05T23:00');
    const samples = daily([10, 100, 10, 10, 100]);
    assert.equal(swapOn(samples, now), null);
    assert.equal(batteryLevelRule({ samples, now }).verdict, 'action', '3일 중앙값 10% 그대로');
  });

  test('다 닳아 며칠 끊겼다가 새 배터리로 돌아와도 잡는다 — 날짜가 떨어져 있어도 바로 앞 하루값 3개와 비교한다', () => {
    const now = kst('2026-10-15T23:00');
    const samples = [...daily([30, 27, 24, 21, 18, 15, 12, 9, 6, 3]), ...daily([100, 100], '2026-10-14')]; // 10/11~10/13 값 없음
    assert.equal(swapOn(samples, now), '2026-10-14');
    assert.equal(batteryLevelRule({ samples, now }).verdict, 'ok');
    assert.equal(batteryForecastRule({ samples, now }).verdict, 'unmeasurable', '끊기기 전 옛 배터리의 하락을 예측에 섞지 않는다');
  });

  test('교체로 본 뒤에는 새 배터리가 나중에 교체선 아래로 내려가도 되돌리지 않는다(그날과 뒤 하루값 3개만 본다)', () => {
    const now = kst('2026-10-09T23:00');
    const samples = daily([50, 50, 50, 100, 98, 95, 90, 79]); // 교체선 80%
    assert.equal(swapOn(samples, now), '2026-10-04');
    assert.equal(swapOn(samples.slice(0, 6), kst('2026-10-06T23:00')), '2026-10-04', '뒤 값이 다 모이기 전에도 있는 값만으로');
  });

  test('교체한 날 급락(B4)이 옛 배터리의 마지막 6일로 "끝이 가까워요"라고 하지 않는다', () => {
    const now = kst('2026-10-07T23:00');
    const prior = Array.from({ length: 30 }, (_, i) => 90 - i * 0.5);             // 하루 0.5%씩
    const fast = Array.from({ length: 6 }, (_, i) => prior.at(-1) - (i + 1) * 5);  // 마지막 6일 하루 5%씩
    const samples = daily([...prior, ...fast, 100], '2026-09-01');
    assert.equal(batteryAccelerationRule({ samples, now }).verdict, 'unmeasurable', '교체 뒤 7일 기록이 모일 때까지 비교하지 않는다');
    assert.equal(batteryAccelerationRule({ samples: samples.slice(0, -1), now: kst('2026-10-06T23:00') }).verdict, 'warn', '교체 전날은 주의가 맞다');
  });

  test('교체 뒤에는 옛 배터리의 하락을 원인 추정(끊김 원인 "배터리 방전")에 쓰지 않는다 — 100%에서 60%로 닳다 오늘 99%', () => {
    const now = kst('2026-10-14T23:00');
    const samples = daily([...Array.from({ length: 13 }, (_, i) => 100 - i * 3.3), 99]);
    assert.equal(batteryDeclining({ samples, now }), false);
    assert.equal(batteryDeclining({ samples: samples.slice(0, -1), now: kst('2026-10-13T23:00') }), true, '교체 전날은 하락이 맞다');
  });
});

describe('B4·B5·B6·소모 속도 — 경계값', () => {
  test('B4: 최근 7일 속도가 이전 30일의 2배면 주의, 1.9배면 정상', () => {
    const now = kst('2026-10-07T23:00');
    const build = recentPerDay => {
      const prior = Array.from({ length: 30 }, (_, i) => 90 - i * 0.5);            // 하루 0.5%씩, 15%p 감소
      const start = prior.at(-1);
      const recent = Array.from({ length: 7 }, (_, i) => start - (i + 1) * recentPerDay);
      return daily([...prior, ...recent], '2026-09-01');
    };
    assert.equal(batteryAccelerationRule({ samples: build(1.0), now }).verdict, 'warn');
    assert.equal(batteryAccelerationRule({ samples: build(0.95), now }).verdict, 'ok');
  });

  test('B5: 지난 수명 66일의 75%(49.5일)가 지나면 주의', () => {
    const replacedOn = '2026-10-25T00:00:00+09:00';
    assert.equal(batteryLifeRule({ replacedOn, lastLifeDays: 66, now: kst('2026-12-13T00:00') }).verdict, 'ok');      // 49일
    assert.equal(batteryLifeRule({ replacedOn, lastLifeDays: 66, now: kst('2026-12-14T00:00') }).verdict, 'warn');    // 50일
    assert.equal(batteryLifeRule({ replacedOn, lastLifeDays: null, now: kst('2026-12-14T00:00') }).verdict, 'unmeasurable');
  });

  test('B6: 기대 간격 24시간 — 48시간 주의, 7일 조치 필요, 기록 없음 측정 불가', () => {
    const at = '2026-10-01T00:00:00+09:00';
    const check = hours => batterySilenceRule({ lastBatteryAt: at, now: new Date(Date.parse(at) + hours * 3_600_000) }).verdict;
    assert.equal(check(47.9), 'ok');
    assert.equal(check(48), 'warn');
    assert.equal(check(167.9), 'warn');
    assert.equal(check(168), 'action');
    assert.equal(batterySilenceRule({ lastBatteryAt: null }).verdict, 'unmeasurable');
  });

  test('소모 속도: 비교 기준의 2배 주의, 기준이 없으면 측정 불가', () => {
    assert.equal(batteryDrainRule({ currentPerDay: 2, referencePerDay: 1 }).verdict, 'warn');
    assert.equal(batteryDrainRule({ currentPerDay: 1.9, referencePerDay: 1 }).verdict, 'ok');
    assert.equal(batteryDrainRule({ currentPerDay: 2, referencePerDay: 0 }).verdict, 'unmeasurable');
    assert.equal(batteryDrainRule({ currentPerDay: null, referencePerDay: 1 }).verdict, 'unmeasurable', '지금 속도를 모르면(하루값 5일 미만) 0%/일이 아니다');
  });

  test('직전 14일 계속 하락(원인 추정 근거) — 문 센서 10/15는 하락, 아직 100%이던 8/5는 아님', () => {
    const upTo = day => dailyMeanSamples(DOOR_SENSOR_BATTERY.filter(([d]) => d <= day));
    assert.equal(batteryDeclining({ samples: upTo('2026-10-15'), now: kst('2026-10-15T23:00') }), true);
    assert.equal(batteryDeclining({ samples: upTo('2026-08-05'), now: kst('2026-08-05T23:00') }), false);
  });
});
