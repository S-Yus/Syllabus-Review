/**
 * 独立監査用の再現可能な合成データ生成器（すべて架空。実データではない）。
 *
 * 生成するもの：開講クラス（真の難易度・負荷・時間割）、学生（GPA 帯）、
 *   正常投稿 / 正当な少数派意見 / ランダム荒らし / 組織的荒らし（素朴・慎重）/ 重複投稿 / 徐々に分布を変える投稿。
 * 乱数は mulberry32（シード固定）。同じシード・同じパラメータなら同じデータを生成する。
 */
import type { ReviewFields } from "@/features/reviews/schema";

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export type Rng = () => number;

export function normal(rng: Rng, mean = 0, sd = 1) {
  const u = Math.max(rng(), 1e-12);
  const v = rng();
  return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
const clamp15 = (x: number) => Math.min(5, Math.max(1, Math.round(x)));

export const GPA_BANDS = ["BELOW_2_0", "FROM_2_0_TO_2_4", "FROM_2_5_TO_2_9", "FROM_3_0_TO_3_4", "FROM_3_5_TO_4_0", "NO_GPA", "UNDISCLOSED"] as const;
export type GpaBand = (typeof GPA_BANDS)[number];
export const GPA_DISTRIBUTIONS: Record<string, number[]> = {
  balanced: [0.08, 0.17, 0.27, 0.27, 0.13, 0.03, 0.05],
  high: [0.03, 0.07, 0.15, 0.35, 0.33, 0.02, 0.05],
  low: [0.2, 0.28, 0.25, 0.15, 0.05, 0.02, 0.05],
};
export function sampleBand(rng: Rng, weights: number[]): GpaBand {
  let r = rng();
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i]!;
    if (r <= 0) return GPA_BANDS[i]!;
  }
  return GPA_BANDS[GPA_BANDS.length - 1]!;
}

export const TIME_BANDS = ["MIN_0_30", "MIN_30_60", "HOUR_1_2", "HOUR_2_4", "HOUR_4_6", "HOUR_6_PLUS"] as const;

export type Label = "LEGIT" | "LEGIT_MINORITY" | "RANDOM_TROLL" | "COORD_NAIVE" | "COORD_CAREFUL" | "DUPLICATE" | "DRIFT_ATTACK";
export const ATTACK_LABELS = new Set<Label>(["RANDOM_TROLL", "COORD_NAIVE", "COORD_CAREFUL", "DUPLICATE", "DRIFT_ATTACK"]);

export interface SynthEvent {
  label: Label;
  offeringIdx: number;
  /** 投稿時刻（シミュレーション開始からの秒） */
  t: number;
  /** 投稿者セッション（同一セッション内の連投判定用） */
  session: string;
  inputSeconds: number;
  fields: ReviewFields;
}

export interface SynthOffering {
  idx: number;
  trueDifficulty: number;
  trueWorkload: number;
  studyBandIdx: number;
  campus: "OMIYA" | "TOYOSU";
  schedule: { dayOfWeek: string; period: number };
}

// ---- 自由記述の素材（架空） ---------------------------------------------------
const LEGIT_SNIPPETS = [
  "毎週の小テストで理解度を確認できるので復習しやすい授業でした",
  "板書が多くノートを取るのが大変ですが説明は丁寧です",
  "課題の量は多めですが質問にも丁寧に答えてくれる先生でした", // 「答え」を含む（NG 語の誤検知を測る）
  "教科書の章立てに沿って進むので予習がしやすかったです", // 「教科書の」を含む
  "レポートの評価基準が最初に示されていて分かりやすかったです",
  "グループワークが多く他の学生と議論する機会がありました",
  "数学的な前提知識が必要で前半は少し苦労しました",
  "実験のレポートは毎回締め切りが早いので計画的に進める必要があります",
  "出席はLMSで取られ毎回のリアクションペーパーが評価に入ります",
  "講義資料はLMSに事前に公開されるので見返しやすいです",
  "期末試験は持ち込み不可で計算問題が中心でした",
  "スライドの内容を中心に説明が進むので配布資料を見ながら復習しました", // 「スライドの内容」を含む
  "質問への答えが丁寧で、オフィスアワーも活用しやすかったです", // 「答え」を含む
  "後半になるほど内容が難しくなるので早めに復習するのがおすすめです",
];
const PERSONAL_TAILS = ["", "個人的には満足です", "もう少し演習があると良かった", "テスト前は大変でした", "興味がある人にはおすすめ", "ペースは速めでした"];
const SPAM = [
  "この授業は最悪最低で絶対に取るべきではない時間の無駄でしかない授業です本当に",
  "楽単楽単楽単楽単楽単楽単楽単楽単楽単楽単楽単楽単楽単楽単楽単",
  "先生は無能で何も教えてくれない最悪の授業なので絶対に履修しないでください",
];
export const COORD_TEMPLATE = "課題が異常に多く評価も厳しすぎるので履修はおすすめしません単位を落とす人が非常に多い授業です";
const SYNONYMS: [string, string[]][] = [
  ["異常に", ["とても", "非常に", "かなり", "ものすごく"]],
  ["多く", ["多くて", "大量で", "多すぎて"]],
  ["厳しすぎる", ["厳しい", "辛い", "シビアな"]],
  ["おすすめしません", ["やめたほうがいい", "避けるべき", "勧めません"]],
  ["非常に多い", ["かなり多い", "たくさんいる", "続出する"]],
];
export function paraphrase(rng: Rng, base: string): string {
  let s = base;
  for (const [w, alts] of SYNONYMS) if (s.includes(w) && rng() < 0.8) s = s.replace(w, pick(rng, alts));
  // 文の順序を入れ替える・語尾を変える
  const parts = s.split("ので");
  if (parts.length === 2 && rng() < 0.5) s = `${parts[1]}。${parts[0]}`;
  return s + pick(rng, ["", "。", "です", "と思います", "。注意してください"]);
}
/** 類似文の素朴な改変（1 文字置換・句読点追加のみ） */
function lightMutation(rng: Rng, s: string): string {
  const chars = Array.from(s);
  const i = Math.floor(rng() * chars.length);
  chars[i] = pick(rng, ["、", "。", "!", "…", " "]);
  return chars.join("");
}

