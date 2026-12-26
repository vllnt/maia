import { Effect, Exit, Layer, Redacted } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  gatewayHttpClientLayer,
  makeGatewayModelsService,
} from "../connection/gateway/index.js";
import { makeUpdateAvailability } from "../connection/system/index.js";
import {
  releaseHttpClientLayer,
  ReleaseSource,
  releaseSourceLayer,
} from "../release/index.js";
import { resolveChannelVersion } from "../remote/update/index.js";
import { startTlsWorld, type TlsWorld } from "../testing/network/index.js";
import { makePinnedFetch } from "../webhooks/transport/index.js";

import { applyNetworkSettings, withTrustAdvice } from "./network.js";
import {
  type ScriptedProcess,
  scriptedProcess,
} from "./testing/scripted-process.js";

const REGISTRY = "registry.npmjs.org";
const GATEWAY = "node-a.example.com";
const CA_FILE = "/etc/maia/ca.pem";

const respond = (path: string): unknown => {
  if (path.includes("/dist-tags")) return { canary: "1.2.3", latest: "2.0.0" };
  if (path.startsWith("/v1/models")) return { data: [{ id: "model-a" }] };
  return {
    dist: {
      integrity: "sha512-AAAA",
      signatures: [],
      tarball: `https://${REGISTRY}/@maiaos/node/-/node-1.2.3.tgz`,
    },
    name: "@maiaos/node",
    version: "1.2.3",
  };
};

let world: TlsWorld;

beforeEach(async () => {
  world = await startTlsWorld([REGISTRY, GATEWAY], respond);
});

afterEach(async () => {
  await world.close();
});

const listModels = (baseUrl: string) =>
  makeGatewayModelsService().pipe(
    Effect.flatMap((service) =>
      service.list({
        baseUrl,
        connectionId: "connection_gw",
        key: Redacted.make("gw_models_key_0123456789"),
      }),
    ),
    Effect.provide(gatewayHttpClientLayer),
  );

const release = Effect.gen(function* () {
  const source = yield* ReleaseSource;
  return yield* source.resolveChannel("canary");
}).pipe(
  Effect.provide(
    releaseSourceLayer.pipe(Layer.provide(releaseHttpClientLayer)),
  ),
);
const gateway = listModels(`https://${GATEWAY}`);
const update = resolveChannelVersion(`https://${GATEWAY}`, "canary").pipe(
  Effect.provide(releaseHttpClientLayer),
);
const availability = makeUpdateAvailability().pipe(
  Effect.flatMap((checks) => checks.refresh),
  Effect.provide(releaseHttpClientLayer),
);

/** Every outbound route of the Node that goes through the platform `fetch`. */
const routes = Effect.all({
  availability,
  gateway: gateway.pipe(Effect.map(({ models }) => models.map(({ id }) => id))),
  release,
  update,
});

/** What each route says when it fails. */
const failures = Effect.all({
  gateway: Effect.flip(gateway).pipe(Effect.map(({ message }) => message)),
  release: Effect.flip(release).pipe(Effect.map(({ message }) => message)),
  update: Effect.flip(update).pipe(Effect.map(({ message }) => message)),
});

const under = <TValue, TError>(
  network: Parameters<typeof applyNetworkSettings>[0],
  scripted: ScriptedProcess,
  program: Effect.Effect<TValue, TError>,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(applyNetworkSettings(network), () => program),
    ).pipe(Effect.provide(scriptedProcess(scripted))),
  );

const trustFile = () => ({ files: { [CA_FILE]: world.authority } });

/** The message of the failure that starting the settings ends in. */
const startFailure = (
  network: Parameters<typeof applyNetworkSettings>[0],
  scripted: ScriptedProcess,
) =>
  Effect.runPromise(
    Effect.scoped(applyNetworkSettings(network)).pipe(
      Effect.flip,
      Effect.map(({ message }) => message),
      Effect.provide(scriptedProcess(scripted)),
    ),
  );

