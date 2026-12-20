import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

export async function smokeTest(baseUrl, statusToken, fetcher = fetch) {
  assert(baseUrl, "Set CF_WORKER_URL");
  assert(statusToken, "Set STATUS_TOKEN");
  const base = new URL(baseUrl);
  assert(
    base.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname),
    "Use HTTPS for remote smoke tests",
  );
  const options = () => ({
    headers: { "x-status-token": statusToken },
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });

  for (const path of ["/status", "/health", "/version", "/uptime?id=pi4", "/outages?id=pi4"]) {
    const denied = await fetcher(new URL(path, base), {
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    });
    assert.equal(denied.status, 401, path + " must require authentication");
    await denied.body?.cancel();
  }

  const health = await fetcher(new URL("/health", base), options());
  assert.equal(health.status, 200, "D1 schema/binding health check failed");
  assert.deepEqual(await health.json(), { ok: true, database: "ok" });

  const status = await fetcher(new URL("/status?limit=1", base), options());
  assert.equal(status.status, 200, "Authenticated status request failed");
  assert(Array.isArray(await status.json()), "Status response must be an array");
}

export async function checkPublicFeed(baseUrl, expectedIds, fetcher = fetch) {
  for (const path of ["/", "/public/status"]) {
    const response = await fetcher(new URL(path, baseUrl), {
      headers: { origin: "https://portfolio.invalid" },
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    });
    if (expectedIds === null) {
      assert.equal(response.status, path === "/" ? 401 : 404);
      await response.body?.cancel();
      continue;
    }
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.equal(response.headers.get("access-control-allow-credentials"), null);
    const rows = await response.json();
    assert(Array.isArray(rows));
    assert.deepEqual(rows.map(row => row.id).sort(), [...expectedIds].sort());
    for (const row of rows) {
      assert.deepEqual(Object.keys(row).sort(), ["heartbeat", "id", "last_timestamp", "name"]);
      assert([0, 1].includes(row.heartbeat));
      assert(Number.isFinite(Date.parse(row.last_timestamp)));
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await smokeTest(process.env.CF_WORKER_URL, process.env.STATUS_TOKEN);
    console.log("Smoke test passed: authentication, D1 schema/binding, and status reads");
  } catch (error) {
    console.error(`Smoke test failed: ${error.message}`);
    process.exitCode = 1;
  }
}
