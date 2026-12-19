"use client";

import { Check, ChevronLeft, ChevronRight, Copy, Send } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "@/components/session-provider";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import {
  ACTIVITY_FREQUENCY_LABELS,
  ASSESSMENT_METHOD_LABELS,
  ASSIGNMENT_FREQUENCY_LABELS,
  ATTENDANCE_FREQUENCY_LABELS,
  ATTENDANCE_METHOD_LABELS,
  ATTENDANCE_REQUIREMENT_LABELS,
  CAMPUS_LABELS,
  CLARITY_LABELS,
  CLASS_FORMAT_LABELS,
  COMMENT_STATUS_LABELS,
  DAY_LABELS,
  DIFFICULTY_LABELS,
  ENROLLMENT_STATUS_LABELS,
  EXAM_FORMAT_LABELS,
  GPA_BAND_LABELS,
  GRADE_LABELS,
  GRADING_STATUS_LABELS,
  MATERIAL_POLICY_LABELS,
  REVIEW_STATUS_LABELS,
  TIME_BAND_LABELS,
  WORKLOAD_LABELS,
  YES_NO_UNKNOWN_LABELS,
  labelOf,
} from "@/features/reviews/labels";
import { COMMENT_MAX_LENGTH, hardContradictions, type ReviewFields } from "@/features/reviews/schema";
import { countGraphemes, normalizeComment } from "@/features/reviews/text";
import { CredentialError, proveReview } from "@/features/credentials/client";
import type { CredentialProofInput } from "@/features/credentials/schema";
import { formatJstDate } from "@/lib/dates";
import { api, ApiError } from "@/lib/client/api";
import { CommentCheckPanel, type CommentCheckResult } from "./comment-check";
import { DRAFT_TTL_MS, draftKey } from "@/lib/client/drafts";

export interface OfferingContext {
  offeringId: string;
  courseId: string;
  courseName: string;
  courseCode: string;
  offeringLabel: string;
  instructors: string;
  schedule: string;
  gradingScheme: string;
}

type V = {
  claimedDay: string;
  claimedPeriod: string;
  claimedCampus: string;
  enrollmentStatus: string;
  gpaBand: string;
  gradingStatus: string;
  acquiredGrade: string;
  observedFormat: string;
  attendanceFrequency: string;
  attendanceMethods: string[];
  attendanceRequired: string;
  assignmentFrequency: string;
  assignmentTime: string;
  weeklyStudyTime: string;
  reportCount: string;
  groupWorkFrequency: string;
  presentationCount: string;
  assessmentMethods: string[];
  midtermExam: string;
  finalExam: string;
  examFormats: string[];
  midtermMaterialPolicy: string;
  finalMaterialPolicy: string;
  weightsEnabled: boolean;
  weights: Record<string, string>;
  assessmentWeightsExact: boolean;
  evaluationClarity: string;
  perceivedDifficulty: string;
  workloadRating: string;
  comment: string;
};

const EMPTY: V = {
  claimedDay: "UNKNOWN",
  claimedPeriod: "",
  claimedCampus: "UNKNOWN",
  enrollmentStatus: "",
  gpaBand: "",
  gradingStatus: "",
  acquiredGrade: "",
  observedFormat: "",
  attendanceFrequency: "",
  attendanceMethods: [],
  attendanceRequired: "",
  assignmentFrequency: "",
  assignmentTime: "",
  weeklyStudyTime: "",
  reportCount: "unknown",
  groupWorkFrequency: "",
  presentationCount: "unknown",
  assessmentMethods: [],
  midtermExam: "",
  finalExam: "",
  examFormats: [],
  midtermMaterialPolicy: "",
  finalMaterialPolicy: "",
  weightsEnabled: false,
  weights: {},
  assessmentWeightsExact: false,
  evaluationClarity: "",
  perceivedDifficulty: "",
  workloadRating: "",
  comment: "",
};

const STEPS = [
  "履修した講義の確認",
  "履修状況・GPA帯・成績",
  "授業形態・出席確認",
  "課題・学習時間",
  "試験・評価方法",
  "難易度・学習負荷",
  "自由記述（任意）",
  "内容の確認",
];

export const MANAGEMENT_STORE_KEY = "sit-review-management";

