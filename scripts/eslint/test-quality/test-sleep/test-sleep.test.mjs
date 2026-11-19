import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../../effect-boundaries/testing/fixture.mjs";

import { testSleep } from "./test-sleep.mjs";

void test("accepts named hang guards, virtual time and timers inside child scripts", () => {
  const text = `import { Effect } from "effect";
import { TestClock } from "effect/testing";
const withDeadline = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, new Promise<never>((_, reject) => { setTimeout(() => reject(new Error("late")), ms); })]);
function hangGuard(child: { kill: () => void }) { return setTimeout(() => child.kill(), 5000); }
const deadline = setTimeout(() => undefined, 30_000);
let readinessGuard;
readinessGuard = setInterval(() => undefined, 1000);
const script = "setTimeout(() => process.exit(0), 10)";
const program = Effect.sleep("1 second").pipe(Effect.zipRight(TestClock.adjust("1 second")));
const setTimeout2 = (f: () => void) => f();
`;
  assert.deepEqual(reportsOf(testSleep, testFile(), text), []);
});

void test("rejects sleeps, timer promises and fake timers in Effect tests", () => {
  const text = `import { setTimeout as sleep } from "node:timers/promises";
import { Effect } from "effect";
await new Promise((resolve) => setTimeout(resolve, 100));
const timer = setTimeout(() => child.kill("SIGKILL"), 1000);
globalThis.setInterval(poll, 25);
vi.useFakeTimers();
`;
  assert.deepEqual(reportsOf(testSleep, testFile(), text), [
    "timerPromises@1",
    "sleep@3",
    "sleep@4",
    "sleep@5",
    "fakeTimers@6",
  ]);
});

void test("fake timers are fine without Effect, and application code is out of scope", () => {
  assert.deepEqual(
    reportsOf(testSleep, testFile(), "vi.useFakeTimers();\n"),
    [],
  );
  assert.deepEqual(
    reportsOf(testSleep, applicationFile(), "setTimeout(f, 1);\n"),
    [],
  );
  assert.match(
    messagesOf(testSleep, testFile(), "setTimeout(f, 1);\n")[0] ?? "",
    /^Do not sequence a test with setTimeout: wait on the event itself .+ such as withDeadline \(docs\/contributing\/testing\.mdx#time\)\.$/u,
  );
});

void test("a callback passed by name is a sleep whatever the names around it", () => {
  const text = `const waitPastDeadline = () => new Promise((resolve) => { setTimeout(resolve, 100); });
const guarded = setTimeout(() => child.kill(), HANG_GUARD_MS);
const limited = setTimeout(() => reject(new Error("late")), limits.deadlineMs);
import { setInterval as every } from "node:timers";
every(() => undefined, 10);
const later = await import("node:timers/promises");
`;
  assert.deepEqual(reportsOf(testSleep, testFile(), text), [
    "sleep@1",
    "sleep@5",
    "timerPromises@6",
  ]);
});

void test("a guard-named handle or delay decides; an owning function counts through a promise executor", () => {
  const text = `const deadline = setTimeout(rejectOnTimeout, 1000);
setTimeout(killChild, KILL_DEADLINE_MS);
const waitPastDeadline = async () => { await new Promise((r) => setTimeout(() => r(), 100)); };
const guardTests = () => { it("x", () => { setTimeout(() => emit(), 10); }); };
const withDeadline = (ms) => new Promise((_, reject) => { setTimeout(() => reject(new Error("late")), ms); });
`;
  assert.deepEqual(reportsOf(testSleep, testFile(), text), [
    "sleep@3",
    "sleep@4",
  ]);
});

void test("inside a promise executor, resolving is a sleep and rejecting a deadline", () => {
  const text = `const withDeadline = (ms) => new Promise((_, reject) => setTimeout(reject, ms));
const withAbort = () => { const withDeadlineAbort = (ms) => setTimeout(() => abort(), ms); };
const waitPastDeadline = () => new Promise((r) => setTimeout(() => r(undefined), 100));
`;
  assert.deepEqual(reportsOf(testSleep, testFile(), text), ["sleep@3"]);
});
