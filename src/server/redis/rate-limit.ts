import { withRedis } from "./client";
import { RedisKeys } from "./keys";

export interface LimitRule {
  name: string;
  limit: number;
  windowSeconds: number;
}

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number; rule: string };

/**
 * 複数の固定窓レート制限を「全て確認してから全て加算」する Lua スクリプト。
 * 原子的に実行されるため、並列リクエストでも上限を超えて加算されない。
 * 戻り値: {0} = 許可 / {1, ttl, index} = 拒否
 */
const MULTI_LIMIT_LUA = `
local n = #KEYS
for i = 1, n do
  local limit = tonumber(ARGV[(i - 1) * 2 + 1])
  local current = tonumber(redis.call('GET', KEYS[i]) or '0')
  if current >= limit then
    local ttl = redis.call('TTL', KEYS[i])
    if ttl < 1 then ttl = tonumber(ARGV[(i - 1) * 2 + 2]) end
    return {1, ttl, i}
  end
end
for i = 1, n do
  local window = tonumber(ARGV[(i - 1) * 2 + 2])
  local v = redis.call('INCR', KEYS[i])
  if v == 1 then redis.call('EXPIRE', KEYS[i], window) end
  if redis.call('TTL', KEYS[i]) < 0 then redis.call('EXPIRE', KEYS[i], window) end
end
return {0}
`;

export interface LimitTarget {
  scope: string;
  subject: string;
  rules: readonly LimitRule[];
}

/** 指定された全ルールを原子的に検査・加算する。Redis 障害時は RedisUnavailableError（呼び出し側で拒否） */
export async function consumeRateLimits(targets: readonly LimitTarget[]): Promise<RateLimitResult> {
  const keys: string[] = [];
  const args: string[] = [];
  const names: string[] = [];
  for (const t of targets) {
    for (const r of t.rules) {
      keys.push(RedisKeys.rateLimit(t.scope, r.name, t.subject));
      args.push(String(r.limit), String(r.windowSeconds));
      names.push(r.name);
    }
  }
  if (keys.length === 0) return { allowed: true };
  const res = (await withRedis((redis) => redis.eval(MULTI_LIMIT_LUA, keys.length, ...keys, ...args))) as number[];
  if (res[0] === 0) return { allowed: true };
  const idx = (res[2] ?? 1) - 1;
  return { allowed: false, retryAfterSeconds: Math.max(1, Number(res[1] ?? 60)), rule: names[idx] ?? "unknown" };
}
