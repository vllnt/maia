import { expect, type Page, test } from "@playwright/test";

type BridgeMode = "deny" | "token";

const nodeStatus = {
  instanceId: "instance_desktop_e2e",
  lifecycle: "ready",
  method: "node.status",
  pid: 42,
  processResources: {
    activeTrees: 0,
    admission: {
      availableTrees: 8,
      capacity: 8,
      queuedSpawns: 0,
      state: "available",
      usedTrees: 0,
    },
    capability: {
      hardLimitEnforcement: "unavailable",
      metricSampling: "host_sampled",
      mode: "macos_cooperative",
      observedPressureTermination: "disabled",
      releaseQualified: false,
      sourceCandidate: true,
    },
    cleanupUnknownTrees: 0,
    fencedTrees: 0,
    nextStep: "none",
    observations: {
      cpuTimeMilliseconds: {
        availableTrees: 0,
        budget: "declared_per_tree_limit",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      fileDescriptorCount: {
        availableTrees: 0,
        budget: "unavailable_not_declared",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      ioReadBytes: {
        availableTrees: 0,
        budget: "unavailable_not_declared",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      ioWriteBytes: {
        availableTrees: 0,
        budget: "unavailable_not_declared",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      observedPeakRssBytes: {
        availableTrees: 0,
        budget: "declared_per_tree_limit",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      processCount: {
        availableTrees: 0,
        budget: "declared_per_tree_limit",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      rssBytes: {
        availableTrees: 0,
        budget: "declared_per_tree_limit",
        state: "unavailable",
        unavailableTrees: 0,
        warningTrees: 0,
      },
      treeCount: 0,
    },
    pressure: "healthy",
    supervision: { trackedTrees: 0, watcherFibers: 0 },
  },
  profile: "default",
  startedAt: "2026-08-21T00:00:00.000Z",
  storage: {
    integrity: "ok",
    journalMode: "wal",
    schemaTag: "maia.node-storage/v27",
    schemaVersion: 27,
  },
} as const;

const installMicrophoneStub = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: () =>
          Promise.resolve({
            getTracks: () => [{ stop: () => false }],
          }),
      },
    });
  });
};

const installWebSocketStub = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const sockets: { protocols: readonly string[]; url: string }[] = [];
    Reflect.set(window, "__MAIA_REALTIME_SOCKETS__", sockets);
    class StubWebSocket {
      static readonly ["OPEN"] = 1;
      onclose?: () => void;
      onerror?: () => void;
      onmessage?: () => void;
      onopen?: () => void;
      readyState = 0;

      constructor(url: string | URL, protocols: readonly string[]) {
        sockets.push({ protocols, url: String(url) });
      }

      close() {
        this.readyState = 3;
        this.onclose?.();
      }

      send() {
        return false;
      }
    }
    Reflect.set(globalThis, "WebSocket", StubWebSocket);
  });
};

const installNativeBridge = async (
  page: Page,
  mode: BridgeMode,
): Promise<void> => {
  await page.addInitScript(
    ({ bridgeMode, status }) => {
      const commands: string[] = [];
      Reflect.set(window, "__MAIA_BRIDGE_COMMANDS__", commands);
      Reflect.set(window, "__TAURI_INTERNALS__", {
        invoke: (command: string, parameters?: Record<string, unknown>) => {
          commands.push(command);
          if (bridgeMode !== "token")
            return Promise.reject(
              Object.assign(new Error("native request denied"), {
                reason: "credential_unavailable",
              }),
            );
          if (command === "node_status") {
            const envelope = parameters?.envelope as
              undefined | { readonly messageId?: string };
            return Promise.resolve({
              correlationId: envelope?.messageId,
              kind: "response",
              messageId: "desktop_node_status_response",
              payload: { ok: true, result: status },
              protocolVersion: "maia.protocol/v1alpha1",
            });
          }
          return Promise.resolve({
            expiresAt: Math.floor(Date.now() / 1000) + 60,
            token: "vcst_0123456789abcdefghijklmnop",
            tools: [],
            url: "wss://ai-gateway.vercel.sh/v4/ai/realtime-model?ai-model-id=openai%2Fgpt-realtime-2",
          });
        },
      });
    },
    { bridgeMode: mode, status: nodeStatus },
  );
};

const installTauriCompatibilityBridge = async (
  page: Page,
  mode: BridgeMode,
): Promise<void> => {
  await installMicrophoneStub(page);
  if (mode === "token") await installWebSocketStub(page);
  await installNativeBridge(page, mode);
};

test("@desktop-webkit voice token denial stays credential-free and fail closed", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await installTauriCompatibilityBridge(page, "deny");
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Maia" })).toBeVisible();
  await expect(page.getByText("Node unavailable")).toBeVisible();
  await page.getByRole("button", { name: "Start microphone" }).click();
  await expect(
    page.getByText("AI Gateway is not configured in the Desktop process."),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_BRIDGE_COMMANDS__") as unknown,
    ),
  ).toEqual(["node_status", "voice_realtime_token"]);
  expect(pageErrors).toEqual([]);
});

test("@desktop-webkit lazy Realtime uses only the ephemeral token and pinned URL", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await installTauriCompatibilityBridge(page, "token");
  await page.goto("/");
  await expect(page.getByText("Node ready")).toBeVisible();
  await page.getByRole("button", { name: "Start microphone" }).click();
  await expect(page.getByText("connecting", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (Reflect.get(window, "__MAIA_REALTIME_SOCKETS__") as unknown[])
            .length,
      ),
    )
    .toBe(1);
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_REALTIME_SOCKETS__") as unknown,
    ),
  ).toEqual([
    {
      protocols: [
        "ai-gateway-realtime.v1",
        "ai-gateway-auth.vcst_0123456789abcdefghijklmnop",
      ],
      url: "wss://ai-gateway.vercel.sh/v4/ai/realtime-model?ai-model-id=openai%2Fgpt-realtime-2",
    },
  ]);
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_BRIDGE_COMMANDS__") as unknown,
    ),
  ).toEqual(["node_status", "voice_realtime_token"]);
  expect(pageErrors).toEqual([]);
});