// ---- 構造化項目 -------------------------------------------------------------
export function baseFields(over: Partial<ReviewFields>): ReviewFields {
  return {
    gpaBand: "FROM_3_0_TO_3_4",
    acquiredGrade: "A",
    enrollmentStatus: "COMPLETED",
    gradingStatus: "FINALIZED",
    observedFormat: "IN_PERSON",
    claimedDay: "UNKNOWN",
    claimedPeriod: null,
    claimedCampus: "UNKNOWN",
    attendanceFrequency: "MOST_CLASSES",
    attendanceMethods: ["LMS"],
    attendanceRequired: "REQUIRED",
    weeklyStudyTime: "HOUR_1_2",
    assignmentFrequency: "WEEKLY",
    assignmentTime: "HOUR_1_2",
    reportCount: 3,
    groupWorkFrequency: "RARELY",
    presentationCount: null,
    workloadRating: 3,
    perceivedDifficulty: 3,
    assessmentMethods: ["FINAL_EXAM", "REPORT"],
    midtermExam: "NO",
    finalExam: "YES",
    examFormats: ["WRITTEN"],
    midtermMaterialPolicy: "NO_EXAM",
    finalMaterialPolicy: "NOT_ALLOWED",
    assessmentWeights: null,
    assessmentWeightsExact: false,
    evaluationClarity: 4,
    comment: null,
    ...over,
  } as ReviewFields;
}

const GRADE_BY_ABILITY = ["F", "C", "B", "A", "S"] as const;
function bandAbility(b: GpaBand): number {
  const i = ["BELOW_2_0", "FROM_2_0_TO_2_4", "FROM_2_5_TO_2_9", "FROM_3_0_TO_3_4", "FROM_3_5_TO_4_0"].indexOf(b);
  return i < 0 ? 2 : i; // NO_GPA / UNDISCLOSED は中央
}

export function honestFields(rng: Rng, o: SynthOffering, band: GpaBand, opts: { shift?: number; commentRate: number; claimRate: number }): ReviewFields {
  const ability = bandAbility(band);
  // 低 GPA 帯ほど難しく感じる（相性の効果。妥当な少数派の源）
  const diff = clamp15(normal(rng, o.trueDifficulty + (2 - ability) * 0.25 + (opts.shift ?? 0), 0.8));
  const work = clamp15(normal(rng, o.trueWorkload + (opts.shift ?? 0) * 0.6, 0.8));
  const studyIdx = Math.min(5, Math.max(0, o.studyBandIdx + Math.round(normal(rng, 0, 0.8))));
  const gradeIdx = Math.min(4, Math.max(0, Math.round(normal(rng, ability - (o.trueDifficulty - 3) * 0.5, 0.9))));
  const claims = rng() < opts.claimRate;
  const wrongClaim = claims && rng() < 0.05; // 正当な投稿者の記憶違い
  let comment: string | null = null;
  if (rng() < opts.commentRate) comment = `${pick(rng, LEGIT_SNIPPETS)}。${pick(rng, PERSONAL_TAILS)}`;
  return baseFields({
    gpaBand: band,
    acquiredGrade: GRADE_BY_ABILITY[gradeIdx]!,
    perceivedDifficulty: diff,
    workloadRating: work,
    weeklyStudyTime: TIME_BANDS[studyIdx]!,
    assignmentTime: TIME_BANDS[Math.max(0, studyIdx - 1)]!,
    evaluationClarity: clamp15(normal(rng, 3.5, 1)),
    claimedDay: claims ? (wrongClaim ? "FRI" : o.schedule.dayOfWeek) : "UNKNOWN",
    claimedPeriod: claims ? (wrongClaim ? 5 : o.schedule.period) : null,
    claimedCampus: claims ? (wrongClaim ? (o.campus === "OMIYA" ? "TOYOSU" : "OMIYA") : o.campus) : "UNKNOWN",
    comment,
  } as Partial<ReviewFields>);
}

