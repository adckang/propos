import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  appendToQueue,
  readQueue,
  removeFromQueue,
  moveToDeadLetter,
} from "../../scripts/outbox.mjs";

let tmpDir;

// 테스트 격리: 매 test마다 새 임시 디렉토리
const setupDir = async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "propos-outbox-test-"));
};
const teardownDir = async () => {
  await rm(tmpDir, { recursive: true, force: true });
};

function event(id, overrides = {}) {
  return Object.freeze({
    id,
    type: "check_out_detected",
    property_id: "paju201",
    device_time: "2026-12-03T04:30:00.000Z",
    retry: 0,
    ...overrides,
  });
}

describe("outbox.mjs — appendToQueue / readQueue", () => {
  beforeEach(setupDir);
  afterEach(teardownDir);

  test("이벤트 1개 추가 → readQueue에서 정확히 1개 반환", async () => {
    const qPath = join(tmpDir, "eventQueue.ndjson");
    const record = event("uuid-1");
    await appendToQueue(qPath, record);
    const raw = await readFile(qPath, "utf8");
    const [line, end, ...extra] = raw.split("\n");
    assert.equal(end, "");
    assert.deepEqual(extra, []);
    assert.deepEqual(JSON.parse(line), record);
    assert.deepEqual(await readQueue(qPath), [record]);
  });

  test("이벤트 여러 개 추가 → 삽입 순서 보장", async () => {
    const qPath = join(tmpDir, "eventQueue.ndjson");
    const records = [
      event("uuid-1"),
      event("uuid-2", { type: "check_in_detected" }),
      event("uuid-3", { property_id: "paju202", retry: 1 }),
    ];
    for (const record of records) await appendToQueue(qPath, record);
    assert.deepEqual(await readQueue(qPath), records);
  });

  test("파일 없을 때 readQueue → 빈 배열 반환 (에러 없음)", async () => {
    const qPath = join(tmpDir, "nonexistent.ndjson");
    assert.deepEqual(await readQueue(qPath), []);
    await assert.rejects(readFile(qPath), { code: "ENOENT" });
  });

  test("마지막 줄 손상 시 나머지 정상 줄만 읽음", async () => {
    const qPath = join(tmpDir, "eventQueue.ndjson");
    const first = event("uuid-1");
    const second = event("uuid-2", { type: "check_in_detected", retry: 1 });
    // 중간 손상 뒤에도 읽기를 재개하며, 쓰다가 끊긴 마지막 줄을 건너뛴다.
    await writeFile(qPath, [
      JSON.stringify(first), "", '{"id":', JSON.stringify(second), '{"id":"uuid-3"',
    ].join("\n"));
    assert.deepEqual(await readQueue(qPath), [first, second]);
  });
});

describe("outbox.mjs — removeFromQueue", () => {
  beforeEach(setupDir);
  afterEach(teardownDir);

  test("처리 완료 이벤트 제거 → 파일에서 사라짐", async () => {
    const qPath = join(tmpDir, "eventQueue.ndjson");
    const remaining = event("uuid-2", { type: "check_in_detected", retry: 1 });
    await appendToQueue(qPath, event("uuid-1"));
    await appendToQueue(qPath, remaining);
    await removeFromQueue(qPath, "uuid-1");
    assert.deepEqual(await readQueue(qPath), [remaining]);
  });

  test("존재하지 않는 id 제거 → 에러 없이 파일 유지", async () => {
    const qPath = join(tmpDir, "eventQueue.ndjson");
    const record = event("uuid-1");
    await appendToQueue(qPath, record);
    const before = await readFile(qPath, "utf8");
    await removeFromQueue(qPath, "uuid-none");
    assert.equal(await readFile(qPath, "utf8"), before);
    assert.deepEqual(await readQueue(qPath), [record]);
  });

  test("마지막 항목 제거 후 readQueue → 빈 배열", async () => {
    const qPath = join(tmpDir, "eventQueue.ndjson");
    await appendToQueue(qPath, event("uuid-only"));
    await removeFromQueue(qPath, "uuid-only");
    assert.deepEqual(await readQueue(qPath), []);
  });
});

describe("outbox.mjs — moveToDeadLetter", () => {
  beforeEach(setupDir);
  afterEach(teardownDir);

  test("원본 큐에서 제거 + deadLetter에 추가", async () => {
    const qPath = join(tmpDir, "eventQueue.ndjson");
    const dlPath = join(tmpDir, "deadLetter.ndjson");
    const target = event("uuid-bad", { retry: 3 });
    const remaining = event("uuid-pending", { retry: 1 });
    const previous = event("uuid-previous", { type: "complaint_detected", retry: 3 });
    await appendToQueue(qPath, target);
    await appendToQueue(qPath, remaining);
    await appendToQueue(dlPath, previous);
    await moveToDeadLetter(qPath, dlPath, target.id);
    assert.deepEqual(await readQueue(qPath), [remaining]);
    assert.deepEqual(await readQueue(dlPath), [previous, target]);
  });

  test("deadLetter 파일 없어도 자동 생성", async () => {
    const qPath = join(tmpDir, "eventQueue.ndjson");
    const dlPath = join(tmpDir, "nonexistent-dl.ndjson");
    const target = event("uuid-x", { type: "complaint_detected", property_id: "paju202", retry: 3 });
    await appendToQueue(qPath, target);
    await moveToDeadLetter(qPath, dlPath, target.id);
    assert.deepEqual(await readQueue(dlPath), [target]);
    assert.deepEqual(await readQueue(qPath), []);
  });
});
