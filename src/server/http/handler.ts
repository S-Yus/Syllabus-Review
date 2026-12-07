import { isIP } from "node:net";
import { z, type ZodType } from "zod";
import { getEnv } from "@/lib/config/env";
import { constantTimeEqual } from "@/lib/crypto";
import { AppError, Errors } from "@/lib/errors";
import { logger } from "@/server/logger";
import { RedisUnavailableError } from "@/server/redis/client";
import {
  SESSION_COOKIE,
  canUseStudentFeatures,
  loadSession,
  sessionCookieHeader,
  type SessionData,
} from "@/server/services/session-service";
import { ADMIN_COOKIE, loadAdminSession, type AdminSession } from "@/server/services/admin-auth-service";

/**
 * 全 API 共通の入口。
 * - 更新系: Origin 厳密照合 / application/json のみ / サイズ制限 / セッション利用時 CSRF トークン検証
 * - 応答: Cache-Control: private, no-store / DTO のみ / 内部例外を返さない
 */

export const DEFAULT_MAX_BODY_BYTES = 16 * 1024;

export type AuthMode = "none" | "session" | "student" | "admin";

export interface HandlerContext<TBody> {
  req: Request;
  params: Record<string, string>;
  body: TBody;
  session: SessionData | null;
  sessionToken: string | null;
  admin: AdminSession | null;
  adminToken: string | null;
  clientIp: string;
  /** レスポンスに追加する Set-Cookie */
  setCookies: string[];
}

export interface HandlerOptions<TBody> {
  route: string;
  auth: AuthMode;
  body?: ZodType<TBody>;
  maxBodyBytes?: number;
  /** セッション利用の更新系で CSRF 検証を省略しない（既定 true） */
  csrf?: boolean;
  /**
   * 成功・利用者起因のエラー（4xx）のアクセスログを出さない。投稿・編集・削除など、
   * ログの時刻が投稿時刻の記録になる経路で使う（監査 ANON-02）。5xx は運用のため記録する。
   */
  quietLog?: boolean;
}

type RouteParamsArg = { params: Promise<Record<string, string | string[]>> };

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k && !(k in out)) out[k] = v;
  }
  return out;
}

/** 信頼済みリバースプロキシ経由の場合のみ X-Forwarded-For を使用する */
export function getClientIp(req: Request): string {
  if (getEnv().TRUST_PROXY_HEADERS) {
    const xff = req.headers.get("x-forwarded-for");
    const first = xff?.split(",")[0]?.trim();
    if (first && isIP(first)) return first;
  }
  return "direct";
}

export function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(data === null ? null : JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

export function errorResponse(err: AppError): Response {
  const headers: Record<string, string> = {};
  if (err.retryAfterSeconds) headers["Retry-After"] = String(err.retryAfterSeconds);
  const body: Record<string, unknown> = { error: { code: err.code, message: err.message } };
  if (err.details !== undefined) (body.error as Record<string, unknown>).details = err.details;
  return jsonResponse(body, err.status, headers);
}

function checkOrigin(req: Request): void {
  const origin = req.headers.get("origin");
  const expected = new URL(getEnv().APP_ORIGIN).origin;
  if (!origin || origin !== expected) throw Errors.forbidden();
}

async function readJsonBody(req: Request, maxBytes: number): Promise<unknown> {
  const ct = req.headers.get("content-type") ?? "";
  const mime = ct.split(";")[0]?.trim().toLowerCase();
  if (mime !== "application/json") {
    throw new AppError("UNSUPPORTED_MEDIA_TYPE", 415, "application/json のみ受け付けます。");
  }
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new AppError("PAYLOAD_TOO_LARGE", 413, "リクエストが大きすぎます。");
  if (!req.body) return {};
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new AppError("PAYLOAD_TOO_LARGE", 413, "リクエストが大きすぎます。");
    }
    chunks.push(value);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError("BAD_REQUEST", 400, "JSON の形式が正しくありません。");
  }
}

export function zodDetails(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.slice(0, 30).map((i) => ({ path: i.path.join("."), message: i.message }));
}

