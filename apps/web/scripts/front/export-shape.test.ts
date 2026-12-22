import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The static export (`pnpm build:export`, D-378) is the bundle every shell
 * hosts as local content, so no route may need a server at run time. A
 * build would fail on most of these too, but late and one route at a time;
 * these checks name every route that breaks the rule, before any build.
 * The rules come from the installed Next guide
 * (`node_modules/next/dist/docs/01-app/02-guides/static-exports.md`,
 * "Unsupported Features").
 */
const WEB = join(import.meta.dirname, "../..");
const APP = join(WEB, "app");
const SRC = join(WEB, "src");

const filesUnder = (root: string): readonly string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

const routeFiles = filesUnder(APP)
  .filter((path) => /\.(?:ts|tsx)$/u.test(path))
  .map((path) => ({
    path: relative(APP, path).split(sep).join("/"),
    text: readFileSync(path, "utf8"),
  }));

const pages = routeFiles.filter(({ path }) => /(?:^|\/)page\.tsx$/u.test(path));

/** A path segment Next fills from the address: `[id]`, `[...rest]`, `[[...rest]]`. */
const DYNAMIC_SEGMENT = /\[[^\]]+\]/u;

/** Pages whose dynamic segments the build enumerates in full (`dynamicParams = false`). */
const enumerates = (text: string) =>
  text.includes("export const dynamicParams = false");

/**
 * The one page a host serves for any address it has no file for: the
 * `/preview` tree's optional catch-all renders every screen on the client
 * (`src/screens`), so the export holds `/preview` alone.
 */
const SHELL_ENTRY = "preview/[[...path]]/page.tsx";

