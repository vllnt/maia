import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import {
  approvalRequestEffectSchema,
  approvalResultEffectSchema,
} from "./effect-schema.js";
import { APPROVAL_FEATURE } from "./feature.js";

type AssertExact<TLeft, TRight> = [TLeft] extends [TRight]
  ? [TRight] extends [TLeft]
    ? true
    : never
  : never;

type DescribedMethod = (typeof APPROVAL_FEATURE.operations)[number]["method"];

/** The public descriptor and the private request and result unions name the same methods. */
const requestMethodsMatch: AssertExact<
  DescribedMethod,
  (typeof approvalRequestEffectSchema.Type)["method"]
> = true;
const resultMethodsMatch: AssertExact<
  DescribedMethod,
  (typeof approvalResultEffectSchema.Type)["method"]
> = true;

const memberMethods = (members: readonly Schema.Top[]): readonly string[] =>
  members.flatMap((member) => {
    const fields: unknown = Reflect.get(member, "fields");
    const method: unknown =
      typeof fields === "object" && fields !== null
        ? Reflect.get(Reflect.get(fields, "method") ?? {}, "literal")
        : undefined;
    return typeof method === "string" ? [method] : [];
  });

const decodeRequest = Schema.decodeUnknownExit(approvalRequestEffectSchema, {
  onExcessProperty: "error",
});

const respondParameters = {
  approvalId: "approval_01",
  commandId: "command_01",
  decision: "approve",
  requestDigest: `sha256:${"a".repeat(64)}`,
} as const;
const validRequests = [
  ["approval.list", { limit: 10, pendingOnly: false, sessionId: "session_01" }],
  ["approval.respond", respondParameters],
  ["approval.show", { approvalId: "approval_01" }],
] as const satisfies readonly (readonly [DescribedMethod, object])[];

describe("approval feature descriptor and private schema composition", () => {
  it("covers exactly the methods of the request and result unions", () => {
    expect([requestMethodsMatch, resultMethodsMatch]).toEqual([true, true]);
    const described = APPROVAL_FEATURE.operations
      .map(({ method }) => method)
      .toSorted();
    expect(described).toEqual([
      "approval.list",
      "approval.respond",
      "approval.show",
    ]);
    expect(
      memberMethods(approvalRequestEffectSchema.members).toSorted(),
    ).toEqual(described);
    expect(
      memberMethods(approvalResultEffectSchema.members).toSorted(),
    ).toEqual(described);
  });

  it("decodes one strict request per described method", () => {
    expect(validRequests.map(([method]) => method)).toEqual(
      APPROVAL_FEATURE.operations.map(({ method }) => method).toSorted(),
    );
    validRequests.forEach(([method, parameters]) => {
      expect(decodeRequest({ method, parameters })._tag).toBe("Success");
    });
  });

  it("rejects undescribed methods, excess properties and wrong parameters", () => {
    [
      { method: "approval.delete", parameters: { approvalId: "approval_01" } },
      { method: "interaction.list", parameters: { limit: 1 } },
      {
        method: "approval.show",
        parameters: { approvalId: "approval_01", extra: true },
      },
      { extra: true, method: "approval.show", parameters: { approvalId: "a" } },
      { method: "approval.list", parameters: { limit: 0 } },
      {
        method: "approval.respond",
        parameters: { ...respondParameters, answer: "yes" },
      },
    ].forEach((request) => {
      expect(decodeRequest(request)._tag).toBe("Failure");
    });
  });
});
