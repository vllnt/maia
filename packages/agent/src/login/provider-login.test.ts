import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { parseMaiaAuthFile } from "../auth/index.js";
import { resolveMaiaAuthPath } from "../home/index.js";

import {
  listMaiaAgentProviders,
  loginMaiaAgentProvider,
  MaiaLoginError,
  type MaiaLoginInteraction,
  type MaiaLoginQuestion,
} from "./provider-login.js";

/** Every test signs in under a temporary Maia home; the guard refuses any other auth path. */
const withMaiaHome = async (
  run: (environment: NodeJS.ProcessEnv, home: string) => Promise<void>,
) => {
  const home = await mkdtemp(join(tmpdir(), "maia-agent-login-"));
  const environment: NodeJS.ProcessEnv = Object.fromEntries([
    ["MAIA_HOME", home],
  ]);
  assert.equal(resolveMaiaAuthPath(environment), join(home, "auth.json"));
  try {
    await run(environment, home);
  } finally {
    await rm(home, { force: true, recursive: true });
  }
};

const scripted = (
  answer: (question: MaiaLoginQuestion) => string,
): MaiaLoginInteraction & {
  readonly asked: MaiaLoginQuestion[];
  readonly shown: string[];
} => {
  const asked: MaiaLoginQuestion[] = [];
  const shown: string[] = [];
  return {
    ask: (question) => {
      asked.push(question);
      return Promise.resolve(answer(question));
    },
    asked,
    show: (text) => {
      shown.push(text);
    },
    shown,
  };
};

const readStoredAuth = async (authPath: string) =>
  parseMaiaAuthFile(await readFile(authPath, "utf8"));

void test("lists Pi providers with the sign-in each one offers", async () => {
  await withMaiaHome(async (environment) => {
    const providers = await listMaiaAgentProviders(environment);
    const byId = new Map(providers.map((provider) => [provider.id, provider]));
    assert.deepEqual(byId.get("vercel-ai-gateway")?.authTypes, ["api_key"]);
    assert.deepEqual(byId.get("anthropic")?.authTypes, ["oauth", "api_key"]);
    assert.deepEqual(byId.get("openai-codex")?.authTypes, ["oauth"]);
    assert.ok(providers.every((provider) => provider.stored === undefined));
  });
});

void test("stores an API key through Pi's own sign-in, one per provider", async () => {
  await withMaiaHome(async (environment, home) => {
    const sign = (key: string) => {
      const interaction = scripted((question) => (question.secret ? key : ""));
      return loginMaiaAgentProvider({
        authType: "api_key",
        environment,
        interaction,
        providerId: "vercel-ai-gateway",
      }).then(() => interaction.asked);
    };
    const asked = await sign("vck_first_test_key");
    await sign("vck_second_test_key");
    assert.ok(asked.some((question) => question.secret));
    const authPath = join(home, "auth.json");
    const auth = await readStoredAuth(authPath);
    assert.deepEqual(Object.keys(auth), ["vercel-ai-gateway"]);
    assert.deepEqual(auth["vercel-ai-gateway"], {
      key: "vck_second_test_key",
      type: "api_key",
    });
    const file = await stat(authPath);
    assert.equal(file.mode & 0o077, 0);
    const listed = await listMaiaAgentProviders(environment);
    assert.equal(
      listed.find((provider) => provider.id === "vercel-ai-gateway")?.stored,
      "api_key",
    );
  });
});

void test("refuses a provider Pi does not know", async () => {
  await withMaiaHome(async (environment) => {
    await assert.rejects(
      loginMaiaAgentProvider({
        authType: "api_key",
        environment,
        interaction: scripted(() => ""),
        providerId: "not-a-provider",
      }),
      /Unknown model provider 'not-a-provider'/u,
    );
  });
});

const signVercel = (
  environment: NodeJS.ProcessEnv,
  interaction: MaiaLoginInteraction,
) =>
  loginMaiaAgentProvider({
    authType: "api_key",
    environment,
    interaction,
    providerId: "vercel-ai-gateway",
  });

void test("listing never creates auth.json", async () => {
  await withMaiaHome(async (environment, home) => {
    await listMaiaAgentProviders(environment);
    await assert.rejects(stat(join(home, "auth.json")));
  });
});

void test("refuses an empty or multi-line key and keeps the stored one", async () => {
  await withMaiaHome(async (environment, home) => {
    await signVercel(
      environment,
      scripted(() => "vck_kept_key"),
    );
    await ["", "   ", "first\nsecond"].reduce(
      (previous, bad) =>
        previous.then(() =>
          assert.rejects(
            signVercel(
              environment,
              scripted(() => bad),
            ),
            (error: unknown) =>
              error instanceof MaiaLoginError &&
              error.message.includes("empty, spans lines or is too long"),
          ),
        ),
      Promise.resolve(),
    );
    const auth = await readStoredAuth(join(home, "auth.json"));
    assert.deepEqual(auth["vercel-ai-gateway"], {
      key: "vck_kept_key",
      type: "api_key",
    });
  });
});

void test("a cancel from the terminal side passes through unchanged", async () => {
  await withMaiaHome(async (environment, home) => {
    const cancelled = new Error("Cancelled.");
    const interaction: MaiaLoginInteraction = {
      ask: () => Promise.reject(cancelled),
      show: () => {
        assert.fail("nothing to show");
      },
    };
    await assert.rejects(signVercel(environment, interaction), (error) =>
      Object.is(error, cancelled),
    );
    const stored = await readStoredAuth(join(home, "auth.json")).catch(
      () => ({}),
    );
    assert.deepEqual(Object.keys(stored), []);
  });
});

void test("refuses to sign in over an auth.json Maia cannot read", async () => {
  await withMaiaHome(async (environment, home) => {
    const authPath = join(home, "auth.json");
    const broken = JSON.stringify({ broken: { type: "other" } });
    await writeFile(authPath, broken, { mode: 0o600 });
    await assert.rejects(
      signVercel(
        environment,
        scripted(() => "vck_new_key"),
      ),
      /auth\.json is not valid/u,
    );
    assert.equal(await readFile(authPath, "utf8"), broken);
  });
});
