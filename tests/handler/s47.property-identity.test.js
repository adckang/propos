/**
 * s47 — 숙소 식별자 = 표시 이름 (D-016) TC
 *
 * 배경: 같은 숙소가 화면 LIVE_001 / 청소 DB prop_<시각> / 이벤트 areaName(이름) 으로 흩어져
 *       숙소를 선택하면 서버가 0을 돌려주던 문제(R10). 식별자를 ListView에 표시되는 이름으로 통일하고,
 *       이름을 바꾸면 서버가 이력을 새 이름으로 함께 이전한다.
 *
 *   A. propertyIdentityDomain      — 정규 식별자 / 이전 계획 / 이름 검증 (L1)
 *   B. renamePropertyId            — 트랜잭션 이전: 성공·재실행·충돌·롤백·dry-run (L1, 가짜 pg 풀)
 *   C. 서버·클라이언트 배선         — 실제 소스 계약 (L2)
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  DEFAULT_PROPERTY_NAME,
  MAX_PROPERTY_NAME_LENGTH,
  canonicalPropertyId,
  planPropertyIdentity,
  validatePropertyName,
} from '../../src/domain/propertyIdentityDomain.js';
import {
  renamePropertyId,
  PropertyRenameError,
  RENAMED_TABLES,
} from '../../src/infrastructure/propertyRenameRepository.js';
import { parsePropertyIds } from '../../src/application/statsQueryParser.js';
import { extractFunction } from '../helpers/sourceCode.js';
import { findElement, reply, roomStateAppFixture } from '../helpers/roomStateAppFixture.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

// ══════════════════════════════════════════════════════════════════════════
// A. propertyIdentityDomain
// ══════════════════════════════════════════════════════════════════════════
describe('canonicalPropertyId — 식별자는 표시 이름', () => {
  test('이름을 그대로 식별자로', () => {
    assert.equal(canonicalPropertyId({ name: '파주 201' }), '파주 201');
  });
  test('앞뒤 공백은 제거', () => {
    assert.equal(canonicalPropertyId({ name: '  파주 201  ' }), '파주 201');
  });
  test('이름이 비었거나 없으면 기본 이름', () => {
    assert.equal(DEFAULT_PROPERTY_NAME, '내 숙소');
    for (const cfg of [{ name: '   ' }, {}, null, undefined]) {
      assert.equal(canonicalPropertyId(cfg), '내 숙소');
    }
  });
  test('기존 id 는 무시한다 (id 가 아니라 이름이 기준)', () => {
    assert.equal(canonicalPropertyId({ id: 'prop_1723000000000', name: '파주 201' }), '파주 201');
  });
});

describe('planPropertyIdentity — 저장된 id → 정규 식별자 이전 계획', () => {
  test('레거시 id(prop_…) → previousId 로 이전 대상 표시', () => {
    const plan = planPropertyIdentity({ id: 'prop_1723000000000', name: '파주 201' });
    assert.equal(plan.canonicalId, '파주 201');
    assert.equal(plan.previousId, 'prop_1723000000000');
    assert.equal(plan.config.id, '파주 201');
  });

  test('이름 변경(id=이전 이름, name=새 이름) → previousId = 이전 이름', () => {
    const plan = planPropertyIdentity({ id: '파주 201', name: '파주 202' });
    assert.equal(plan.previousId, '파주 201');
    assert.equal(plan.canonicalId, '파주 202');
  });

  test('id 가 이미 이름과 같으면 이전할 것 없음', () => {
    assert.equal(planPropertyIdentity({ id: '파주 201', name: '파주 201' }).previousId, null);
  });

  test('id 가 없는 신규 설정 → 이전할 것 없음', () => {
    assert.equal(planPropertyIdentity({ name: '파주 201' }).previousId, null);
    assert.equal(planPropertyIdentity({ id: '', name: '파주 201' }).previousId, null);
  });

  test('불변식: 정규 설정에서 id === name (공백·빈 이름에도)', () => {
    for (const [cfg, expected] of [
      [{ id: 'x', name: '  파주 201 ' }, '파주 201'], [{ id: 'x', name: '' }, '내 숙소'],
      [{ name: '개포 L호' }, '개포 L호'], [{}, '내 숙소'],
    ]) {
      const { config } = planPropertyIdentity(cfg);
      assert.deepEqual([config.id, config.name], [expected, expected], JSON.stringify(cfg));
    }
  });

  test('다른 설정 필드는 보존', () => {
    const cfg = { id: 'prop_1', name: '파주 201', airbnbIcalUrl: 'https://x/ical', checkOutHour: 10, devices: { a: 1 } };
    const { config } = planPropertyIdentity(cfg);
    assert.equal(config.airbnbIcalUrl, cfg.airbnbIcalUrl);
    assert.equal(config.checkOutHour, 10);
    assert.deepEqual(config.devices, { a: 1 });
  });

  test('입력 객체를 변경하지 않는다', () => {
    const cfg = { id: 'prop_1', name: ' 파주 201 ' };
    planPropertyIdentity(cfg);
    assert.deepEqual(cfg, { id: 'prop_1', name: ' 파주 201 ' });
  });
});

describe('validatePropertyName — 이름은 곧 ID', () => {
  test('일반 이름은 통과', () => {
    for (const n of ['파주 201', '개포 L호', 'Paju-201', '서래마을 A호']) {
      assert.deepEqual(validatePropertyName(n), { ok: true }, n);
    }
  });
  test('빈 값/공백/문자열 아님 → 거절', () => {
    for (const n of ['', '   ', null, undefined, 123]) {
      assert.deepEqual(validatePropertyName(n), { ok: false, reason: '숙소 이름을 입력해 주세요' }, String(n));
    }
  });
  test('쉼표는 property_ids(쉼표 구분)와 충돌하므로 거절', () => {
    const r = validatePropertyName('파주, 201');
    assert.deepEqual(r, { ok: false, reason: '숙소 이름에 쉼표(,)는 사용할 수 없어요' });
  });
  test('제어문자 거절', () => {
    for (const name of ['파주\n201', '파주\u0000201']) {
      assert.equal(validatePropertyName(name).ok, false);
      assert.deepEqual(validatePropertyName(name, { unchangedFrom: name }), {
        ok: false, reason: '숙소 이름에 사용할 수 없는 문자가 있어요',
      });
    }
  });
  test(`길이 제한: ${MAX_PROPERTY_NAME_LENGTH}자 허용, 초과 거절`, () => {
    assert.equal(MAX_PROPERTY_NAME_LENGTH, 60);
    assert.deepEqual(validatePropertyName('가'.repeat(60)), { ok: true });
    assert.deepEqual(validatePropertyName('가'.repeat(61)), { ok: false, reason: '숙소 이름은 60자 이하로 입력해 주세요' });
  });
});

describe('이름 식별자가 통계 요청 경로를 무사히 지난다', () => {
  test('한글·공백 이름이 property_ids 쿼리 왕복(인코딩→파싱) 후에도 동일', () => {
    const ids = ['파주 201', '개포 L호'];
    const qs = new URLSearchParams({ period: 'this_week', property_ids: ids.join(',') });
    const back = new URLSearchParams(qs.toString());
    assert.deepEqual(parsePropertyIds({ property_ids: back.get('property_ids') }), ids);
  });
});

// ══════════════════════════════════════════════════════════════════════════
// B. renamePropertyId — 가짜 pg 풀
// ══════════════════════════════════════════════════════════════════════════
const ALL_TABLES = ['property_cleaning_config', 'property_reservations', 'cleaning_jobs', 'property_calendar_blockers', 'events'];

function makeFakePool({ present = ALL_TABLES, counts = {}, registered = [], failUpdateOn = null, failWith = null } = {}) {
  const log = [];
  let connects = 0, releases = 0;
  const client = {
    query: async (sql, params) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      log.push({ sql: s, params });
      if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };
      if (s.includes('to_regclass')) return { rows: present.map((t) => ({ table_name: t })) };
      const cnt = s.match(/^SELECT COUNT\(\*\)::int AS n FROM (\w+) WHERE property_id = \$1$/);
      if (cnt) return { rows: [{ n: counts[cnt[1]]?.[params[0]] ?? 0 }] };
      if (s.startsWith('SELECT 1 FROM property_cleaning_config WHERE property_id = $1')) {
        return { rows: registered.includes(params[0]) ? [{ ok: 1 }] : [] };
      }
      const upd = s.match(/^UPDATE (\w+) SET (.+) WHERE property_id = \$1$/);
      if (upd) {
        if (failUpdateOn === upd[1]) throw Object.assign(new Error(failWith?.message ?? 'duplicate key'), { code: failWith?.code ?? '23505' });
        return { rows: [], rowCount: counts[upd[1]]?.[params[0]] ?? 0 };
      }
      throw new Error(`예상하지 못한 SQL: ${s}`);
    },
    release: () => { releases++; },
  };
  return {
    db: { connect: async () => { connects++; return client; } },
    log, sqls: () => log.map((l) => l.sql),
    connects: () => connects, releases: () => releases,
  };
}

const LEGACY = { property_cleaning_config: { prop_1: 1 }, cleaning_jobs: { prop_1: 5 }, property_calendar_blockers: { prop_1: 3 } };

describe('renamePropertyId — 이전 성공', () => {
  test('레거시 id → 이름: 테이블별 이전 행 수 반환, BEGIN … COMMIT', async () => {
    const f = makeFakePool({ counts: LEGACY });
    const r = await renamePropertyId(f.db, 'prop_1', '파주 201');
    assert.equal(r.ok, true);
    assert.deepEqual(r.moved, {
      property_cleaning_config: 1, property_reservations: 0, cleaning_jobs: 5, property_calendar_blockers: 3, events: 0,
    });
    const sqls = f.sqls();
    assert.equal(sqls[0], 'BEGIN');
    assert.equal(sqls.at(-1), 'COMMIT');
    assert.ok(!sqls.includes('ROLLBACK'));
  });

  test('property_id 컬럼을 가진 모든 테이블을 UPDATE 한다', async () => {
    const f = makeFakePool({ counts: LEGACY });
    await renamePropertyId(f.db, 'prop_1', '파주 201');
    const updated = f.sqls().filter((s) => s.startsWith('UPDATE ')).map((s) => s.match(/^UPDATE (\w+)/)[1]);
    assert.deepEqual(updated, ['property_cleaning_config', 'property_reservations', 'cleaning_jobs', 'property_calendar_blockers', 'events']);
  });

  test('UPDATE 파라미터는 [이전, 새] 순서 — 값 보간(SQL 인젝션) 없음', async () => {
    const f = makeFakePool({ counts: LEGACY });
    await renamePropertyId(f.db, 'prop_1', "파주'; DROP TABLE events; --");
    for (const l of f.log.filter((x) => x.sql.startsWith('UPDATE '))) {
      assert.deepEqual(l.params, ['prop_1', "파주'; DROP TABLE events; --"]);
      assert.ok(!l.sql.includes('DROP'), '값이 SQL 문자열에 섞이면 안 됨');
    }
  });

  test('레지스트리는 name 컬럼도 새 이름으로 맞춘다', async () => {
    const f = makeFakePool({ counts: LEGACY });
    await renamePropertyId(f.db, 'prop_1', '파주 201');
    const reg = f.sqls().find((s) => s.startsWith('UPDATE property_cleaning_config'));
    assert.match(reg, /name = \$2/);
  });

  test('연결은 항상 반환(release)된다', async () => {
    const f = makeFakePool({ counts: LEGACY });
    await renamePropertyId(f.db, 'prop_1', '파주 201');
    assert.equal(f.connects(), 1);
    assert.equal(f.releases(), 1);
  });
});

describe('renamePropertyId — 재실행 안전 (idempotent)', () => {
  test('이전할 행이 없으면 아무것도 바꾸지 않고 alreadyMigrated', async () => {
    const f = makeFakePool({ counts: {} });
    const r = await renamePropertyId(f.db, 'prop_1', '파주 201');
    assert.deepEqual(r, { ok: true, alreadyMigrated: true });
    assert.ok(!f.sqls().some((s) => s.startsWith('UPDATE ')));
    assert.equal(f.sqls().at(-1), 'ROLLBACK');
    assert.ok(!f.sqls().includes('COMMIT'));
    assert.equal(f.releases(), 1);
  });

  test('이전 후 같은 호출을 다시 해도 안전 (두 번째는 alreadyMigrated)', async () => {
    const first = makeFakePool({ counts: LEGACY });
    assert.equal((await renamePropertyId(first.db, 'prop_1', '파주 201')).moved.cleaning_jobs, 5);
    const second = makeFakePool({ counts: {} });
    assert.deepEqual(await renamePropertyId(second.db, 'prop_1', '파주 201'), { ok: true, alreadyMigrated: true });
    assert.equal(second.sqls().at(-1), 'ROLLBACK');
    assert.ok(!second.sqls().some((s) => s.startsWith('UPDATE ')));
  });
});

describe('renamePropertyId — 충돌 방지', () => {
  test('새 이름이 이미 다른 숙소로 등록돼 있으면 거절(TARGET_EXISTS), 아무것도 옮기지 않음', async () => {
    const f = makeFakePool({ counts: LEGACY, registered: ['파주 201'] });
    await assert.rejects(
      () => renamePropertyId(f.db, 'prop_1', '파주 201'),
      { name: 'PropertyRenameError', code: 'TARGET_EXISTS', message: '이미 "파주 201" 숙소가 등록돼 있어요' },
    );
    assert.ok(!f.sqls().some((s) => s.startsWith('UPDATE ')));
    assert.ok(f.sqls().includes('ROLLBACK'));
    assert.ok(!f.sqls().includes('COMMIT'));
    assert.equal(f.releases(), 1);
  });

  test('events 에 새 이름 행이 이미 있어도(레거시 케이스: 이벤트는 이미 이름 키) 레지스트리에 없으면 이전 진행', async () => {
    const f = makeFakePool({ counts: { ...LEGACY, events: { '파주 201': 40 } }, registered: [] });
    const r = await renamePropertyId(f.db, 'prop_1', '파주 201');
    assert.equal(r.ok, true);
    assert.equal(r.moved.events, 0, 'prop_1 에는 events 가 없으므로 0건 이동');
  });

  test('유니크 제약 충돌(23505) → CONFLICT, 전체 롤백, COMMIT 없음', async () => {
    const f = makeFakePool({ counts: LEGACY, failUpdateOn: 'cleaning_jobs' });
    await assert.rejects(
      () => renamePropertyId(f.db, 'prop_1', '파주 201'),
      { name: 'PropertyRenameError', code: 'CONFLICT', message: '"파주 201" 이름에 이미 데이터가 있어 이력을 합칠 수 없어요' },
    );
    assert.ok(f.sqls().includes('ROLLBACK'));
    assert.ok(!f.sqls().includes('COMMIT'));
    assert.equal(f.releases(), 1);
  });

  test('그 밖의 DB 오류는 원인 그대로 던지고 롤백', async () => {
    const f = makeFakePool({ counts: LEGACY, failUpdateOn: 'events', failWith: { code: '57014', message: 'timeout' } });
    // events 는 이동할 행이 없어도 UPDATE 는 시도된다 — 그 UPDATE 가 실패하는 상황
    await assert.rejects(() => renamePropertyId(f.db, 'prop_1', '파주 201'), { code: '57014', message: 'timeout' });
    assert.ok(f.sqls().includes('ROLLBACK'));
    assert.ok(!f.sqls().includes('COMMIT'));
    assert.equal(f.releases(), 1);
  });
});

describe('renamePropertyId — dry-run / 입력 검증 / 없는 테이블', () => {
  test('dryRun: 옮길 행 수만 알려주고 변경 없음(ROLLBACK)', async () => {
    const f = makeFakePool({ counts: LEGACY });
    const r = await renamePropertyId(f.db, 'prop_1', '파주 201', { dryRun: true });
    assert.deepEqual(r, { ok: true, dryRun: true, wouldMove: {
      property_cleaning_config: 1, property_reservations: 0, cleaning_jobs: 5, property_calendar_blockers: 3, events: 0,
    } });
    assert.ok(!f.sqls().some((s) => s.startsWith('UPDATE ')));
    assert.ok(f.sqls().includes('ROLLBACK'));
    assert.ok(!f.sqls().includes('COMMIT'));
  });

  test('이전/새 이름이 같거나 비어 있으면 DB 연결 없이 INVALID', async () => {
    for (const [from, to] of [['a', 'a'], ['', 'b'], ['a', ''], [null, 'b'], ['a', undefined]]) {
      const f = makeFakePool();
      await assert.rejects(
        () => renamePropertyId(f.db, from, to),
        { name: 'PropertyRenameError', code: 'INVALID', message: from === to ? '이전 이름과 새 이름이 같아요' : '이전/새 숙소 이름이 필요해요' },
      );
      assert.equal(f.connects(), 0, `${from}→${to}`);
    }
  });

  test('환경에 없는 테이블은 건드리지 않는다 (monthly_summaries 미생성 등)', async () => {
    const present = ['property_cleaning_config', 'cleaning_jobs', 'property_calendar_blockers', 'events'];
    const f = makeFakePool({ present, counts: LEGACY });
    const r = await renamePropertyId(f.db, 'prop_1', '파주 201');
    assert.deepEqual(r.moved, { property_cleaning_config: 1, cleaning_jobs: 5, property_calendar_blockers: 3, events: 0 });
    assert.ok(!f.sqls().some((s) => /FROM property_reservations|UPDATE property_reservations|monthly_summaries/.test(s) && !s.includes('to_regclass')));
  });
});

// ══════════════════════════════════════════════════════════════════════════
// C. 서버·클라이언트 배선 (L2 — 실제 소스)
// ══════════════════════════════════════════════════════════════════════════
// TCR-05: 예전엔 함수 본문에 'renamePropertyId(' 같은 글자가 있는지·순서만 봤다. 이제 api 파일에서 함수를 꺼내
// 가짜 DB 와 기록용 이전 함수로 실제 실행한다.
describe('api/cleaning — 숙소 등록 핸들러 (실제 함수 실행)', () => {
  const API = 'api/cleaning/[...slug].js';

  function harness({ taken = null, savedName = null, rename = async () => ({ alreadyMigrated: false, moved: { events: 3 } }) } = {}) {
    const calls = { rename: [], inserts: [], nameChecks: [] };
    const db = {
      async query(sql, params) {
        if (/WHERE name = \$1 AND property_id <> ALL/.test(sql)) {
          calls.nameChecks.push(params);
          return { rows: taken ? [{ property_id: taken }] : [] };
        }
        if (/^SELECT name, checkout_hour, cleaning_duration_hours FROM property_cleaning_config WHERE property_id = \$1/.test(sql)) {
          return { rows: savedName ? [{ name: savedName, checkout_hour: 11, cleaning_duration_hours: 3 }] : [] };
        }
        if (/^\s*INSERT INTO property_cleaning_config/.test(sql)) { calls.inserts.push(params); return { rows: [{ property_id: params[0], name: params[1] }] }; }
        return { rows: [] };
      },
    };
    const upsertProperty = extractFunction(API, 'upsertProperty', {
      db, validatePropertyName, PropertyRenameError,
      readBody: async (req) => req.body,
      sendJson: (_res, code, body) => ({ code, body }),
      renamePropertyId: async (...args) => { calls.rename.push(args.slice(1)); return rename(...args); },
      followSlotChange: async () => null,
    });
    return { calls, save: (body) => upsertProperty({ body }, {}) };
  }

  test('이름을 바꿔 저장하면 이력을 새 이름으로 옮기고 새 이름으로 저장한다 — 지울 KV 캐시는 없다(쓰는 곳이 없어 2026-12-14 정리)', async () => {
    const h = harness();
    const r = await h.save({ property_id: '파주 201', name: '파주 201', previous_property_id: 'prop_1' });
    assert.equal(r.code, 200);
    assert.deepEqual(h.calls.rename, [['prop_1', '파주 201', { dryRun: false }]]);
    assert.deepEqual(h.calls.inserts, [['파주 201', '파주 201', null, null, null, null, null, null]]);
    assert.deepEqual(r.body, { property_id: '파주 201', name: '파주 201', migrated: { events: 3 } });
  });

  test('이미 옮겨진 이름이면 이전 없이 설정만 저장한다', async () => {
    const h = harness({ rename: async () => ({ alreadyMigrated: true, moved: {} }) });
    const r = await h.save({ property_id: '파주 201', name: '파주 201', previous_property_id: 'prop_1', checkout_hour: 10 });
    assert.deepEqual(h.calls.inserts, [['파주 201', '파주 201', 10, null, null, null, null, null]]);
    assert.deepEqual(r, { code: 200, body: { property_id: '파주 201', name: '파주 201' } });
  });

  test('키로 쓸 수 없는 이름(쉼표)은 서버에서도 400 — 옮기지도 저장하지도 않는다', async () => {
    const h = harness();
    const r = await h.save({ property_id: '파주,201', name: '파주,201', previous_property_id: 'prop_1' });
    assert.equal(r.code, 400);
    assert.deepEqual(r.body, { error: '숙소 이름에 쉼표(,)는 사용할 수 없어요' });
    assert.deepEqual(h.calls.rename, []);
    assert.deepEqual(h.calls.inserts, []);
  });

  test('다른 숙소가 쓰는 이름이면 이전을 시작하기 전에 409 NAME_TAKEN — 이전만 끝나고 저장이 실패하는 상태가 없다', async () => {
    const h = harness({ taken: 'other-id' });
    const r = await h.save({ property_id: '파주 201', name: '파주 201', previous_property_id: 'prop_1' });
    assert.equal(r.code, 409);
    assert.deepEqual(r.body, { error: '이미 같은 이름의 숙소가 있어요 (other-id)', code: 'NAME_TAKEN' });
    assert.deepEqual(h.calls.nameChecks, [['파주 201', ['파주 201', 'prop_1']]]);
    assert.deepEqual(h.calls.rename, []);
    assert.deepEqual(h.calls.inserts, []);
  });

  test('이전이 거절되면 입력 오류는 400, 대상이 이미 있거나 충돌하면 409 — 저장하지 않는다', async () => {
    for (const [code, status] of [['INVALID', 400], ['TARGET_EXISTS', 409], ['CONFLICT', 409]]) {
      const reason = `fixture migration failure: ${code}`;
      const h = harness({ rename: async () => { throw new PropertyRenameError(code, reason); } });
      const r = await h.save({ property_id: '파주 201', name: '파주 201', previous_property_id: 'prop_1' });
      assert.equal(r.code, status, code);
      assert.deepEqual(r.body, { error: reason, code }, code);
      assert.deepEqual(h.calls.inserts, [], code);
    }
  });

  test('규칙이 생기기 전에 저장된 이름(따옴표 포함)은 다른 설정 저장을 막지 않는다 — 새로 그런 이름을 짓는 것만 거절', async () => {
    const legacy = '파주"201';
    const keep = harness({ savedName: legacy });
    assert.equal((await keep.save({ property_id: legacy, name: legacy, host_phone: 'fixture-phone' })).code, 200);
    assert.deepEqual(keep.calls.inserts, [[legacy, legacy, null, null, null, null, 'fixture-phone', null]]);
    const fresh = harness();
    assert.equal((await fresh.save({ property_id: legacy, name: legacy })).code, 400);
    assert.deepEqual(fresh.calls.inserts, []);
  });

});

describe('RoomStateApp — 클라이언트 식별자', () => {
  const appSource = 'src/components/v2/RoomStateApp.jsx';
  const src = read(appSource);
  const calendarUrl = 'https://fixture.invalid/calendar.ics';
  async function openApp(t, { refuseMove = false } = {}) {
    const f = await roomStateAppFixture({
      route(call) {
        if (call.url === '/api/cleaning/properties') {
          return call.method === 'GET'
            ? reply(200, [{ property_id: 'prop_1', name: '파주 201', data_origin: 'REAL', ical_url: calendarUrl }])
            : reply(refuseMove ? 409 : 200, {});
        }
        if (call.url === '/api/properties') return reply(200, call.method === 'GET' ? [] : { ok: true });
        if (call.url === '/api/cleaning/ical-sync') return reply(200, { created: 0 });
        if (call.url.startsWith('/api/monitoring/config')) return reply(200, { ok: true });
        if (call.url.startsWith('/api/monitoring/state')) return reply(503, {});
        assert.fail(`unexpected app request ${call.method} ${call.url}`);
      },
    });
    t.after(() => f.restore());
    const tree = await f.settle();
    return { f, tree };
  }

  test("실숙소 id 를 'LIVE_001' 로 하드코딩하지 않는다 (표시 이름이 식별자)", async t => {
    const { f } = await openApp(t, { refuseMove: true });
    assert.ok(!src.includes("'LIVE_001'"));
    assert.equal(JSON.parse(f.store.get('propos_calendar_sync')).id, 'prop_1');
    const syncs = f.calls.filter(call => call.url === '/api/cleaning/ical-sync');
    assert.deepEqual(syncs.map(call => [call.method, call.body]), [['POST', { property_id: '파주 201' }]]);
  });

  test('prop_<시각> 식 id 를 새로 만들지 않는다', () => {
    assert.ok(!/prop_\$\{Date\.now\(\)\}/.test(src));
  });

  test('청소 DB 등록은 registerProperty 한 곳에서 previous_property_id 를 보낸다', async () => {
    const calls = [];
    const register = extractFunction(appSource, 'registerProperty', {
      fetch: async (url, request) => { calls.push({ url, ...request, body: JSON.parse(request.body) }); return reply(200, {}); },
    });
    const cfg = { id: '파주 201', name: '파주 201', checkOutHour: 10, cleaningDurationHours: 3, airbnbIcalUrl: calendarUrl };
    await register(cfg, 'prop_1');
    await register(cfg);
    const request = {
      url: '/api/cleaning/properties', method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: { property_id: '파주 201', name: '파주 201', checkout_hour: 10, cleaning_duration_hours: 3, ical_url: calendarUrl, host_phone: null },
    };
    assert.deepEqual(calls, [{ ...request, body: { ...request.body, previous_property_id: 'prop_1' } }, request]);
    // POST(등록) 호출만 헬퍼 한 곳이어야 함 — GET(조회, 예: 클라우드 폴백 fetchCloudProperty)은 별개
    assert.equal((src.match(/fetch\('\/api\/cleaning\/properties',\s*\{\s*\n\s*method:\s*'POST'/g) ?? []).length, 1, '등록(POST) fetch 는 헬퍼 한 곳뿐이어야 함');
  });

  test('마운트 백필과 설정 저장이 모두 planPropertyIdentity 로 이전 계획을 세운다', async t => {
    const { f, tree } = await openApp(t);
    const saves = () => f.calls.filter(call => call.url === '/api/cleaning/properties' && call.method === 'POST')
      .map(call => [call.body.previous_property_id, call.body.property_id, call.body.name]);
    assert.deepEqual(saves(), [['prop_1', '파주 201', '파주 201']]);
    findElement(tree, 'MonthlyView').props.syncBadge.props.onSettings();
    const { props } = findElement(f.render(), 'SettingsModal');
    await props.onSave({ ...props.config, name: '  파주 202  ' });
    await f.flush();
    assert.deepEqual(saves(), [['prop_1', '파주 201', '파주 201'], ['파주 201', '파주 202', '파주 202']]);
  });
});

describe('수동 이전 SQL 파일', () => {
  const sql = read('scripts/migrate-property-id-to-name.sql');
  const active = sql.split('\n').filter(line => !/^\s*(?:--|\\echo)/.test(line)).join('\n');
  const updates = active.split(';').map(statement => statement.trim()).filter(statement => /^UPDATE\s/i.test(statement));

  test('COMMIT 을 자동 실행하지 않는다 (사람이 결과를 확인한 뒤 직접 입력)', () => {
    assert.doesNotMatch(active, /^\s*COMMIT\s*;/im);
    assert.match(active, /^\s*BEGIN\s*;[\s\S]*^\s*UPDATE /im);
  });

  test('이전 대상 테이블이 저장소(RENAMED_TABLES)와 일치 (선택적 monthly_summaries 제외)', () => {
    const expected = ['property_cleaning_config', 'property_reservations', 'cleaning_jobs', 'property_calendar_blockers', 'events'];
    assert.deepEqual(updates.map(statement => statement.match(/^UPDATE\s+(\w+)/i)[1]), expected);
    assert.deepEqual(RENAMED_TABLES.filter(table => table !== 'monthly_summaries'), expected);
  });

  test('값은 psql 변수(:\'old\' / :\'new\')로만 받는다 — 하드코딩 금지', () => {
    assert.equal(updates.length, 5);
    for (const statement of updates) {
      assert.match(statement, /\bSET property_id = :'new'/);
      assert.match(statement, /\bWHERE property_id = :'old'$/);
    }
    assert.match(updates[0], /\bname = :'new'/);
  });
});
