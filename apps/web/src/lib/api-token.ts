import "server-only";

import { db } from "../db/client";
import { createApiTokenService } from "./api-token-core";

export { API_TOKEN_SCOPES, MAX_API_TOKENS, type ApiTokenRow, type ApiTokenScope } from "./api-token-core";

const service = createApiTokenService(db);

export const listApiTokens = service.list;
export const mintApiToken = service.mint;
export const revokeApiToken = service.revoke;
export const resolveApiToken = service.resolve;
