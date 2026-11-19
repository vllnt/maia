import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../../effect-boundaries/testing/fixture.mjs";

import { ownedDoubleCast } from "./owned-double-cast.mjs";

void test("accepts casts to vendor, platform and listed facility types", () => {
  const text = `import type { ChildProcess } from "node:child_process";
import NodeWS from "ws";
import type { ProcfsFileHandle } from "./process-identity.js";
import type { LocalNodeClient } from "@maiaos/sdk";
const child = {} as unknown as ChildProcess;
const response = {} as unknown as Response;
const record = value as unknown as Record<string, unknown>;
const handle = { close } as unknown as ProcfsFileHandle;
const receiver = (NodeWS as unknown as { Receiver: LocalNodeClient }).Receiver;
const client: LocalNodeClient = makeClient();
const narrowed = value as LocalNodeClient;
`;
  assert.deepEqual(reportsOf(ownedDoubleCast, testFile(), text), []);
});

void test("rejects double assertions into owned interfaces, data and local types", () => {
  const text = `import type { LocalNodeClient } from "@maiaos/sdk";
import type { CliDependencies } from "../cli/dependencies.js";
import { makeService } from "@/service";
type Stub = Partial<LocalNodeClient>;
const client = { status } as unknown as LocalNodeClient;
const dependencies = <CliDependencies>(<unknown>{ node });
const partial = {} as unknown as Partial<LocalNodeClient>;
const service = {} as unknown as ReturnType<typeof makeService>;
const local = {} as unknown as Stub;
const wrapped = ({ status } as unknown) as LocalNodeClient;
`;
  assert.deepEqual(reportsOf(ownedDoubleCast, testFile(), text), [
    "ownedCast@5",
    "ownedCast@6",
    "ownedCast@7",
    "ownedCast@8",
    "ownedCast@9",
    "ownedCast@10",
  ]);
});

void test("application code is out of scope and messages name the type", () => {
  const text =
    'import type { LocalNodeClient } from "@maiaos/sdk";\nconst c = {} as unknown as LocalNodeClient;\n';
  assert.deepEqual(reportsOf(ownedDoubleCast, applicationFile(), text), []);
  assert.match(
    messagesOf(ownedDoubleCast, testFile(), text)[0] ?? "",
    /^Do not force a value into the owned type LocalNodeClient with `as unknown as`: build the real implementation .+\(docs\/contributing\/testing\.mdx#doubles\)\.$/u,
  );
});

void test("test doubles and Effect values cast into owned types are stubs", () => {
  const text = `import { vi } from "vitest";
import { Effect } from "effect";
import type { LocalNodeClient } from "@maiaos/sdk";
import type { NodeDatabaseResource } from "../storage/index.js";
const mocked = vi.fn() as unknown as LocalNodeClient;
const resource = Effect.succeed({}) as unknown as NodeDatabaseResource;
`;
  assert.deepEqual(reportsOf(ownedDoubleCast, testFile(), text), [
    "ownedCast@5",
    "ownedCast@6",
  ]);
});

void test("a local type is owned only when it is built from owned code", () => {
  const text = `import type { LocalNodeClient } from "@maiaos/sdk";
type PermitRow = { readonly permit: string };
type ClientStub = Pick<LocalNodeClient, "status">;
interface Wrapped { readonly client: ClientStub }
const rows = database.all() as unknown as readonly PermitRow[];
const stub = {} as unknown as ClientStub;
const wrapped = {} as unknown as Wrapped;
`;
  assert.deepEqual(reportsOf(ownedDoubleCast, testFile(), text), [
    "ownedCast@6",
    "ownedCast@7",
  ]);
});
