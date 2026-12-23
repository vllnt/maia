import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../../connection";
import {
  fakePage,
  listed,
  projectRecord,
  refused,
  succeeded,
} from "../../../testing/fake-page";

import { readOnboarding } from "./reads";

/** The Project record numbered `index`. */
const numbered = (index: number) =>
  projectRecord(`project_${String(index)}`, `Project ${String(index)}`);

describe("the onboarding's reads", () => {
  it("lists every registered Project, past the first page", async () => {
    const page = fakePage((sent) => {
      if (!sent.body.includes('"method":"project.list"')) return refused(sent);
      return sent.body.includes('"afterCursor":"100"')
        ? listed(sent, "project.list", [numbered(100)])
        : succeeded(sent, {
            items: Array.from({ length: 100 }, (_, index) => numbered(index)),
            method: "project.list",
            nextCursor: "100",
          });
    });
    const reading = await Effect.runPromise(
      readOnboarding.pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(reading.projects.ok && reading.projects.value).toHaveLength(101);
  });
});