function randomNonce(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const ratingToNum = (s: string) => (s === "" || s === "UNKNOWN" ? null : Number(s));
const countToNum = (s: string) => (s === "unknown" || s === "" ? null : Number(s));

export function toFields(v: V): ReviewFields {
  const weights = v.weightsEnabled
    ? Object.fromEntries(Object.entries(v.weights).filter(([k, x]) => x !== "" && v.assessmentMethods.includes(k)).map(([k, x]) => [k, Number(x)]))
    : null;
  return {
    claimedDay: v.claimedDay as ReviewFields["claimedDay"],
    claimedPeriod: v.claimedPeriod ? Number(v.claimedPeriod) : null,
    claimedCampus: v.claimedCampus as ReviewFields["claimedCampus"],
    enrollmentStatus: v.enrollmentStatus as ReviewFields["enrollmentStatus"],
    gpaBand: v.gpaBand as ReviewFields["gpaBand"],
    gradingStatus: v.gradingStatus as ReviewFields["gradingStatus"],
    acquiredGrade: v.acquiredGrade as ReviewFields["acquiredGrade"],
    observedFormat: v.observedFormat as ReviewFields["observedFormat"],
    attendanceFrequency: v.attendanceFrequency as ReviewFields["attendanceFrequency"],
    attendanceMethods: v.attendanceMethods as ReviewFields["attendanceMethods"],
    attendanceRequired: v.attendanceRequired as ReviewFields["attendanceRequired"],
    weeklyStudyTime: v.weeklyStudyTime as ReviewFields["weeklyStudyTime"],
    assignmentFrequency: v.assignmentFrequency as ReviewFields["assignmentFrequency"],
    assignmentTime: v.assignmentTime as ReviewFields["assignmentTime"],
    reportCount: countToNum(v.reportCount),
    groupWorkFrequency: v.groupWorkFrequency as ReviewFields["groupWorkFrequency"],
    presentationCount: countToNum(v.presentationCount),
    workloadRating: ratingToNum(v.workloadRating),
    perceivedDifficulty: ratingToNum(v.perceivedDifficulty),
    assessmentMethods: v.assessmentMethods as ReviewFields["assessmentMethods"],
    midtermExam: v.midtermExam as ReviewFields["midtermExam"],
    finalExam: v.finalExam as ReviewFields["finalExam"],
    examFormats: v.examFormats as ReviewFields["examFormats"],
    midtermMaterialPolicy: v.midtermMaterialPolicy as ReviewFields["midtermMaterialPolicy"],
    finalMaterialPolicy: v.finalMaterialPolicy as ReviewFields["finalMaterialPolicy"],
    assessmentWeights: weights && Object.keys(weights).length ? (weights as ReviewFields["assessmentWeights"]) : null,
    assessmentWeightsExact: v.weightsEnabled && v.assessmentWeightsExact,
    evaluationClarity: ratingToNum(v.evaluationClarity),
    comment: v.comment.trim() ? v.comment : null,
  };
}

export function fromFields(f: Partial<ReviewFields>): V {
  const w = (f.assessmentWeights ?? null) as Record<string, number> | null;
  return {
    ...EMPTY,
    ...Object.fromEntries(Object.entries(f).filter(([, x]) => typeof x === "string")),
    claimedDay: "UNKNOWN",
    claimedCampus: "UNKNOWN",
    attendanceMethods: f.attendanceMethods ?? [],
    assessmentMethods: f.assessmentMethods ?? [],
    examFormats: f.examFormats ?? [],
    reportCount: f.reportCount === null || f.reportCount === undefined ? "unknown" : String(f.reportCount),
    presentationCount: f.presentationCount === null || f.presentationCount === undefined ? "unknown" : String(f.presentationCount),
    perceivedDifficulty: f.perceivedDifficulty ? String(f.perceivedDifficulty) : "UNKNOWN",
    workloadRating: f.workloadRating ? String(f.workloadRating) : "UNKNOWN",
    evaluationClarity: f.evaluationClarity ? String(f.evaluationClarity) : "UNKNOWN",
    weightsEnabled: !!w,
    weights: w ? Object.fromEntries(Object.entries(w).map(([k, x]) => [k, String(x)])) : {},
    assessmentWeightsExact: !!f.assessmentWeightsExact,
    comment: f.comment ?? "",
  } as V;
}

// --- Field primitives -----------------------------------------------------------

function RadioField({
  name,
  legend,
  options,
  value,
  onChange,
  error,
  hint,
}: {
  name: string;
  legend: string;
  options: [string, string][];
  value: string;
  onChange: (v: string) => void;
  error?: string;
  hint?: string;
}) {
  return (
    <fieldset className="space-y-2" aria-invalid={!!error} aria-describedby={error ? `${name}-err` : undefined}>
      <legend className="text-sm font-medium">{legend}</legend>
      {hint && <p className="text-xs text-ink-muted">{hint}</p>}
      <div className="flex flex-wrap gap-2">
        {options.map(([k, l]) => (
          <label
            key={k}
            className={`inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm ${
              value === k ? "border-accent bg-accent-soft" : "border-border bg-surface"
            }`}
          >
            <input type="radio" name={name} value={k} checked={value === k} onChange={() => onChange(k)} className="accent-[var(--color-accent)]" />
            {l}
          </label>
        ))}
      </div>
      {error && <p id={`${name}-err`} className="text-sm text-danger">{error}</p>}
    </fieldset>
  );
}

function CheckField({
  name,
  legend,
  options,
  value,
  onChange,
  error,
  exclusive = ["NONE", "UNKNOWN"],
}: {
  name: string;
  legend: string;
  options: [string, string][];
  value: string[];
  onChange: (v: string[]) => void;
  error?: string;
  exclusive?: string[];
}) {
  const toggle = (k: string) => {
    if (value.includes(k)) return onChange(value.filter((x) => x !== k));
    if (exclusive.includes(k)) return onChange([k]);
    onChange([...value.filter((x) => !exclusive.includes(x)), k]);
  };
  return (
    <fieldset className="space-y-2" aria-invalid={!!error} aria-describedby={error ? `${name}-err` : undefined}>
      <legend className="text-sm font-medium">{legend}（複数選択可）</legend>
      <div className="flex flex-wrap gap-2">
        {options.map(([k, l]) => (
          <label
            key={k}
            className={`inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm ${
              value.includes(k) ? "border-accent bg-accent-soft" : "border-border bg-surface"
            }`}
          >
            <input type="checkbox" checked={value.includes(k)} onChange={() => toggle(k)} className="accent-[var(--color-accent)]" />
            {l}
          </label>
        ))}
      </div>
      {error && <p id={`${name}-err`} className="text-sm text-danger">{error}</p>}
    </fieldset>
  );
}

const opts = (labels: Record<string, string>, exclude: string[] = []): [string, string][] =>
  Object.entries(labels).filter(([k]) => !exclude.includes(k));
const ratingOpts = (labels: Record<number, string>): [string, string][] => [
  ...[1, 2, 3, 4, 5].map((n) => [String(n), `${n}：${labels[n]}`] as [string, string]),
  ["UNKNOWN", "不明・覚えていない"],
];
const countOpts = (max: number): [string, string][] => [
  ["unknown", "不明"],
  ...Array.from({ length: max + 1 }, (_, i) => [String(i), `${i}回`] as [string, string]),
];

// --- Step validation ------------------------------------------------------------

function stepErrors(step: number, v: V): Record<string, string> {
  const e: Record<string, string> = {};
  const req = (k: keyof V, msg = "選択してください") => {
    const x = v[k];
    if (Array.isArray(x) ? x.length === 0 : x === "") e[k] = msg;
  };
  if (step === 1) ["enrollmentStatus", "gpaBand", "gradingStatus", "acquiredGrade"].forEach((k) => req(k as keyof V));
  if (step === 2) ["observedFormat", "attendanceFrequency", "attendanceMethods", "attendanceRequired"].forEach((k) => req(k as keyof V));
  if (step === 3) ["assignmentFrequency", "assignmentTime", "weeklyStudyTime", "groupWorkFrequency"].forEach((k) => req(k as keyof V));
  if (step === 4) ["assessmentMethods", "midtermExam", "finalExam", "midtermMaterialPolicy", "finalMaterialPolicy", "evaluationClarity"].forEach((k) => req(k as keyof V));
  if (step === 5) ["perceivedDifficulty", "workloadRating"].forEach((k) => req(k as keyof V));
  if (step === 6 && v.comment) {
    const n = normalizeComment(v.comment);
    if (n.length > COMMENT_MAX_LENGTH) e.comment = `${COMMENT_MAX_LENGTH}文字以内で入力してください`;
  }
  if (Object.keys(e).length === 0 && step >= 1 && step <= 5) {
    const STEP_FIELDS: Record<number, string[]> = {
      1: ["acquiredGrade", "gradingStatus", "enrollmentStatus"],
      2: ["attendanceMethods", "attendanceFrequency"],
      3: [],
      4: ["assessmentMethods", "midtermMaterialPolicy", "finalMaterialPolicy", "examFormats", "assessmentWeights"],
      5: [],
    };
    for (const issue of hardContradictions(toFields(v))) {
      if (STEP_FIELDS[step]!.includes(issue.path)) e[issue.path] = issue.message;
    }
  }
  return e;
}

// --- Main component -------------------------------------------------------------

interface CreateResult {
  reviewId: string;
  managementSecret: string;
  status: string;
  commentStatus: string | null;
  pendingReasons: string[];
}

export function ReviewForm({
  context,
  mode,
  initial,
  editAuth,
  onEdited,
}: {
  context: OfferingContext;
  mode: "create" | "edit";
  initial?: Partial<ReviewFields>;
  editAuth?: { reviewId: string; managementSecret: string; editVersion: number };
  onEdited?: (r: { status: string; commentStatus: string | null; editVersion: number; pendingReasons: string[] }) => void;
}) {
  const session = useSession();
  const [step, setStep] = useState(0);
  const [v, setV] = useState<V>(() => (initial ? fromFields(initial) : EMPTY));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState({ attended: false, fromExperience: false, noPersonalInfo: false, noExamContent: false, agreeGuidelines: false });
  const [result, setResult] = useState<CreateResult | null>(null);
  const [formId, setFormId] = useState<string | null>(null);
  const [termInfo, setTermInfo] = useState<{ term: string; accepting: boolean; acceptingUntil: string } | null>(null);
  const [proving, setProving] = useState(false);
  const proofRef = useRef<{ formId: string; credential: CredentialProofInput } | null>(null);
  const nonceRef = useRef<string>("");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  // 自由記述の自動確認（結果は画面表示のみ。本文と対応付けて保持し、本文が変われば無効）
  const [check, setCheck] = useState<{ forText: string; result: CommentCheckResult } | null>(null);
  const [checking, setChecking] = useState(false);
  const [humanReviewFor, setHumanReviewFor] = useState<string | null>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);

  const set = <K extends keyof V>(k: K, val: V[K]) => setV((p) => ({ ...p, [k]: val }));

  // GPA 帯は対象講義の履修開始前の累積 GPA 帯。現在の設定を初期値にし、投稿時に変更できる
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 外部状態（ネットワーク・localStorage・セッション）との同期
    if (mode === "create" && session.gpaBand && !v.gpaBand) setV((p) => ({ ...p, gpaBand: session.gpaBand! }));
  }, [session.gpaBand, mode, v.gpaBand]);

  // 下書きの復元（メール・認証情報は含まない。24時間で破棄）
  useEffect(() => {
    if (mode !== "create") return;
    try {
      const raw = localStorage.getItem(draftKey(context.offeringId));
      if (raw) {
        const d = JSON.parse(raw) as { savedAt: number; v: V };
        if (Date.now() - d.savedAt < DRAFT_TTL_MS) {
          // eslint-disable-next-line react-hooks/set-state-in-effect -- 外部状態（ネットワーク・localStorage・セッション）との同期
          setV({ ...EMPTY, ...d.v });
          setDraftRestored(true);
        } else localStorage.removeItem(draftKey(context.offeringId));
      }
    } catch {
      /* noop */
    }
  }, [mode, context.offeringId]);

  useEffect(() => {
    if (mode !== "create" || result) return;
    // 受付終了の講義・何も入力していないフォームの下書きは残さない（開いただけで端末に記録が増えないように）
    if (termInfo && !termInfo.accepting) return;
    if (JSON.stringify(v) === JSON.stringify({ ...EMPTY, gpaBand: session.gpaBand ?? "" })) return;
    const t = setTimeout(() => {
      try {
        localStorage.setItem(draftKey(context.offeringId), JSON.stringify({ savedAt: Date.now(), v }));
      } catch {
        /* noop */
      }
    }, 500);
    return () => clearTimeout(t);
  }, [v, mode, context.offeringId, result, termInfo, session.gpaBand]);

  const startForm = useCallback(
    async (renew: boolean) => {
      const r = await api<{ formId: string; credentialTerm: string; accepting: boolean; acceptingUntil: string }>("/api/reviews/form-session", {
        method: "POST",
        body: { offeringId: context.offeringId, renew },
      });
      setFormId(r.formId);
      setTermInfo({ term: r.credentialTerm, accepting: r.accepting, acceptingUntil: r.acceptingUntil });
      nonceRef.current = randomNonce();
      return r.formId;
    },
    [context.offeringId],
  );

  useEffect(() => {
    if (mode !== "create") return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 外部状態（ネットワーク・localStorage・セッション）との同期
    startForm(false).catch((e) => setServerError(e as ApiError));
  }, [mode, startForm]);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const normalizedComment = normalizeComment(v.comment).text;
  const currentCheck = check && check.forText === normalizedComment ? check.result : null;
  const humanReviewRequested = !!normalizedComment && humanReviewFor === normalizedComment;

  /** 自由記述の投稿前確認。確認できなかった場合（通信・混雑）は進める（投稿時にサーバーが確認し、必要なら管理者確認に回す） */
  const runCommentCheck = async (force = false): Promise<CommentCheckResult | null> => {
    if (!normalizedComment) return null;
    if (currentCheck && !force) return currentCheck;
    setChecking(true);
    try {
      const r = await api<CommentCheckResult>("/api/reviews/moderate-comment", { method: "POST", body: { comment: v.comment } });
      setCheck({ forText: normalizedComment, result: r });
      return r;
    } catch {
      return null;
    } finally {
      setChecking(false);
    }
  };

  const go = async (delta: number) => {
    if (delta > 0) {
      const e = stepErrors(step, v);
      setErrors(e);
      if (Object.keys(e).length) return;
      if (step === 6 && normalizedComment) {
        const r = await runCommentCheck();
        if (r?.mustRevise && !humanReviewRequested) return;
      }
    }
    setErrors({});
    setStep((s) => Math.min(Math.max(s + delta, 0), STEPS.length - 1));
  };

  const allConfirmed = Object.values(confirm).every(Boolean);
  const commentLen = useMemo(() => countGraphemes(normalizeComment(v.comment).text), [v.comment]);

  const submit = async () => {
    setBusy(true);
    setServerError(null);
    try {
      if (mode === "edit" && editAuth) {
        const r = await api<{ status: string; commentStatus: string | null; editVersion: number; pendingReasons: string[] }>(`/api/reviews/${editAuth.reviewId}`, {
          method: "PATCH",
          body: { ...toFields(v), managementSecret: editAuth.managementSecret, editVersion: editAuth.editVersion, commentHumanReviewRequested: humanReviewRequested },
        });
        onEdited?.(r);
        return;
      }
      let fid = formId ?? (await startForm(true));
      // 匿名の投稿権の証明（フォーム ID に結び付く。同じフォームの再送では作り直さない）
      const credentialFor = async (id: string, term: string) => {
        if (proofRef.current?.formId === id) return proofRef.current.credential;
        setProving(true);
        try {
          const credential = await proveReview(term, context.offeringId, id);
          proofRef.current = { formId: id, credential };
          return credential;
        } finally {
          setProving(false);
        }
      };
      const send = async (id: string) => {
        const term = termInfo?.term;
        if (!term) throw new ApiError(0, "FORM_EXPIRED", "入力フォームを準備できませんでした。ページを再読み込みしてください。");
        const credential = await credentialFor(id, term);
        return api<CreateResult>("/api/reviews", {
          method: "POST",
          body: {
            ...toFields(v),
            offeringId: context.offeringId,
            formId: id,
            clientNonce: nonceRef.current,
            confirmations: confirm,
            commentHumanReviewRequested: humanReviewRequested,
            credential,
          },
        });
      };
      let r: CreateResult;
      try {
        r = await send(fid);
      } catch (e) {
        if ((e as ApiError).code === "FORM_EXPIRED") {
          fid = await startForm(true);
          r = await send(fid);
        } else if ((e as ApiError).isNetwork) {
          // 通信タイムアウト時は同じフォーム ID・nonce で再送（サーバー側で冪等に処理される）
          r = await send(fid);
        } else throw e;
      }
      localStorage.removeItem(draftKey(context.offeringId));
      setResult(r);
    } catch (e) {
      if (e instanceof CredentialError) {
        setServerError(new ApiError(0, e.code, CREDENTIAL_ERROR_MESSAGES[e.code]));
        return;
      }
      const err = e as ApiError;
      if (err.code === "COMMENT_REVISION_REQUIRED" || err.code === "COMMENT_BLOCKED") {
        // 自由記述の確認結果を表示する画面に戻す（構造化された回答は保持したまま）。
        // 手元に同じ本文の結果があればそれを表示し、なければ確認し直す
        setHumanReviewFor(null);
        setStep(6);
        if (!currentCheck?.mustRevise) {
          setCheck(null);
          await runCommentCheck(true);
        }
      } else setServerError(err);
    } finally {
      setBusy(false);
    }
  };

  if (result) return <SubmissionResult result={result} context={context} />;

  const serverDetails = (serverError?.details as { path?: string; message: string }[] | undefined) ?? [];

  return (
    <Card className="space-y-6">
      {draftRestored && step === 0 && (
        <Alert variant="info" title="前回の下書きを復元しました">
          この端末に一時保存された入力内容（24時間で自動削除）を復元しました。
          <button
            type="button"
            className="ml-2 underline"
            onClick={() => {
              localStorage.removeItem(draftKey(context.offeringId));
              setV({ ...EMPTY, gpaBand: session.gpaBand ?? "" });
              setDraftRestored(false);
            }}
          >
            下書きを破棄する
          </button>
        </Alert>
      )}
      <div>
        <p className="text-xs text-ink-muted" aria-live="polite">
          ステップ {step + 1} / {STEPS.length}
        </p>
        <div className="mt-1 h-1.5 rounded-full bg-viz-grid" aria-hidden>
          <div className="h-1.5 rounded-full bg-accent" style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
        </div>
        <h2 ref={headingRef} tabIndex={-1} className="mt-3 text-lg font-semibold outline-none">
          {STEPS[step]}
        </h2>
      </div>

      {mode === "create" && termInfo && !termInfo.accepting && (
        <Alert variant="warn" title="この講義の投稿受付は終了しました">
          学期ごとの投稿受付期間（{formatJstDate(termInfo.acceptingUntil)}まで）を過ぎています。重複投稿の判定に使う学期の記録を削除するため、受付期間の後は投稿できません。
        </Alert>
      )}

      {serverError && (
        <Alert variant="danger" title={serverError.message}>
          {serverError.code === "ALREADY_ISSUED" && (
            <p>
              以前の端末で使った投稿権は、<Link href="/settings" className="underline">設定</Link>の「投稿権の書き出し」で別の端末に移せます。
            </p>
          )}
          {serverDetails.length > 0 && (
            <ul className="list-disc pl-5">
              {serverDetails.map((d, i) => (
                <li key={i}>{d.message}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}

      <div className="space-y-6">
        {step === 0 && (
          <>
            <dl className="space-y-1 rounded-md bg-surface-muted p-4 text-sm">
              <div><dt className="inline text-ink-muted">科目：</dt><dd className="inline">{context.courseCode} {context.courseName}</dd></div>
              <div><dt className="inline text-ink-muted">開講：</dt><dd className="inline">{context.offeringLabel}</dd></div>
              <div><dt className="inline text-ink-muted">担当：</dt><dd className="inline">{context.instructors}</dd></div>
              <div><dt className="inline text-ink-muted">時間割：</dt><dd className="inline">{context.schedule}</dd></div>
            </dl>
            <p className="text-sm text-ink-muted">
              履修した年度・学期・クラスと異なる場合は、<Link href={`/courses/${context.courseId}`} className="text-accent underline">講義詳細</Link>から正しい開講クラスを選び直してください。
            </p>
            <p className="text-sm font-medium">（任意）あなたが履修した曜日・時限・キャンパスを覚えていれば選択してください</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor="claimedDay">曜日</Label>
                <Select id="claimedDay" value={v.claimedDay} onChange={(e) => set("claimedDay", e.target.value)}>
                  <option value="UNKNOWN">覚えていない・回答しない</option>
                  {opts(DAY_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="claimedPeriod">時限</Label>
                <Select id="claimedPeriod" value={v.claimedPeriod} onChange={(e) => set("claimedPeriod", e.target.value)}>
                  <option value="">覚えていない・回答しない</option>
                  {[1, 2, 3, 4, 5, 6, 7].map((p) => <option key={p} value={p}>{p}限</option>)}
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="claimedCampus">キャンパス</Label>
                <Select id="claimedCampus" value={v.claimedCampus} onChange={(e) => set("claimedCampus", e.target.value)}>
                  <option value="UNKNOWN">覚えていない・回答しない</option>
                  {opts(CAMPUS_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </Select>
              </div>
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <RadioField name="enrollmentStatus" legend="履修状況" options={opts(ENROLLMENT_STATUS_LABELS)} value={v.enrollmentStatus} onChange={(x) => set("enrollmentStatus", x)} error={errors.enrollmentStatus} />
            <RadioField
              name="gpaBand"
              legend="この講義を履修する前の累積GPA帯"
              hint="GPAの実数値は入力しません。自己申告であり、大学による確認はありません。設定画面の値とは別に、この投稿にのみ記録されます。"
              options={opts(GPA_BAND_LABELS)}
              value={v.gpaBand}
              onChange={(x) => set("gpaBand", x)}
              error={errors.gpaBand}
            />
            <RadioField name="gradingStatus" legend="成績の確定状況" options={opts(GRADING_STATUS_LABELS)} value={v.gradingStatus} onChange={(x) => set("gradingStatus", x)} error={errors.gradingStatus} />
            <RadioField
              name="acquiredGrade"
              legend="獲得した成績"
              hint="成績が確定していない場合は「未定」を選んでください。確定後に投稿管理から変更できます。"
              options={opts(GRADE_LABELS, context.gradingScheme === "PASS_FAIL" ? ["S", "A", "B", "C", "D", "F"] : [])}
              value={v.acquiredGrade}
              onChange={(x) => set("acquiredGrade", x)}
              error={errors.acquiredGrade}
            />
          </>
        )}

        {step === 2 && (
          <>
            <RadioField name="observedFormat" legend="実際の授業形態" options={opts(CLASS_FORMAT_LABELS)} value={v.observedFormat} onChange={(x) => set("observedFormat", x)} error={errors.observedFormat} />
            <RadioField name="attendanceFrequency" legend="出席確認の頻度" options={opts(ATTENDANCE_FREQUENCY_LABELS)} value={v.attendanceFrequency} onChange={(x) => set("attendanceFrequency", x)} error={errors.attendanceFrequency} />
            <CheckField name="attendanceMethods" legend="出席確認の方法" options={opts(ATTENDANCE_METHOD_LABELS)} value={v.attendanceMethods} onChange={(x) => set("attendanceMethods", x)} error={errors.attendanceMethods} />
            <RadioField name="attendanceRequired" legend="出席は必須でしたか" options={opts(ATTENDANCE_REQUIREMENT_LABELS)} value={v.attendanceRequired} onChange={(x) => set("attendanceRequired", x)} error={errors.attendanceRequired} />
            <p className="text-xs text-ink-muted">出席確認を回避・偽装する方法は記載しないでください。</p>
          </>
        )}

        {step === 3 && (
          <>
            <RadioField name="assignmentFrequency" legend="課題・レポートの頻度" options={opts(ASSIGNMENT_FREQUENCY_LABELS)} value={v.assignmentFrequency} onChange={(x) => set("assignmentFrequency", x)} error={errors.assignmentFrequency} />
            <RadioField name="assignmentTime" legend="課題1回あたりの所要時間" options={opts(TIME_BAND_LABELS)} value={v.assignmentTime} onChange={(x) => set("assignmentTime", x)} error={errors.assignmentTime} />
            <RadioField name="weeklyStudyTime" legend="週あたりの授業外学習時間" options={opts(TIME_BAND_LABELS)} value={v.weeklyStudyTime} onChange={(x) => set("weeklyStudyTime", x)} error={errors.weeklyStudyTime} />
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="reportCount">レポートの回数</Label>
                <Select id="reportCount" value={v.reportCount} onChange={(e) => set("reportCount", e.target.value)}>
                  {countOpts(30).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="presentationCount">発表の回数</Label>
                <Select id="presentationCount" value={v.presentationCount} onChange={(e) => set("presentationCount", e.target.value)}>
                  {countOpts(15).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </Select>
              </div>
            </div>
            <RadioField name="groupWorkFrequency" legend="グループワーク" options={opts(ACTIVITY_FREQUENCY_LABELS)} value={v.groupWorkFrequency} onChange={(x) => set("groupWorkFrequency", x)} error={errors.groupWorkFrequency} />
          </>
        )}

        {step === 4 && (
          <>
            <CheckField name="assessmentMethods" legend="評価方法" options={opts(ASSESSMENT_METHOD_LABELS)} value={v.assessmentMethods} onChange={(x) => set("assessmentMethods", x)} error={errors.assessmentMethods} exclusive={["UNKNOWN"]} />
            <div className="grid gap-4 sm:grid-cols-2">
              <RadioField name="midtermExam" legend="中間試験" options={opts(YES_NO_UNKNOWN_LABELS)} value={v.midtermExam} onChange={(x) => setV((p) => ({ ...p, midtermExam: x, midtermMaterialPolicy: x === "NO" ? "NO_EXAM" : p.midtermMaterialPolicy === "NO_EXAM" ? "" : p.midtermMaterialPolicy }))} error={errors.midtermExam} />
              <RadioField name="finalExam" legend="期末試験" options={opts(YES_NO_UNKNOWN_LABELS)} value={v.finalExam} onChange={(x) => setV((p) => ({ ...p, finalExam: x, finalMaterialPolicy: x === "NO" ? "NO_EXAM" : p.finalMaterialPolicy === "NO_EXAM" ? "" : p.finalMaterialPolicy }))} error={errors.finalExam} />
            </div>
            {(v.midtermExam !== "NO" || v.finalExam !== "NO") && (
              <CheckField name="examFormats" legend="試験形式" options={opts(EXAM_FORMAT_LABELS)} value={v.examFormats} onChange={(x) => set("examFormats", x)} error={errors.examFormats} exclusive={["UNKNOWN"]} />
            )}
            <RadioField name="midtermMaterialPolicy" legend="中間試験の持ち込み" options={opts(MATERIAL_POLICY_LABELS)} value={v.midtermMaterialPolicy} onChange={(x) => set("midtermMaterialPolicy", x)} error={errors.midtermMaterialPolicy} />
            <RadioField name="finalMaterialPolicy" legend="期末試験の持ち込み" options={opts(MATERIAL_POLICY_LABELS)} value={v.finalMaterialPolicy} onChange={(x) => set("finalMaterialPolicy", x)} error={errors.finalMaterialPolicy} />
            <fieldset className="space-y-2 rounded-md border border-border p-3">
              <legend className="px-1 text-sm font-medium">評価項目ごとの配点（分かる場合のみ・任意）</legend>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={v.weightsEnabled} onChange={(e) => set("weightsEnabled", e.target.checked)} />
                配点を入力する
              </label>
              {v.weightsEnabled && (
                <>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {v.assessmentMethods.filter((m) => m !== "UNKNOWN").map((m) => (
                      <div key={m} className="flex items-center gap-2">
                        <Label htmlFor={`w-${m}`} className="w-36 font-normal">{labelOf(ASSESSMENT_METHOD_LABELS, m)}</Label>
                        <Input id={`w-${m}`} type="number" inputMode="numeric" min={0} max={100} value={v.weights[m] ?? ""} onChange={(e) => set("weights", { ...v.weights, [m]: e.target.value })} className="w-24" />
                        <span className="text-sm">%</span>
                      </div>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={v.assessmentWeightsExact} onChange={(e) => set("assessmentWeightsExact", e.target.checked)} />
                    正確な配点として入力する（合計100%が必要）
                  </label>
                  <p className="text-xs text-ink-muted">あなたが認識した実態として記録され、公式シラバスの配点とは区別して扱われます。</p>
                </>
              )}
              {errors.assessmentWeights && <p className="text-sm text-danger">{errors.assessmentWeights}</p>}
            </fieldset>
            <RadioField name="evaluationClarity" legend="評価基準の明確さ（主観）" options={ratingOpts(CLARITY_LABELS)} value={v.evaluationClarity} onChange={(x) => set("evaluationClarity", x)} error={errors.evaluationClarity} />
          </>
        )}

        {step === 5 && (
          <>
            <p className="text-sm text-ink-muted">以下は主観的な評価です。事実情報とは区別して集計されます。教員の人柄・容姿・性格に関する評価は行いません。</p>
            <RadioField name="perceivedDifficulty" legend="難易度" options={ratingOpts(DIFFICULTY_LABELS)} value={v.perceivedDifficulty} onChange={(x) => set("perceivedDifficulty", x)} error={errors.perceivedDifficulty} />
            <RadioField name="workloadRating" legend="学習負荷" options={ratingOpts(WORKLOAD_LABELS)} value={v.workloadRating} onChange={(x) => set("workloadRating", x)} error={errors.workloadRating} />
          </>
        )}

        {step === 6 && (
          <div className="space-y-2">
            <Label htmlFor="comment">自由記述（任意・{COMMENT_MAX_LENGTH}文字以内）</Label>
            <Textarea
              id="comment"
              ref={commentRef}
              value={v.comment}
              onChange={(e) => set("comment", e.target.value)}
              aria-describedby="comment-help comment-count"
              aria-invalid={!!errors.comment}
              rows={6}
            />
            <p id="comment-count" className={`text-right text-xs ${commentLen > COMMENT_MAX_LENGTH ? "text-danger" : "text-ink-muted"}`}>
              {commentLen} / {COMMENT_MAX_LENGTH}
            </p>
            {errors.comment && <p className="text-sm text-danger">{errors.comment}</p>}
            {checking && (
              <p className="text-sm text-ink-muted" aria-live="polite">
                自由記述を確認しています（数十秒かかることがあります）…
              </p>
            )}
            {currentCheck && (
              <CommentCheckPanel
                result={currentCheck}
                humanReviewRequested={humanReviewRequested}
                onApplySuggestion={(text) => {
                  // 利用者が選んだときだけ置き換える。置き換え後の本文は「次へ」で再確認される
                  set("comment", text);
                  setHumanReviewFor(null);
                  commentRef.current?.focus();
                }}
                onEditSelf={() => commentRef.current?.focus()}
                onRequestHumanReview={() => setHumanReviewFor(normalizedComment)}
              />
            )}
            <ul id="comment-help" className="list-disc space-y-1 pl-5 text-xs text-ink-muted">
              <li>自由記述は管理者の確認後に公開されます。「次へ」を押すと、ローカルで動作する AI と機械的な検出で表現を確認します（本文は外部のサービスに送信されず、確認結果とともに保存もされません）。</li>
              <li>氏名・学籍番号・メールアドレス・SNSアカウント・URLなどの個人情報は書かないでください。</li>
              <li>試験問題・解答・講義資料の転載、不正行為を助長する内容は投稿できません。</li>
              <li>「課題が多い」「説明が分かりにくかった」などの授業に関する率直な意見は歓迎します。人格攻撃はしないでください。</li>
              <li>特徴的な書き方や少人数の講義では、記述内容から投稿者が推測される可能性があります。</li>
            </ul>
          </div>
        )}

        {step === 7 && (
          <div className="space-y-4">
            <ReviewSummary v={v} />
            {mode === "create" && (
              <fieldset className="space-y-2 rounded-md border border-border p-3">
                <legend className="px-1 text-sm font-medium">投稿前の確認</legend>
                {(
                  [
                    ["attended", "実際に履修した講義です。"],
                    ["fromExperience", "記憶または経験に基づいて回答しています。"],
                    ["noPersonalInfo", "個人情報を含めていません。"],
                    ["noExamContent", "試験問題・解答・教材を転載していません。"],
                    ["agreeGuidelines", "投稿ガイドラインに同意します。"],
                  ] as const
                ).map(([k, l]) => (
                  <label key={k} className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-1" checked={confirm[k]} onChange={(e) => setConfirm((c) => ({ ...c, [k]: e.target.checked }))} />
                    <span>
                      {l}
                      {k === "agreeGuidelines" && (
                        <Link href="/legal/guidelines" target="_blank" className="ml-1 text-accent underline">ガイドライン</Link>
                      )}
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap justify-between gap-2 border-t border-border pt-4">
        <Button type="button" variant="outline" onClick={() => void go(-1)} disabled={step === 0 || busy}>
          <ChevronLeft className="size-4" aria-hidden /> 戻る
        </Button>
        {step < STEPS.length - 1 ? (
          <Button type="button" onClick={() => void go(1)} disabled={checking}>
            {checking ? "確認中…" : "次へ"} <ChevronRight className="size-4" aria-hidden />
          </Button>
        ) : (
          <Button
            type="button"
            onClick={() => void submit()}
            disabled={busy || (mode === "create" && (!allConfirmed || !formId || termInfo?.accepting === false))}
          >
            <Send className="size-4" aria-hidden />
            {proving ? "投稿権を確認中…" : busy ? "送信中…" : mode === "create" ? "投稿する" : "変更を保存する"}
          </Button>
        )}
      </div>
    </Card>
  );
}

const CREDENTIAL_ERROR_MESSAGES: Record<CredentialError["code"], string> = {
  NOT_A_MEMBER: "この端末の投稿権を確認できませんでした。ページを再読み込みして、もう一度お試しください。",
  ARTIFACT_INTEGRITY: "投稿権の確認に必要なファイルを取得できませんでした。通信環境を確認して、もう一度お試しください。",
  PROOF_FAILED: "この端末では投稿権を確認できませんでした。ブラウザを最新版にして、もう一度お試しください。",
  WORKER_FAILED: "この端末では投稿権を確認できませんでした。ブラウザを最新版にして、もう一度お試しください。",
};

function ReviewSummary({ v }: { v: V }) {
  const f = toFields(v);
  const rows: [string, string][] = [
    ["履修状況", labelOf(ENROLLMENT_STATUS_LABELS, f.enrollmentStatus)],
    ["GPA帯（自己申告）", labelOf(GPA_BAND_LABELS, f.gpaBand)],
    ["成績", `${labelOf(GRADE_LABELS, f.acquiredGrade)}（${labelOf(GRADING_STATUS_LABELS, f.gradingStatus)}）`],
    ["授業形態", labelOf(CLASS_FORMAT_LABELS, f.observedFormat)],
    ["出席確認", `${labelOf(ATTENDANCE_FREQUENCY_LABELS, f.attendanceFrequency)}／${f.attendanceMethods.map((m) => labelOf(ATTENDANCE_METHOD_LABELS, m)).join("、")}`],
    ["課題", `${labelOf(ASSIGNMENT_FREQUENCY_LABELS, f.assignmentFrequency)}（1回 ${labelOf(TIME_BAND_LABELS, f.assignmentTime)}）`],
    ["週の学習時間", labelOf(TIME_BAND_LABELS, f.weeklyStudyTime)],
    ["評価方法", f.assessmentMethods.map((m) => labelOf(ASSESSMENT_METHOD_LABELS, m)).join("、")],
    ["試験", `中間 ${labelOf(YES_NO_UNKNOWN_LABELS, f.midtermExam)}（${labelOf(MATERIAL_POLICY_LABELS, f.midtermMaterialPolicy)}）／期末 ${labelOf(YES_NO_UNKNOWN_LABELS, f.finalExam)}（${labelOf(MATERIAL_POLICY_LABELS, f.finalMaterialPolicy)}）`],
    ["難易度", f.perceivedDifficulty ? `${f.perceivedDifficulty}（${DIFFICULTY_LABELS[f.perceivedDifficulty]}）` : "不明"],
    ["学習負荷", f.workloadRating ? `${f.workloadRating}（${WORKLOAD_LABELS[f.workloadRating]}）` : "不明"],
    ["評価基準の明確さ", f.evaluationClarity ? `${f.evaluationClarity}（${CLARITY_LABELS[f.evaluationClarity]}）` : "不明"],
    ["自由記述", f.comment ?? "なし"],
  ];
  return (
    <dl className="divide-y divide-border rounded-md border border-border text-sm">
      {rows.map(([k, val]) => (
        <div key={k} className="grid gap-1 p-2 sm:grid-cols-[10rem_1fr]">
          <dt className="text-ink-muted">{k}</dt>
          <dd className="whitespace-pre-wrap break-words">{val}</dd>
        </div>
      ))}
    </dl>
  );
}

function SubmissionResult({ result, context }: { result: CreateResult; context: OfferingContext }) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const text = `レビューID: ${result.reviewId}\n管理用シークレット: ${result.managementSecret}`;
  return (
    <Card className="space-y-4">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <Check className="size-5 text-ok" aria-hidden /> 投稿を受け付けました
      </h2>
      <Alert variant={result.status === "PUBLISHED" ? "ok" : "warn"} title={labelOf(REVIEW_STATUS_LABELS, result.status)}>
        {result.status === "PUBLISHED"
          ? "構造化回答は公開済みです。集計への反映は次回の定期更新（原則週1回）で行われます。"
          : "管理者の確認後に公開されます。"}
        {result.commentStatus && <span className="block">{labelOf(COMMENT_STATUS_LABELS, result.commentStatus)}。</span>}
      </Alert>
      <section aria-labelledby="secret-h" className="space-y-2 rounded-md border-2 border-warn p-4">
        <h3 id="secret-h" className="font-semibold">レビュー管理用シークレットを保存してください</h3>
        <p className="text-sm text-ink-muted">
          投稿の編集・削除・状態確認には、以下のレビューIDと管理用シークレットが必要です。<strong>紛失しても本人確認による復旧はできません</strong>
          （メールアドレスと投稿を結び付けていないためです）。他人に見せないでください。
        </p>
        <pre className="overflow-x-auto rounded bg-surface-muted p-3 font-mono text-xs" aria-label="レビューIDと管理用シークレット">{text}</pre>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={async () => {
              await navigator.clipboard.writeText(text);
              setCopied(true);
            }}
          >
            <Copy className="size-4" aria-hidden /> {copied ? "コピーしました" : "コピーする"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={saved}
            onClick={() => {
              const list = JSON.parse(localStorage.getItem(MANAGEMENT_STORE_KEY) ?? "[]") as unknown[];
              list.push({ reviewId: result.reviewId, managementSecret: result.managementSecret, label: `${context.courseName}（${context.offeringLabel}）` });
              localStorage.setItem(MANAGEMENT_STORE_KEY, JSON.stringify(list));
              setSaved(true);
            }}
          >
            {saved ? "この端末に保存しました" : "この端末に保存する"}
          </Button>
        </div>
        <p className="text-xs text-ink-muted">端末に保存した管理情報は、設定画面からいつでも削除できます。共用端末では保存しないでください。</p>
      </section>
      <div className="flex flex-wrap gap-2">
        <Button asChild>
          <Link href={`/courses/${context.courseId}?offering=${context.offeringId}`}>講義詳細に戻る</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/review/manage">投稿の管理</Link>
        </Button>
      </div>
    </Card>
  );
}
