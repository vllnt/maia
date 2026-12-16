import { describe, expect, it } from "vitest";

import {
  COORDINATOR_TOOL_OPERATIONS,
  workerToolDefinitions,
} from "../coordinator-tool/index.js";
import { localNodeRequestPayloadSchema } from "../local-node/index.js";
import { SESSION_ROLE_OPERATIONS } from "../session-guard/index.js";

import {
  browserActParametersSchema as act,
  browserActResultSchema as actResult,
  browserCloseResultSchema as closeResult,
  browserNavigateParametersSchema as navigate,
  browserNavigateResultSchema as navigateResult,
  browserOpenParametersSchema as open,
  browserOpenResultSchema as openResult,
  browserPreviewStartParametersSchema as previewStart,
  browserPreviewStartResultSchema as previewStartResult,
  browserPreviewStopResultSchema as previewStopResult,
  browserScreenshotParametersSchema as screenshot,
  browserScreenshotResultSchema as screenshotResult,
  browserSnapshotParametersSchema as snapshot,
  browserSnapshotResultSchema as snapshotResult,
} from "./contract.js";
import { BROWSER_FEATURE_OPERATIONS } from "./feature.js";
import { BROWSER_ERROR_CODES, isBrowserNavigableUrl } from "./policy.js";

const receipt = (method: string) => ({
  actorId: "actor_session_01",
  aggregateRevision: "2",
  commandId: "command_01",
  createdAt: "2026-12-04T12:00:00.000Z",
  eventCursor: "9",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "session_01", type: "browser" },
  updatedAt: "2026-12-04T12:00:00.000Z",
});
const page = { title: "Example", url: "https://example.com/" };
const capture = (artifactId: string, digit: string) => ({
  artifactId,
  bytes: 3,
  sha256: digit.repeat(64),
});
const mutation = (method: string) => ({
  commandId: "command_01",
  delivery: "new",
  method,
  receipt: receipt(method),
  sessionId: "session_01",
});

describe("browser parameters", () => {
  it("accepts a navigation to an http or https URL and nothing else", () => {
    ["https://example.com/a?b=1", "http://203.0.113.5:8080/"].forEach((url) => {
      expect(navigate.safeParse({ commandId: "c1", url }).success).toBe(true);
    });
    [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,hi",
      "chrome://settings",
      "https://user:secret@example.com/",
      "example.com",
      `https://example.com/${"a".repeat(2048)}`,
    ].forEach((url) => {
      expect(isBrowserNavigableUrl(url)).toBe(false);
      expect(navigate.safeParse({ commandId: "c1", url }).success).toBe(false);
    });
  });

  it("takes each action's own input and no other", () => {
    const base = { commandId: "c1", ref: "e12" };
    [
      { ...base, action: "click" },
      { ...base, action: "type", text: "hello" },
      { ...base, action: "type", submit: true, text: "hello" },
      { ...base, action: "press", key: "Control+a" },
      { ...base, action: "select", values: ["b"] },
      { ...base, action: "click", ref: "f1e3", sessionId: "session_01" },
    ].forEach((input) => {
      expect(act.safeParse(input).success).toBe(true);
    });
    [
      { ...base, action: "click", text: "x" },
      { ...base, action: "type" },
      { ...base, action: "press", key: "Enter", submit: true },
      { ...base, action: "press" },
      { ...base, action: "select", values: [] },
      { ...base, action: "hover" },
      { ...base, action: "click", ref: "button" },
      { ...base, action: "type", text: "line\u0000break" },
      { ...base, action: "type", text: "a".repeat(4097) },
      { ...base, action: "click", extra: true },
    ].forEach((input) => {
      expect(act.safeParse(input).success).toBe(false);
    });
  });

  it("bounds the snapshot size and rejects excess properties", () => {
    expect(snapshot.safeParse({}).success).toBe(true);
    expect(snapshot.safeParse({ maxBytes: 1024 }).success).toBe(true);
    expect(snapshot.safeParse({ maxBytes: 1023 }).success).toBe(false);
    expect(snapshot.safeParse({ maxBytes: 65_537 }).success).toBe(false);
    expect(open.safeParse({ commandId: "c1", url: "x" }).success).toBe(false);
    expect(open.safeParse({ sessionId: "session_01" }).success).toBe(false);
  });

  it("decodes every request through the Node request union", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "browser.act",
        parameters: { action: "click", commandId: "c1", ref: "e2" },
      }).success,
    ).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "browser.navigate",
        parameters: { commandId: "c1", url: "file:///etc/passwd" },
      }).success,
    ).toBe(false);
  });
});

