import { describe, expect, it } from "vitest";

import {
  COORDINATOR_TOOL_OPERATIONS,
  workerToolDefinitions,
} from "../coordinator-tool/index.js";
import { findEventKind } from "../event/index.js";
import { agentExposureOf } from "../feature/index.js";
import { inboxItemSchema } from "../inbox/index.js";
import {
  localNodeRequestPayloadSchema,
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../local-node/index.js";
import { SESSION_ROLE_OPERATIONS } from "../session-guard/index.js";

import {
  MAX_SECRET_VALUE_LENGTH,
  secretHttpParametersSchema as http,
  secretHttpResultSchema as httpResult,
  secretNameSchema,
  secretReferenceResultSchema as referenceResult,
  secretRequestParametersSchema as request,
  secretRequestResultSchema as requestResult,
  secretSetConfirmParametersSchema as confirm,
  secretSetConfirmResultSchema as confirmResult,
  secretSetPreviewParametersSchema as bound,
  secretSetPreviewResultSchema as previewResult,
} from "./contract.js";

const at = "2026-10-03T12:00:00.000Z";
const later = "2026-10-03T12:05:00.000Z";
const digest = `sha256:${"b".repeat(64)}`;
const fakeValue = "not-a-real-value-0000";
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: at,
  eventCursor: "9",
  method: "secret.set.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "deploy_key", type: "secret" },
  updatedAt: at,
} as const;

describe("secret names and values", () => {
  it("accepts a name a person can read and refuses any other shape", () => {
    ["deploy_key", "A", "registry.token-2", "a".repeat(64)].forEach((name) => {
      expect(secretNameSchema.safeParse(name).success).toBe(true);
    });
    [
      "",
      "1token",
      "_token",
      "a".repeat(65),
      "has space",
      "with/slash",
      "line\nbreak",
      "tok=en",
    ].forEach((name) => {
      expect(secretNameSchema.safeParse(name).success).toBe(false);
    });
  });

  it("takes a value only on the confirmation and bounds it", () => {
    const base = {
      commandId: "command_01",
      expectedRevision: "0",
      expiresAt: later,
      inputDigest: digest,
      name: "deploy_key",
    };
    expect(confirm.safeParse({ ...base, secretValue: fakeValue }).success).toBe(
      true,
    );
    expect(confirm.safeParse({ ...base, secretValue: "a\nb\n" }).success).toBe(
      true,
    );
    [
      "",
      "x".repeat(MAX_SECRET_VALUE_LENGTH + 1),
      "tab\there",
      "nul\u0000byte",
    ].forEach((secretValue) => {
      expect(confirm.safeParse({ ...base, secretValue }).success).toBe(false);
    });
    expect(confirm.safeParse(base).success).toBe(false);
    expect(
      request.safeParse({ commandId: "command_01", name: "k" }).success,
    ).toBe(true);
    ["secretValue", "value"].forEach((field) => {
      expect(
        request.safeParse({
          commandId: "command_01",
          [field]: fakeValue,
          name: "k",
        }).success,
      ).toBe(false);
    });
  });
});

describe("secret bindings", () => {
  it("accepts an exact https origin and nothing looser", () => {
    ["https://api.example.com", "https://api.example.com:8443"].forEach(
      (origin) => {
        expect(bound.safeParse({ name: "k", origin }).success).toBe(true);
      },
    );
    [
      "http://api.example.com",
      "https://api.example.com/",
      "https://api.example.com/v1",
      "https://user@api.example.com",
      "https://API.example.com",
      "https://api.example.com:443",
      "api.example.com",
    ].forEach((origin) => {
      expect(bound.safeParse({ name: "k", origin }).success).toBe(false);
    });
  });

  it("takes a lower-case header the transport does not own", () => {
    const origin = "https://api.example.com";
    ["authorization", "x-api-key"].forEach((header) => {
      expect(bound.safeParse({ header, name: "k", origin }).success).toBe(true);
    });
    ["Authorization", "host", "cookie", "content-length", "x key"].forEach(
      (header) => {
        expect(bound.safeParse({ header, name: "k", origin }).success).toBe(
          false,
        );
      },
    );
  });
});

