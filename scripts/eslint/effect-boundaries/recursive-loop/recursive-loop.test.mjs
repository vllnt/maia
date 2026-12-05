import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../testing/fixture.mjs";

import { recursiveLoop } from "./recursive-loop.mjs";

/** The loop #169 removed: the wait asks again by returning `yield*` of itself. */
const selfLoop = `const poll = (deadline: number): Effect.Effect<number> =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (now >= deadline) return now;
    yield* Effect.sleep("200 millis");
    return yield* poll(deadline);
  });
`;

void test("rejects a generator that returns yield* of its own function", () => {
  assert.deepEqual(reportsOf(recursiveLoop, applicationFile(), selfLoop), [
    "selfLoop@6",
  ]);
});

void test("rejects the loop through ?:, .pipe, Effect.suspend, Effect.fn and a function declaration", () => {
  const text = `const next = (): Effect.Effect<Result> =>
  Effect.gen(function* () {
    const result = yield* once;
    return result.done ? result : yield* next();
  });
const drain = (context: Context): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (yield* isEmpty(context)) return;
    return yield* Effect.suspend(() => drain(context));
  });
const retry = Effect.fn("retry")(function* (attempt: number) {
  if (attempt > 3) return attempt;
  return yield* retry(attempt + 1).pipe(Effect.withSpan("again"));
});
function page(cursor: string): Effect.Effect<void> {
  return Effect.gen(function* () {
    const next = yield* read(cursor);
    if (next === undefined) return;
    return yield* (page(next));
  });
}
`;
  assert.deepEqual(reportsOf(recursiveLoop, applicationFile(), text), [
    "selfLoop@4",
    "selfLoop@9",
    "selfLoop@13",
    "selfLoop@19",
  ]);
});

void test("rejects a stream that concats itself again, as a constant or a function", () => {
  const text = `export const watch = (client: Client): Stream.Stream<Frame> => {
  const loop: Stream.Stream<Frame> = subscribe(client).pipe(
    Stream.concat(Stream.suspend(() => loop)),
  );
  return loop;
};
const resumed = (cursor: Cursor): Stream.Stream<Frame> =>
  Stream.concat(page(cursor), Stream.suspend(() => resumed(cursor)));
const joined = Stream.concat(first, Stream.suspend(() => second));
`;
  assert.deepEqual(reportsOf(recursiveLoop, applicationFile(), text), [
    "selfStream@3",
    "selfStream@8",
  ]);
  assert.match(
    messagesOf(recursiveLoop, applicationFile(), text)[0] ?? "",
    /^loop concats itself again, .+ Use Stream\.forever or Stream\.repeat to repeat in place \(docs\/contributing\/effect\.mdx#long-lived-loops\)\.$/u,
  );
});

void test("accepts a loop that repeats in place and a combinator that calls itself", () => {
  const text = `const poll = (deadline: number) =>
  Effect.repeat(ask(deadline), { until: ({ ended }) => ended });
const sweep = (after: string): Effect.Effect<never> =>
  step(after).pipe(Effect.flatMap((next) => sweep(next)));
const forever = Effect.forever(Effect.gen(function* () {
  yield* Effect.sleep("1 second");
  return yield* tick();
}));
const watch = subscribe(client).pipe(Stream.forever);
`;
  assert.deepEqual(reportsOf(recursiveLoop, applicationFile(), text), []);
});

void test("accepts recursion that is not the returned value, another function and a shadowing binding", () => {
  const text = `const walk = (node: Tree): Effect.Effect<number> =>
  Effect.gen(function* () {
    const sizes = yield* Effect.forEach(node.children, (child) => walk(child));
    const first = yield* walk(node.first);
    return first + sizes.length;
  });
const outer = (): Effect.Effect<number> =>
  Effect.gen(function* () {
    return yield* inner();
  });
const shadowed = (shadowed: () => Effect.Effect<number>) =>
  Effect.gen(function* () {
    return yield* shadowed();
  });
const service = {
  loop: () =>
    Effect.gen(function* () {
      return yield* loop();
    }),
};
`;
  assert.deepEqual(reportsOf(recursiveLoop, applicationFile(), text), []);
});

void test("tests are out of scope and the message names the function and the fix", () => {
  assert.deepEqual(reportsOf(recursiveLoop, testFile(), selfLoop), []);
  assert.match(
    messagesOf(recursiveLoop, applicationFile(), selfLoop)[0] ?? "",
    /^poll returns `yield\*` of itself, .+ Use Effect\.repeat, Effect\.whileLoop or Effect\.forever to repeat in place \(docs\/contributing\/effect\.mdx#long-lived-loops\)\.$/u,
  );
});
