import type { ModelIdentity } from "@/features/moderation/types";
import { ProviderError, joinUrl, postJson, type CompletionRequest, type ModerationProvider } from "./types";

/**
 * OllamaProvider：Ollama の /api/chat（format に JSON Schema を渡す構造化出力）。
 * Ollama 自体は認証機能を持たないため、ループバック・内部ネットワークに限定し、
 * 別ホストに置く場合は認証付きリバースプロキシ（MODERATION_LLM_API_KEY を Bearer で送る）を前段に置く（docs/LLM_DEPLOYMENT.md）。
 */
export interface OllamaOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  identity: ModelIdentity;
  noThink: boolean;
}

export class OllamaProvider implements ModerationProvider {
  readonly kind = "ollama" as const;
  constructor(private readonly opts: OllamaOptions) {}

  identity(): ModelIdentity {
    return this.opts.identity;
  }

  private headers(): Record<string, string> {
    return this.opts.apiKey ? { Authorization: `Bearer ${this.opts.apiKey}` } : {};
  }

  async complete(req: CompletionRequest): Promise<string> {
    const data = (await postJson(
      joinUrl(this.opts.baseUrl, "/api/chat"),
      {
        model: this.opts.model,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
        stream: false,
        format: req.schema,
        // 思考モードを持つモデル（Qwen3 等）では思考を無効化する
        ...(this.opts.noThink ? { think: false } : {}),
        options: { temperature: 0, top_p: 1, seed: 0, num_predict: req.maxTokens },
        keep_alive: "10m",
      },
      this.headers(),
      req.signal,
      64 * 1024,
    )) as { message?: { content?: unknown }; done_reason?: unknown };
    if (data?.done_reason === "length") throw new ProviderError("TRUNCATED", "output truncated at num_predict");
    const content = data?.message?.content;
    if (typeof content !== "string") throw new ProviderError("BAD_RESPONSE", "missing message content");
    return content;
  }

  async health(signal: AbortSignal): Promise<boolean> {
    try {
      const res = await fetch(joinUrl(this.opts.baseUrl, "/api/version"), { headers: this.headers(), redirect: "error", cache: "no-store", signal });
      await res.body?.cancel().catch(() => undefined);
      return res.ok;
    } catch {
      return false;
    }
  }
}
