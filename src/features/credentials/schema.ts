import { z } from "zod";

/** 匿名の投稿権（Semaphore v4）の入力形式。クライアントとサーバーで共有する */

/** BN254 のスカラー体の位数（Semaphore の commitment・nullifier はこの範囲の整数） */
export const SNARK_SCALAR_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

const FIELD_ELEMENT_RE = /^[0-9]{1,78}$/;
export const fieldElementSchema = z
  .string()
  .regex(FIELD_ELEMENT_RE)
  .refine((v) => {
    // zod は形式の検査に失敗しても refine を実行するため、ここでも形式を確かめてから BigInt に変換する
    if (!FIELD_ELEMENT_RE.test(v)) return false;
    const n = BigInt(v);
    return n > 0n && n < SNARK_SCALAR_FIELD;
  }, "field element out of range");

export const credentialProofSchema = z
  .object({
    term: z.string().regex(/^20\d{2}[SA]$/),
    proof: z
      .object({
        merkleTreeDepth: z.number().int(),
        merkleTreeRoot: fieldElementSchema,
        nullifier: fieldElementSchema,
        message: z.string().regex(FIELD_ELEMENT_RE),
        scope: z.string().regex(FIELD_ELEMENT_RE),
        points: z.array(z.string().regex(FIELD_ELEMENT_RE)).length(8),
      })
      .strict(),
  })
  .strict();
export type CredentialProofInput = z.infer<typeof credentialProofSchema>;

