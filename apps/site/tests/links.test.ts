import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const allowedInternal = new Set([
  "/",
  "/docs",
  "/docs/cli",
  "/docs/concepts",
  "/docs/getting-started",
  "/docs/node",
  "/docs/protocol",
  "/docs/sdk",
  "/docs/surfaces",
  "/llms.txt",
  "/sitemap.xml",
]);

const allowedExternalHosts = new Set(["github.com", "schema.org"]);

const collectFiles = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return collectFiles(path);
    }
    return [".mdx", ".ts", ".tsx"].includes(extname(entry.name)) &&
      !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });

const extractHrefs = (source: string): readonly string[] =>
  [
    ...source.matchAll(/href=["']([^"']+)["']/gu),
    ...source.matchAll(/\[[^\]]+\]\(([^)]+)\)/gu),
  ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));

void test("internal and external links stay on the allowlist", () => {
  const files = [
    ...collectFiles(join(root, "app")),
    ...collectFiles(join(root, "components")),
    ...collectFiles(join(root, "content")),
    ...collectFiles(join(root, "lib")),
  ];
  files.forEach((file) => {
    extractHrefs(readFileSync(file, "utf8")).forEach((href) => {
      if (
        href.startsWith("#") ||
        href.startsWith("mailto:") ||
        href.includes("${")
      ) {
        return;
      }
      if (href.startsWith("/")) {
        const path = href.split("#")[0] ?? href;
        assert.equal(allowedInternal.has(path), true, `${file} -> ${href}`);
        return;
      }
      const url = new URL(href);
      assert.equal(
        allowedExternalHosts.has(url.hostname),
        true,
        `${file} -> ${href}`,
      );
    });
  });
});
