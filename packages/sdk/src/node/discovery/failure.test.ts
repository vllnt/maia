import assert from "node:assert/strict";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  LOCAL_NODE_TOKEN_LENGTH,
  MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES,
} from "@maiaos/protocol";
import {
  type LocalNodeProfileLocation,
  resolveCurrentLocalNodeProfileLocation,
} from "@maiaos/protocol/node-profile";

import { MaiaClientError } from "../../index.js";
import { connectNodeApi } from "../local-node/index.js";
import {
  type Behavior,
  cleanup,
  createDiscoveryFixture,
  descriptor,
  type DiscoveryFixture,
} from "../testing/discovery-fixture.js";

import { discoveryFailureOf } from "./failure.js";

const assertDiscoveryFailure = (request: Promise<unknown>): Promise<void> =>
  assert.rejects(request, (error: unknown) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    assert.match(
      error.message,
      /^The Maia Node API could not be discovered: The .+\.$/u,
    );
    return true;
  });

void test(
  "rejects non-private, hard-linked, and symbolic-link credentials before HTTP transport",
  { skip: process.platform === "win32" },
  async () => {
    const nonPrivate = await createDiscoveryFixture("respond");
    await chmod(
      resolveCurrentLocalNodeProfileLocation({
        profile: "default",
        runtimeRootOverride: nonPrivate.root,
      }).credentialPath,
      0o644,
    );
    try {
      await assertDiscoveryFailure(
        connectNodeApi({ runtimeRootOverride: nonPrivate.root }),
      );
      assert.equal(nonPrivate.http.requests.length, 0);
    } finally {
      await cleanup(nonPrivate);
    }

    const hardLinked = await createDiscoveryFixture("respond");
    const hardLinkedLocation = resolveCurrentLocalNodeProfileLocation({
      profile: "default",
      runtimeRootOverride: hardLinked.root,
    });
    await link(
      hardLinkedLocation.credentialPath,
      join(hardLinked.root, "credential-link"),
    );
    try {
      await assertDiscoveryFailure(
        connectNodeApi({ runtimeRootOverride: hardLinked.root }),
      );
      assert.equal(hardLinked.http.requests.length, 0);
    } finally {
      await cleanup(hardLinked);
    }

    const symbolicLinked = await createDiscoveryFixture("respond");
    const symbolicLinkedLocation = resolveCurrentLocalNodeProfileLocation({
      profile: "default",
      runtimeRootOverride: symbolicLinked.root,
    });
    const target = join(symbolicLinked.root, "credential-target");
    await writeFile(target, `${symbolicLinked.token}\n`, { mode: 0o600 });
    await rm(symbolicLinkedLocation.credentialPath);
    await symlink(target, symbolicLinkedLocation.credentialPath);
    try {
      await assertDiscoveryFailure(
        connectNodeApi({ runtimeRootOverride: symbolicLinked.root }),
      );
      assert.equal(symbolicLinked.http.requests.length, 0);
    } finally {
      await cleanup(symbolicLinked);
    }
  },
);

void test("rejects an oversized discovery credential before HTTP transport", async () => {
  const fixture = await createDiscoveryFixture("respond");
  const location = resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: fixture.root,
  });
  await writeFile(
    location.credentialPath,
    `${"A".repeat(LOCAL_NODE_TOKEN_LENGTH + 1)}\n`,
  );
  try {
    await assertDiscoveryFailure(
      connectNodeApi({ runtimeRootOverride: fixture.root }),
    );
    assert.equal(fixture.http.requests.length, 0);
  } finally {
    await cleanup(fixture);
  }
});

