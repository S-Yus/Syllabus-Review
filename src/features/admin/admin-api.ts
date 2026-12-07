"use client";

import { api } from "@/lib/client/api";

/** 管理者用 CSRF トークン（学生用とは別。メモリ上のみ保持） */
let adminCsrf: string | null = null;
export function setAdminCsrf(t: string | null) {
  adminCsrf = t;
}

export function adminApi<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  return api<T>(path, { ...init, csrf: adminCsrf });
}

export const ADMIN_REASON_LABELS: Record<string, string> = {
  POLICY_COMPLIANT: "規約に適合",
  PERSONAL_INFORMATION: "個人情報",
  DEFAMATION: "名誉毀損",
  HARASSMENT: "誹謗中傷・ハラスメント",
  EXAM_CONTENT: "試験・解答の共有",
  COPYRIGHT: "著作権",
  RIGHTS_REQUEST: "権利者からの依頼",
  SPAM_OR_MANIPULATION: "スパム・操作",
  INACCURATE: "不正確",
  WRONG_COURSE: "科目違い",
  OTHER: "その他",
};
