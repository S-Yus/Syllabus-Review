/**
 * 統計的プライバシーの攻撃評価（合成データ）。
 *
 *   pnpm tsx scripts/audit/stats-differencing.ts [--trials=1000] [--batch=1|5]
 *
 * 本番の aggregate() / buildPublicStatistics()（src/features/statistics）をそのまま使い、
 * 攻撃者が公開 API から得られる情報（公開統計のスナップショットの履歴と、個別レビュー一覧の差分）だけで
 * 「新たに追加された（または削除された）1 件のレビューの GPA 帯・獲得成績」を推定できる割合を測る。
 *
 * --batch=K は「前回公開から K 件以上の新規投稿が溜まるまで公開統計を更新しない」方針（STAT-02 の修正）を模擬する。
 * 推定の成功率は、事前分布だけで当てる場合（最頻値を答える）の成功率と比較する。
 */
import { aggregate, type StatReview } from "@/features/statistics/aggregate";
import { buildPublicStatistics, type PublicStatisticsPayload } from "@/features/statistics/public";
import { GPA_BANDS, GPA_DISTRIBUTIONS, mulberry32, normal, type Rng } from "./synthetic";

const T = { minGroup: 10, minCell: 5 };
const GRADES = ["F", "C", "B", "A", "S"] as const;
const BUCKET: Record<string, string> = { F: "FAIL", C: "C", B: "B", A: "A", S: "S" };

let seq = 0;
function makeReview(rng: Rng, mu: number): StatReview {
  const r = rng();
  let band: string = GPA_BANDS[GPA_BANDS.length - 1]!;
  let acc = 0;
  for (let i = 0; i < GPA_BANDS.length; i++) {
    acc += GPA_DISTRIBUTIONS.balanced![i]!;
    if (r <= acc) {
      band = GPA_BANDS[i]!;
      break;
    }
  }
  const ability = Math.max(0, ["BELOW_2_0", "FROM_2_0_TO_2_4", "FROM_2_5_TO_2_9", "FROM_3_0_TO_3_4", "FROM_3_5_TO_4_0"].indexOf(band));
  const g = Math.min(4, Math.max(0, Math.round(normal(rng, ability, 1))));
  return {
    id: `r${seq++}`,
    qualityScore: rng() < 0.8 ? 100 : 65 + Math.floor(rng() * 31),
    freshness: 1,
    gpaBand: band,
    acquiredGrade: GRADES[g]!,
    perceivedDifficulty: Math.min(5, Math.max(1, Math.round(normal(rng, mu, 0.9)))),
    workloadRating: Math.min(5, Math.max(1, Math.round(normal(rng, mu, 0.9)))),
    evaluationClarity: 3,
    weeklyStudyTime: "HOUR_1_2",
    assignmentFrequency: "WEEKLY",
    observedFormat: "IN_PERSON",
    attendanceFrequency: "MOST_CLASSES",
    attendanceRequired: "REQUIRED",
    attendanceMethods: ["LMS"],
    assessmentMethods: ["FINAL_EXAM"],
    midtermExam: "NO",
    finalExam: "YES",
    examFormats: ["WRITTEN"],
    midtermMaterialPolicy: "NO_EXAM",
    finalMaterialPolicy: "NOT_ALLOWED",
    groupWorkFrequency: "RARELY",
  };
}

function publish(reviews: StatReview[]): PublicStatisticsPayload {
  const bySegment: Record<string, ReturnType<typeof aggregate>> = {};
  for (const b of GPA_BANDS) {
    const s = reviews.filter((r) => r.gpaBand === b);
    if (s.length) bySegment[b] = aggregate(s);
  }
  return buildPublicStatistics({ scope: "OFFERING", overall: aggregate(reviews), bySegment, metadataQuality: 1, thresholds: T, calculatedDate: "2026-12-07" });
}

