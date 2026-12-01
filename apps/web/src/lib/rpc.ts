import "server-only";
import { RpcClient } from "@beacon/shared/rpc";
import { requireEnv } from "@beacon/shared/util";

declare global {
  var __mcRpc: RpcClient | undefined;
}

// Lazy: defers env reads to first .call() so build-time evaluation doesn't
// crash when ADMIN_RPC_URL/TOKEN aren't set.
export const rpc: RpcClient = new Proxy({} as RpcClient, {
  get(_target, prop, receiver) {
    if (!globalThis.__mcRpc) {
      globalThis.__mcRpc = new RpcClient({
        baseUrl: requireEnv("ADMIN_RPC_URL"),
        token: requireEnv("ADMIN_RPC_TOKEN"),
      });
    }
    return Reflect.get(globalThis.__mcRpc, prop, receiver);
  },
});

export { RpcError } from "@beacon/shared/rpc";