describe("secret use", () => {
  const reference = `secretref_${"a".repeat(64)}`;
  const send = {
    commandId: "command_02",
    method: "GET",
    reference,
    url: "https://api.example.com/v1/me",
  } as const;

  it("sends with a reference and never a value", () => {
    expect(http.safeParse(send).success).toBe(true);
    expect(
      http.safeParse({ ...send, headers: { accept: "application/json" } })
        .success,
    ).toBe(true);
    [
      { ...send, reference: "deploy_key" },
      { ...send, method: "CONNECT" },
      { ...send, secretValue: fakeValue },
      { ...send, headers: { host: "other.example.com" } },
      { ...send, headers: { accept: "a\r\nx: y" } },
      { ...send, url: "/relative" },
    ].forEach((value) => {
      expect(http.safeParse(value).success).toBe(false);
    });
    expect(
      referenceResult.safeParse({
        expiresAt: later,
        header: "authorization",
        method: "secret.reference",
        name: "deploy_key",
        origin: "https://api.example.com",
        reference,
      }).success,
    ).toBe(true);
  });

  it("binds a use to its receipt on the secret", () => {
    const used = {
      body: "{}",
      commandId: "command_02",
      delivery: "new",
      method: "secret.http",
      name: "deploy_key",
      origin: "https://api.example.com",
      receipt: { ...receipt, commandId: "command_02", method: "secret.http" },
      status: 200,
      truncated: false,
    } as const;
    expect(httpResult.safeParse(used).success).toBe(true);
    [
      { ...used, name: "other_key" },
      { ...used, status: 99 },
      { ...used, receipt: { ...used.receipt, commandId: "command_03" } },
    ].forEach((value) => {
      expect(httpResult.safeParse(value).success).toBe(false);
    });
  });
});

describe("secret results", () => {
  it("binds the card and the stored secret to their receipts", () => {
    const stored = {
      commandId: "command_01",
      delivery: "new",
      inputDigest: digest,
      method: "secret.set.confirm",
      name: "deploy_key",
      receipt,
    } as const;
    expect(confirmResult.safeParse(stored).success).toBe(true);
    [
      { ...stored, name: "other_key" },
      { ...stored, receipt: { ...receipt, aggregateRevision: "2" } },
      {
        ...stored,
        receipt: { ...receipt, target: { id: "x", type: "inbox_item" } },
      },
      { ...stored, value: fakeValue },
    ].forEach((value) => {
      expect(confirmResult.safeParse(value).success).toBe(false);
    });
    const card = {
      commandId: "command_01",
      delivery: "new",
      itemId: `inbox_${"a".repeat(32)}`,
      method: "secret.request",
      name: "deploy_key",
      receipt: {
        ...receipt,
        method: "secret.request",
        target: { id: `inbox_${"a".repeat(32)}`, type: "inbox_item" },
      },
    } as const;
    expect(requestResult.safeParse(card).success).toBe(true);
    expect(
      requestResult.safeParse({ ...card, itemId: `inbox_${"c".repeat(32)}` })
        .success,
    ).toBe(false);
  });

  it("previews a confirmation that has not expired and carries no value", () => {
    const preview = {
      actorId: "actor_local_user",
      expectedRevision: "0",
      expiresAt: later,
      inputDigest: digest,
      issuedAt: at,
      method: "secret.set.preview",
      name: "deploy_key",
    } as const;
    expect(previewResult.safeParse(preview).success).toBe(true);
    expect(previewResult.safeParse({ ...preview, expiresAt: at }).success).toBe(
      false,
    );
    expect(
      previewResult.safeParse({ ...preview, value: fakeValue }).success,
    ).toBe(false);
  });
});

