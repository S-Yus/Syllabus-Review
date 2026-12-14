import type { ModelIdentity } from "@/features/moderation/types";
import { ProviderError, joinUrl, postJson, type CompletionRequest, type ModerationProvider } from "./types";

/**
 * OpenAICompatibleLocalProvider：llama.cpp（llama-server）・llama-cpp-python・vLLM などの
 * OpenAI 互換 Chat Completions API を持つローカル推論サーバー用。
 * 温度 0・シード固定・構造化出力（JSON Schema による文法制約）で呼ぶ。
 */
export interface OpenAICompatibleOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  identity: ModelIdentity;
  responseFormat: "json_schema" | "json_object";
}

export class OpenAICompatibleLocalProvider implements ModerationProvider {
  readonly kind = "openai_compatible" as const;
  constructor(private readonly opts: OpenAICompatibleOptions) {}

  identity(): ModelIdentity {
    return this.opts.identity;
  }

  private headers(): Record<string, string> {
    return this.opts.apiKey ? { Authorization: `Bearer ${this.opts.apiKey}` } : {};
  }

  async complete(req: CompletionRequest): Promise<string> {
    const responseFormat =
      this.opts.responseFormat === "json_schema"
        ? { type: "json_schema", json_schema: { name: "moderation_result", strict: true, schema: req.schema } }
        : { type: "json_object", schema: req.schema };
    const data = (await postJson(
      joinUrl(this.opts.baseUrl, "/v1/chat/completions"),
      {
        model: this.opts.model,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
        temperature: 0,
        top_p: 1,
        seed: 0,
        max_tokens: req.maxTokens,
        stream: false,
        response_format: responseFormat,
      },
      this.headers(),
      req.signal,
      64 * 1024,
    )) as { choices?: { message?: { content?: unknown }; finish_reason?: unknown }[] };
    const choice = data?.choices?.[0];
    if (choice?.finish_reason === "length") throw new ProviderError("TRUNCATED", "output truncated at max_tokens");
    const content = choice?.message?.content;
    if (typeof content !== "string") throw new ProviderError("BAD_RESPONSE", "missing message content");
    return content;
  }

  async health(signal: AbortSignal): Promise<boolean> {
    try {
      const res = await fetch(joinUrl(this.opts.baseUrl, "/v1/models"), { headers: this.headers(), redirect: "error", cache: "no-store", signal });
      await res.body?.cancel().catch(() => undefined);
      return res.ok;
    } catch {
      return false;
    }
  }
}