describe("browser results", () => {
  it("binds each mutation to its receipt on the Session's browser", () => {
    const opened = {
      ...mutation("browser.open"),
      browser: {
        network: "public",
        openedAt: "2026-12-04T12:00:00.000Z",
        sessionId: "session_01",
      },
    };
    expect(openResult.parse(opened)).toEqual(opened);
    ["external", "built_in"].forEach((driver) => {
      const named = { ...opened, browser: { ...opened.browser, driver } };
      expect(openResult.parse(named)).toEqual(named);
    });
    expect(
      openResult.safeParse({
        ...opened,
        browser: { ...opened.browser, driver: "remote" },
      }).success,
    ).toBe(false);
    expect(
      openResult.safeParse({
        ...opened,
        receipt: {
          ...opened.receipt,
          target: { id: "session_02", type: "browser" },
        },
      }).success,
    ).toBe(false);
    expect(
      openResult.safeParse({
        ...opened,
        receipt: receipt("browser.close"),
      }).success,
    ).toBe(false);
    expect(
      navigateResult.safeParse({
        ...mutation("browser.navigate"),
        page,
        status: 200,
      }).success,
    ).toBe(true);
    expect(
      actResult.safeParse({
        ...mutation("browser.act"),
        action: "click",
        page,
        ref: "e2",
      }).success,
    ).toBe(true);
    expect(
      closeResult.safeParse({ ...mutation("browser.close"), closed: false })
        .success,
    ).toBe(true);
  });

  it("carries a bounded PNG artifact, its image optional on a replay", () => {
    const image = {
      artifactId: "artifact_01",
      bytes: 3,
      data: "iVBO",
      mediaType: "image/png",
      sha256: "a".repeat(64),
    };
    const taken = { ...mutation("browser.screenshot"), image, page };
    expect(screenshotResult.safeParse(taken).success).toBe(true);
    const { data: _, ...replayed } = image;
    expect(
      screenshotResult.safeParse({
        ...taken,
        delivery: "duplicate",
        image: replayed,
      }).success,
    ).toBe(true);
    [
      { ...image, mediaType: "image/jpeg" },
      { ...image, bytes: 2 * 1024 * 1024 + 1 },
      { ...image, data: "not base64!" },
    ].forEach((bad) => {
      expect(screenshotResult.safeParse({ ...taken, image: bad }).success).toBe(
        false,
      );
    });
  });

  it("names a before and after pair of one URL and viewport by artifact and digest", () => {
    expect(
      screenshot.safeParse({ before: "artifact_01", commandId: "c2" }).success,
    ).toBe(true);
    expect(screenshot.safeParse({ before: "", commandId: "c2" }).success).toBe(
      false,
    );
    expect(
      screenshot.safeParse({
        before: "artifact_01",
        commandId: "c2",
        fullPage: true,
      }).success,
    ).toBe(false);
    const image = { ...capture("artifact_02", "b"), mediaType: "image/png" };
    const pair = {
      after: capture("artifact_02", "b"),
      before: capture("artifact_01", "a"),
      url: page.url,
      viewport: { height: 800, width: 1280 },
    };
    const taken = { ...mutation("browser.screenshot"), image, page, pair };
    expect(screenshotResult.safeParse(taken).success).toBe(true);
    [
      { ...pair, after: capture("artifact_03", "b") },
      { ...pair, url: "https://example.com/other" },
      { ...pair, before: capture("artifact_02", "b") },
    ].forEach((bad) => {
      expect(screenshotResult.safeParse({ ...taken, pair: bad }).success).toBe(
        false,
      );
    });
    expect(
      screenshotResult.safeParse({
        ...taken,
        image: { ...image, fullPage: false },
      }).success,
    ).toBe(false);
  });

  it("names a preview on the Session's leased loopback port and nothing else", () => {
    expect(
      previewStart.safeParse({ commandId: "c1", leaseId: "lease_01" }).success,
    ).toBe(true);
    expect(previewStart.safeParse({ commandId: "c1" }).success).toBe(false);
    const preview = {
      leaseId: "lease_01",
      port: 41_234,
      url: "http://127.0.0.1:41234/",
    };
    const started = { ...mutation("browser.preview.start"), preview };
    expect(previewStartResult.safeParse(started).success).toBe(true);
    [
      { ...preview, url: "http://0.0.0.0:41234/" },
      { ...preview, url: "http://localhost:41234/" },
      { ...preview, port: 0 },
    ].forEach((bad) => {
      expect(
        previewStartResult.safeParse({ ...started, preview: bad }).success,
      ).toBe(false);
    });
    expect(
      previewStopResult.safeParse({
        ...mutation("browser.preview.stop"),
        stopped: false,
      }).success,
    ).toBe(true);
  });

  it("bounds a snapshot to 65536 UTF-8 bytes", () => {
    const read = {
      method: "browser.snapshot",
      page,
      sessionId: "session_01",
      snapshot: '- button "Go" [ref=e2]',
      truncated: false,
    };
    expect(snapshotResult.parse(read)).toEqual(read);
    expect(
      snapshotResult.safeParse({ ...read, snapshot: "é".repeat(32_769) })
        .success,
    ).toBe(false);
  });
});

