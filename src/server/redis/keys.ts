/**
 * Redis キー定義。全キーに TTL を設定すること（tests/security/redis-privacy.test.ts で検査）。
 * キーにはメールアドレス・IP・セッショントークンの平文を含めない（HMAC 値のみ）。
 */
export const RedisKeys = {
  otpChallenge: (challengeId: string) => `otp:ch:${challengeId}`,
  session: (tokenHash: string) => `sess:${tokenHash}`,
  adminSession: (tokenHash: string) => `adm:sess:${tokenHash}`,
  adminChallenge: (id: string) => `adm:wa:${id}`,
  rateLimit: (scope: string, name: string, subject: string) => `rl:${scope}:${name}:${subject}`,
  rotatingKey: (purpose: string, epoch: number) => `rk:${purpose}:${epoch}`,
  formSession: (formId: string) => `form:${formId}`,
  formResult: (formId: string) => `formres:${formId}`,
  lastSubmission: (sid: string) => `lastsub:${sid}`,
  offeringBurst: (offeringId: string, hourEpoch: number) => `burst:${offeringId}:${hourEpoch}`,
  statsDirty: () => `stats:dirty`,
};

export const TTL = {
  otpSeconds: 300,
  formSeconds: 2 * 60 * 60,
  formResultSeconds: 15 * 60,
  sessionIdleSeconds: 7 * 24 * 60 * 60,
  sessionMaxSeconds: 30 * 24 * 60 * 60,
  adminSessionSeconds: 8 * 60 * 60,
  adminChallengeSeconds: 5 * 60,
  rotatingKeySeconds: 2 * 24 * 60 * 60,
  burstSeconds: 2 * 60 * 60,
  lastSubmissionSeconds: 10 * 60,
  statsDirtySeconds: 8 * 24 * 60 * 60,
};
