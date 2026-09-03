import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  referrerPolicy,
  securityHeaders,
  securityHeadersForEnvironment,
} from "../lib/security-headers.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const headerMap = new Map(
  securityHeaders.map((header) => [header.key, header.value]),
);

void test("required security headers are present", () => {
  [
    "Content-Security-Policy",
    "Permissions-Policy",
    "Referrer-Policy",
    "Strict-Transport-Security",
    "X-Content-Type-Options",
    "X-Frame-Options",
  ].forEach((key) => {
    assert.equal(typeof headerMap.get(key), "string", key);
  });
});

void test("content security policy forbids third-party runtime origins", () => {
  const policy = headerMap.get("Content-Security-Policy") ?? "";
  assert.match(policy, /default-src 'self'/u);
  assert.match(policy, /connect-src 'self'/u);
  assert.match(policy, /frame-ancestors 'none'/u);
  assert.match(policy, /script-src 'self' 'unsafe-inline'/u);
  assert.match(policy, /style-src 'self' 'unsafe-inline'/u);
  assert.doesNotMatch(policy, /https:\/\//u);
});

void test("referrer policy is aligned in metadata and headers", () => {
  const layout = readFileSync(resolve(root, "app/layout.tsx"), "utf8");
  assert.equal(referrerPolicy, "strict-origin-when-cross-origin");
  assert.equal(headerMap.get("Referrer-Policy"), referrerPolicy);
  assert.match(layout, /referrer: referrerPolicy/u);
});

void test("production HSTS omits deployment-edge preload policy", () => {
  const productionHeaders = new Map(
    securityHeadersForEnvironment("production").map((header) => [
      header.key,
      header.value,
    ]),
  );
  assert.equal(
    productionHeaders.get("Strict-Transport-Security"),
    "max-age=63072000; includeSubDomains",
  );
  assert.doesNotMatch(
    productionHeaders.get("Strict-Transport-Security") ?? "",
    /preload/u,
  );
});

void test("development keeps WebKit localhost usable", () => {
  const developmentHeaders = new Map(
    securityHeadersForEnvironment("development").map((header) => [
      header.key,
      header.value,
    ]),
  );
  assert.equal(developmentHeaders.has("Strict-Transport-Security"), false);
  const developmentPolicy =
    developmentHeaders.get("Content-Security-Policy") ?? "";
  assert.match(
    developmentPolicy,
    /script-src 'self' 'unsafe-inline' 'unsafe-eval'/u,
  );
  assert.doesNotMatch(developmentPolicy, /upgrade-insecure-requests/u);
  assert.doesNotMatch(
    headerMap.get("Content-Security-Policy") ?? "",
    /unsafe-eval|upgrade-insecure-requests/u,
  );
});

void test("framing and content type sniffing stay closed", () => {
  assert.equal(headerMap.get("X-Frame-Options"), "DENY");
  assert.equal(headerMap.get("X-Content-Type-Options"), "nosniff");
});
