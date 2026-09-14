import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { MAIA_CONFIG_SCHEMA_ID } from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { configurationPolicy } from "./policy.js";
import { resolveConfiguration } from "./resolver.js";

type Fixture = {
  readonly projectRoot: string;
  readonly root: string;
  readonly userRoot: string;
};

const roots: string[] = [];

const makeFixture = async (): Promise<Fixture> => {
  const root = await mkdtemp(join(tmpdir(), "maia-config-test-"));
  const userRoot = join(root, "user", ".maia");
  const projectRoot = join(root, "project");
  await Promise.all([
    mkdir(userRoot, { mode: 0o700, recursive: true }),
    mkdir(join(projectRoot, ".maia"), { mode: 0o755, recursive: true }),
  ]);
  roots.push(root);
  return { projectRoot, root, userRoot };
};

const writeConfig = async (
  path: string,
  contents: string,
  userOwned = true,
): Promise<void> => {
  await mkdir(dirname(path), { mode: 0o700, recursive: true });
  await writeFile(path, contents, { mode: userOwned ? 0o600 : 0o644 });
};

const document = (body: string): string => `{
  "$schema": "${MAIA_CONFIG_SCHEMA_ID}",
  ${body}
}`;

const resolveFixture = (
  fixture: Fixture,
  options: {
    readonly operationOverrides?: Parameters<
      typeof resolveConfiguration
    >[0]["operationOverrides"];
    readonly userAliases?: readonly string[];
  } = {},
) =>
  Effect.runPromise(
    resolveConfiguration({
      canonicalUserRoot: fixture.userRoot,
      projectRoot: fixture.projectRoot,
      ...options,
    }),
  );

