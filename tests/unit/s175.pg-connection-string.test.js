/**
 * TC-RUNTIME-PG-SSLMODE — 운영 DB 접속 주소의 sslmode 를 verify-full 로 맞춘다(DEC-38, error_observability.md 10.2).
 *
 * 지금 pg 8 은 sslmode=require·prefer·verify-ca 를 verify-full(인증서·호스트 이름까지 확인)과 같게 다루면서 경고를 남긴다.
 * pg 9 부터는 libpq 뜻(require = 암호화만, 인증서 확인 없음)으로 바뀐다. 환경변수는 그대로 두고, 서버·스크립트가 DB 에
 * 붙을 때 주소의 그 값만 verify-full 로 바꿔 넘긴다 — 지금과 똑같이 동작하고, pg 를 올려도 확인이 약해지지 않는다.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import parse from 'pg-connection-string';
import { pgConnectionString } from '../../server/db/pgConnectionString.js';
import { useEnv } from '../helpers/sandbox.js';

const NEON = 'postgresql://owner:p%40ss%3Dw0rd!@ep-fixture-pooler.ap-southeast-1.aws.neon.invalid/neondb';

test('require·prefer·verify-ca 는 verify-full 로 — 다른 칸·비밀번호 글자는 그대로', () => {
  for (const mode of ['require', 'prefer', 'verify-ca']) {
    assert.equal(pgConnectionString(`${NEON}?sslmode=${mode}&channel_binding=require`),
      `${NEON}?sslmode=verify-full&channel_binding=require`);
    assert.equal(pgConnectionString(`${NEON}?channel_binding=require&sslmode=${mode}`),
      `${NEON}?channel_binding=require&sslmode=verify-full`);
  }
});

test('이미 verify-full·disable·no-verify, sslmode 없음, libpq 호환을 고른 주소는 그대로', () => {
  for (const url of [`${NEON}?sslmode=verify-full`, `${NEON}?sslmode=disable`, `${NEON}?sslmode=no-verify`, NEON,
    `${NEON}?uselibpqcompat=true&sslmode=require`, `${NEON}?sslmode=require&uselibpqcompat=true`,
    'postgres://fixture.invalid/blocked', '']) {
    assert.equal(pgConnectionString(url), url);
  }
  assert.equal(pgConnectionString(undefined), undefined);
});

test('주소 앞부분(비밀번호 등)에 같은 글자가 있어도 질의 칸만 바꾼다', () => {
  const tricky = 'postgresql://u:sslmode=require@h.invalid/db?sslmode=require';
  assert.equal(pgConnectionString(tricky), 'postgresql://u:sslmode=require@h.invalid/db?sslmode=verify-full');
});

test('바꾼 주소는 지금 pg 가 인증서를 확인하는 설정(ssl 객체, rejectUnauthorized 끄지 않음)으로 읽힌다', () => {
  const parsed = parse(pgConnectionString(`${NEON}?sslmode=require`));
  assert.equal(parsed.sslmode, 'verify-full');
  assert.equal(typeof parsed.ssl, 'object');
  assert.notEqual(parsed.ssl.rejectUnauthorized, false);
  assert.equal(parsed.password, 'p@ss=w0rd!');
});

test('인자를 안 주면 POSTGRES_URL 을 읽는다', (t) => {
  useEnv(t, { POSTGRES_URL: `${NEON}?sslmode=require` });
  assert.equal(pgConnectionString(), `${NEON}?sslmode=verify-full`);
});

test('서버·API·스크립트는 운영 DB 주소를 이 함수로만 넘긴다', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(path.join(root, dir))) {
      const rel = path.join(dir, name);
      if (statSync(path.join(root, rel)).isDirectory()) walk(rel);
      else if (/\.(m?js)$/.test(name)) files.push(rel);
    }
  };
  ['api', 'server', 'scripts'].forEach(walk);
  const raw = files.filter(f => /connectionString:\s*process\.env\.POSTGRES_URL/.test(readFileSync(path.join(root, f), 'utf8')));
  assert.deepEqual(raw, [], 'POSTGRES_URL 을 그대로 넘기는 곳');
  const sites = files.flatMap(f => [...readFileSync(path.join(root, f), 'utf8').matchAll(/connectionString:\s*([^,}\n]+)/g)]
    .map(m => `${f}: ${m[1].trim()}`));
  assert.ok(sites.length >= 14, `운영 DB 에 붙는 곳을 찾지 못함: ${sites.length}`);
  assert.deepEqual(sites.filter(s => !s.endsWith('pgConnectionString()')), [], '주소를 이 함수 없이 넘기는 곳');
  // verify-full 로 바꿔도 프로세스 전체의 인증서 확인을 끄면 아무것도 확인하지 않는다 — 옛 스크립트 두 곳에 있던 우회
  const tlsOff = files.filter(f => /NODE_TLS_REJECT_UNAUTHORIZED/.test(readFileSync(path.join(root, f), 'utf8')));
  assert.deepEqual(tlsOff, [], '인증서 확인을 끄는 곳');
});
