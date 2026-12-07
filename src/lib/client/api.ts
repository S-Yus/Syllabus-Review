"use client";

/** クライアント用 API 呼び出し。同一オリジン・JSON のみ。認証情報は HttpOnly Cookie（LocalStorage に保存しない） */

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
    public readonly retryAfter?: number,
  ) {
    super(message);
  }
  get isNetwork() {
    return this.code === "NETWORK_ERROR";
  }
}

let csrfToken: string | null = null;
export function setCsrfToken(t: string | null) {
  csrfToken = t;
}
export function getCsrfToken() {
  return csrfToken;
}

type ApiInit = { method?: string; body?: unknown; signal?: AbortSignal; csrf?: string | null };

/**
 * セッションのトークンは 24 時間ごとに更新され、そのとき CSRF トークンも変わる。画面を開いたままだと
 * 最初の送信が CSRF_FAILED になるため、学生セッションの共通トークンを使う呼び出しに限り、
 * トークンを取り直して 1 回だけ再送する（監査 UX-02）。CSRF 検証は本文の処理より前に行われるので再送しても二重処理にならない。
 */
export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
  try {
    return await apiOnce<T>(path, init);
  } catch (e) {
    const usesSharedToken = init.csrf === undefined && (init.method ?? "GET") !== "GET";
    if (!(e instanceof ApiError) || e.code !== "CSRF_FAILED" || !usesSharedToken) throw e;
    const s = await apiOnce<{ csrfToken?: string }>("/api/session", { signal: init.signal });
    if (!s.csrfToken) throw e;
    setCsrfToken(s.csrfToken);
    return apiOnce<T>(path, init);
  }
}

async function apiOnce<T>(path: string, init: ApiInit): Promise<T> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method !== "GET") {
    headers["Content-Type"] = "application/json";
    const token = init.csrf !== undefined ? init.csrf : csrfToken;
    if (token) headers["X-CSRF-Token"] = token;
  }
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: "same-origin",
      cache: "no-store",
      signal: init.signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, "NETWORK_ERROR", "通信できませんでした。ネットワーク接続を確認してください。");
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(
      res.status,
      err?.code ?? "UNKNOWN",
      err?.message ?? "エラーが発生しました。時間をおいて再度お試しください。",
      err?.details,
      Number(res.headers.get("Retry-After")) || undefined,
    );
  }
  return data as T;
}
