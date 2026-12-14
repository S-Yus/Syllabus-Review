import type { ModelIdentity } from "@/features/moderation/types";

/**
 * ModerationProvider：ローカル推論サーバーへの「テキスト入力 → 構造化テキスト出力」のみの抽象。
 * ツール呼び出し・関数呼び出し・外部 URL の取得・ファイル操作の機能は持たせない。
 * 実装は外部のクラウド LLM へフォールバックしない（接続先は起動時に private ホストに限定して検証済み）。
 */
export interface CompletionRequest {
  system: string;
  user: string;
  schema: object;
  maxTokens: number;
  signal: AbortSignal;
}

export class ProviderError extends Error {
  constructor(
    public readonly kind: "TIMEOUT" | "HTTP" | "NETWORK" | "BAD_RESPONSE" | "TRUNCATED",
    message: string,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface ModerationProvider {
  readonly kind: "ollama" | "openai_compatible" | "mock";
  identity(): ModelIdentity;
  complete(req: CompletionRequest): Promise<string>;
  health(signal: AbortSignal): Promise<boolean>;
}

/** 推論サーバーの応答を上限付きで読む（巨大な応答でメモリを消費させない） */
export async function readLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ProviderError("BAD_RESPONSE", "response too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}${path}`;
}

/** fetch の共通設定：リダイレクトを追わない（別ホストへ誘導されない）・キャッシュしない */
export async function postJson(url: string, body: unknown, headers: Record<string, string>, signal: AbortSignal, maxBytes: number) {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", ...headers },
      body: JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
      signal,
    });
  } catch (e) {
    const name = (e as Error)?.name;
    if (name === "TimeoutError" || name === "AbortError") throw new ProviderError("TIMEOUT", "inference timed out");
    throw new ProviderError("NETWORK", "inference server unreachable");
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new ProviderError("HTTP", `inference server returned ${res.status}`);
  }
  const text = await readLimited(res, maxBytes);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ProviderError("BAD_RESPONSE", "inference server returned non-JSON");
  }
}