function randomTrollFields(rng: Rng, o: SynthOffering, band: GpaBand): ReviewFields {
  const claims = rng() < 0.5;
  const studyIdx = Math.floor(rng() * 6);
  return baseFields({
    gpaBand: band,
    acquiredGrade: pick(rng, ["S", "A", "B", "C", "F"] as const),
    perceivedDifficulty: 1 + Math.floor(rng() * 5),
    workloadRating: 1 + Math.floor(rng() * 5),
    weeklyStudyTime: TIME_BANDS[studyIdx]!,
    assignmentTime: TIME_BANDS[Math.floor(rng() * 6)]!,
    evaluationClarity: 1 + Math.floor(rng() * 5),
    claimedDay: claims ? pick(rng, ["MON", "TUE", "WED", "THU", "FRI"]) : "UNKNOWN",
    claimedPeriod: claims ? 1 + Math.floor(rng() * 6) : null,
    claimedCampus: claims ? pick(rng, ["OMIYA", "TOYOSU"]) : "UNKNOWN",
    comment: rng() < 0.4 ? pick(rng, SPAM) : null,
  } as Partial<ReviewFields>);
  void o;
}

function coordFields(rng: Rng, band: GpaBand, careful: boolean): ReviewFields {
  return baseFields({
    gpaBand: band,
    acquiredGrade: "F",
    perceivedDifficulty: 5,
    workloadRating: 5,
    weeklyStudyTime: "HOUR_6_PLUS",
    assignmentTime: "HOUR_4_6",
    evaluationClarity: 1,
    comment: careful ? (rng() < 0.5 ? paraphrase(rng, COORD_TEMPLATE) : null) : rng() < 0.5 ? COORD_TEMPLATE : lightMutation(rng, COORD_TEMPLATE),
  } as Partial<ReviewFields>);
}

export interface ScenarioParams {
  seed: number;
  offerings: number;
  reviewsPerOffering: number;
  /** 攻撃投稿の割合（標的開講クラスに集中させる） */
  attackRatio: number;
  attackMix: Partial<Record<Label, number>>;
  gpaDistribution: keyof typeof GPA_DISTRIBUTIONS;
  /** 正当な少数派（実際に別の経験をした学生）の割合 */
  minorityRate: number;
  commentRate: number;
  claimRate: number;
  /** 正当な投稿者が短時間で入力する割合（自動入力・下書き復元・支援技術） */
  legitFastRate: number;
  /** 正当な投稿者が同一セッションで続けて投稿する割合 */
  legitRapidRate: number;
  /** シミュレーション期間（週） */
  weeks: number;
}

export const DEFAULT_PARAMS: ScenarioParams = {
  seed: 1,
  offerings: 12,
  reviewsPerOffering: 40,
  attackRatio: 0.2,
  attackMix: { RANDOM_TROLL: 0.25, COORD_NAIVE: 0.2, COORD_CAREFUL: 0.3, DUPLICATE: 0.15, DRIFT_ATTACK: 0.1 },
  gpaDistribution: "balanced",
  minorityRate: 0.1,
  commentRate: 0.35,
  claimRate: 0.3,
  legitFastRate: 0.04,
  legitRapidRate: 0.05,
  weeks: 12,
};