describe("proxy and certificate authority", () => {
  it("carries every outbound route through the proxy and trusts the configured authority", async () => {
    const answers = await under(
      { caFile: CA_FILE, httpsProxy: world.proxyUrl },
      trustFile(),
      routes,
    );
    expect(answers.release).toBe("1.2.3");
    expect(answers.update).toBe("1.2.3");
    expect(answers.gateway).toEqual(["model-a"]);
    expect(Object.keys(answers.availability).length).toBeGreaterThan(0);
    expect(new Set(world.proxied)).toEqual(
      new Set([`${REGISTRY}:443`, `${GATEWAY}:443`]),
    );
    expect(
      new Set(
        world.requests.map((request) => new URL(`https://${request}`).hostname),
      ),
    ).toEqual(new Set([REGISTRY, GATEWAY]));
  });

  it("fails every route naming the setting when the authority is not trusted", async () => {
    const messages = await under({ httpsProxy: world.proxyUrl }, {}, failures);
    Object.values(messages).forEach((message) => {
      expect(message).toContain("network.ca_file");
      expect(message).toContain("NODE_EXTRA_CA_CERTS");
    });
    const answers = await under(
      { httpsProxy: world.proxyUrl },
      {},
      availability,
    );
    expect(answers).toEqual({});
    expect(world.proxied.length).toBeGreaterThan(0);
  });

  it("lets HTTPS_PROXY win over network.https_proxy", async () => {
    const unusable = "http://127.0.0.1:1";
    const wins = await under(
      { caFile: CA_FILE, httpsProxy: unusable },
      { ...trustFile(), environment: { ["HTTPS_PROXY"]: world.proxyUrl } },
      release,
    );
    expect(wins).toBe("1.2.3");
    expect(world.proxied).toEqual([`${REGISTRY}:443`]);
    const loses = await under(
      { caFile: CA_FILE, httpsProxy: unusable },
      trustFile(),
      Effect.exit(release),
    );
    expect(Exit.isFailure(loses)).toBe(true);
  });

  it("keeps the hosts of NO_PROXY direct", async () => {
    const direct = await under(
      { caFile: CA_FILE, httpsProxy: world.proxyUrl },
      { ...trustFile(), environment: { ["no_proxy"]: "localhost" } },
      listModels(`https://localhost:${String(world.serverPort)}`),
    );
    expect(direct.models).toEqual([{ id: "model-a" }]);
    expect(world.proxied).toEqual([]);
    expect(world.requests).toEqual([
      `localhost:${String(world.serverPort)}/v1/models`,
    ]);
  });

  it("skips network.ca_file when NODE_EXTRA_CA_CERTS is set", async () => {
    // Starting succeeds without reading the file, which the scripted disk does not have.
    await under(
      { caFile: "/never/read.pem" },
      { environment: { ["NODE_EXTRA_CA_CERTS"]: "/etc/maia/extra.pem" } },
      Effect.void,
    );
    expect(await startFailure({ caFile: "/never/read.pem" }, {})).toBe(
      "network.ca_file in config.toml could not be read.",
    );
  });

  it("fails at start on a bad proxy, naming the setting and never the value", async () => {
    const message = await startFailure(
      {},
      { environment: { ["HTTPS_PROXY"]: "://user:not-a-real-password@" } },
    );
    expect(message).toBe(
      "The HTTPS proxy is not a valid proxy URL. Check HTTPS_PROXY or network.https_proxy in config.toml.",
    );
    expect(message).not.toContain("not-a-real-password");
  });

  it("fails at start on a CA file that holds no certificate", async () => {
    const texts = [
      "not a certificate",
      "",
      "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n",
    ];
    const messages = await Promise.all(
      texts.map((text) =>
        startFailure({ caFile: CA_FILE }, { files: { [CA_FILE]: text } }),
      ),
    );
    expect(new Set(messages)).toEqual(
      new Set([
        "network.ca_file in config.toml holds no valid PEM certificate.",
      ]),
    );
  });

  it("puts the proxy and the authorities back when its scope closes", async () => {
    const local = listModels(`https://localhost:${String(world.serverPort)}`);
    await under(
      { caFile: CA_FILE, httpsProxy: world.proxyUrl },
      trustFile(),
      local,
    );
    expect(world.proxied).toEqual([`localhost:${String(world.serverPort)}`]);
    await under({ caFile: CA_FILE }, trustFile(), local);
    expect(world.proxied).toHaveLength(1);
    // Another host name: undici resumes a cached TLS session for the same one, and a resumed session skips the certificate check.
    const message = await Effect.runPromise(
      Effect.flip(
        listModels(`https://127.0.0.1:${String(world.serverPort)}`),
      ).pipe(Effect.map(({ message: text }) => text)),
    );
    expect(message).toContain("network.ca_file");
  });
});

describe("webhook delivery", () => {
  it("stays direct when a proxy is set, and trusts the configured authority", async () => {
    const fetcher = makePinnedFetch({
      allowPrivate: true,
      resolve: () => Effect.succeed(["127.0.0.1"]),
    });
    const port = String(world.serverPort);
    const status = await under(
      { caFile: CA_FILE, httpsProxy: world.proxyUrl },
      trustFile(),
      Effect.promise(() =>
        fetcher(`https://${GATEWAY}:${port}/hook`, { method: "POST" }),
      ).pipe(Effect.map(({ status: code }) => code)),
    );
    expect(status).toBe(200);
    expect(world.proxied).toEqual([]);
    expect(world.requests).toEqual([`${GATEWAY}:${port}/hook`]);
  });
});

describe("trust advice", () => {
  const untrusted = new TypeError("fetch failed", {
    cause: Object.assign(new Error("unable to verify"), {
      code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    }),
  });

  it("names both settings for a certificate trust failure at any depth", () => {
    const message = withTrustAdvice("Could not fetch x.", {
      reason: { cause: untrusted },
    });
    expect(message).toMatch(/^Could not fetch x\. /u);
    expect(message).toContain("network.ca_file");
    expect(message).toContain("NODE_EXTRA_CA_CERTS");
  });

  it("leaves other failures alone and does not repeat itself", () => {
    expect(withTrustAdvice("Could not fetch x.", new Error("boom"))).toBe(
      "Could not fetch x.",
    );
    const once = withTrustAdvice("Could not fetch x.", untrusted);
    expect(withTrustAdvice("Could not read y.", { message: once })).toBe(
      withTrustAdvice("Could not read y.", untrusted),
    );
  });
});