void test("rejects malformed, mismatched, and oversized Node API descriptors", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-node-api-invalid-"));
  if (process.platform !== "win32") await chmod(root, 0o700);
  const location = resolveCurrentLocalNodeProfileLocation({
    profile: "default",
    runtimeRootOverride: root,
  });
  await mkdir(location.runtimeDirectory, { mode: 0o700 });
  try {
    await writeFile(location.connectionDescriptorPath, "{}\n", {
      flag: "wx",
      mode: 0o600,
    });
    await assertDiscoveryFailure(connectNodeApi({ runtimeRootOverride: root }));
    await rm(location.connectionDescriptorPath);
    await writeFile(
      location.connectionDescriptorPath,
      "x".repeat(MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES + 1),
      { flag: "wx", mode: 0o600 },
    );
    await assertDiscoveryFailure(connectNodeApi({ runtimeRootOverride: root }));
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

void test(
  "rejects a symbolic-link Node API descriptor before transport",
  { skip: process.platform === "win32" },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-node-api-link-"));
    await chmod(root, 0o700);
    const location = resolveCurrentLocalNodeProfileLocation({
      profile: "default",
      runtimeRootOverride: root,
    });
    await mkdir(location.runtimeDirectory, { mode: 0o700 });
    const target = join(location.runtimeDirectory, "descriptor-target.json");
    try {
      await writeFile(target, "{}\n", { flag: "wx", mode: 0o600 });
      await symlink(target, location.connectionDescriptorPath);
      await assertDiscoveryFailure(
        connectNodeApi({ runtimeRootOverride: root }),
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
);

type DiscoveryFailureCase = {
  /** Breaks a working fixture in the one way the case names. */
  readonly arrange: (
    fixture: DiscoveryFixture,
    location: LocalNodeProfileLocation,
  ) => Promise<void>;
  /** How the fixture's Node answers the status request; it answers with its status by default. */
  readonly behavior?: Behavior;
  readonly name: string;
  /** The profile the discovery names; the fixture's own by default. */
  readonly profile?: string;
  readonly reason: string;
  readonly sentence: string;
};

const unchanged = (): Promise<void> => Promise.resolve();

const rewriteDescriptor = async (
  location: LocalNodeProfileLocation,
  content: string,
): Promise<void> => {
  await rm(location.connectionDescriptorPath);
  await writeFile(location.connectionDescriptorPath, content, {
    flag: "wx",
    mode: 0o600,
  });
};

/** Each cause of a failed discovery, with the reason and the sentence a client reads on the error's cause. */
const DISCOVERY_FAILURE_CASES: readonly DiscoveryFailureCase[] = [
  {
    arrange: (_fixture, location) =>
      rm(location.runtimeDirectory, { force: true, recursive: true }),
    name: "no folder, because no Node started",
    reason: "transport_failed",
    sentence: "No Maia Node is running for this profile.",
  },
  {
    arrange: (_fixture, location) => rm(location.connectionDescriptorPath),
    name: "no descriptor, because the Node stopped",
    reason: "transport_failed",
    sentence: "No Maia Node is running for this profile.",
  },
  {
    arrange: (_fixture, location) => chmod(location.runtimeDirectory, 0o755),
    name: "an unsafe folder",
    reason: "discovery_invalid",
    sentence: "The Maia Node API connection directory is unsafe.",
  },
  {
    arrange: (_fixture, location) => rewriteDescriptor(location, "{}\n"),
    name: "a bad descriptor",
    reason: "discovery_invalid",
    sentence: "The Maia Node API connection descriptor is invalid.",
  },
  {
    arrange: (fixture, location) =>
      rewriteDescriptor(
        location,
        `${JSON.stringify({
          ...descriptor(location.credentialPath, fixture.http.origin),
          instanceId: "another_node_api_instance",
        })}\n`,
      ),
    name: "an identity mismatch",
    reason: "discovery_invalid",
    sentence: "The discovered Maia local node identity did not match.",
  },
  {
    arrange: (_fixture, location) => chmod(location.credentialPath, 0o644),
    name: "an unsafe credential",
    reason: "credential_invalid",
    sentence: "The Maia local credential is not private.",
  },
  {
    arrange: unchanged,
    behavior: "incompatible",
    name: "a running Node that refuses the status request",
    reason: "node_refused",
    sentence: "The Maia Node for this profile refused the status request.",
  },
  {
    arrange: unchanged,
    behavior: "unauthenticated",
    name: "a Node that rejects the profile's credential",
    reason: "credential_invalid",
    sentence: "The Maia Node rejected this profile's local credential.",
  },
  {
    arrange: unchanged,
    name: "a profile that has no location",
    profile: "Not A Profile",
    reason: "profile_invalid",
    sentence: "The Maia local profile could not be resolved.",
  },
];

DISCOVERY_FAILURE_CASES.forEach((failure) => {
  void test(
    `a failed discovery gives its reason and its sentence: ${failure.name}`,
    { skip: process.platform === "win32" },
    async () => {
      const fixture = await createDiscoveryFixture(
        failure.behavior ?? "respond",
      );
      try {
        await failure.arrange(
          fixture,
          resolveCurrentLocalNodeProfileLocation({
            profile: "default",
            runtimeRootOverride: fixture.root,
          }),
        );
        await assert.rejects(
          connectNodeApi({
            ...(failure.profile === undefined
              ? {}
              : { profile: failure.profile }),
            runtimeRootOverride: fixture.root,
          }),
          (error: unknown) => {
            assert.ok(error instanceof MaiaClientError);
            assert.equal(error.code, "transport_failure");
            assert.deepEqual(discoveryFailureOf(error), {
              message: failure.sentence,
              reason: failure.reason,
            });
            return true;
          },
        );
      } finally {
        await cleanup(fixture);
      }
    },
  );
});

void test("an error that no failed discovery made has no discovery failure", () => {
  [
    new Error("connect refused"),
    new MaiaClientError(
      "deadline_exceeded",
      "The Maia local discovery deadline expired.",
    ),
    new MaiaClientError(
      "transport_failure",
      "The Maia Node API could not be discovered.",
      { cause: { message: "A sentence.", reason: "transport_failed" } },
    ),
  ].forEach((error) => {
    assert.equal(discoveryFailureOf(error), undefined);
  });
});
