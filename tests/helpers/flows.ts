import { randomBytes } from "node:crypto";
import { expect } from "vitest";
import { Group } from "@semaphore-protocol/group";
import { Identity } from "@semaphore-protocol/identity";
import { generateProof } from "@semaphore-protocol/proof";
import * as groupRoute from "@/app/api/credentials/groups/[term]/route";
import * as registerRoute from "@/app/api/credentials/register/route";
import * as reviewsRoute from "@/app/api/reviews/route";
import * as formSessionRoute from "@/app/api/reviews/form-session/route";
import * as requestOtpRoute from "@/app/api/auth/request-otp/route";
import * as verifyOtpRoute from "@/app/api/auth/verify-otp/route";
import { CIRCUIT_DEPTH, messageOf, scopeOf, termOfEndDate } from "@/features/credentials/terms";
import type { CredentialProofInput } from "@/features/credentials/schema";
import type { ReviewFields } from "@/features/reviews/schema";
import { getEnv } from "@/lib/config/env";
import { hmacHex, randomToken } from "@/lib/crypto";
import { addDays, jstDate } from "@/lib/dates";
import { getDb } from "@/server/db/client";
import { setMailProviderForTests } from "@/server/mail";
import type { OutgoingMail } from "@/server/mail/types";
import { getRedis } from "@/server/redis/client";
import { RedisKeys } from "@/server/redis/keys";
import { validFields } from "./fixtures";
import { TestClient } from "./http";

export const outbox: OutgoingMail[] = [];
export function captureMail() {
  outbox.length = 0;
  setMailProviderForTests({ name: "capture", send: async (m) => void outbox.push(m) });
}
export function lastOtp(): string {
  const m = outbox.at(-1);
  const code = m?.text.match(/\b(\d{8})\b/)?.[1];
  if (!code) throw new Error("OTP mail not captured");
  return code;
}

let emailSeq = 0;
/** テスト用の架空学生アドレス（テスト用パターン ^st[0-9]{6}$ に一致） */
export function studentEmail() {
  emailSeq++;
  return `st${String(100000 + emailSeq).slice(-6)}@shibaura-it.ac.jp`;
}

export async function login(client = new TestClient(), email = studentEmail()) {
  captureMail();
  const r1 = await client.call<{ challengeId: string }>(requestOtpRoute.POST, { body: { email } });
  expect(r1.status).toBe(200);
  const r2 = await client.call<{ csrfToken: string; studentFeatures: boolean }>(verifyOtpRoute.POST, {
    body: { challengeId: r1.json.challengeId, otp: lastOtp() },
  });
  expect(r2.status).toBe(200);
  client.csrf = r2.json.csrfToken;
  return client;
}

/** 架空の科目・開講クラスを作成 */
export async function createOffering(o: { started?: boolean; endDaysAgo?: number; metadataStatus?: "VERIFIED" | "UNVERIFIED"; courseCode?: string } = {}) {
  const db = getDb();
  const code = o.courseCode ?? `T${randomBytes(3).toString("hex")}`;
  const dept = await db.department.upsert({
    where: { code_validFromYear: { code: "TEST", validFromYear: 2020 } },
    update: {},
    create: { code: "TEST", validFromYear: 2020, facultyName: "架空学部", departmentName: "架空学科" },
  });
  const course = await db.course.create({ data: { courseCode: code, nameJa: `架空科目${code}`, departmentId: dept.id, credits: 2, courseType: "LECTURE" } });
  const today = jstDate();
  const started = o.started ?? true;
  const end = addDays(today, -(o.endDaysAgo ?? 120));
  const start = started ? addDays(end, -110) : addDays(today, 30);
  const offering = await db.courseOffering.create({
    data: {
      courseId: course.id,
      academicYear: start.getUTCFullYear(),
      semester: "SPRING",
      sectionCode: "-",
      campus: "OMIYA",
      officialFormat: "IN_PERSON",
      startDate: start,
      endDate: started ? end : addDays(start, 100),
      gradeReleaseDate: started ? addDays(end, 30) : null,
      metadataStatus: o.metadataStatus ?? "VERIFIED",
      schedules: { create: [{ dayOfWeek: "MON", period: 2 }] },
    },
  });
  return { course, offering };
}

