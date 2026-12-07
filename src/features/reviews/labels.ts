/**
 * 列挙値の表示ラベル（クライアント・サーバー共用）。
 * enum の値は src/generated/prisma/enums と一致させること（tests/unit/labels.test.ts で検査）。
 */

export const GPA_BAND_LABELS = {
  BELOW_2_0: "〜1.9",
  FROM_2_0_TO_2_4: "2.0〜2.4",
  FROM_2_5_TO_2_9: "2.5〜2.9",
  FROM_3_0_TO_3_4: "3.0〜3.4",
  FROM_3_5_TO_4_0: "3.5〜4.0",
  NO_GPA: "GPAなし",
  UNDISCLOSED: "回答しない",
} as const;

/** GPA 帯の半開区間定義 [min, max)。GPA の実数値は収集しない（説明表示のみに使用） */
export const GPA_BAND_RANGES: Record<string, { min: number; max: number } | null> = {
  BELOW_2_0: { min: 0, max: 2.0 },
  FROM_2_0_TO_2_4: { min: 2.0, max: 2.5 },
  FROM_2_5_TO_2_9: { min: 2.5, max: 3.0 },
  FROM_3_0_TO_3_4: { min: 3.0, max: 3.5 },
  FROM_3_5_TO_4_0: { min: 3.5, max: 4.0000001 },
  NO_GPA: null,
  UNDISCLOSED: null,
};

/** 順序付きの GPA 帯（順位相関の計算に使用。NO_GPA / UNDISCLOSED は除外） */
export const ORDINAL_GPA_BANDS = [
  "BELOW_2_0",
  "FROM_2_0_TO_2_4",
  "FROM_2_5_TO_2_9",
  "FROM_3_0_TO_3_4",
  "FROM_3_5_TO_4_0",
] as const;

/** 公開集計で表示する GPA 帯セグメント（UNDISCLOSED は個別セグメントとして表示しない） */
export const DISPLAY_GPA_SEGMENTS = [...ORDINAL_GPA_BANDS, "NO_GPA"] as const;

export const GRADE_LABELS = {
  S: "S",
  A: "A",
  B: "B",
  C: "C",
  D: "不可（D）",
  F: "不可（F）",
  FAIL_UNSPECIFIED: "不可",
  PENDING: "未定",
  CREDIT_RECOGNIZED: "単位認定",
  NOT_APPLICABLE: "該当なし",
} as const;

/** 学部 GPA 換算（S・A=4, B=3, C=2, D=1, F=0） */
export const UNDERGRAD_GRADE_POINTS: Partial<Record<keyof typeof GRADE_LABELS, number>> = {
  S: 4,
  A: 4,
  B: 3,
  C: 2,
  D: 1,
  F: 0,
};

/** 成績分布の表示区分（D・F・FAIL_UNSPECIFIED は「不可」に集約。分母から除外する値は含まない） */
export const GRADE_DISPLAY_BUCKETS = ["S", "A", "B", "C", "FAIL"] as const;
export type GradeBucket = (typeof GRADE_DISPLAY_BUCKETS)[number];
export const GRADE_BUCKET_LABELS: Record<GradeBucket, string> = { S: "S", A: "A", B: "B", C: "C", FAIL: "不可" };
export function gradeToBucket(grade: string): GradeBucket | null {
  switch (grade) {
    case "S":
    case "A":
    case "B":
    case "C":
      return grade;
    case "D":
    case "F":
    case "FAIL_UNSPECIFIED":
      return "FAIL";
    default:
      return null; // PENDING / CREDIT_RECOGNIZED / NOT_APPLICABLE は分母から除外
  }
}

export const ENROLLMENT_STATUS_LABELS = {
  COMPLETED: "最後まで履修した",
  WITHDREW: "途中で履修を中止した",
  IN_PROGRESS: "現在履修中",
} as const;

export const GRADING_STATUS_LABELS = {
  FINALIZED: "成績が確定している",
  NOT_YET: "まだ確定していない",
  UNKNOWN: "わからない",
} as const;

