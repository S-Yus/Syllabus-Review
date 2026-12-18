/**
 * アプリケーションエラー。message は利用者に表示してよい文言のみ（内部情報を含めない）。
 */
export type ErrorCode =
  | "BAD_REQUEST"
  | "VALIDATION_FAILED"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "CSRF_FAILED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "DUPLICATE_REVIEW"
  | "EDIT_CONFLICT"
  | "RATE_LIMITED"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "OTP_INVALID"
  | "OTP_EXPIRED"
  | "OTP_LOCKED"
  | "EMAIL_REJECTED"
  | "MAIL_SEND_FAILED"
  | "FORM_EXPIRED"
  | "SUBMISSIONS_PAUSED"
  | "STUDENT_ONLY"
  | "CONTENT_REJECTED"
  | "COMMENT_REVISION_REQUIRED"
  | "COMMENT_BLOCKED"
  | "SERVICE_UNAVAILABLE"
  | "ISSUANCE_BUSY"
  | "ALREADY_ISSUED"
  | "GROUP_FULL"
  | "TERM_CLOSED"
  | "REAUTH_REQUIRED"
  | "CREDENTIAL_INVALID"
  | "CREDENTIAL_REQUIRED"
  | "INTERNAL_ERROR";

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const Errors = {
  unauthorized: () => new AppError("UNAUTHORIZED", 401, "大学メール認証が必要です。"),
  forbidden: () => new AppError("FORBIDDEN", 403, "この操作を行う権限がありません。"),
  csrf: () => new AppError("CSRF_FAILED", 403, "リクエストを検証できませんでした。ページを再読み込みしてください。"),
  notFound: (what = "対象") => new AppError("NOT_FOUND", 404, `${what}が見つかりません。`),
  validation: (details: unknown, message = "入力内容を確認してください。") =>
    new AppError("VALIDATION_FAILED", 422, message, details),
  rateLimited: (retryAfterSeconds: number) =>
    new AppError(
      "RATE_LIMITED",
      429,
      "短時間に操作が集中しています。しばらく待ってから再度お試しください。",
      undefined,
      retryAfterSeconds,
    ),
  unavailable: () =>
    new AppError(
      "SERVICE_UNAVAILABLE",
      503,
      "現在この機能を利用できません。時間をおいて再度お試しください。",
      undefined,
      30,
    ),
};