export function apiHandler<TBody = undefined>(
  opts: HandlerOptions<TBody>,
  fn: (ctx: HandlerContext<TBody>) => Promise<Response | unknown>,
) {
  return async (req: Request, routeArg?: RouteParamsArg): Promise<Response> => {
    const started = Date.now();
    const ctx: HandlerContext<TBody> = {
      req,
      params: {},
      body: undefined as TBody,
      session: null,
      sessionToken: null,
      admin: null,
      adminToken: null,
      clientIp: "direct",
      setCookies: [],
    };
    let status = 500;
    try {
      // 本番の静的ルートでは params が undefined に解決されることがある
      const rawParams = (routeArg ? await routeArg.params : undefined) ?? {};
      for (const [k, v] of Object.entries(rawParams)) ctx.params[k] = Array.isArray(v) ? (v[0] ?? "") : v;
      ctx.clientIp = getClientIp(req);
      const mutating = MUTATING.has(req.method);
      if (mutating) checkOrigin(req);
      if (req.headers.get("content-type")?.toLowerCase().includes("multipart/form-data")) {
        throw new AppError("UNSUPPORTED_MEDIA_TYPE", 415, "application/json のみ受け付けます。");
      }

      const cookies = parseCookies(req.headers.get("cookie"));
      if (opts.auth === "session" || opts.auth === "student") {
        const token = cookies[SESSION_COOKIE] ?? null;
        const loaded = await loadSession(token);
        if (!loaded || !loaded.data.verified) throw Errors.unauthorized();
        ctx.session = loaded.data;
        ctx.sessionToken = loaded.rotatedToken ?? token;
        if (loaded.rotatedToken) {
          ctx.setCookies.push(sessionCookieHeader(loaded.rotatedToken, getEnv().NODE_ENV === "production"));
        }
        if (opts.auth === "student" && !canUseStudentFeatures(loaded.data)) {
          throw new AppError("STUDENT_ONLY", 403, "この機能は学生形式の大学メールアドレスで認証した場合のみ利用できます。");
        }
        if (mutating && opts.csrf !== false) {
          const header = req.headers.get("x-csrf-token") ?? "";
          // ローテーション直後でも旧 CSRF で 1 回は通らないよう、新しい値でのみ検証する
          if (!header || !constantTimeEqual(header, loaded.data.csrf)) throw Errors.csrf();
        }
      } else if (opts.auth === "admin") {
        const token = cookies[ADMIN_COOKIE] ?? null;
        const admin = await loadAdminSession(token);
        if (!admin) throw Errors.unauthorized();
        ctx.admin = admin;
        ctx.adminToken = token;
        if (mutating && opts.csrf !== false) {
          const header = req.headers.get("x-csrf-token") ?? "";
          if (!header || !constantTimeEqual(header, admin.csrf)) throw Errors.csrf();
        }
      }

      if (mutating) {
        const raw = await readJsonBody(req, opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
        if (opts.body) {
          const parsed = opts.body.safeParse(raw);
          if (!parsed.success) throw Errors.validation(zodDetails(parsed.error));
          ctx.body = parsed.data;
        }
      }

      const result = await fn(ctx);
      let res: Response;
      if (result instanceof Response) res = result;
      else res = jsonResponse(result ?? { ok: true }, 200);
      for (const c of ctx.setCookies) res.headers.append("Set-Cookie", c);
      status = res.status;
      return res;
    } catch (e) {
      let err: AppError;
      if (e instanceof AppError) err = e;
      else if (e instanceof RedisUnavailableError) err = Errors.unavailable();
      else if (e instanceof z.ZodError) err = Errors.validation(zodDetails(e));
      else {
        logger.error("api.unhandled_error", { route: opts.route, method: req.method, errorName: (e as Error)?.name });
        err = new AppError("INTERNAL_ERROR", 500, "予期しないエラーが発生しました。時間をおいて再度お試しください。");
      }
      status = err.status;
      const res = errorResponse(err);
      for (const c of ctx.setCookies) res.headers.append("Set-Cookie", c);
      return res;
    } finally {
      if (!opts.quietLog || status >= 500) {
        logger.info("api.request", { route: opts.route, method: req.method, status, durationMs: Date.now() - started });
      }
    }
  };
}