export const CONFIRMATIONS = { attended: true, fromExperience: true, noPersonalInfo: true, noExamContent: true, agreeGuidelines: true };

// --- 匿名の投稿権（Semaphore v4。ブラウザと同じ手順を Node で行う） ---------------------------

/** 証明鍵（本番と同じファイル。public/zk に置き、SHA-256 を config/anon-credentials.json で固定） */
export const ZK_ARTIFACTS = { wasm: "public/zk/semaphore-16.wasm", zkey: "public/zk/semaphore-16.zkey" };

/** 端末（TestClient）ごとに保存される秘密。ブラウザの localStorage に相当 */
const deviceIdentities = new WeakMap<TestClient, Map<string, Identity>>();

export function deviceIdentity(client: TestClient, term: string): Identity | undefined {
  return deviceIdentities.get(client)?.get(term);
}

const pendingRegistrations = new WeakMap<TestClient, Map<string, Promise<Awaited<ReturnType<typeof registerNew>>>>>();

async function registerNew(client: TestClient, term: string, store: Map<string, Identity>) {
  const identity = new Identity();
  const r = await client.call<{ status?: string; error?: { code: string } }>(registerRoute.POST, {
    body: { term, commitment: identity.commitment.toString() },
  });
  if (r.status === 200) store.set(term, identity);
  return r;
}

/** 端末に秘密がなければ作って登録する（ブラウザと同様に端末内で 1 回だけ）。登録の応答を返す（既に持っていれば null） */
export async function ensureCredential(client: TestClient, term: string) {
  const store = deviceIdentities.get(client) ?? new Map<string, Identity>();
  deviceIdentities.set(client, store);
  if (store.has(term)) return null;
  const pending = pendingRegistrations.get(client) ?? new Map();
  pendingRegistrations.set(client, pending);
  let p = pending.get(term);
  if (!p) {
    p = registerNew(client, term, store).finally(() => pending.delete(term));
    pending.set(term, p);
  }
  return p;
}

export async function proveFor(client: TestClient, term: string, offeringId: string, formId: string): Promise<CredentialProofInput> {
  await ensureCredential(client, term);
  const identity = deviceIdentity(client, term);
  if (!identity) throw new Error("credential registration failed");
  const g = await client.call<{ members: string[] }>(groupRoute.GET, { params: { term } });
  expect(g.status).toBe(200);
  const group = new Group(g.json.members.map((m) => BigInt(m)));
  const proof = await generateProof(identity, group, messageOf(formId), scopeOf(offeringId), CIRCUIT_DEPTH, ZK_ARTIFACTS);
  return { term, proof: { ...proof, points: proof.points.map(String) } as CredentialProofInput["proof"] };
}

export async function openForm(client: TestClient, offeringId: string) {
  const fs = await client.call<{ formId: string; credentialTerm: string }>(formSessionRoute.POST, { body: { offeringId } });
  expect(fs.status).toBe(200);
  return fs.json;
}

export async function submitReview(
  client: TestClient,
  offeringId: string,
  fields: Partial<ReviewFields> = {},
  opts: { formId?: string; nonce?: string; credential?: CredentialProofInput | null } = {},
) {
  let formId = opts.formId;
  let term: string | undefined;
  if (!formId) {
    const fs = await openForm(client, offeringId);
    formId = fs.formId;
    term = fs.credentialTerm;
  }
  // 入力時間の検知（5 秒未満）を避けるため、フォーム開始時刻を過去にずらす
  await backdateFormSession(formId, 120);
  const nonce = opts.nonce ?? randomToken(32);
  let credential = opts.credential;
  if (credential === undefined) {
    term ??= termOfEndDate((await getDb().courseOffering.findUniqueOrThrow({ where: { id: offeringId } })).endDate.toISOString().slice(0, 10));
    // 登録できない場合（受付外の学期など）は証明なしで送り、サーバー側の拒否理由を確認できるようにする
    credential = await proveFor(client, term, offeringId, formId).catch(() => null);
  }
  const res = await client.call<{ reviewId: string; managementSecret: string; status: string; commentStatus: string | null }>(reviewsRoute.POST, {
    body: { ...validFields(fields), offeringId, formId, clientNonce: nonce, confirmations: CONFIRMATIONS, ...(credential ? { credential } : {}) },
  });
  return { ...res, formId, nonce };
}