/** 攻撃者の推定：2 つの公開スナップショットの差から、追加（sign=+1）・削除（-1）された回答の GPA 帯と成績区分を推定 */
function infer(before: PublicStatisticsPayload, after: PublicStatisticsPayload, sign: 1 | -1) {
  let band: string | null = null;
  let best = 0;
  for (const s of after.segments) {
    const p = before.segments.find((x) => x.segment === s.segment)!;
    if (!s.available || !p.available) continue;
    // 該当帯の値が変化していれば、その帯に加わった（抜けた）と推定（n_eff の変化を手掛かりにする）
    // 修正後は effectiveSampleSize が公開されないため、その場合は値の変化のみを手掛かりにする
    const neff = (x: object) => (x as { effectiveSampleSize?: number }).effectiveSampleSize ?? 0;
    const dn = (neff(s) - neff(p)) * sign;
    const changed = JSON.stringify({ ...s, effectiveSampleSize: 0 }) !== JSON.stringify({ ...p, effectiveSampleSize: 0 });
    const score = dn > 0 ? 2 + dn : changed ? 1 : 0;
    if (score > best) {
      best = score;
      band = s.segment;
    }
  }
  let grade: string | null = null;
  const ga = after.overall.grades;
  const gb = before.overall.grades;
  if (ga.available && gb.available && ga.mergeLevel === 0 && gb.mergeLevel === 0) {
    let bestDelta = 0;
    for (const b of ga.buckets) {
      const d = (b.percent - (gb.buckets.find((x) => x.key === b.key)?.percent ?? 0)) * sign;
      if (d > bestDelta) {
        bestDelta = d;
        grade = b.key;
      }
    }
  }
  return { band, grade };
}

function main() {
  const args = process.argv.slice(2);
  const trials = Number(args.find((a) => a.startsWith("--trials="))?.slice(9) ?? 1000);
  const batch = Number(args.find((a) => a.startsWith("--batch="))?.slice(8) ?? 1);
  const rng = mulberry32(20261207);
  const res = { trials, batch, add: { band: 0, grade: 0, bandAttempted: 0, gradeAttempted: 0 }, del: { band: 0, grade: 0, bandAttempted: 0, gradeAttempted: 0 }, priorBand: 0, priorGrade: 0, exactCountLeak: 0 };
  for (let t = 0; t < trials; t++) {
    const mu = 1.5 + rng() * 3;
    const n0 = 10 + Math.floor(rng() * 50);
    const base = Array.from({ length: n0 }, () => makeReview(rng, mu));
    const before = publish(base);
    if (!before.overall.available) continue;
    // 件数区間の内側の正確な件数が n_eff から分かるか（全員の重みが等しい場合）
    if (base.every((r) => r.qualityScore === 100) && (before.overall as { effectiveSampleSize?: number }).effectiveSampleSize === n0) res.exactCountLeak++;
    // 追加：攻撃対象（target）を含む batch 件が同時に反映される。攻撃者は一覧の差分で target の個別回答を見られる
    const added = Array.from({ length: batch }, () => makeReview(rng, mu));
    const target = added[0]!;
    const after = publish([...base, ...added]);
    const g = infer(before, after, 1);
    if (g.band) {
      res.add.bandAttempted++;
      if (g.band === target.gpaBand) res.add.band++;
    }
    if (g.grade) {
      res.add.gradeAttempted++;
      if (g.grade === BUCKET[target.acquiredGrade]) res.add.grade++;
    }
    // 事前分布だけで当てる場合（最頻の帯・成績）
    if (target.gpaBand === "FROM_3_0_TO_3_4" || target.gpaBand === "FROM_2_5_TO_2_9") res.priorBand += 0.5;
    if (BUCKET[target.acquiredGrade] === "B") res.priorGrade++;
    // 削除：本人が削除した 1 件（即時再計算。DECISIONS D-7）
    const victim = base[Math.floor(rng() * base.length)]!;
    const afterDel = publish(base.filter((r) => r !== victim));
    const d = infer(before, afterDel, -1);
    if (d.band) {
      res.del.bandAttempted++;
      if (d.band === victim.gpaBand) res.del.band++;
    }
    if (d.grade) {
      res.del.gradeAttempted++;
      if (d.grade === BUCKET[victim.acquiredGrade]) res.del.grade++;
    }
  }
  const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "n/a");
  console.log(JSON.stringify(res));
  console.log(`batch=${batch} trials=${trials}`);
  console.log(`追加: GPA帯 正答 ${pct(res.add.band, trials)}（推定を試みた ${pct(res.add.bandAttempted, trials)}）／ 成績 正答 ${pct(res.add.grade, trials)}（試行 ${pct(res.add.gradeAttempted, trials)}）`);
  console.log(`削除: GPA帯 正答 ${pct(res.del.band, trials)} ／ 成績 正答 ${pct(res.del.grade, trials)}`);
  console.log(`事前分布のみ: GPA帯 ${pct(res.priorBand, trials)} ／ 成績 ${pct(res.priorGrade, trials)}`);
  console.log(`n_eff が正確な件数と一致（件数区間の無効化）: ${pct(res.exactCountLeak, trials)}`);
}

main();