export const CLASS_FORMAT_LABELS = {
  IN_PERSON: "対面",
  ONLINE_LIVE: "オンライン・リアルタイム",
  ON_DEMAND: "オンデマンド",
  HYBRID: "ハイブリッド",
  OTHER: "その他",
  UNKNOWN: "不明",
} as const;

export const ATTENDANCE_FREQUENCY_LABELS = {
  EVERY_CLASS: "毎回",
  MOST_CLASSES: "ほぼ毎回",
  IRREGULAR: "不定期",
  NONE: "なし",
  UNKNOWN: "不明",
} as const;

export const ATTENDANCE_METHOD_LABELS = {
  LMS: "LMSによる出席確認",
  ROLL_CALL: "点呼",
  ATTENDANCE_SHEET: "出席票",
  IN_CLASS_TASK: "授業内課題",
  QUIZ: "小テスト",
  QR_CODE: "QRコード等",
  NONE: "なし",
  OTHER: "その他",
  UNKNOWN: "不明",
} as const;

export const ATTENDANCE_REQUIREMENT_LABELS = {
  REQUIRED: "必須",
  OPTIONAL: "任意",
  UNKNOWN: "不明",
} as const;

export const ASSIGNMENT_FREQUENCY_LABELS = {
  EVERY_CLASS: "毎回",
  WEEKLY: "週1回程度",
  BIWEEKLY: "2週間に1回程度",
  MONTHLY: "月1回程度",
  FEW_PER_TERM: "学期中に数回",
  NONE: "なし",
  UNKNOWN: "不明",
} as const;

export const TIME_BAND_LABELS = {
  MIN_0_30: "0〜30分",
  MIN_30_60: "30分超〜1時間",
  HOUR_1_2: "1時間超〜2時間",
  HOUR_2_4: "2時間超〜4時間",
  HOUR_4_6: "4時間超〜6時間",
  HOUR_6_PLUS: "6時間超",
  UNKNOWN: "不明",
} as const;

/**
 * 時間区分の内部数値（分）。lower/upper は区間の下限・上限、representative は集計用代表値。
 * HOUR_6_PLUS は上限がないため代表値 420 分（7 時間）は「仮定」である（UI・ドキュメントで明示）。
 */
export const TIME_BAND_MINUTES: Record<string, { lower: number; upper: number | null; representative: number } | null> =
  {
    MIN_0_30: { lower: 0, upper: 30, representative: 15 },
    MIN_30_60: { lower: 30, upper: 60, representative: 45 },
    HOUR_1_2: { lower: 60, upper: 120, representative: 90 },
    HOUR_2_4: { lower: 120, upper: 240, representative: 180 },
    HOUR_4_6: { lower: 240, upper: 360, representative: 300 },
    HOUR_6_PLUS: { lower: 360, upper: null, representative: 420 },
    UNKNOWN: null,
  };

export const ACTIVITY_FREQUENCY_LABELS = {
  OFTEN: "頻繁にある",
  SOMETIMES: "時々ある",
  RARELY: "まれにある",
  NONE: "なし",
  UNKNOWN: "不明",
} as const;

export const ASSESSMENT_METHOD_LABELS = {
  MIDTERM_EXAM: "中間試験",
  FINAL_EXAM: "期末試験",
  QUIZ: "小テスト",
  REPORT: "レポート",
  ASSIGNMENT: "課題",
  PRESENTATION: "プレゼンテーション",
  GROUP_WORK: "グループワーク",
  LAB: "実験・実習",
  PARTICIPATION: "出席・授業参加",
  OTHER: "その他",
  UNKNOWN: "不明",
} as const;

export const YES_NO_UNKNOWN_LABELS = { YES: "あり", NO: "なし", UNKNOWN: "不明" } as const;

