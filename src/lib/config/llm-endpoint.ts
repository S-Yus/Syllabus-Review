import { isIP } from "node:net";

/**
 * ローカル推論サーバーの接続先の検証（Local LLM Semantic Moderation）。
 * 外部のクラウド LLM へ本文を送らないため、接続先は「ループバック・プライベートアドレス・閉域網・
 * Docker 内部のサービス名」に限定する。公開ホスト名・グローバル IP は拒否する。
 * 名前解決の結果までは検証しない（DNS を書き換えられる運営者・侵入者は対象外。LLM_DEPLOYMENT.md 参照）。
 */
export function isPrivateLlmHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost") return true;
  const kind = isIP(h);
  if (kind === 4) {
    const [a, b] = h.split(".").map(Number) as [number, number];
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      // WireGuard・Tailscale 等で使われる CGNAT 帯
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (kind === 6) return h === "::1" || /^f[cd][0-9a-f]{2}:/.test(h);
  // Docker Compose のサービス名（ドットなし）、閉域網用の予約済みドメイン
  if (/^[a-z0-9][a-z0-9-]{0,62}$/.test(h)) return true;
  return /\.(internal|local|lan|home\.arpa)$/.test(h);
}

export function validateLlmEndpoint(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "MODERATION_LLM_URL is not a valid URL";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "MODERATION_LLM_URL must use http or https";
  if (u.username || u.password) return "MODERATION_LLM_URL must not contain credentials (use MODERATION_LLM_API_KEY)";
  if (!isPrivateLlmHost(u.hostname)) {
    return "MODERATION_LLM_URL must point to a local/private inference server (loopback, RFC1918, CGNAT/VPN, or an internal service name); external cloud LLMs are not allowed";
  }
  return null;
}
