/**
 * structuredLog — 서버 전용 파일의 console(server/observability/console.js)이 남긴 한 줄을 읽는 시험 도우미.
 *
 * 서버 코드의 console.error('[태그] 무엇이 실패:', e.message) 는 이제 인자 여러 개가 아니라
 * 가린 JSON 한 줄 {"level":"ERROR",…,"tag":"태그","message":"무엇이 실패: …"} 로 남는다(error_observability 10절).
 * 전역 console.error 를 가로챈 시험은 그 한 줄을 이 도우미로 읽어 비교한다.
 */
import assert from 'node:assert/strict';

/** 가로챈 console 인자(배열) → 구조화 로그 객체. 인자가 JSON 한 줄이 아니면 실패한다. */
export function logLine(args) {
  assert.equal(args.length, 1, '구조화 로그는 인자 하나(JSON 한 줄)');
  assert.equal(typeof args[0], 'string', '구조화 로그는 문자열 한 줄');
  return JSON.parse(args[0]);
}

/** 옛 console 문장 모양 "[태그] 문장" — 태그·문장 칸만 이어 붙인다(오류 요약 error 칸은 따로 본다) */
export function logText(args) {
  const line = logLine(args);
  return `${line.tag ? `[${line.tag}] ` : ''}${line.message ?? ''}`;
}
