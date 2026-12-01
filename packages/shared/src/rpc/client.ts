import {
  type RpcResponse,
  type Caller,
  RPC_PROTOCOL_VERSION,
} from "./protocol.js";
import {
  type VerbName,
  type VerbInput,
  type VerbOutput,
  verbs,
} from "./verbs.js";

export class RpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly auditId: string | null,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

export type RpcClientOptions = {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
};

export class RpcClient {
  constructor(private readonly opts: RpcClientOptions) {}

  async call<V extends VerbName>(
    verb: V,
    args: VerbInput<V>,
    caller: Caller,
  ): Promise<VerbOutput<V>> {
    const fetchImpl = this.opts.fetch ?? fetch;
    const url = `${this.opts.baseUrl.replace(/\/$/, "")}/rpc/${verb}`;
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.opts.token}`,
        "x-rpc-protocol-version": String(RPC_PROTOCOL_VERSION),
      },
      body: JSON.stringify({ args, caller }),
    });

    let body: RpcResponse<VerbOutput<V>> | null = null;
    try {
      body = (await res.json()) as RpcResponse<VerbOutput<V>>;
    } catch {
      throw new RpcError(
        "INTERNAL",
        `admin-rpc returned non-JSON (status ${res.status})`,
        null,
      );
    }
    if (!body.ok) {
      throw new RpcError(body.error.code, body.error.message, body.auditId);
    }
    // Optional: parse output through schema for runtime safety.
    return verbs[verb].output.parse(body.result) as VerbOutput<V>;
  }
}
