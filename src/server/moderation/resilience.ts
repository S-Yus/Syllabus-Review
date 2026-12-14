/**
 * 推論サーバー保護のための仕組み（プロセス内）。
 * - CircuitBreaker：連続失敗で一定時間呼び出しを止め（open）、その後 1 件だけ試す（half-open）
 * - ModerationQueue：同時実行数の上限と有界の待ち行列。満杯なら即座に「混雑」として扱い、
 *   呼び出し側は自由記述を管理者審査待ちにする（推論サーバーの障害が投稿・閲覧に波及しない）
 * 複数のアプリプロセスを動かす場合、上限はプロセスごとに効く（LLM_DEPLOYMENT.md の容量計画を参照）。
 */

export type BreakerState = "closed" | "open" | "half_open";

export class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;
  private halfOpenInFlight = false;

  constructor(
    private readonly threshold: number,
    private readonly cooldownMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  state(): BreakerState {
    if (this.failures < this.threshold) return "closed";
    return this.now() - this.openedAt >= this.cooldownMs ? "half_open" : "open";
  }

  /** 呼び出してよいか。half-open では 1 件だけ通す */
  tryPass(): boolean {
    const s = this.state();
    if (s === "closed") return true;
    if (s === "open") return false;
    if (this.halfOpenInFlight) return false;
    this.halfOpenInFlight = true;
    return true;
  }

  success(): void {
    this.failures = 0;
    this.halfOpenInFlight = false;
  }

  failure(): void {
    this.halfOpenInFlight = false;
    this.failures++;
    if (this.failures >= this.threshold) this.openedAt = this.now();
  }

  snapshot() {
    return { state: this.state(), consecutiveFailures: this.failures };
  }
}

export class QueueFullError extends Error {
  constructor() {
    super("moderation queue is full");
    this.name = "QueueFullError";
  }
}

export class ModerationQueue {
  private active = 0;
  private waiting: { resolve: () => void; reject: (e: unknown) => void }[] = [];

  constructor(
    private readonly maxConcurrency: number,
    private readonly maxQueue: number,
  ) {}

  /** 実行枠を確保して fn を実行する。待ち行列が満杯なら QueueFullError。signal が中断されたら待ちをやめる */
  async run<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
    if (this.active >= this.maxConcurrency) {
      if (this.waiting.length >= this.maxQueue) throw new QueueFullError();
      await new Promise<void>((resolve, reject) => {
        const entry = { resolve, reject };
        this.waiting.push(entry);
        signal.addEventListener(
          "abort",
          () => {
            const i = this.waiting.indexOf(entry);
            if (i >= 0) {
              this.waiting.splice(i, 1);
              reject(signal.reason);
            }
          },
          { once: true },
        );
      });
    } else {
      this.active++;
    }
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next.resolve();
      else this.active--;
    }
  }

  snapshot() {
    return { active: this.active, waiting: this.waiting.length, maxConcurrency: this.maxConcurrency, maxQueue: this.maxQueue };
  }
}