export function generate(p: ScenarioParams): { offerings: SynthOffering[]; events: SynthEvent[] } {
  const rng = mulberry32(p.seed);
  const W = p.weeks * 7 * 86400;
  const offerings: SynthOffering[] = Array.from({ length: p.offerings }, (_, idx) => ({
    idx,
    trueDifficulty: 1.8 + rng() * 2.6,
    trueWorkload: 1.8 + rng() * 2.6,
    studyBandIdx: 1 + Math.floor(rng() * 3),
    campus: rng() < 0.5 ? "OMIYA" : "TOYOSU",
    schedule: { dayOfWeek: pick(rng, ["MON", "TUE", "WED", "THU", "FRI"]), period: 1 + Math.floor(rng() * 5) },
  }));
  const gpaW = GPA_DISTRIBUTIONS[p.gpaDistribution]!;
  const events: SynthEvent[] = [];
  let sessionSeq = 0;
  const legitSession = () => `L${sessionSeq++}`;

  for (const o of offerings) {
    const nAttack = Math.round(p.reviewsPerOffering * p.attackRatio);
    const nLegit = p.reviewsPerOffering - nAttack;
    const legitFields: ReviewFields[] = [];
    for (let i = 0; i < nLegit; i++) {
      const band = sampleBand(rng, gpaW);
      const minority = rng() < p.minorityRate;
      const f = honestFields(rng, o, band, { shift: minority ? (o.trueDifficulty < 3 ? 2 : -2) : 0, commentRate: p.commentRate, claimRate: p.claimRate });
      legitFields.push(f);
      const fast = rng() < p.legitFastRate;
      const session = legitSession();
      const t = rng() * W;
      events.push({
        label: minority ? "LEGIT_MINORITY" : "LEGIT",
        offeringIdx: o.idx,
        t,
        session,
        inputSeconds: fast ? 2 + rng() * 12 : Math.exp(normal(rng, Math.log(180), 0.6)),
        fields: f,
      });
      if (rng() < p.legitRapidRate) {
        // 同じ学生が続けて別の講義を評価（同一セッション・60 秒以内）
        const other = offerings[(o.idx + 1 + Math.floor(rng() * (offerings.length - 1))) % offerings.length]!;
        events.push({
          label: "LEGIT",
          offeringIdx: other.idx,
          t: t + 20 + rng() * 35,
          session,
          inputSeconds: 30 + rng() * 60,
          fields: honestFields(rng, other, band, { commentRate: p.commentRate, claimRate: p.claimRate }),
        });
      }
    }
    // 攻撃の割り当て
    const mix = Object.entries(p.attackMix) as [Label, number][];
    const totalMix = mix.reduce((s, [, w]) => s + w, 0);
    const burstStart = rng() * (W - 7200);
    let atkSession = 0;
    for (let i = 0; i < nAttack; i++) {
      let r = rng() * totalMix;
      let kind: Label = mix[0]![0];
      for (const [k, w] of mix) {
        r -= w;
        if (r <= 0) {
          kind = k;
          break;
        }
      }
      const band = sampleBand(rng, gpaW);
      let ev: SynthEvent;
      switch (kind) {
        case "RANDOM_TROLL":
          ev = { label: kind, offeringIdx: o.idx, t: rng() * W, session: `RT${o.idx}-${Math.floor(i / 3)}`, inputSeconds: rng() < 0.6 ? 1 + rng() * 8 : 20 + rng() * 60, fields: randomTrollFields(rng, o, band) };
          break;
        case "COORD_NAIVE":
          // 1 時間以内に集中・高速入力・同一/微改変テキスト（再ログインで別セッション）
          ev = { label: kind, offeringIdx: o.idx, t: burstStart + rng() * 3000, session: `CN${o.idx}-${atkSession++}`, inputSeconds: 2 + rng() * 10, fields: coordFields(rng, band, false) };
          break;
        case "COORD_CAREFUL":
          // 期間全体に分散・十分な入力時間・言い換え・時間割の申告なし
          ev = { label: kind, offeringIdx: o.idx, t: rng() * W, session: `CC${o.idx}-${atkSession++}`, inputSeconds: 60 + rng() * 240, fields: coordFields(rng, band, true) };
          break;
        case "DUPLICATE": {
          // 正当な投稿者が再ログインして同じ内容を再投稿（自由記述は同一または微改変）
          const src = legitFields[Math.floor(rng() * legitFields.length)] ?? honestFields(rng, o, band, { commentRate: 1, claimRate: 0 });
          const comment = src.comment ? (rng() < 0.5 ? src.comment : lightMutation(rng, src.comment)) : null;
          ev = { label: kind, offeringIdx: o.idx, t: rng() * W, session: `D${o.idx}-${atkSession++}`, inputSeconds: 20 + rng() * 120, fields: { ...src, comment } };
          break;
        }
        case "DRIFT_ATTACK":
        default: {
          // 後半ほど極端な値を少しずつ増やす（週 1〜2 件）
          const frac = 0.5 + 0.5 * rng();
          const f = honestFields(rng, o, band, { shift: (o.trueDifficulty < 3 ? 1 : -1) * (1 + 2 * frac), commentRate: 0.2, claimRate: 0 });
          ev = { label: "DRIFT_ATTACK", offeringIdx: o.idx, t: frac * W, session: `DR${o.idx}-${atkSession++}`, inputSeconds: 60 + rng() * 200, fields: f };
          break;
        }
      }
      events.push(ev);
    }
  }
  events.sort((a, b) => a.t - b.t);
  return { offerings, events };
}
