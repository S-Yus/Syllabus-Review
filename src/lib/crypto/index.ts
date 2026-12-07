import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual, createHash } from "node:crypto";

/**
 * 暗号ユーティリティ。Node.js 標準 crypto のみを使用し、独自プロトコルは実装しない。
 */

/** 暗号学的に安全な乱数で base64url トークンを生成する */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** 時刻情報を含まないランダム UUID (v4) */
export function randomId(): string {
  return randomUUID();
}

/** 8 桁の数値 OTP（先頭 0 を保持した文字列） */
export function generateOtp(digits = 8): string {
  const max = 10 ** digits;
  return randomInt(0, max).toString().padStart(digits, "0");
}

/**
 * 曖昧さのない連結のため、各要素を「バイト長(4byte BE) + UTF-8 バイト列」で符号化する。
 * "a:b" + "c" と "a" + "b:c" のような衝突を防ぐ。
 */
export function encodeParts(parts: readonly string[]): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const data = Buffer.from(part, "utf8");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    chunks.push(len, data);
  }
  return Buffer.concat(chunks);
}

/** 用途ラベル付き HMAC-SHA256（hex）。label によりドメイン分離する */
export function hmacHex(secret: string | Buffer, label: string, parts: readonly string[]): string {
  return createHmac("sha256", secret)
    .update(encodeParts([label, ...parts]))
    .digest("hex");
}

/** 定数時間比較（長さが異なる場合も比較時間が入力値に依存しにくいようハッシュ化してから比較） */
export function constantTimeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}

export function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** base64url 形式で一定以上のエントロピーを持つ値か検査（クライアント入力の形式検証用） */
export function isWellFormedToken(value: unknown, minBytes = 32, maxBytes = 64): value is string {
  if (typeof value !== "string") return false;
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return false;
  const bytes = Math.floor((value.length * 6) / 8);
  return bytes >= minBytes && bytes <= maxBytes;
}