describe("browser exposure", () => {
  const methods = [
    "browser.act",
    "browser.close",
    "browser.navigate",
    "browser.open",
    "browser.preview.start",
    "browser.preview.stop",
    "browser.screenshot",
    "browser.snapshot",
  ];

  it("gives a worker and an orchestrator every browser tool, named browser_*", () => {
    methods.forEach((method) => {
      expect(SESSION_ROLE_OPERATIONS.worker).toContain(method);
      expect(SESSION_ROLE_OPERATIONS.orchestrator).toContain(method);
      expect(COORDINATOR_TOOL_OPERATIONS).toContain(method);
    });
    const names = workerToolDefinitions("worker")
      .filter(({ operation }) => operation.startsWith("browser."))
      .map(({ name }) => name)
      .toSorted();
    expect(names).toEqual([
      "browser_act",
      "browser_close",
      "browser_navigate",
      "browser_open",
      "browser_preview_start",
      "browser_preview_stop",
      "browser_screenshot",
      "browser_snapshot",
    ]);
    expect(
      BROWSER_FEATURE_OPERATIONS.map(({ projections }) => projections.session),
    ).toEqual(Array.from({ length: 8 }, () => ({ group: "browser" })));
  });

  it("tells an agent how to record a before and after pair with browser_screenshot", () => {
    const tool = workerToolDefinitions("worker").find(
      ({ name }) => name === "browser_screenshot",
    );
    expect(tool?.inputSchema).toMatchObject({
      properties: { before: { type: "string" } },
    });
    expect(tool?.description).toMatch(/pass before: the artifactId/u);
    expect(tool?.description).toMatch(/browser_pair_mismatch/u);
  });

  it("names each refusal a client can branch on", () => {
    expect(BROWSER_ERROR_CODES).toEqual([
      "browser_action_failed",
      "browser_limit_reached",
      "browser_navigation_blocked",
      "browser_not_installed",
      "browser_not_open",
      "browser_pair_mismatch",
      "browser_preview_failed",
      "browser_ref_not_found",
      "browser_unavailable",
    ]);
  });
});
