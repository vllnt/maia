import { it } from "@effect/vitest";
import { connectNodeApi } from "@maiaos/sdk/node";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  createInteractionTestRepository,
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCli,
  runInteractionTestCliWith,
  startInteractionTestNode,
  stopInteractionTestNode,
} from "../testing/built-interaction.js";

// D-228, N3: two built Nodes on loopback, one machine's CLI per root. The CLI
// of Node A joins Node B with a one-time code B's operator minted, then reads
// B over HTTP with the paired credential: by name, in every fan-out read and
// in `node list`. B's revocation shuts the credential out; removing B drops
// it from A's fleet.

type Connection = Awaited<ReturnType<typeof connectNodeApi>>;

const connect = (root: string) =>
  Effect.tryPromise((signal) =>
    connectNodeApi({
      profile: interactionTestProfile,
      runtimeRootOverride: root,
      signal,
    }),
  );

/** A person on the Node previews and confirms one pairing change. */
const changePairing = (
  { client }: Connection,
  change:
    | { readonly kind: "create"; readonly role: "operator" | "reader" }
    | { readonly kind: "revoke"; readonly pairingId: string },
  tag: string,
) =>
  Effect.gen(function* () {
    const preview = yield* Effect.tryPromise((signal) =>
      client.previewPairing(
        { change, commandId: `command_pair_${tag}` },
        { messageId: `request_pair_preview_${tag}`, signal },
      ),
    );
    const { method: _method, ...confirmation } = preview;
    return yield* Effect.tryPromise((signal) =>
      client.confirmPairing(confirmation, {
        messageId: `request_pair_confirm_${tag}`,
        signal,
      }),
    );
  });

type Merged = {
  readonly items: readonly { readonly name: string; readonly node: string }[];
};
type Listed = {
  readonly paired: readonly {
    readonly name: string;
    readonly origin: string;
    readonly reading: { readonly state: string };
    readonly role: string;
  }[];
};

it.live(
  "a CLI pairs with another Node by code and reads it by name, in fan-out reads and in node list, until revoked or removed",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const roots = yield* Effect.forEach(["a", "b"], (tag) =>
        fs.makeTempDirectoryScoped({
          directory: "/tmp",
          prefix: `m-pf-${tag}-`,
        }),
      );
      const [rootA = "", rootB = ""] = roots;
      const nodeA = yield* startInteractionTestNode(rootA, "paired-a");
      const nodeB = yield* startInteractionTestNode(rootB, "paired-b");
      const [a, b] = yield* Effect.all([connect(rootA), connect(rootB)]);
      const repository = yield* createInteractionTestRepository(rootB);
      yield* Effect.tryPromise((signal) =>
        b.client.registerProject(
          {
            commandId: "command_project_b",
            expectedRevision: "0",
            name: "On studio",
            rootPath: repository,
          },
          { messageId: "request_project_b", signal },
        ),
      );
      const minted = yield* changePairing(
        b,
        { kind: "create", role: "operator" },
        "create",
      );
      const origin = b.descriptor.endpoint.origin;
      const add = (code: string) =>
        runInteractionTestCliWith(rootA, {
          argv: [
            "node",
            "pair",
            "redeem",
            origin,
            "--client",
            "laptop",
            "--name",
            "studio",
            "--code-stdin",
          ],
          input: code,
        });

      const added = interactionCliResult(yield* add(minted.code ?? ""));
      expect(added).toMatchObject({
        clientId: "laptop",
        name: "studio",
        origin,
        pairingId: minted.pairingId,
        role: "operator",
      });
      const store = `${rootA}/.maia/clients/${interactionTestProfile}/nodes`;
      const modes = yield* Effect.forEach(
        [store, `${store}/studio.credential`, `${store}/studio.json`],
        (path) => Effect.map(fs.stat(path), (info) => info.mode & 0o777),
      );
      expect(modes).toEqual([0o700, 0o600, 0o600]);
      // A name already paired fails before the code reaches any Node.
      expect(interactionCliError(yield* add("c".repeat(43)))).toBe(
        "invalid_argument",
      );

      const listed = interactionCliResult(
        yield* runInteractionTestCli(rootA, ["node", "list"]),
      ) as Listed;
      expect(listed.paired).toEqual([
        expect.objectContaining({
          name: "studio",
          origin,
          reading: expect.objectContaining({ state: "live" }),
          role: "operator",
        }),
      ]);
      const byName = interactionCliResult(
        yield* runInteractionTestCli(rootA, [
          "--node",
          "studio",
          "project",
          "list",
        ]),
      ) as Merged;
      expect(byName.items.map(({ name }) => name)).toEqual(["On studio"]);
      const everywhere = interactionCliResult(
        yield* runInteractionTestCli(rootA, ["project", "list"]),
      ) as Merged;
      expect(everywhere.items).toEqual([
        expect.objectContaining({ name: "On studio", node: "studio" }),
      ]);

      yield* changePairing(
        b,
        { kind: "revoke", pairingId: minted.pairingId },
        "revoke",
      );
      expect(
        interactionCliError(
          yield* runInteractionTestCli(rootA, [
            "--node",
            "studio",
            "project",
            "list",
          ]),
        ),
      ).toBe("authentication_failed");

      expect(
        interactionCliResult(
          yield* runInteractionTestCli(rootA, [
            "node",
            "pair",
            "remove",
            "studio",
          ]),
        ),
      ).toMatchObject({ name: "studio", pairingId: minted.pairingId });
      expect(yield* fs.readDirectory(store)).toEqual([]);
      const alone = interactionCliResult(
        yield* runInteractionTestCli(rootA, ["project", "list"]),
      ) as Merged;
      expect(alone.items).toEqual([]);

      yield* stopInteractionTestNode(nodeA, a.client, []);
      yield* stopInteractionTestNode(nodeB, b.client, [minted.code ?? ""]);
    }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform)),
  60_000,
);
