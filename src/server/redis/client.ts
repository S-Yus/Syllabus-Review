import Redis from "ioredis";
import { getEnv } from "@/lib/config/env";

/**
 * Redis クライアント（揮発データ専用：OTP・匿名セッション・レート制限・一時カウンター）。
 * 障害時は呼び出し側で安全側（拒否）に倒すため、オフラインキューは無効化しコマンドを即時失敗させる。
 */

const globalForRedis = globalThis as unknown as { __sitRedis?: Redis };

export class RedisUnavailableError extends Error {
  constructor(cause?: unknown) {
    super("Redis unavailable");
    this.name = "RedisUnavailableError";
    this.cause = cause;
  }
}

export function getRedis(): Redis {
  if (!globalForRedis.__sitRedis) {
    const client = new Redis(getEnv().REDIS_URL, {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      commandTimeout: 2000,
      lazyConnect: false,
    });
    // エラー内容（接続先等）はログに出さない。ヘルスチェックで検知する。
    client.on("error", () => {});
    globalForRedis.__sitRedis = client;
  }
  return globalForRedis.__sitRedis;
}

/** Redis 操作をラップし、失敗時は RedisUnavailableError に正規化する（fail-closed） */
export async function withRedis<T>(fn: (redis: Redis) => Promise<T>): Promise<T> {
  const redis = getRedis();
  if (redis.status === "wait" || redis.status === "connecting" || redis.status === "connect" || redis.status === "reconnecting") {
    try {
      await waitReady(redis, 2000);
    } catch (e) {
      throw new RedisUnavailableError(e);
    }
  }
  try {
    return await fn(redis);
  } catch (e) {
    if (e instanceof RedisUnavailableError) throw e;
    // ioredis の接続系エラーのみ変換し、ロジックエラーはそのまま投げる
    const msg = e instanceof Error ? e.message : "";
    if (/Connection|ECONNREFUSED|Stream isn't writeable|timed out|enableOfflineQueue|ETIMEDOUT|EPIPE/i.test(msg)) {
      throw new RedisUnavailableError(e);
    }
    throw e;
  }
}

function waitReady(redis: Redis, timeoutMs: number): Promise<void> {
  if (redis.status === "ready") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      cleanup();
      reject(new Error("Redis connect timed out"));
    }, timeoutMs);
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onEnd = () => {
      cleanup();
      reject(new Error("Connection ended"));
    };
    const cleanup = () => {
      clearTimeout(t);
      redis.off("ready", onReady);
      redis.off("end", onEnd);
    };
    redis.on("ready", onReady);
    redis.on("end", onEnd);
  });
}

export async function closeRedisForTests(): Promise<void> {
  const r = globalForRedis.__sitRedis;
  globalForRedis.__sitRedis = undefined;
  if (r) await r.quit().catch(() => r.disconnect());
}