describe("every route of the app exports as static files", () => {
  it("has no route handler, middleware, proxy or server action", () => {
    const server = routeFiles.filter(
      ({ path, text }) =>
        /(?:^|\/)route\.(?:ts|tsx)$/u.test(path) ||
        /(?:^|\/)(?:middleware|proxy)\.ts$/u.test(path) ||
        /^\s*["']use server["']/mu.test(text),
    );
    expect(server.map(({ path }) => path)).toEqual([]);
  });

  it("has no intercepting route and no parallel slot", () => {
    const shaped = routeFiles.filter(({ path }) =>
      path
        .split("/")
        .some(
          (segment) => /^\(\.{1,3}\)/u.test(segment) || segment.startsWith("@"),
        ),
    );
    expect(shaped.map(({ path }) => path)).toEqual([]);
  });

  it("reads no request on the server: no headers, cookies, search params or forced dynamic rendering", () => {
    const reading = routeFiles.filter(({ text }) =>
      [
        /from "next\/headers"/u,
        /\bsearchParams\b/u,
        /export const dynamic = "force-dynamic"/u,
        /export const revalidate\b/u,
      ].some((pattern) => pattern.test(text)),
    );
    expect(reading.map(({ path }) => path)).toEqual([]);
  });

  it("decides no redirect on the server, and a 404 only for a segment the build enumerates", () => {
    const deciding = pages.filter(
      ({ text }) =>
        /\b(?:permanentRedirect|redirect)\(/u.test(text) ||
        (/\bnotFound\(/u.test(text) && !enumerates(text)) ||
        (/export const generateMetadata\b/u.test(text) && !enumerates(text)),
    );
    expect(deciding.map(({ path }) => path)).toEqual([]);
  });

  it("names the static params of every dynamic page", () => {
    const open = pages.filter(
      ({ path, text }) =>
        DYNAMIC_SEGMENT.test(path) &&
        !(
          /export const generateStaticParams\b/u.test(text) && enumerates(text)
        ),
    );
    expect(open.map(({ path }) => path)).toEqual([]);
  });

  it("keeps the shell entry: one optional catch-all renders the whole /preview tree, and no path beyond /preview", () => {
    const entry = pages.find(({ path }) => path === SHELL_ENTRY);
    expect(entry?.text).toMatch(
      /generateStaticParams = \(\) => \[\{ path: \[\] \}\]/u,
    );
    expect(enumerates(entry?.text ?? "")).toBe(true);
    const otherPreviewPages = pages
      .map(({ path }) => path)
      .filter((path) => path.startsWith("preview/") && path !== SHELL_ENTRY);
    expect(otherPreviewPages).toEqual([]);
  });
});

/** The config as `next build` reads it with `MAIA_WEB_OUTPUT` set to `output`, or unset. */
const configWith = async (output?: string) => {
  if (output !== undefined) vi.stubEnv("MAIA_WEB_OUTPUT", output);
  vi.resetModules();
  const loaded = await import("../../next.config.ts");
  return loaded.default;
};

describe("the export target of next.config.ts", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("exports static files with no headers, rewrites or redirects, and no trailing slash", async () => {
    const config = await configWith("export");
    expect(config.output).toBe("export");
    expect(config.headers).toBeUndefined();
    expect(config.rewrites).toBeUndefined();
    expect(config.redirects).toBeUndefined();
    expect(config.trailingSlash).toBeUndefined();
    expect(config.basePath).toBeUndefined();
  });

  it("stays the standalone server with its security headers by default", async () => {
    const config = await configWith();
    expect(config.output).toBe("standalone");
    const headers = await config.headers?.();
    expect(headers?.[0]?.headers.map(({ key }) => key)).toContain(
      "Content-Security-Policy",
    );
  });

  it("answers every deep /preview path with the one /preview page on the standalone server, after the file routes", async () => {
    const config = await configWith();
    expect(await config.rewrites?.()).toEqual({
      afterFiles: [{ destination: "/preview", source: "/preview/:path+" }],
      beforeFiles: [],
      fallback: [],
    });
  });
});

const BRACE_STEPS: ReadonlyMap<string, number> = new Map([
  ["{", 1],
  ["}", -1],
]);

/** Where the `<form …>` tag that opens at `at` ends: its first `>` outside braces. */
const tagEndOf = (text: string, at: number, depth = 0): number => {
  const char = text[at];
  if (char === undefined || (char === ">" && depth === 0)) return at;
  const step = BRACE_STEPS.get(char) ?? 0;
  return tagEndOf(text, at + 1, depth + step);
};

/** The opening `<form …>` tags of a file, braces balanced. */
const formTagsOf = (text: string): readonly string[] =>
  [...text.matchAll(/<form\b/gu)].map(({ index }) =>
    text.slice(index, tagEndOf(text, index) + 1),
  );

/**
 * The desktop shell's policy sets `form-action 'none'`, which refuses a
 * form the browser submits itself, so every form submits through its own
 * handler, which prevents the browser's submission.
 */
describe("every form submits through its handler", () => {
  const sources = filesUnder(SRC)
    .filter((path) => path.endsWith(".tsx") && !path.endsWith(".test.tsx"))
    .map((path) => ({
      path: relative(WEB, path).split(sep).join("/"),
      text: readFileSync(path, "utf8"),
    }))
    .filter(({ text }) => text.includes("<form"));

  it("finds the forms it checks", () => {
    expect(sources.length).toBeGreaterThan(0);
  });

  it("gives every form an onSubmit, in a file that prevents the browser's submission", () => {
    const loose = sources.flatMap(({ path, text }) =>
      formTagsOf(text)
        .filter(
          (tag) =>
            !tag.includes("onSubmit=") || !text.includes(".preventDefault()"),
        )
        .map(() => path),
    );
    expect(loose).toEqual([]);
  });

  it("never names an action or a method for the browser to submit to", () => {
    const native = sources.flatMap(({ path, text }) =>
      formTagsOf(text)
        .filter((tag) => /\b(?:action|method)=/u.test(tag))
        .map(() => path),
    );
    expect(native).toEqual([]);
  });
});
