import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ErrorBody } from "@twiggy/shared";

export interface ToolResult {
  ok: boolean;
  text: string;
  data: Record<string, unknown>;
  error?: ErrorBody;
}
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** Genie reaches the tools only through the real /mcp endpoint, with the user's own bearer token. */
export class GenieMcp {
  private constructor(private readonly client: Client) {}

  static async connect(url: string, bearer: string, fetchImpl?: typeof fetch): Promise<GenieMcp> {
    const client = new Client({ name: "genie", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: bearer } },
        ...(fetchImpl ? { fetch: fetchImpl as never } : {}),
      }),
    );
    return new GenieMcp(client);
  }

  async tools(): Promise<ToolSpec[]> {
    const r = await this.client.listTools();
    return r.tools.map((t) => ({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema as Record<string, unknown> }));
  }

  async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const r = await this.client.callTool({ name, arguments: args });
    const content = r.content as { type: string; text?: string }[];
    const text = content.map((c) => c.text ?? "").join("\n");
    const data = (r.structuredContent ?? {}) as Record<string, unknown>;
    if (r.isError) {
      const error = (data.error as ErrorBody | undefined) ?? { code: "INVALID_INPUT", message: text.slice(0, 300), hint: "Fix the arguments and try again." };
      return { ok: false, text, data, error };
    }
    return { ok: true, text, data };
  }

  close = () => this.client.close();
}
