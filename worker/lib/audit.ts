/**
 * Append-only audit log (triggers in migrations/0001 forbid UPDATE and DELETE). Never write phone numbers, PINs,
 * keys or tokens into `detail`.
 */
export interface AuditEntry {
  sellerId: string | null;
  actorId: string | null;
  action: string;
  subject?: string | null;
  detail?: Record<string, unknown>;
  ipHash?: string | null;
}

/** `when` makes the entry conditional (for example: only if the row it describes was actually written). */
export function auditStmt(
  db: D1Database,
  at: number,
  e: AuditEntry,
  when?: { sql: string; args: unknown[] },
): D1PreparedStatement {
  const values = [
    e.sellerId,
    at,
    e.actorId,
    e.action,
    e.subject ?? null,
    JSON.stringify(e.detail ?? {}),
    e.ipHash ?? null,
  ];
  if (!when) {
    return db
      .prepare(
        'INSERT INTO audit_log (seller_id, at, actor_id, action, subject, detail, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(...values);
  }
  return db
    .prepare(
      `INSERT INTO audit_log (seller_id, at, actor_id, action, subject, detail, ip_hash)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${when.sql}`,
    )
    .bind(...values, ...when.args);
}