export const EXAM_FORMAT_LABELS = {
  WRITTEN: "記述式",
  MULTIPLE_CHOICE: "選択式",
  ORAL: "口頭",
  COMPUTER_BASED: "PC・オンライン",
  TAKE_HOME: "持ち帰り",
  OTHER: "その他",
  UNKNOWN: "不明",
} as const;

export const MATERIAL_POLICY_LABELS = {
  NOT_ALLOWED: "持ち込み不可",
  SPECIFIED_ONLY: "指定資料のみ可",
  HANDWRITTEN_NOTES: "自筆ノート可",
  TEXTBOOK: "教科書可",
  UNRESTRICTED: "制限なし",
  NO_EXAM: "試験なし",
  UNKNOWN: "不明",
} as const;

export const DIFFICULTY_LABELS: Record<number, string> = {
  1: "非常に易しい",
  2: "易しい",
  3: "標準的",
  4: "難しい",
  5: "非常に難しい",
};
export const WORKLOAD_LABELS: Record<number, string> = {
  1: "非常に軽い",
  2: "軽い",
  3: "標準的",
  4: "重い",
  5: "非常に重い",
};
export const CLARITY_LABELS: Record<number, string> = {
  1: "非常に不明確",
  2: "やや不明確",
  3: "普通",
  4: "明確",
  5: "非常に明確",
};

export const SEMESTER_LABELS = {
  SPRING: "前期",
  AUTUMN: "後期",
  SPRING_FIRST: "前期前半",
  SPRING_SECOND: "前期後半",
  AUTUMN_FIRST: "後期前半",
  AUTUMN_SECOND: "後期後半",
  FULL_YEAR: "通年",
  INTENSIVE: "集中",
  OTHER: "その他",
} as const;

export const CAMPUS_LABELS = { OMIYA: "大宮", TOYOSU: "豊洲", OTHER: "その他" } as const;

export const DAY_LABELS = {
  MON: "月",
  TUE: "火",
  WED: "水",
  THU: "木",
  FRI: "金",
  SAT: "土",
  SUN: "日",
  UNSPECIFIED: "曜日未定",
} as const;

export const COURSE_TYPE_LABELS = {
  LECTURE: "講義",
  SEMINAR: "演習",
  EXPERIMENT: "実験",
  PRACTICUM: "実習",
  OTHER: "その他",
} as const;

export const METADATA_STATUS_LABELS = {
  VERIFIED: "確認済み",
  UNVERIFIED: "未確認",
  STALE: "情報が古い可能性",
  CONFLICT: "情報に矛盾あり",
} as const;

export const REPORT_REASON_LABELS = {
  OUTDATED: "情報が古い",
  INACCURATE: "事実と異なる",
  WRONG_COURSE: "対象科目が違う",
  DEFAMATION: "誹謗中傷",
  PERSONAL_INFORMATION: "個人情報の掲載",
  COPYRIGHT: "著作権侵害",
  EXAM_MISCONDUCT: "試験内容・不正行為に関する問題",
  RIGHTS_INFRINGEMENT: "権利侵害・削除依頼",
  OTHER: "その他",
} as const;

export const CHANGE_FLAG_LABELS = {
  INSTRUCTOR_CHANGED: "担当教員が変更されています",
  ASSESSMENT_CHANGED: "評価方法が変更されています",
  CONTENT_CHANGED: "科目内容が変更されています",
} as const;

export const REVIEW_STATUS_LABELS = {
  PENDING: "審査中",
  PUBLISHED: "公開済み",
  REJECTED: "非公開（不承認）",
  HIDDEN: "非公開",
  DELETED: "削除済み",
} as const;

export const COMMENT_STATUS_LABELS = {
  PENDING: "自由記述は審査中",
  APPROVED: "自由記述は公開済み",
  REJECTED: "自由記述は非公開",
} as const;

export function labelOf<T extends Record<string, string>>(labels: T, key: string | null | undefined): string {
  if (key === null || key === undefined) return "不明";
  return (labels as Record<string, string>)[key] ?? key;
}
