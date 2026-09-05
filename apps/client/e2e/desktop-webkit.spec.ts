import { expect, type Page, test } from "@playwright/test";

type BridgeMode = "deny" | "token";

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
  await page.addInitScript((bridgeMode) => {
    const commands: string[] = [];
    Reflect.set(window, "__MAIA_BRIDGE_COMMANDS__", commands);
    Reflect.set(window, "__TAURI_INTERNALS__", {
      invoke: (command: string, parameters?: Record<string, unknown>) => {
        commands.push(command);
        if (command === "node_status") {
          const envelope = parameters?.envelope as {
            readonly messageId: string;
          };
          const unavailableMetric = {
            availableTrees: 0,
            budget: "declared_per_tree_limit",
            state: "unavailable",
            unavailableTrees: 0,
            warningTrees: 0,
          };
          return Promise.resolve({
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_node_status",
            payload: {
              ok: true,
              result: {
                instanceId: "instance_desktop",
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
                    cpuTimeMilliseconds: unavailableMetric,
                    fileDescriptorCount: {
                      ...unavailableMetric,
                      budget: "unavailable_not_declared",
                    },
                    ioReadBytes: {
                      ...unavailableMetric,
                      budget: "unavailable_not_declared",
                    },
                    ioWriteBytes: {
                      ...unavailableMetric,
                      budget: "unavailable_not_declared",
                    },
                    observedPeakRssBytes: unavailableMetric,
                    processCount: unavailableMetric,
                    rssBytes: unavailableMetric,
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
                  schemaTag: "maia.node-storage/v28",
                  schemaVersion: 28,
                },
              },
            },
            protocolVersion: "maia.protocol/v1alpha1",
          });
        }
        if (command === "terminal_request") {
          const envelope = parameters?.envelope as {
            readonly messageId: string;
            readonly payload: { readonly method: string };
          };
          if (envelope.payload.method !== "workspace.context.show")
            return Promise.reject(new Error("unexpected local-node method"));
          const recordedAt = "2026-08-09T20:00:00.000Z";
          const workspace = {
            createdAt: recordedAt,
            id: "workspace_01",
            kind: "local-main",
            name: "MaiaOS",
            projectId: "project_01",
            revision: "1",
            schemaVersion: 1,
            state: "ready",
            updatedAt: recordedAt,
          };
          const systemPromptInput = {
            contextRevision: "1",
            focus: {
              projectId: "project_01",
              repositoryId: "repository_01",
            },
            members: [
              {
                projectId: "project_01",
                projectRevision: "1",
                repositoryId: "repository_01",
                repositoryRevision: "1",
              },
            ],
            schemaVersion: 1,
            workspaceId: workspace.id,
            workspaceRevision: workspace.revision,
          };
          return Promise.resolve({
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_workspace_context",
            payload: {
              ok: true,
              result: {
                context: {
                  contextRevision: "1",
                  schemaVersion: 1,
                  systemPromptInput,
                  updatedAt: recordedAt,
                  workspaceId: workspace.id,
                  workspaceRevision: workspace.revision,
                },
                method: "workspace.context.show",
                workspace,
              },
            },
            protocolVersion: "maia.protocol/v1alpha1",
          });
        }
        return bridgeMode === "token"
          ? Promise.resolve({
              expiresAt: Math.floor(Date.now() / 1000) + 60,
              token: "vcst_0123456789abcdefghijklmnop",
              tools: [],
              url: "wss://ai-gateway.vercel.sh/v4/ai/realtime-model?ai-model-id=openai%2Fgpt-realtime-2",
            })
          : Promise.reject(
              Object.assign(new Error("native request denied"), {
                reason: "credential_unavailable",
              }),
            );
      },
    });
  }, mode);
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
  await expect(page.getByText("Node ready")).toBeVisible();
  await expect(page.getByText("Workspace: MaiaOS")).toBeVisible();
  await page.getByRole("button", { name: "Start microphone" }).click();
  await expect(
    page.getByText("AI Gateway is not configured in the Desktop process."),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      (Reflect.get(window, "__MAIA_BRIDGE_COMMANDS__") as string[]).toSorted(),
    ),
  ).toEqual(["node_status", "terminal_request", "voice_realtime_token"]);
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
  await expect(page.getByText("Workspace: MaiaOS")).toBeVisible();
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
  expect(pageErrors).toEqual([]);
});
