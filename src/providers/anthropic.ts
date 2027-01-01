import type { ToolInfo } from "../mcp/connect.js";
import { HttpError, assertSafeBaseUrl, postJson, redact } from "./http.js";
import { schemaProps } from "../util.js";
import { makeNameMap, pickSystem, readUsage, type Pick, type PickOptions, type Provider } from "./types.js";

export interface AnthropicOptions {
  id: string;
  model: string;
  apiKey: string;
  baseUrl?: string;
}

/** Native Anthropic Messages API client. */
export function anthropicProvider(o: AnthropicOptions): Provider {
  assertSafeBaseUrl(o.baseUrl ?? "https://api.anthropic.com", !!o.apiKey);
  const base = (o.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
  const scrub = (m: string) => redact(m, [o.apiKey]);
  const headers = { "x-api-key": o.apiKey, "anthropic-version": "2023-06-01" };

  async function messages(body: Record<string, unknown>, temperature: number | undefined, onLatency?: (ms: number) => void): Promise<any> {
    const withTemp = temperature === undefined ? body : { ...body, temperature };
    try {
      return await postJson(`${base}/v1/messages`, headers, withTemp, { onLatency });
    } catch (e) {
      if (temperature !== undefined && e instanceof HttpError && e.status === 400 && /temperature/i.test(e.body)) {
        return postJson(`${base}/v1/messages`, headers, body, { onLatency });
      }
      throw e;
    }
  }

  return {
    id: o.id,
    local: false,

    async pick(tools: ToolInfo[], prompt: string, opts: PickOptions = {}): Promise<Pick> {
      let latencyMs: number | undefined;
      const { toSafe, toReal } = makeNameMap(tools);
      try {
        const res = await messages(
          {
            model: o.model,
            max_tokens: 512,
            system: pickSystem(opts.policy),
            messages: [{ role: "user", content: prompt }],
            tools: tools.map((t) => ({
              name: toSafe.get(t.name),
              description: t.description,
              input_schema: Object.keys(t.inputSchema).length ? t.inputSchema : { type: "object", properties: {} },
            })),
            tool_choice: { type: "auto" },
          },
          0,
          (ms) => (latencyMs = ms),
        );
        const block = (res?.content ?? []).find((b: any) => b?.type === "tool_use");
        const name: string | undefined = block?.name;
        const usage = readUsage(res?.usage?.input_tokens, res?.usage?.output_tokens);
        return { tool: name ? (toReal.get(name) ?? name) : null, ...(usage ? { usage } : {}), ...(latencyMs !== undefined ? { latencyMs } : {}) };
      } catch (e) {
        return { tool: null, error: scrub(e instanceof Error ? e.message : String(e)) };
      }
    },

    async complete(system, user, opts = {}) {
      try {
        const res = await messages(
          {
            model: o.model,
            max_tokens: opts.maxTokens ?? 2048,
            system,
            messages: [{ role: "user", content: user }],
          },
          opts.temperature ?? 0.7,
        );
        const text = (res?.content ?? [])
          .filter((b: any) => b?.type === "text")
          .map((b: any) => b.text)
          .join("");
        if (!text) throw new Error("model returned no text");
        return text;
      } catch (e) {
        throw new Error(scrub(e instanceof Error ? e.message : String(e)));
      }
    },
  };
}
