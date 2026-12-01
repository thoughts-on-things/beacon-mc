import assert from "node:assert/strict";
import test from "node:test";
import { shouldUseSecureCookies } from "./cookie-security";

const originalNodeEnv = process.env.NODE_ENV;
const originalPublicAppUrl = process.env.PUBLIC_APP_URL;

test.afterEach(() => {
  setNodeEnv(originalNodeEnv);
  if (originalPublicAppUrl === undefined) {
    delete process.env.PUBLIC_APP_URL;
  } else {
    process.env.PUBLIC_APP_URL = originalPublicAppUrl;
  }
});

test("shouldUseSecureCookies returns true for https public URLs", () => {
  setNodeEnv("production");
  process.env.PUBLIC_APP_URL = "https://friends.example.com";
  assert.equal(shouldUseSecureCookies(), true);
});

test("shouldUseSecureCookies permits localhost over http for dev stacks", () => {
  setNodeEnv("production");
  process.env.PUBLIC_APP_URL = "http://localhost:3000";
  assert.equal(shouldUseSecureCookies(), false);
});

test("shouldUseSecureCookies rejects non-local http URLs in production", () => {
  setNodeEnv("production");
  process.env.PUBLIC_APP_URL = "http://friends.example.com";
  assert.throws(
    () => shouldUseSecureCookies(),
    /PUBLIC_APP_URL must use https:\/\//,
  );
});

test("shouldUseSecureCookies allows unset URLs outside production", () => {
  setNodeEnv("test");
  delete process.env.PUBLIC_APP_URL;
  assert.equal(shouldUseSecureCookies(), false);
});

function setNodeEnv(value: string | undefined): void {
  (process.env as Record<string, string | undefined>).NODE_ENV = value;
}
