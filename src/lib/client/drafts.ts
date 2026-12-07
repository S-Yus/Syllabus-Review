"use client";

/**
 * レビュー下書き（localStorage）。GPA 帯・獲得成績を含むため、共用端末に残り続けないようにする（監査 PRIV-01）。
 * - 期限（24 時間）切れの下書きは、どの画面を開いた時点でも削除する（以前はその講義のフォームを開いたときだけ）
 * - ログアウト時は期限内の下書きも削除する
 */
export const DRAFT_PREFIX = "sit-review-draft:";
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export const draftKey = (offeringId: string) => `${DRAFT_PREFIX}${offeringId}`;

function draftKeys(): string[] {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(DRAFT_PREFIX)) keys.push(k);
  }
  return keys;
}

export function purgeExpiredDrafts(now = Date.now()): void {
  try {
    for (const k of draftKeys()) {
      let expired = true;
      try {
        const savedAt = (JSON.parse(localStorage.getItem(k) ?? "null") as { savedAt?: unknown } | null)?.savedAt;
        expired = typeof savedAt !== "number" || now - savedAt >= DRAFT_TTL_MS;
      } catch {
        expired = true;
      }
      if (expired) localStorage.removeItem(k);
    }
  } catch {
    /* localStorage が使えない環境 */
  }
}

export function clearAllDrafts(): void {
  try {
    for (const k of draftKeys()) localStorage.removeItem(k);
  } catch {
    /* noop */
  }
}
