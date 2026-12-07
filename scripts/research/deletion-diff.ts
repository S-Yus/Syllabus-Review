/**
 * Phase 2E：レビューの削除の前後で公開統計を比べると、削除されたレビューの非公開の属性（GPA 帯・獲得成績）が分かるか（合成データ）。
 *
 *   pnpm tsx scripts/research/deletion-diff.ts [--trials=2000] [--out=docs/research-results/stats-privacy]
 *
 * 個別レビューの一覧には評点・授業の実態・コメントが出るが、GPA 帯と獲得成績は出ない。削除されたレビューは一覧から消えるので、
 * 一覧を見ていた者は「どのレビューが消えたか」と、その評点を知っている。削除の直後に統計を再計算すると（現行）、
 * 前後の差に現れるのはそのレビュー 1 件の寄与だけであり、
 *  - GPA 帯別の区分のうち、表示が変わった区分がちょうど 1 つ → その区分が削除されたレビューの GPA 帯
 *  - 全体の成績分布が変わった → 獲得成績の手がかり
 * となる。公開値は本番の aggregate() / buildPublicStatistics() で作る。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { DISPLAY_GPA_SEGMENTS } from "@/features/reviews/labels";
import { aggregate, type InternalAggregate, type StatReview } from "@/features/statistics/aggregate";
import { buildPublicStatistics } from "@/features/statistics/public";
import { GPA_BANDS, mulberry32, normal, type Rng } from "../audit/synthetic";

const T = { minGroup: 10, minCell: 5 };
const GRADES = ["S", "A", "B", "C", "D", "F", "PENDING"] as const;
const STUDY = ["MIN_0_30", "MIN_30_60", "HOUR_1_2", "HOUR_2_4", "HOUR_4_6", "HOUR_6_PLUS"];
const BAND_WEIGHTS = [0.06, 0.14, 0.27, 0.3, 0.17, 0.03, 0.03];
const GRADE_WEIGHTS = [0.15, 0.25, 0.25, 0.15, 0.05, 0.05, 0.1];

const pickW = <T,>(rng: Rng, xs: readonly T[], ws: number[]) => {
  let u = rng() * ws.reduce((a, b) => a + b, 0);
  for (let i = 0; i < xs.length; i++) if ((u -= ws[i]!) < 0) return xs[i]!;
  return xs[xs.length - 1]!;
};

let seq = 0;
function makeReview(rng: Rng, mu: number[]): StatReview {
  const r15 = (m: number) => Math.min(5, Math.max(1, Math.round(normal(rng, m, 0.9))));
  return {
    id: `r${seq++}`,
    qualityScore: rng() < 0.8 ? 100 : 65 + Math.floor(rng() * 31),
    freshness: 1,
    gpaBand: pickW(rng, GPA_BANDS, BAND_WEIGHTS),
    acquiredGrade: pickW(rng, GRADES, GRADE_WEIGHTS),
    perceivedDifficulty: r15(mu[0]!),
    workloadRating: r15(mu[1]!),
    evaluationClarity: r15(mu[2]!),
    weeklyStudyTime: STUDY[Math.min(5, Math.max(0, Math.round(normal(rng, mu[3]!, 1))))]!,
    assignmentFrequency: rng() < 0.7 ? "WEEKLY" : "BIWEEKLY",
    observedFormat: "IN_PERSON",
    attendanceFrequency: "MOST_CLASSES",
    attendanceRequired: "REQUIRED",
    attendanceMethods: ["LMS"],
    assessmentMethods: rng() < 0.6 ? ["FINAL_EXAM"] : ["FINAL_EXAM", "REPORT"],
    midtermExam: "NO",
    finalExam: "YES",
    examFormats: ["WRITTEN"],
    midtermMaterialPolicy: "NO_EXAM",
    finalMaterialPolicy: "NOT_ALLOWED",
    groupWorkFrequency: "RARELY",
  };
}

function publish(reviews: StatReview[], step: number) {
  const overall = aggregate(reviews);
  const bySegment: Record<string, InternalAggregate> = {};
  for (const band of [...DISPLAY_GPA_SEGMENTS, "UNDISCLOSED"]) {
    const subset = reviews.filter((r) => r.gpaBand === band);
    if (subset.length > 0) bySegment[band] = aggregate(subset);
  }
  return buildPublicStatistics({
    scope: "OFFERING",
    overall,
    bySegment,
    metadataQuality: 1,
    thresholds: { ...T, percentStep: step },
    calculatedDate: "2026-12-07",
  });
}

function trial(rng: Rng, step: number) {
  const n = 10 + Math.floor(rng() * 91);
  const mu = [1.5 + rng() * 3, 1.5 + rng() * 3, 2 + rng() * 2.5, 1 + rng() * 3];
  const reviews = Array.from({ length: n }, () => makeReview(rng, mu));
  const victim = reviews[Math.floor(rng() * n)]!;
  const before = publish(reviews, step);
  const after = publish(
    reviews.filter((r) => r !== victim),
    step,
  );
  const changedSegments = before.segments.filter((s, i) => JSON.stringify(s) !== JSON.stringify(after.segments[i])).map((s) => s.segment);
  const anyChange = JSON.stringify(before) !== JSON.stringify(after);
  const bandRevealed = changedSegments.length === 1 && changedSegments[0] === victim.gpaBand;
  const overallGradesChanged = JSON.stringify(before.overall.grades) !== JSON.stringify(after.overall.grades);
  const overallVisible = before.overall.available;
  return { n, anyChange, bandRevealed, overallGradesChanged, overallVisible, victimBandDisplayed: before.segments.some((s) => s.segment === victim.gpaBand && s.available) };
}

function main() {
  const trials = Number(process.argv.find((a) => a.startsWith("--trials="))?.slice(9) ?? 2000);
  const outDir = process.argv.find((a) => a.startsWith("--out="))?.slice(6) ?? "docs/research-results/stats-privacy";
  mkdirSync(outDir, { recursive: true });
  const rows: Record<string, unknown>[] = [];
  for (const step of [1, 5, 10]) {
    for (const range of [
      [10, 19],
      [20, 49],
      [50, 100],
    ] as const) {
      const rng = mulberry32(4242 + step);
      const rs = Array.from({ length: trials }, () => trial(rng, step)).filter((r) => r.n >= range[0] && r.n <= range[1]);
      const rate = (f: (r: (typeof rs)[number]) => boolean, base = rs) => (base.length ? Math.round((base.filter(f).length / base.length) * 1000) / 1000 : null);
      const shown = rs.filter((r) => r.victimBandDisplayed);
      rows.push({
        percentStep: step,
        nRange: `${range[0]}-${range[1]}`,
        trials: rs.length,
        anyPublicChange: rate((r) => r.anyChange),
        gpaBandRevealed: rate((r) => r.bandRevealed),
        gpaBandRevealedWhenSegmentShown: rate((r) => r.bandRevealed, shown),
        overallGradesChanged: rate((r) => r.overallGradesChanged),
      });
    }
  }
  for (const r of rows) console.log(JSON.stringify(r));
  writeFileSync(
    `${outDir}/deletion-diff.json`,
    JSON.stringify({ note: "合成データ。削除直後に再計算する現行方式での、削除前後の公開値の差。GPA 帯は 7 区分（表示は 6）。", rows }, null, 1),
  );
}

main();
