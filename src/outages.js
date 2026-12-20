import { nextRetry, sendTelegram } from "./telegram.js";

// History is updated by D1 triggers in the same transaction as each state change.
export async function history(db, id, limit, before) {
  const now = Date.now();
  const { results } = await db.prepare(
    `SELECT id, device_id, started_at, recovered_at, down_alert_sent_at, recovery_sent_at
       FROM outages WHERE device_id = ? AND id < ? ORDER BY id DESC LIMIT ?`,
  ).bind(id, before, limit + 1).all();
  const page = results.slice(0, limit);
  return {
    outages: page.map((row) => ({
      ...row,
      duration_seconds: Math.max(0, Math.floor(
        ((row.recovered_at ? Date.parse(row.recovered_at) : now) - Date.parse(row.started_at)) / 1000,
      )),
    })),
    next_before: results.length > limit ? page.at(-1).id : null,
  };
}

export async function uptime(db, id, days) {
  const now = Date.now();
  const end = new Date(now).toISOString();
  const start = new Date(now - days * 86400000).toISOString();
  const result = await db.prepare(
    `WITH coverage AS (
       SELECT id, MAX(COALESCE(monitored_since, last_timestamp), ?1) AS since
         FROM devices WHERE id = ?2
     )
     SELECT since, COUNT(o.id) AS incidents,
            SUM((julianday(MIN(COALESCE(o.recovered_at, ?3), ?3))
                 - julianday(MAX(o.started_at, since))) * 86400000) AS down_ms
       FROM coverage c LEFT JOIN outages o ON o.device_id = c.id
        AND (o.recovered_at IS NULL OR o.recovered_at > since) AND o.started_at < ?3
      GROUP BY c.id, since`,
  ).bind(start, id, end).first();
  if (!result) return null;
  const total = Math.max(0, now - Date.parse(result.since));
  const down = Math.max(0, Math.min(total, Math.round(result.down_ms || 0)));
  return {
    id, since: result.since, until: end, incidents: result.incidents,
    monitored_seconds: Math.floor(total / 1000), downtime_seconds: Math.floor(down / 1000),
    uptime_percent: total ? Number((100 * (1 - down / total)).toFixed(4)) : null,
  };
}

// One statement chooses and leases a due notification. A newer down alert
// supersedes any undelivered recovery for an older incident.
export async function sendRecoveries(env, cutoff, leaseSeconds) {
  for (let i = 0; i < 5; i++) {
    const now = Date.now();
    const claim = crypto.randomUUID();
    const { results } = await env.DB.prepare(
      `UPDATE outages SET claim_token = ?1, claim_until = ?2, attempts = attempts + 1
       WHERE id = (
         SELECT o.id FROM outages o JOIN devices d ON d.id = o.device_id
          WHERE o.recovered_at IS NOT NULL AND o.down_alert_sent_at IS NOT NULL
            AND o.recovery_sent_at IS NULL AND (o.retry_at IS NULL OR o.retry_at <= ?3)
            AND (o.claim_until IS NULL OR o.claim_until <= ?3)
            AND d.heartbeat = 1 AND d.last_healthy_timestamp >= ?4
            AND d.unavailable_since_timestamp IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM outages newer WHERE newer.device_id = o.device_id
                AND newer.id > o.id AND newer.down_alert_sent_at IS NOT NULL
            )
          ORDER BY o.recovered_at, o.id LIMIT 1
       ) RETURNING id, device_id, started_at, recovered_at, attempts`,
    ).bind(claim, new Date(now + leaseSeconds * 1000).toISOString(),
      new Date(now).toISOString(), cutoff(now)).all();
    const row = results[0];
    if (!row) break;
    const minutes = Math.max(1, Math.ceil((Date.parse(row.recovered_at) - Date.parse(row.started_at)) / 60000));
    const delivery = await sendTelegram(env, [
      "Device recovered", "ID: " + row.device_id, "Outage detected: " + row.started_at,
      "Healthy again: " + row.recovered_at, "Observed downtime: " + minutes + " min",
    ].join("\n"));
    await env.DB.prepare(
      `UPDATE outages SET recovery_sent_at = ?, retry_at = ?, claim_token = NULL, claim_until = NULL
       WHERE id = ? AND claim_token = ?`,
    ).bind(delivery.ok ? new Date().toISOString() : null, delivery.ok ? null : nextRetry(row.attempts, delivery),
      row.id, claim).run();
    const event = { id: row.device_id, incident: row.id };
    if (delivery.ok) console.log({ event: "recovery_delivered", ...event });
    else console.error({ event: "recovery_failed", ...event, error: delivery.error });
  }
}
