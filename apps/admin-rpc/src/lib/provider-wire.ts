// Re-export of the wire normalizers so the admin-rpc verb imports have
// one local seam. The real implementations live in
// `@beacon/shared/mod-provider` so the dev-mode RPC stub in `apps/web`
// can share them.

export {
  toWireProject,
  toWireVersion,
} from "@beacon/shared/mod-provider";
