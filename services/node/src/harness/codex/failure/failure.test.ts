import { describe, expect, it } from "vitest";

import { codexFailureDetail } from "./failure.js";

const connectionFailure = (httpStatusCode: unknown) =>
  codexFailureDetail({
    codexErrorInfo: { httpConnectionFailed: { httpStatusCode } },
  });

describe("an HTTP status in Codex's error", () => {
  it("names a real HTTP status", () => {
    expect(connectionFailure(404).message).toBe(
      "Codex could not reach the model provider (HTTP 404).",
    );
  });

  it.each([-401, 600, 503.5])(
    "repeats no other number, such as %s",
    (status) => {
      expect(connectionFailure(status)).toEqual({
        code: "connection_failed",
        message: "Codex could not reach the model provider.",
      });
    },
  );
});

describe("a model the provider does not serve", () => {
  const refusal = {
    codexErrorInfo: "badRequest",
    message: "The 'model-x' model is not supported with this account.",
  };

  it("names the Session's model and keeps none of Codex's text", () => {
    expect(codexFailureDetail(refusal, "model-x")).toEqual({
      code: "model_rejected",
      message:
        "The model provider does not serve model 'model-x'. Pick a model the account serves.",
    });
    expect(
      codexFailureDetail({ message: "model_not_found: no such model" }).code,
    ).toBe("model_rejected");
  });

  it("reads Codex's own class for a model no configured provider serves", () => {
    expect(
      codexFailureDetail(
        {
          codexErrorInfo: "modelNotFound",
          message: "unknown provider for model gpt-5.5",
        },
        "gpt-5.5",
      ),
    ).toEqual({
      code: "model_rejected",
      message:
        "The model provider does not serve model 'gpt-5.5'. Pick a model the account serves.",
    });
  });

  it("cuts an overlong model and keeps the structured class of any other error", () => {
    expect(
      codexFailureDetail(refusal, "m".repeat(256)).message.length,
    ).toBeLessThanOrEqual(256);
    expect(
      codexFailureDetail({
        codexErrorInfo: "unauthorized",
        message: "model not supported",
      }).code,
    ).toBe("authentication_failed");
    expect(
      codexFailureDetail({ codexErrorInfo: "badRequest", message: "bad" }).code,
    ).toBe("request_rejected");
  });
});
