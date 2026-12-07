import { TEST_ORIGIN } from "../setup/test-env";

type Handler = (req: Request, ctx?: { params: Promise<Record<string, string | string[]>> }) => Promise<Response>;

export interface CallOptions {
  method?: string;
  path?: string;
  body?: unknown;
  rawBody?: string;
  params?: Record<string, string>;
  headers?: Record<string, string>;
  origin?: string | null;
  csrf?: string | null;
}

export interface CallResult<T = Record<string, unknown>> {
  status: number;
  json: T;
  headers: Headers;
  res: Response;
}

/** Cookie と CSRF トークンを保持する簡易クライアント（ブラウザ 1 台に相当） */
export class TestClient {
  cookies = new Map<string, string>();
  csrf: string | null = null;
  constructor(public ip = "198.51.100.10") {}

  async call<T = Record<string, unknown>>(handler: Handler, o: CallOptions = {}): Promise<CallResult<T>> {
    const method = o.method ?? (o.body !== undefined || o.rawBody !== undefined ? "POST" : "GET");
    const headers = new Headers(o.headers);
    headers.set("x-forwarded-for", this.ip);
    if (method !== "GET") {
      if (o.origin !== null) headers.set("origin", o.origin ?? TEST_ORIGIN);
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
      const token = o.csrf === undefined ? this.csrf : o.csrf;
      if (token) headers.set("x-csrf-token", token);
    }
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const req = new Request(`${TEST_ORIGIN}${o.path ?? "/api/test"}`, {
      method,
      headers,
      body: method === "GET" ? undefined : (o.rawBody ?? JSON.stringify(o.body ?? {})),
    });
    const res = await handler(req, { params: Promise.resolve(o.params ?? {}) });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const idx = pair!.indexOf("=");
      const name = pair!.slice(0, idx);
      const value = pair!.slice(idx + 1);
      if (/Max-Age=0/.test(c) || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await res.clone().text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json: json as T, headers: res.headers, res };
  }
}