afterEach(async () => {
  const current = roots.splice(0);
  await Promise.all(
    current.map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("NodeConfiguration", () => {
  it("resolves the supported Pi schema default without configuration files", async () => {
    const fixture = await makeFixture();
    const resolved = await resolveFixture(fixture);
    expect(resolved.value.runtimes?.default).toBe("pi");
    expect(resolved.sources).toEqual([]);
  });

  it("resolves includes and profiles in deterministic precedence with provenance", async () => {
    const fixture = await makeFixture();
    await writeConfig(
      join(fixture.userRoot, "includes", "base.jsonc"),
      document('"runtimes": { "pi": { "model": "user-include" } },'),
    );
    await writeConfig(
      join(fixture.userRoot, "config.jsonc"),
      document(
        '"include": ["includes/base.jsonc"], "activeProfile": "work", "runtimes": { "pi": { "model": "user-base" } },',
      ),
    );
    await writeConfig(
      join(fixture.userRoot, "profiles", "work.jsonc"),
      document('"runtimes": { "pi": { "model": "user-profile" } },'),
    );
    await writeProjectLayers(fixture);
    const resolved = await resolveFixture(fixture, {
      operationOverrides: {
        $schema: MAIA_CONFIG_SCHEMA_ID,
        runtimes: { pi: { model: "operation" } },
      },
    });
    expect(resolved.activeProfile).toBe("work");
    expect(resolved.value.runtimes?.pi?.model).toBe("operation");
    expect(resolved.value.requests?.tools).toEqual(["project-tool"]);
    expect(resolved.sources).toHaveLength(6);
    expect(
      resolved.provenance["/runtimes/pi/model"]?.map((item) => item.trust),
    ).toEqual(["user", "user", "user", "project", "operation"]);
  });

  it.each([
    [
      "duplicate properties",
      document('"activeProfile": "a", "activeProfile": "b",'),
    ],
    ["unknown fields", document('"token": "plaintext",')],
    [
      "unsupported schema",
      '{ "$schema": "https://schemas.maia.dev/config/v999.json" }',
    ],
  ])("rejects %s before resolution", async (_label, contents) => {
    const fixture = await makeFixture();
    await writeConfig(join(fixture.userRoot, "config.jsonc"), contents);
    await expect(resolveFixture(fixture)).rejects.toMatchObject({
      code: "configuration_invalid",
    });
  });

  it("rejects include cycles and hard-linked configuration", async () => {
    const cycleFixture = await makeFixture();
    await writeConfig(
      join(cycleFixture.userRoot, "config.jsonc"),
      document('"include": ["includes/a.jsonc"],'),
    );
    await writeConfig(
      join(cycleFixture.userRoot, "includes", "a.jsonc"),
      document('"include": ["a.jsonc"],'),
    );
    await expect(resolveFixture(cycleFixture)).rejects.toMatchObject({
      code: "configuration_invalid",
    });

    const linkFixture = await makeFixture();
    const target = join(linkFixture.userRoot, "includes", "target.jsonc");
    await writeConfig(target, document('"requests": { "tools": ["read"] },'));
    await link(target, join(linkFixture.userRoot, "config.jsonc"));
    await expect(resolveFixture(linkFixture)).rejects.toMatchObject({
      code: "configuration_invalid",
    });
  });

  it.runIf(process.platform !== "win32")(
    "rejects escaping symbolic links",
    async () => {
      const fixture = await makeFixture();
      const outside = join(fixture.root, "outside.jsonc");
      await writeConfig(
        outside,
        document('"requests": { "tools": ["read"] },'),
      );
      await symlink(outside, join(fixture.userRoot, "config.jsonc"));
      await expect(resolveFixture(fixture)).rejects.toMatchObject({
        code: "configuration_invalid",
      });
    },
  );

  it("rejects oversized files and project profile selection", async () => {
    const fixture = await makeFixture();
    await writeConfig(
      join(fixture.userRoot, "config.jsonc"),
      " ".repeat(configurationPolicy.maximumFileBytes + 1),
    );
    await expect(resolveFixture(fixture)).rejects.toMatchObject({
      code: "configuration_invalid",
    });

    const projectSelects = await makeFixture();
    await writeConfig(
      join(projectSelects.projectRoot, ".maia", "config.jsonc"),
      document('"activeProfile": "hostile",'),
      false,
    );
    await expect(resolveFixture(projectSelects)).rejects.toMatchObject({
      code: "configuration_invalid",
    });
  });

  it("uses one alias only when the canonical root is absent and rejects ambiguity", async () => {
    const fixture = await makeFixture();
    await rm(fixture.userRoot, { recursive: true });
    const first = join(fixture.root, "alias-one");
    const second = join(fixture.root, "alias-two");
    await Promise.all([
      mkdir(first, { mode: 0o700 }),
      mkdir(second, { mode: 0o700 }),
    ]);
    await writeConfig(
      join(first, "config.jsonc"),
      document('"runtimes": { "default": "pi-rpc" },'),
    );
    const selected = await Effect.runPromise(
      resolveConfiguration({
        canonicalUserRoot: fixture.userRoot,
        userAliases: [first],
      }),
    );
    expect(selected.value.runtimes?.default).toBe("pi-rpc");
    await expect(
      Effect.runPromise(
        resolveConfiguration({
          canonicalUserRoot: fixture.userRoot,
          userAliases: [first, second],
        }),
      ),
    ).rejects.toMatchObject({ code: "configuration_ambiguous" });
  });
});

const writeProjectLayers = async (fixture: Fixture): Promise<void> => {
  const root = join(fixture.projectRoot, ".maia");
  await writeConfig(
    join(root, "includes", "base.jsonc"),
    document('"requests": { "tools": ["project-tool"] },'),
    false,
  );
  await writeConfig(
    join(root, "config.jsonc"),
    document(
      '"include": ["includes/base.jsonc"], "runtimes": { "pi": { "model": "project-base" } },',
    ),
    false,
  );
  await writeConfig(
    join(root, "profiles", "work.jsonc"),
    document('"requests": { "runtime": "pi-rpc" },'),
    false,
  );
};
