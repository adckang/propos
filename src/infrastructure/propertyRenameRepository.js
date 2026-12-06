/**
 * 숙소 식별자 이전 — 이름 변경 / 레거시(prop_…) → 이름 (D-016)
 *
 * property_id TEXT 컬럼을 가진 테이블을 한 트랜잭션에서 옮긴다.
 * FK(→ property_cleaning_config.property_id)는 ON UPDATE CASCADE 이므로 레지스트리를 먼저 바꾸면
 * 하위 행이 DB에서 함께 따라온다 (data/migrate-property-fk-cascade.sql). 그래도 아래 UPDATE 를 남겨
 * FK 가 없는 환경(레거시 events 등)도 같은 코드로 옮긴다.
 * db는 인자로 주입 ({ connect() → { query, release } } — pg Pool 인터페이스).
 *
 * 안전 규칙
 *   - 이전할 행이 하나도 없으면 아무것도 하지 않는다 (재실행해도 안전 = idempotent)
 *   - 대상 이름이 이미 다른 숙소로 등록돼 있으면 거절 (두 숙소의 이력을 합치지 않는다)
 *   - 유니크 제약 충돌 등 어떤 오류든 전체 롤백
 */
import { AppError } from "../domain/appError.js";

// property_id 컬럼을 가진 테이블. 레지스트리는 name 컬럼도 새 이름으로 맞춘다.
const TABLES = [
  { table: "property_cleaning_config", set: "property_id = $2, name = $2, updated_at = NOW()" },
  { table: "property_reservations" }, // cleaning_jobs 의 복합 FK 가 참조 — 환경에 따라 없을 수 있음
  { table: "cleaning_jobs" },
  { table: "property_calendar_blockers" },
  { table: "events" },
];

export const RENAMED_TABLES = TABLES.map((t) => t.table);

/**
 * code: INVALID(입력 오류, 400) | TARGET_EXISTS(대상 이름이 이미 등록됨, 409) | CONFLICT(유니크 충돌, 409)
 * 공통 오류 타입(AppError)이라 status 를 함께 갖는다 — 청소 API 가 그대로 응답한다(ERR-C01).
 */
export class PropertyRenameError extends AppError {
  constructor(code, message) {
    super(code, message, { status: code === "INVALID" ? 400 : 409 });
    this.name = "PropertyRenameError";
  }
}

const isId = (v) => typeof v === "string" && v.trim().length > 0;

async function presentTables(client) {
  const { rows } = await client.query(
    `SELECT n AS table_name FROM unnest($1::text[]) AS n WHERE to_regclass(n) IS NOT NULL`,
    [RENAMED_TABLES]
  );
  const present = new Set(rows.map((r) => r.table_name));
  return TABLES.filter((t) => present.has(t.table)); // 없는 테이블은 건너뜀
}

async function countRows(client, tables, propertyId) {
  const counts = {};
  for (const { table } of tables) {
    // table 은 위 상수 목록에서만 오므로 식별자 보간이 안전하다
    const { rows } = await client.query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE property_id = $1`, [propertyId]);
    counts[table] = Number(rows[0]?.n) || 0;
  }
  return counts;
}

/**
 * @param {object} db  pg Pool
 * @param {string} from  이전 식별자 (레거시 prop_… 또는 변경 전 이름)
 * @param {string} to    새 식별자 (= 새 이름)
 * @param {{ dryRun?: boolean }} [opts]
 * @returns {Promise<
 *   { ok: true, alreadyMigrated: true }
 * | { ok: true, dryRun: true, wouldMove: Record<string, number> }
 * | { ok: true, moved: Record<string, number> }>}
 * @throws {PropertyRenameError}
 */
export async function renamePropertyId(db, from, to, { dryRun = false } = {}) {
  if (!isId(from) || !isId(to)) throw new PropertyRenameError("INVALID", "이전/새 숙소 이름이 필요해요");
  if (from === to) throw new PropertyRenameError("INVALID", "이전 이름과 새 이름이 같아요");

  const client = await db.connect();
  try {
    await client.query("BEGIN");

    const tables = await presentTables(client);
    const counts = await countRows(client, tables, from);
    const total = Object.values(counts).reduce((s, n) => s + n, 0);

    if (total === 0) {
      await client.query("ROLLBACK");
      return { ok: true, alreadyMigrated: true };
    }

    const { rows: taken } = await client.query(
      "SELECT 1 FROM property_cleaning_config WHERE property_id = $1",
      [to]
    );
    if (taken.length) throw new PropertyRenameError("TARGET_EXISTS", `이미 "${to}" 숙소가 등록돼 있어요`);

    if (dryRun) {
      await client.query("ROLLBACK");
      return { ok: true, dryRun: true, wouldMove: counts };
    }

    // 레지스트리(부모)가 tables 의 첫 항목 — FK CASCADE 가 하위 행을 먼저 옮기므로 이후 UPDATE 의
    // rowCount 는 0 일 수 있다. 옮겨진 행 수는 사전 집계(counts)를 기준으로 보고한다.
    for (const { table, set } of tables) {
      await client.query(
        `UPDATE ${table} SET ${set ?? "property_id = $2"} WHERE property_id = $1`,
        [from, to]
      );
    }
    const moved = counts;

    await client.query("COMMIT");
    return { ok: true, moved };
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch { /* 이미 종료된 트랜잭션 */ }
    if (err instanceof PropertyRenameError) throw err;
    if (err?.code === "23505") {
      throw new PropertyRenameError("CONFLICT", `"${to}" 이름에 이미 데이터가 있어 이력을 합칠 수 없어요`);
    }
    throw err;
  } finally {
    client.release();
  }
}
