import type { ConnectionExecutor } from "@maiaos/protocol";
import { DateTime, Effect, Option, Ref, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { publicBytesFetcher } from "../../release/index.js";

/** npm names the build a vendor publishes there; it stands in for the vendor's own channel. */
const REGISTRY = "https://registry.npmjs.org";
const PACKAGES = {
  ["claude-code"]: "@anthropic-ai%2Fclaude-code",
  ["codex-cli"]: "@openai%2Fcodex",
} as const satisfies Record<ConnectionExecutor, string>;
const MAX_BYTES = 64 * 1024;
const DEADLINE = "10 seconds";

export type AvailableVersion = {
  readonly checkedAt: string;
  readonly source: "npm-registry";
  readonly version: string;
};

/** What the registry last named, per CLI; a CLI it did not answer for is absent. */
export type Availability = Readonly<
  Partial<Record<ConnectionExecutor, AvailableVersion>>
>;

export type UpdateAvailability = {
  /** The last answers, from no request. */
  readonly cached: Effect.Effect<Availability>;
  /**
   * Asks the registry now, bounded in time and size, and returns the answers
   * it gave; a CLI it did not answer for is absent and keeps its earlier
   * answer in `cached`.
   */
  readonly refresh: Effect.Effect<Availability>;
};

const decodeTags = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      latest: Schema.String.check(
        Schema.isPattern(/^\d[0-9A-Za-z.+-]{0,63}$/u),
      ),
    }),
  ),
);

const latestVersion = (
  fetchBytes: ReturnType<typeof publicBytesFetcher>,
  executor: ConnectionExecutor,
) =>
  fetchBytes(
    HttpClientRequest.get(
      `${REGISTRY}/-/package/${PACKAGES[executor]}/dist-tags`,
      { acceptJson: true },
    ),
    MAX_BYTES,
    `the ${executor} version`,
  ).pipe(
    Effect.flatMap((body) => decodeTags(body.toString("utf8"))),
    Effect.map(({ latest }) => latest),
    Effect.timeout(DEADLINE),
    Effect.option,
  );

/** The version cache and the one place that asks the registry. */
export const makeUpdateAvailability = Effect.fn(
  "Connection.updateAvailability",
)(function* () {
  const client = yield* HttpClient.HttpClient;
  const cache = yield* Ref.make<Availability>({});
  const fetchBytes = publicBytesFetcher(client);
  const refresh = Effect.gen(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const asked = (executor: ConnectionExecutor) =>
      Effect.map(latestVersion(fetchBytes, executor), (version) =>
        Option.match(version, {
          onNone: (): Availability => ({}),
          onSome: (found): Availability => ({
            [executor]: { checkedAt, source: "npm-registry", version: found },
          }),
        }),
      );
    const answers = yield* Effect.all(
      [asked("claude-code"), asked("codex-cli")],
      { concurrency: 2 },
    );
    const answered: Availability = Object.assign({}, ...answers);
    yield* Ref.update(cache, (earlier) => ({ ...earlier, ...answered }));
    return answered;
  });
  return { cached: Ref.get(cache), refresh } satisfies UpdateAvailability;
});
