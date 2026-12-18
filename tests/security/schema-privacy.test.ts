import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getDb } from "@/server/db/client";

/**
 * 永続 DB に匿名性を損なう列が存在しないことを検査する。
 * 例外：権利者削除依頼（rights_requests）の連絡先。大学メール認証を持たない外部の権利者に回答するため必要。
 * 学生の認証・投稿とは結び付けず、対応完了から 90 日（最長 180 日）で削除する。
 * 例外：admin_credentials.device_type は管理者パスキーの認証器種別（WebAuthn の singleDevice/multiDevice）であり学生情報ではない。
 */
const ALLOWED = new Set(["rights_requests.contact_email", "rights_requests.contact_name", "admin_credentials.device_type"]);
const FORBIDDEN = /email|mail|ip_?addr|^ip$|user_?agent|student|session|device|fingerprint|otp|phone|real_?name|login|account|token(?!_hash)|poster|author|submitter|reporter/i;

describe("スキーマのプライバシー", () => {
  it("禁止された個人情報・連結子の列が存在しない", async () => {
    const cols = await getDb().$queryRaw<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`;
    expect(cols.length).toBeGreaterThan(50);
    const violations = cols.map((c) => `${c.table_name}.${c.column_name}`).filter((n) => FORBIDDEN.test(n.split(".")[1]!) && !ALLOWED.has(n));
    expect(violations).toEqual([]);
  });

  it("重複投稿防止キーとレビューを結ぶ列がない", async () => {
    const cols = await getDb().$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'review_submission_keys'`;
    expect(cols.map((c) => c.column_name).sort()).toEqual(["expires_date", "nullifier_hash", "offering_id"].sort());
  });

  it("発行記録・投稿権のグループは時刻の列を持たず、互いに・投稿と結ぶ列もない（D-26）", async () => {
    const cols = await getDb().$queryRaw<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_name IN ('issuance_records', 'credential_members', 'credential_roots') ORDER BY table_name, column_name`;
    const byTable = (t: string) => cols.filter((c) => c.table_name === t).map((c) => c.column_name).sort();
    expect(byTable("issuance_records")).toEqual(["count", "tag", "term"]);
    expect(byTable("credential_members")).toEqual(["commitment", "leaf_index", "term"]);
    expect(byTable("credential_roots")).toEqual(["root", "size", "term"]);
    const fks = await getDb().$queryRaw<{ table_name: string }[]>`
      SELECT tc.table_name FROM information_schema.table_constraints tc
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_name IN ('issuance_records', 'credential_members', 'credential_roots')`;
    expect(fks).toEqual([]);
  });

  it("レビューの日時は日付のみ（時刻を保存しない）", async () => {
    const cols = await getDb().$queryRaw<{ column_name: string; data_type: string }[]>`
      SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'reviews' AND column_name LIKE '%date%'`;
    for (const c of cols) expect(c.data_type).toBe("date");
  });

  it("Prisma スキーマにも禁止フィールドがない", () => {
    const schema = readFileSync("prisma/schema.prisma", "utf8");
    const fields = [...schema.matchAll(/^\s+(\w+)\s+[A-Z]\w*[?[\]]*\s/gm)].map((m) => m[1]!);
    const bad = fields.filter((f) => /email|ipAddress|userAgent|studentId|sessionId|deviceId|fingerprint/i.test(f) && f !== "contactEmail");
    expect(bad).toEqual([]);
  });
});
