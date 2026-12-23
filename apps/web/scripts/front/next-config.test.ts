import type { NextConfig } from "next";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The config as `next build` reads it with the variables of the moment. */
const loadConfig = async () => {
  vi.resetModules();
  const loaded = await import("../../next.config.ts");
  return loaded.default;
};

/** The Content-Security-Policy the config sends on every route. */
const policyOf = async (config: NextConfig): Promise<string> => {
  const routes = (await config.headers?.()) ?? [];
  return (
    routes
      .flatMap(({ headers }) => headers)
      .find(({ key }) => key === "Content-Security-Policy")?.value ?? ""
  );
};

it("keeps next dev from writing agent rules or upgrade reminders into the guides", async () => {
  const config = await loadConfig();
  expect(config.agentRules).toBe(false);
  expect(config.experimental?.agentUpgrade).toBe(false);
});

describe("the build identifier", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is the release commit when the build names one", async () => {
    vi.stubEnv("MAIA_SOURCE_REVISION", "0123456789abcdef");
    const config = await loadConfig();
    expect(await config.generateBuildId?.()).toBe("0123456789abcdef");
  });

  it("is left to Next when the commit is empty", async () => {
    vi.stubEnv("MAIA_SOURCE_REVISION", "");
    const config = await loadConfig();
    expect(config.generateBuildId).toBeUndefined();
  });

  it("is left to Next when no commit is named", async () => {
    vi.stubEnv("MAIA_SOURCE_REVISION", "");
    Reflect.deleteProperty(process.env, "MAIA_SOURCE_REVISION");
    const config = await loadConfig();
    expect(config.generateBuildId).toBeUndefined();
  });
});

describe("the TLS proxy of the dev server", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("lets the proxy's host load dev assets and its origins open the hot-reload socket", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MAIA_WEB_PUBLIC_ORIGIN", "https://proxy.example:4177");
    const config = await loadConfig();
    expect(config.allowedDevOrigins).toEqual(["127.0.0.1", "proxy.example"]);
    expect(await policyOf(config)).toContain(
      "connect-src 'self' ws://127.0.0.1:* wss://127.0.0.1:* https://proxy.example:4177 wss://proxy.example:4177;",
    );
  });

  it("names no proxy when development gets none", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MAIA_WEB_PUBLIC_ORIGIN", "");
    const config = await loadConfig();
    expect(config.allowedDevOrigins).toEqual(["127.0.0.1"]);
    expect(await policyOf(config)).toContain(
      "connect-src 'self' ws://127.0.0.1:* wss://127.0.0.1:*;",
    );
  });

  it("is deaf to the proxy outside development", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MAIA_WEB_PUBLIC_ORIGIN", "https://proxy.example:4177");
    const config = await loadConfig();
    expect(config.allowedDevOrigins).toEqual(["127.0.0.1"]);
    expect(await policyOf(config)).toContain("connect-src 'self';");
    expect(await policyOf(config)).not.toContain("proxy.example");
  });

  it("refuses a proxy that is not an https origin", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MAIA_WEB_PUBLIC_ORIGIN", "http://proxy.example:4177");
    await expect(loadConfig()).rejects.toThrow(/must be an https origin/u);
  });
});

/** The headers a path gets: every entry that names it, the last one winning per header, as Next applies them. */
const headersOf = async (config: NextConfig, path: string) => {
  const routes = (await config.headers?.()) ?? [];
  return new Map(
    routes
      .filter(({ source }) => source === "/:path*" || source === path)
      .flatMap(({ headers }) => headers)
      .map(({ key, value }) => [key, value] as const),
  );
};

describe("the headers of the preview frame's document", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("lets the app frame its own origin and nothing else", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const config = await loadConfig();
    expect(await policyOf(config)).toContain("; frame-src 'self';");
    expect(await policyOf(config)).toContain("frame-ancestors 'none'");
  });

  it("gives the frame document its own policy, after the one every route gets", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const config = await loadConfig();
    const routes = (await config.headers?.()) ?? [];
    expect(routes.map(({ source }) => source)).toEqual([
      "/:path*",
      "/html-preview/frame.html",
    ]);
    const frame = await headersOf(config, "/html-preview/frame.html");
    expect(frame.get("Content-Security-Policy")).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts",
    );
    expect(frame.get("X-Frame-Options")).toBe("SAMEORIGIN");
    expect(frame.get("X-Content-Type-Options")).toBe("nosniff");
    expect(frame.get("Referrer-Policy")).toBe("no-referrer");
  });

  it("leaves every other path, the preview tab's too, with the app's policy", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const config = await loadConfig();
    const page = await headersOf(config, "/html-preview");
    expect(page.get("Content-Security-Policy")).toBe(await policyOf(config));
    expect(page.get("X-Frame-Options")).toBe("DENY");
    expect(page.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
  });
});

describe("the dist directory of the dev server", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is the one the dev server names, so a build and a second dev server never share it", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MAIA_WEB_DIST_DIR", ".next-dev");
    const config = await loadConfig();
    expect(config.distDir).toBe(".next-dev");
  });

  it("is Next's own when none is named or the variable is empty", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MAIA_WEB_DIST_DIR", "");
    const config = await loadConfig();
    expect(config.distDir).toBeUndefined();
  });

  it("is never changed outside development, so a build writes to .next", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MAIA_WEB_DIST_DIR", ".next-dev");
    const config = await loadConfig();
    expect(config.distDir).toBeUndefined();
  });
});
