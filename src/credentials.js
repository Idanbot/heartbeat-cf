export const DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export function parseDeviceAuth(env) {
  if (env.DEVICE_AUTH === undefined && env.DEVICE_AUTH_REQUIRED !== "true") {
    if (!env.HEARTBEAT_TOKEN || env.HEARTBEAT_TOKEN === env.STATUS_TOKEN) throw new Error("Invalid shared token");
    return null;
  }
  const { tokens, legacyIds } = JSON.parse(env.DEVICE_AUTH);
  if (!tokens || typeof tokens !== "object" || Array.isArray(tokens) || !Array.isArray(legacyIds)) {
    throw new Error("Invalid device credentials");
  }
  const validId = (id) => typeof id === "string" && DEVICE_ID_PATTERN.test(id);
  if (!legacyIds.every(validId) || !Object.keys(tokens).every(validId) ||
      (legacyIds.length && (!env.HEARTBEAT_TOKEN || env.HEARTBEAT_TOKEN === env.STATUS_TOKEN))) {
    throw new Error("Invalid device scope");
  }
  const seen = new Set([env.HEARTBEAT_TOKEN, env.STATUS_TOKEN]);
  for (const token of Object.values(tokens)) {
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token) || seen.has(token)) {
      throw new Error("Invalid or duplicate device token");
    }
    seen.add(token);
  }
  return { tokens, legacyIds };
}

// Resolve credentials before reading a request body. Enforce the ID before any D1 query.
export function writeScope(env, token) {
  const policy = parseDeviceAuth(env);
  if (!token) return null;
  if (!policy) return token === env.HEARTBEAT_TOKEN ? { allows: () => true } : null;
  if (token === env.HEARTBEAT_TOKEN && policy.legacyIds.length) {
    return { allows: (id) => policy.legacyIds.includes(id) };
  }
  const pair = Object.entries(policy.tokens).find(([, value]) => value === token);
  return pair ? { allows: (id) => id === pair[0] } : null;
}