export async function backdateFormSession(formId: string, seconds: number) {
  const r = getRedis();
  const key = RedisKeys.formSession(formId);
  const raw = await r.get(key);
  if (!raw) return;
  const data = JSON.parse(raw) as { startedAt: number };
  data.startedAt -= seconds * 1000;
  const ttl = await r.pttl(key);
  await r.set(key, JSON.stringify(data), "PX", Math.max(ttl, 1000));
}

/** 管理者セッションを Redis に直接作成（テスト専用。アプリには認証バイパスの経路を設けない） */
export async function adminClient() {
  const db = getDb();
  const admin = await db.adminUser.create({ data: { username: `admin${randomBytes(3).toString("hex")}`, displayName: "テスト管理者" } });
  const token = randomToken(32);
  const csrf = randomToken(32);
  const key = RedisKeys.adminSession(hmacHex(getEnv().ADMIN_SESSION_SECRET, "admin-session-v1", [token]));
  const now = Date.now();
  await getRedis().set(key, JSON.stringify({ adminId: admin.id, username: admin.username, displayName: admin.displayName, csrf, createdAt: now, expiresAt: now + 3600_000 }), "EX", 3600);
  const c = new TestClient("198.51.100.200");
  c.cookies.set("__Host-sit_admin", token);
  c.csrf = csrf;
  return { client: c, admin };
}

/** 公開済みレビューを直接作成（統計テスト用の架空データ） */
export async function insertPublishedReviews(offeringId: string, n: number, f: (i: number) => Partial<ReviewFields> & { qualityScore?: number } = () => ({})) {
  const db = getDb();
  const today = jstDate();
  for (let i = 0; i < n; i++) {
    const { qualityScore, comment, ...rest } = f(i);
    const v = validFields(rest);
    await db.review.create({
      data: {
        offeringId,
        gpaBand: v.gpaBand,
        acquiredGrade: v.acquiredGrade,
        enrollmentStatus: v.enrollmentStatus,
        gradingStatus: v.gradingStatus,
        observedFormat: v.observedFormat,
        schemaVersion: 1,
        attendanceFrequency: v.attendanceFrequency,
        attendanceMethods: v.attendanceMethods,
        attendanceRequired: v.attendanceRequired,
        weeklyStudyTime: v.weeklyStudyTime,
        assignmentFrequency: v.assignmentFrequency,
        assignmentTime: v.assignmentTime,
        reportCount: v.reportCount,
        groupWorkFrequency: v.groupWorkFrequency,
        presentationCount: v.presentationCount,
        workloadRating: v.workloadRating,
        perceivedDifficulty: v.perceivedDifficulty,
        assessmentMethods: v.assessmentMethods,
        midtermExam: v.midtermExam,
        finalExam: v.finalExam,
        examFormats: v.examFormats,
        midtermMaterialPolicy: v.midtermMaterialPolicy,
        finalMaterialPolicy: v.finalMaterialPolicy,
        assessmentWeightsExact: false,
        evaluationClarity: v.evaluationClarity,
        comment: comment ?? null,
        commentStatus: comment ? "APPROVED" : null,
        status: "PUBLISHED",
        qualityScore: qualityScore ?? 95,
        scoringVersion: "test",
        metadataVersion: 1,
        createdDate: today,
        updatedDate: today,
      },
    });
  }
}
