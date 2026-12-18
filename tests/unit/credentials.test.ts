import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import config from "@config/anon-credentials.json";
import { describe, expect, it } from "vitest";
import {
  isTermAccepting,
  messageOf,
  parseTerm,
  scopeOf,
  termCloseDate,
  termEndDate,
  termOfEndDate,
  termPurgeAfter,
  termsForSession,
} from "@/features/credentials/terms";
import { fieldElementSchema, SNARK_SCALAR_FIELD } from "@/features/credentials/schema";

describe("発行期（学期）", () => {
  it("開講クラスの終了日で学期が決まる（4〜9 月＝前期、10〜翌 3 月＝後期）", () => {
    expect(termOfEndDate("2026-07-31")).toBe("2026S");
    expect(termOfEndDate("2026-04-01")).toBe("2026S");
    expect(termOfEndDate("2026-09-30")).toBe("2026S");
    expect(termOfEndDate("2026-10-01")).toBe("2026A");
    expect(termOfEndDate("2027-01-31")).toBe("2026A");
    expect(termOfEndDate("2027-03-31")).toBe("2026A");
  });

  it("受付は学期の終わりから 6 か月後の月末まで。削除はその 30 日後", () => {
    expect(termEndDate("2026S")).toBe("2026-09-30");
    expect(termEndDate("2026A")).toBe("2027-03-31");
    expect(termCloseDate("2026S")).toBe("2027-03-31");
    expect(termCloseDate("2026A")).toBe("2027-09-30");
    expect(termPurgeAfter("2026S")).toBe("2027-04-30");
    expect(isTermAccepting("2026S", "2027-03-31")).toBe(true);
    expect(isTermAccepting("2026S", "2027-04-01")).toBe(false);
  });

  it("ログイン時に照合値を用意する学期：受付中で、30 日以内に講義が始まりうるもの", () => {
    expect(termsForSession("2026-12-18")).toEqual(["2026S", "2026A"]);
    // 3 月中旬：前期（前年度）・後期（前年度）が受付中、翌年度の講義（4 月 1 日開始）が 30 日以内に始まる
    expect(termsForSession("2027-03-15")).toEqual(["2026S", "2026A", "2027S", "2027A"]);
    expect(termsForSession("2027-05-01")).toEqual(["2026A", "2027S", "2027A"]);
  });

  it("形式の検証", () => {
    expect(parseTerm("2026S")).toEqual({ year: 2026, half: "S" });
    expect(parseTerm("2026X")).toBeNull();
    expect(parseTerm("26S")).toBeNull();
    expect(() => termCloseDate("bad")).toThrow();
  });
});

describe("スコープ・メッセージ・体の要素", () => {
  it("スコープは開講クラス UUID の 128bit 整数、メッセージはフォーム ID の 128bit 整数", () => {
    expect(scopeOf("00000000-0000-4000-8000-000000000001")).toBe((BigInt("0x00000000000040008000000000000001")).toString());
    expect(() => scopeOf("not-a-uuid")).toThrow();
    expect(messageOf("AAAAAAAAAAAAAAAAAAAAAA")).toBe("0");
    expect(messageOf("_____________________w")).toBe(((1n << 128n) - 1n).toString());
    expect(() => messageOf("short")).toThrow();
  });

  it("commitment・根・nullifier は 0 より大きく体の位数未満", () => {
    expect(fieldElementSchema.safeParse("1").success).toBe(true);
    expect(fieldElementSchema.safeParse("0").success).toBe(false);
    expect(fieldElementSchema.safeParse(SNARK_SCALAR_FIELD.toString()).success).toBe(false);
    expect(fieldElementSchema.safeParse((SNARK_SCALAR_FIELD - 1n).toString()).success).toBe(true);
    expect(fieldElementSchema.safeParse("-1").success).toBe(false);
    expect(fieldElementSchema.safeParse("1e5").success).toBe(false);
  });
});

describe("証明鍵（配布ファイル）", () => {
  it("public/zk のファイルは固定した SHA-256 と一致する（ブラウザも同じ値で照合する）", () => {
    const sha = (p: string) => createHash("sha256").update(readFileSync(`public${p}`)).digest("hex");
    expect(sha(config.artifacts.wasmPath)).toBe(config.artifacts.wasmSha256);
    expect(sha(config.artifacts.zkeyPath)).toBe(config.artifacts.zkeySha256);
    expect(config.artifacts.wasmPath).toBe(`/zk/semaphore-${config.circuitDepth}.wasm`);
  });
});
