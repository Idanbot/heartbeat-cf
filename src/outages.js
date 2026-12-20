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
