/**
 * 테스트가 실제 운영 기록(data/monitoring-*.json, snapshotLog.json, properties-config.json)을
 * 덮어쓰지 않도록 저장 폴더를 임시 폴더로 바꾼다.
 *
 * 감시 프로그램·숙소 저장소는 가져오는 순간 저장 위치를 정하므로, 이 파일을 반드시 그 모듈보다 먼저 import 한다.
 *   import '../helpers/isolateDataDir.js';
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 이미 지정돼 있어도 항상 새 임시 폴더로 — 테스트는 어떤 경우에도 실제 폴더를 쓰면 안 된다
export const TEST_DATA_DIR = mkdtempSync(join(tmpdir(), 'propos-test-data-'));
process.env.PROPOS_DATA_DIR = TEST_DATA_DIR;

// 프로세스가 끝날 때 지운다 — 예전엔 지우지 않아 시험을 돌릴 때마다 임시 폴더가 쌓였다(TCR-04).
// node:test 의 after 를 쓰지 않는다 — 시험 밖(자식 프로세스 등)에서 불러도 시험 요약을 출력하지 않게.
// 격리 감시 장치(isolationGuard)의 "남은 임시 파일" 검사보다 먼저 지우도록 맨 앞에 건다.
process.prependListener('exit', () => rmSync(TEST_DATA_DIR, { recursive: true, force: true }));

