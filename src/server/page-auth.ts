import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getEnv } from "@/lib/config/env";
import { hmacHex, isWellFormedToken } from "@/lib/crypto";
import { withRedis } from "@/server/redis/client";
import { RedisKeys } from "@/server/redis/keys";
import { ADMIN_COOKIE, loadAdminSession, type AdminSession } from "@/server/services/admin-auth-service";
import { SESSION_COOKIE, canUseStudentFeatures, type SessionData } from "@/server/services/session-service";

/**
 * Server Component 用のセッション参照（読み取り専用）。
 * Server Component では Cookie を更新できないため、トークンのローテーションは行わない
 * （ローテーションはクライアントが /api/session を呼ぶ際に API 側で実施する）。
 */
export async function peekSession(): Promise<SessionData | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token || !isWellFormedToken(token, 32, 32)) return null;
  try {
    const key = RedisKeys.session(hmacHex(getEnv().SESSION_HMAC_SECRET, "session-token-v1", [token]));
    const raw = await withRedis((r) => r.get(key));
    if (!raw) return null;
    const data = JSON.parse(raw) as SessionData;
    if (!data.verified || Date.now() >= data.expiresAt) return null;
    return data;
  } catch {
    return null;
  }
}

/** 学生向けページ：未認証なら認証画面へ */
export async function requireStudentPage(nextPath: string): Promise<SessionData> {
  const s = await peekSession();
  if (!s) redirect(`/auth?next=${encodeURIComponent(nextPath)}`);
  if (!canUseStudentFeatures(s)) redirect("/auth/restricted");
  return s;
}

export async function peekAdmin(): Promise<AdminSession | null> {
  const jar = await cookies();
  try {
    return await loadAdminSession(jar.get(ADMIN_COOKIE)?.value);
  } catch {
    return null;
  }
}

export async function requireAdminPage(): Promise<AdminSession> {
  const a = await peekAdmin();
  if (!a) redirect("/admin/login");
  return a;
}
