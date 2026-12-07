import { z } from "zod";
import { Errors } from "@/lib/errors";

const uuid = z.uuid();

/** パスパラメータの UUID 検証（不正な形式は 404 として扱い、存在確認に使わせない） */
export function requireUuid(value: string | undefined, what = "対象"): string {
  const r = uuid.safeParse(value);
  if (!r.success) throw Errors.notFound(what);
  return r.data;
}

export function intParam(value: string | null, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (value === null || !Number.isInteger(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}