describe("secret requests in the inbox", () => {
  const item = {
    createdAt: at,
    itemId: `inbox_${"a".repeat(32)}`,
    kind: "secret_request",
    principalId: "actor_local_user",
    revision: "1",
    schemaVersion: "maia.inbox/v1",
    secretName: "deploy_key",
    sessionId: "session_01",
    state: "open",
    updatedAt: at,
  } as const;

  it("names the secret and the Session, and nothing else", () => {
    expect(inboxItemSchema.safeParse(item).success).toBe(true);
    expect(
      inboxItemSchema.safeParse({
        ...item,
        kind: "finished_session",
        secretName: undefined,
      }).success,
    ).toBe(true);
    [
      { ...item, secretName: undefined },
      { ...item, sessionId: undefined },
      { ...item, approvalId: "approval_01", turnId: "turn_01" },
      { ...item, kind: "finished_session" },
      { ...item, text: "paste the key here" },
    ].forEach((value) => {
      expect(inboxItemSchema.safeParse(value).success).toBe(false);
    });
  });
});

describe("secret operations", () => {
  it("lets a Session ask by name and keeps the value to a person", () => {
    expect(agentExposureOf("secret.set.preview").access).toBe("human-only");
    expect(agentExposureOf("secret.set.confirm").access).toBe("human-only");
    const sessionSecretOperations = [
      ...SESSION_ROLE_OPERATIONS.worker,
      ...SESSION_ROLE_OPERATIONS.orchestrator,
    ].filter((method) => method.startsWith("secret."));
    expect(new Set(sessionSecretOperations)).toEqual(
      new Set(["secret.http", "secret.reference", "secret.request"]),
    );
    expect(
      workerToolDefinitions("worker").map(({ operation }) => operation),
    ).toEqual(
      expect.arrayContaining([
        "secret.http",
        "secret.reference",
        "secret.request",
      ]),
    );
    expect(
      COORDINATOR_TOOL_OPERATIONS.filter((method) =>
        method.startsWith("secret."),
      ),
    ).toEqual([]);
  });

  it("records a receipt for the request and the set, and none for the preview", () => {
    expect(RECEIPT_LIST_FILTER_METHODS).toEqual(
      expect.arrayContaining(["secret.request", "secret.set.confirm"]),
    );
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toContain("secret.set.preview");
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "secret.request",
        parameters: { commandId: "command_01", name: "deploy_key" },
      }).success,
    ).toBe(true);
  });
});

const payloadOf = (kind: string, payload: unknown): boolean =>
  findEventKind(kind)?.payloadSchema?.safeParse(payload).success ?? false;

describe("secret events", () => {
  it("name the secret and refuse any other field", () => {
    const requested = {
      itemId: `inbox_${"a".repeat(32)}`,
      name: "deploy_key",
      sessionId: "session_01",
    };
    const set = { actorId: "actor_local_user", name: "deploy_key" };
    expect(payloadOf("secret.requested", requested)).toBe(true);
    expect(payloadOf("secret.set", set)).toBe(true);
    expect(
      payloadOf("secret.requested", { ...requested, secretValue: fakeValue }),
    ).toBe(false);
    expect(payloadOf("secret.set", { ...set, value: fakeValue })).toBe(false);
    expect(payloadOf("secret.set", { ...set, name: "not a name" })).toBe(false);
    const used = {
      method: "GET",
      name: "deploy_key",
      origin: "https://api.example.com",
      outcome: "responded",
      sessionId: "session_01",
      status: 200,
    };
    expect(payloadOf("secret.used", used)).toBe(true);
    expect(payloadOf("secret.used", { ...used, url: "https://x" })).toBe(false);
    const { status: _status, ...unanswered } = used;
    ["redirect_refused", "timeout", "transport_failed"].forEach((outcome) => {
      expect(payloadOf("secret.used", { ...unanswered, outcome })).toBe(true);
    });
    expect(
      payloadOf("secret.used", {
        ...used,
        outcome: "redirect_refused",
        status: 302,
      }),
    ).toBe(true);
    expect(payloadOf("secret.used", unanswered)).toBe(false);
    expect(payloadOf("secret.used", { ...used, outcome: "failed" })).toBe(
      false,
    );
  });
});
