import AxeBuilder from "@axe-core/playwright";
import { VOICE_ORCHESTRATOR_TOOL_DEFINITIONS } from "@maiaos/sdk/voice-orchestrator";
import { type ConsoleMessage, expect, type Page, test } from "@playwright/test";
import { Effect, Ref } from "effect";

type BridgeMode = "deny" | "offline" | "token";

test.afterEach(({ page }, info) =>
  Effect.runPromise(
    browserEffect(() =>
      page.evaluate(() =>
        (
          (Reflect.get(window, "__MAIA_NATIVE_METHODS__") as
            string[] | undefined) ?? []
        ).slice(0, 64),
      ),
    ).pipe(
      Effect.flatMap((methods) =>
        browserEffect(() =>
          info.attach("native-methods", {
            body: JSON.stringify(methods),
            contentType: "application/json",
          }),
        ),
      ),
    ),
  ),
);

[1280, 320, 390].forEach((width) => {
  test(`@desktop-webkit demo automations at ${width}px`, ({ page }, testInfo) =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* browserEffect(() => installNativeBridge(page, "deny"));
        yield* browserEffect(() =>
          page.setViewportSize({ height: 900, width }),
        );
        yield* browserEffect(() => page.goto("/"));
        yield* browserEffect(() =>
          page.getByRole("button", { exact: true, name: "Inspector" }).click(),
        );
        yield* browserEffect(() =>
          page
            .getByRole("button", { exact: true, name: "Automations" })
            .click(),
        );
        yield* browserEffect(() =>
          expect(
            page.getByText("Project progress brief", { exact: true }),
          ).toBeVisible(),
        );
        yield* browserEffect(() =>
          page.screenshot({
            path: testInfo.outputPath("automations-list.png"),
          }),
        );
        yield* browserEffect(() =>
          page
            .getByRole("button", {
              exact: true,
              name: "Create demo automation",
            })
            .click(),
        );
        yield* browserEffect(() =>
          expect(
            page.getByRole("textbox", { exact: true, name: "Name" }),
          ).toBeFocused(),
        );
        yield* browserEffect(() =>
          page
            .getByRole("button", { exact: true, name: "Create demo" })
            .click(),
        );
        yield* browserEffect(() =>
          expect(page.getByRole("alert")).toHaveText(
            "Complete all three fields.",
          ),
        );
        yield* browserEffect(() =>
          page
            .getByRole("textbox", { exact: true, name: "Name" })
            .fill("Review project changes"),
        );
        yield* browserEffect(() =>
          page
            .getByRole("textbox", { exact: true, name: "Instruction" })
            .fill("Summarize recent changes."),
        );
        yield* browserEffect(() =>
          page
            .getByRole("textbox", { exact: true, name: "Schedule description" })
            .fill("Monday morning"),
        );
        yield* browserEffect(() =>
          page.screenshot({
            path: testInfo.outputPath("automations-form.png"),
          }),
        );
        const axe = yield* browserEffect(() =>
          new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze(),
        );
        expect(axe.violations).toEqual([]);
        yield* browserEffect(() =>
          page
            .getByRole("button", { exact: true, name: "Create demo" })
            .click(),
        );
        yield* browserEffect(() =>
          expect(
            page.getByText("Review project changes", { exact: true }),
          ).toBeVisible(),
        );
        yield* browserEffect(() =>
          expect(
            page.getByRole("button", {
              exact: true,
              name: "Create demo automation",
            }),
          ).toBeFocused(),
        );
        yield* browserEffect(() =>
          page
            .getByRole("button", { exact: true, name: "Workspace details" })
            .click(),
        );
        yield* browserEffect(() =>
          expect(
            page.getByText("Workspace morning brief", { exact: true }),
          ).toBeVisible(),
        );
        yield* browserEffect(() =>
          expect(
            page.getByText("Review project changes", { exact: true }),
          ).toHaveCount(0),
        );
        yield* browserEffect(() =>
          page
            .getByRole("button", {
              exact: true,
              name: "Create demo automation",
            })
            .click(),
        );
        yield* browserEffect(() =>
          page.getByRole("button", { exact: true, name: "Cancel" }).click(),
        );
        yield* browserEffect(() =>
          expect(
            page.getByRole("button", {
              exact: true,
              name: "Create demo automation",
            }),
          ).toBeFocused(),
        );
        const overflow = yield* browserEffect(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth > innerWidth,
          ),
        );
        expect(overflow).toBe(false);
      }),
    ));
});

// Keep the inert Node response on the public operation contract: stale copied
// schemas fail validation before reaching the installed Realtime SDK.
const orchestratorTools = VOICE_ORCHESTRATOR_TOOL_DEFINITIONS;

const installMicrophoneStub = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    Reflect.set(window, "__MAIA_MICROPHONE_STOPS__", 0);
    // Inert capture boundary: the real SDK owns capture lifecycle, not hardware.
    Reflect.set(
      globalThis,
      "AudioContext",
      class {
        destination = {};
        createMediaStreamSource() {
          return {
            connect() {
              return;
            },
            disconnect() {
              return;
            },
          };
        }
        createScriptProcessor() {
          return {
            connect() {
              return;
            },
            disconnect() {
              return;
            },
            onaudioprocess: undefined,
          };
        }
        close() {
          return Promise.resolve();
        }
      },
    );
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: () =>
          Promise.resolve({
            getTracks: () => [
              {
                stop: () => {
                  const stops = Reflect.get(
                    window,
                    "__MAIA_MICROPHONE_STOPS__",
                  ) as number;
                  Reflect.set(window, "__MAIA_MICROPHONE_STOPS__", stops + 1);
                },
              },
            ],
          }),
      },
    });
  });
};

const installWebSocketStub = async (
  page: Page,
  setupFailures = 0,
): Promise<void> => {
  await page.addInitScript((failures) => {
    const sockets: { protocols: readonly string[]; url: string }[] = [];
    Reflect.set(window, "__MAIA_REALTIME_SOCKETS__", sockets);
    Reflect.set(window, "__MAIA_REALTIME_CLOSES__", 0);
    const initialModalities: (readonly string[])[] = [];
    Reflect.set(
      window,
      "__MAIA_REALTIME_INITIAL_MODALITIES__",
      initialModalities,
    );
    const originalFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (resource, init) => {
      if (
        typeof resource === "string" &&
        resource.startsWith("data:application/json") &&
        typeof init?.body === "string"
      ) {
        if (initialModalities.length >= 8)
          throw new Error("Realtime fixture setup capacity exceeded.");
        const configuration = JSON.parse(init.body) as {
          readonly sessionConfig: {
            readonly outputModalities: readonly string[];
          };
        };
        initialModalities.push([
          ...configuration.sessionConfig.outputModalities,
        ]);
        if (initialModalities.length <= failures)
          return Promise.resolve(new Response(undefined, { status: 503 }));
      }
      return originalFetch(resource, init);
    };
    const instances: StubWebSocket[] = [];
    const sent: unknown[] = [];
    Reflect.set(window, "__MAIA_REALTIME_SENT__", sent);
    Reflect.set(
      window,
      "__MAIA_REALTIME_EVENT__",
      (index: number, event: unknown) => {
        instances[index]?.onmessage?.({ data: JSON.stringify(event) });
      },
    );
    Reflect.set(window, "__MAIA_REALTIME_OPEN__", (index: number) => {
      const socket = instances[index];
      if (socket === undefined) throw new Error("Missing fixture socket");
      socket.readyState = 1;
      socket.onopen?.();
    });
    class StubWebSocket {
      static readonly ["OPEN"] = 1;
      onclose?: () => void;
      onerror?: () => void;
      onmessage?: (event: { data: string }) => void;
      onopen?: () => void;
      readyState = 0;

      constructor(url: string | URL, protocols: readonly string[]) {
        sockets.push({ protocols, url: String(url) });
        instances.push(this);
      }

      close() {
        if (this.readyState === 3) return;
        this.readyState = 3;
        const closes = Reflect.get(
          window,
          "__MAIA_REALTIME_CLOSES__",
        ) as number;
        Reflect.set(window, "__MAIA_REALTIME_CLOSES__", closes + 1);
        this.onclose?.();
      }

      send(data: string) {
        sent.push(JSON.parse(data));
      }
    }
    Reflect.set(globalThis, "WebSocket", StubWebSocket);
  }, setupFailures);
};

const installNativeBridge = async (
  page: Page,
  mode: BridgeMode,
): Promise<void> => {
  const bridgeInput = { bridgeMode: mode, voiceTools: orchestratorTools };
  await page.addInitScript((input) => {
    const { bridgeMode, voiceTools } = input;
    const commands: string[] = [];
    const orchestratorScopeRevisions: string[] = [];
    const recordedAt = "2026-08-09T20:00:00.000Z";
    const members = [
      {
        projectId: "project_01",
        projectRevision: "1",
        repositoryId: "repository_01",
        repositoryRevision: "1",
      },
      {
        projectId: "project_02",
        projectRevision: "1",
        repositoryId: "repository_02",
        repositoryRevision: "1",
      },
    ];
    let activeFocus = {
      projectId: "project_01",
      repositoryId: "repository_01",
    };
    let contextRevision = 1;
    let workspaceRevision = 1;
    const workspaceSnapshot = () => ({
      createdAt: recordedAt,
      id: "workspace_01",
      kind: "local-main",
      name: "MaiaOS",
      projectId: "project_01",
      revision: String(workspaceRevision),
      schemaVersion: 1,
      state: "ready",
      updatedAt: recordedAt,
    });
    const systemPromptInputSnapshot = () => ({
      contextRevision: String(contextRevision),
      focus: activeFocus,
      members,
      schemaVersion: 1,
      workspaceId: "workspace_01",
      workspaceRevision: String(workspaceRevision),
    });
    const contextSnapshot = () => ({
      contextRevision: String(contextRevision),
      schemaVersion: 1,
      systemPromptInput: systemPromptInputSnapshot(),
      updatedAt: recordedAt,
      workspaceId: "workspace_01",
      workspaceRevision: String(workspaceRevision),
    });
    Reflect.set(window, "__MAIA_BRIDGE_COMMANDS__", commands);
    Reflect.set(
      window,
      "__MAIA_ORCHESTRATOR_SCOPES__",
      orchestratorScopeRevisions,
    );
    Reflect.set(window, "__TAURI_INTERNALS__", {
      invoke: (command: string, parameters?: Record<string, unknown>) => {
        commands.push(command);
        if (command === "microphone_permission") {
          return Promise.resolve({ state: "authorized" });
        }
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
            readonly payload: {
              readonly method: string;
              readonly parameters?: unknown;
            };
          };
          const methods =
            (Reflect.get(window, "__MAIA_NATIVE_METHODS__") as
              string[] | undefined) ?? [];
          methods.push(envelope.payload.method);
          Reflect.set(window, "__MAIA_NATIVE_METHODS__", methods);
          if (
            envelope.payload.method === "session.list" ||
            envelope.payload.method === "session.show"
          ) {
            if (Reflect.get(window, "__MAIA_MANAGED_FAIL__") === true)
              return Promise.reject(new Error("synthetic read failure"));
            const session = {
              createdAt: recordedAt,
              id: "session_managed_01",
              projectId: "project_01",
              revision: "1",
              schemaVersion: 4,
              state:
                Reflect.get(window, "__MAIA_MANAGED_IDLE__") === true
                  ? "idle"
                  : "running",
              updatedAt: recordedAt,
              workspaceId: "workspace_01",
              workspaceRevision: "1",
            };
            const result =
              envelope.payload.method === "session.list"
                ? {
                    items:
                      activeFocus.projectId === "project_01" ? [session] : [],
                    method: "session.list",
                    nextCursor: "0",
                  }
                : { method: "session.show", session };
            const response = {
              correlationId: envelope.messageId,
              kind: "response",
              messageId: "response_managed",
              payload: { ok: true, result },
              protocolVersion: "maia.protocol/v1alpha1",
            };
            if (
              envelope.payload.method === "session.show" &&
              Reflect.get(window, "__MAIA_MANAGED_HOLD__") === true
            )
              return new Promise((resolve) => {
                Reflect.set(window, "__MAIA_MANAGED_RELEASE__", () => {
                  resolve(response);
                });
              });
            return Promise.resolve(response);
          }
          if (envelope.payload.method === "receipt.get") {
            const result = Reflect.get(
              window,
              "__MAIA_MANAGED_COMMITTED__",
            ) as {
              receipt: { commandId: string };
            };
            const parameters = envelope.payload.parameters as {
              commandId: string;
            };
            if (parameters.commandId !== result.receipt.commandId)
              return Promise.reject(new Error("Wrong retained command"));
            return Promise.resolve({
              correlationId: envelope.messageId,
              kind: "response",
              messageId: "response_receipt_get",
              payload: {
                ok: true,
                result: {
                  method: "receipt.get",
                  receipt: result.receipt,
                  result,
                },
              },
              protocolVersion: "maia.protocol/v1alpha1",
            });
          }
          if (envelope.payload.method === "turn.show") {
            const completed =
              Reflect.get(window, "__MAIA_TURN_COMPLETED__") === true;
            return Promise.resolve({
              correlationId: envelope.messageId,
              kind: "response",
              messageId: "response_turn_show",
              payload: {
                ok: true,
                result: {
                  method: "turn.show",
                  turn: {
                    createdAt: recordedAt,
                    id: "turn_managed_01",
                    input: { text: "inspect spoken repository", type: "text" },
                    revision: completed ? "4" : "3",
                    schemaVersion: 1,
                    sessionId: "session_managed_01",
                    sessionRevision: "3",
                    state: completed ? "completed" : "running",
                    updatedAt: recordedAt,
                    ...(completed
                      ? {
                          responseText:
                            "Synthetic Node agent result: repository inspected.",
                        }
                      : {}),
                  },
                },
              },
              protocolVersion: "maia.protocol/v1alpha1",
            });
          }
          if (
            envelope.payload.method === "voice.managed-turn.preview" ||
            envelope.payload.method === "voice.managed-turn.confirm"
          ) {
            const parameters = envelope.payload.parameters as {
              confirmation?: { commandId: string };
              scopeId: string;
              utterance: string;
            };
            const preview =
              envelope.payload.method === "voice.managed-turn.preview";
            const countKey = preview
              ? "__MAIA_MANAGED_PREVIEWS__"
              : "__MAIA_MANAGED_SENDS__";
            Reflect.set(
              window,
              countKey,
              ((Reflect.get(window, countKey) as number | undefined) ?? 0) + 1,
            );
            const result = preview
              ? {
                  commandId: "command_managed_01",
                  contextRevision: String(contextRevision),
                  expectedSessionRevision: "1",
                  expiresAt: "2099-08-10T00:00:00.000Z",
                  inputDigest: "a".repeat(64),
                  kind: "confirmation-required",
                  method: "voice.managed-turn.preview",
                  projectId: "project_01",
                  proof: "b".repeat(43),
                  releaseQualified: false,
                  schemaVersion: "maia.voice-managed-turn/v1",
                  sessionId: "session_managed_01",
                  target: "pi-managed",
                  turnInput: parameters.utterance.trim(),
                  voiceSessionId: parameters.scopeId,
                  workspaceId: "workspace_01",
                  workspaceRevision: String(workspaceRevision),
                }
              : {
                  delivery: "new",
                  method: "turn.send",
                  receipt: {
                    actorId: "actor_local_user",
                    aggregateRevision: "2",
                    commandId: parameters.confirmation?.commandId,
                    createdAt: recordedAt,
                    eventCursor: "2",
                    method: "turn.send",
                    receiptId: "receipt_managed_01",
                    schemaVersion: 1,
                    state: "succeeded",
                    target: { id: "turn_managed_01", type: "turn" },
                    updatedAt: recordedAt,
                  },
                  turn: {
                    createdAt: recordedAt,
                    id: "turn_managed_01",
                    input: { text: parameters.utterance.trim(), type: "text" },
                    revision: "1",
                    schemaVersion: 1,
                    sessionId: "session_managed_01",
                    sessionRevision: "2",
                    state: "queued",
                    updatedAt: recordedAt,
                  },
                };
            if (!preview) {
              Reflect.set(window, "__MAIA_MANAGED_COMMITTED__", result);
            }
            if (
              !preview &&
              Reflect.get(window, "__MAIA_MANAGED_LOST_RESPONSE__") === true
            )
              return Promise.reject(
                new Error("Synthetic lost confirmation response"),
              );
            return Promise.resolve({
              correlationId: envelope.messageId,
              kind: "response",
              messageId: "response_managed_turn",
              payload: { ok: true, result },
              protocolVersion: "maia.protocol/v1alpha1",
            });
          }
          if (envelope.payload.method === "voice.orchestrator.context.show") {
            orchestratorScopeRevisions.push(String(contextRevision));
            return Promise.resolve({
              correlationId: envelope.messageId,
              kind: "response",
              messageId: "response_voice_orchestrator_context",
              payload: {
                ok: true,
                result: {
                  method: "voice.orchestrator.context.show",
                  releaseQualified: false,
                  schemaVersion: "maia.voice-orchestrator-context/v1",
                  scope: {
                    contextRevision: String(contextRevision),
                    id: `voice_scope_webkit_${String(contextRevision)}`,
                    workspaceId: "workspace_01",
                    workspaceRevision: String(workspaceRevision),
                  },
                  systemPrompt: "Maia Node authoritative prompt.",
                  systemPromptSha256:
                    "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  systemPromptVersion: 1,
                  tools: voiceTools,
                },
              },
              protocolVersion: "maia.protocol/v1alpha1",
            });
          }
          if (envelope.payload.method === "workspace.select") {
            const selection = envelope.payload.parameters as {
              readonly commandId: string;
              readonly projectId: string;
              readonly repositoryId: string;
            };
            activeFocus = {
              projectId: selection.projectId,
              repositoryId: selection.repositoryId,
            };
            contextRevision += 1;
            workspaceRevision += 1;
            const workspace = workspaceSnapshot();
            return Promise.resolve({
              correlationId: envelope.messageId,
              kind: "response",
              messageId: `response_workspace_select_${String(contextRevision)}`,
              payload: {
                ok: true,
                result: {
                  context: contextSnapshot(),
                  delivery: "new",
                  method: "workspace.select",
                  receipt: {
                    actorId: "actor_local_user",
                    aggregateRevision: workspace.revision,
                    commandId: selection.commandId,
                    createdAt: recordedAt,
                    eventCursor: String(contextRevision),
                    method: "workspace.select",
                    receiptId: `receipt_workspace_select_${String(contextRevision)}`,
                    schemaVersion: 1,
                    state: "succeeded",
                    target: { id: workspace.id, type: "workspace" },
                    updatedAt: recordedAt,
                  },
                  workspace,
                },
              },
              protocolVersion: "maia.protocol/v1alpha1",
            });
          }
          if (envelope.payload.method !== "workspace.context.show")
            return Promise.reject(new Error("unexpected local-node method"));
          if (bridgeMode === "offline")
            return Promise.reject(
              new Error("secret-fixture /private/node token-fixture"),
            );
          return Promise.resolve({
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_workspace_context",
            payload: {
              ok: true,
              result: {
                context: contextSnapshot(),
                method: "workspace.context.show",
                workspace: workspaceSnapshot(),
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
  }, bridgeInput);
};

const installTauriCompatibilityBridge = async (
  page: Page,
  mode: BridgeMode,
  setupFailures = 0,
): Promise<void> => {
  await installMicrophoneStub(page);
  if (mode === "token") await installWebSocketStub(page, setupFailures);
  await installNativeBridge(page, mode);
};

(["success", "unavailable"] as const).forEach((clipboard) => {
  test(`@desktop-webkit copy error ${clipboard} uses only visible safe text`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await installNativeBridge(page, "offline");
    await page.addInitScript((mode) => {
      const writes: string[] = [];
      Reflect.set(window, "__MAIA_ERROR_COPIES__", writes);
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value:
          mode === "success"
            ? {
                writeText: (text: string) => {
                  writes.push(text);
                  return Promise.resolve();
                },
              }
            : undefined,
      });
    }, clipboard);
    await page.goto("/");
    expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
    const title = page.getByRole("heading", {
      name: "Couldn’t load Workspace context",
    });
    const body = page.getByText(
      /Maia Node could not provide Workspace context/u,
    );
    await expect(title).toBeVisible();
    await expect(body).toBeVisible();
    const visibleText = `${await title.textContent()}\n\n${await body.textContent()}`;
    expect(visibleText).toContain("offline; workspace.context.show");
    expect(await page.locator("body").textContent()).not.toMatch(
      /secret-fixture|\/private\/node|token-fixture/u,
    );
    const copy = page.getByRole("button", { exact: true, name: "Copy error" });
    await copy.focus();
    await expect(copy).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      page.getByText(
        clipboard === "success"
          ? "Copied"
          : "Could not copy. Select the error text and copy it manually.",
        { exact: true },
      ),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => Reflect.get(window, "__MAIA_ERROR_COPIES__") as string[],
      ),
    ).toEqual(clipboard === "success" ? [visibleText] : []);
    expect(
      await title.evaluate((element) => getComputedStyle(element).userSelect),
    ).not.toBe("none");
    expect(
      await body.evaluate((element) => getComputedStyle(element).userSelect),
    ).not.toBe("none");
    await expect(copy).toBeEnabled();
    expect(pageErrors).toEqual([]);
  });
});

const selectWorkspaceFocus = async (
  page: Page,
  projectId: string,
  repositoryId: string,
): Promise<void> => {
  await page
    .getByRole("button", {
      name: /Change Workspace, Project, and repository focus/u,
    })
    .click();
  const switcher = page.getByRole("dialog", {
    name: "Workspace, Project, and repository switcher",
  });
  await switcher
    .getByRole("button", { name: `Focus ${projectId} ${repositoryId}` })
    .click();
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  await expect(
    page.getByRole("button", {
      name: `Repository ID: ${repositoryId}; Project ID: ${projectId}, current focus`,
    }),
  ).toBeVisible();
};

test("@desktop-webkit voice token denial stays credential-free and fail closed", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await installTauriCompatibilityBridge(page, "deny");
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Maia" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start microphone" }),
  ).toBeVisible();
  await expect(
    page.getByLabel("Voice controls").getByRole("button"),
  ).toHaveCount(1);
  await expect(
    page.getByRole("button", { exact: true, name: "Advanced" }),
  ).toHaveCount(1);
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  await expect(page.getByText("Node ready")).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Coordinator navigation" })
      .getByText("MaiaOS", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", {
      name: /Change Workspace, Project, and repository focus/u,
    })
    .click();
  const switcher = page.getByRole("dialog", {
    name: "Workspace, Project, and repository switcher",
  });
  await expect(switcher).toBeVisible();
  await expect(switcher.getByText("Workspace: MaiaOS")).toBeVisible();
  await expect(
    switcher.getByRole("button", {
      name: "Current focus project_01 repository_01",
    }),
  ).toBeDisabled();
  await switcher.getByRole("button", { name: "Close" }).click();
  await expect(switcher).toHaveCount(0);
  await page.getByRole("button", { name: "Start microphone" }).click();
  await expect(
    page.getByText("AI Gateway is not configured in the Desktop process."),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => Reflect.get(window, "__MAIA_MICROPHONE_STOPS__") as number,
      ),
    )
    .toBe(1);
  expect(
    await page.evaluate(() =>
      (Reflect.get(window, "__MAIA_BRIDGE_COMMANDS__") as string[]).toSorted(),
    ),
  ).toEqual([
    "microphone_permission",
    "node_status",
    "terminal_request",
    "terminal_request",
    "terminal_request",
    "terminal_request",
    "terminal_request",
    "voice_realtime_token",
  ]);
  expect(
    await page.evaluate(() =>
      (Reflect.get(window, "__MAIA_NATIVE_METHODS__") as string[]).toSorted(),
    ),
  ).toEqual([
    "presentation.catalog.show",
    "session.list",
    "workspace.context.show",
    "workspace.context.show",
    "workspace.context.show",
  ]);
  expect(pageErrors).toEqual([]);
});

test("@desktop-webkit lazy Realtime uses only the ephemeral token and pinned URL", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await installTauriCompatibilityBridge(page, "token");
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  await expect(page.getByText("Node ready", { exact: false })).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Coordinator navigation" })
      .getByText("MaiaOS", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Start microphone" }).click();
  await expect(page.getByText("Starting", { exact: true })).toBeVisible();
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
    await page.evaluate(() =>
      (Reflect.get(window, "__MAIA_BRIDGE_COMMANDS__") as string[]).toSorted(),
    ),
  ).toEqual([
    "microphone_permission",
    "node_status",
    "terminal_request",
    "terminal_request",
    "terminal_request",
    "terminal_request",
    "terminal_request",
    "terminal_request",
    "voice_realtime_token",
  ]);
  expect(
    await page.evaluate(() =>
      (Reflect.get(window, "__MAIA_NATIVE_METHODS__") as string[]).toSorted(),
    ),
  ).toEqual([
    "presentation.catalog.show",
    "session.list",
    "voice.orchestrator.context.show",
    "workspace.context.show",
    "workspace.context.show",
    "workspace.context.show",
  ]);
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
  await page.getByRole("button", { name: "Mute microphone" }).click();
  await expect(
    page.getByRole("button", { name: "Start microphone" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_MICROPHONE_STOPS__") as number,
    ),
  ).toBe(1);
  await page.getByRole("button", { name: "Start microphone" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (Reflect.get(window, "__MAIA_REALTIME_SOCKETS__") as unknown[])
            .length,
      ),
    )
    .toBe(2);
  const restartCommands = await page.evaluate(
    () => Reflect.get(window, "__MAIA_BRIDGE_COMMANDS__") as string[],
  );
  expect(
    restartCommands.filter((command) => command === "voice_realtime_token"),
  ).toHaveLength(2);
  expect(
    restartCommands.filter((command) => command === "terminal_request"),
  ).toHaveLength(7);
  await expect(
    page.getByRole("button", { name: "Mute microphone" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_MICROPHONE_STOPS__") as number,
    ),
  ).toBe(1);
  expect(pageErrors).toEqual([]);
});

const browserEffect = <TValue>(run: () => Promise<TValue>) =>
  Effect.tryPromise({ catch: (error) => error, try: run });

test("@desktop-webkit microphone denial retains safe startup phase", ({
  page,
}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* browserEffect(() =>
        installTauriCompatibilityBridge(page, "token"),
      );
      yield* browserEffect(() =>
        page.addInitScript(() => {
          Object.defineProperty(globalThis.navigator, "mediaDevices", {
            configurable: true,
            value: {
              getUserMedia: () =>
                Promise.reject(
                  new DOMException("PRIVATE_CAPTURE_DETAIL", "NotAllowedError"),
                ),
            },
          });
        }),
      );
      yield* browserEffect(() => page.goto("/"));
      yield* browserEffect(() =>
        page.getByRole("button", { name: "Start microphone" }).click(),
      );
      yield* browserEffect(() =>
        expect(page.getByText(/\[voice:microphone:denied\]/u)).toBeVisible(),
      );
      yield* browserEffect(() =>
        expect(page.getByText("PRIVATE_CAPTURE_DETAIL")).toHaveCount(0),
      );
      yield* browserEffect(() =>
        expect(
          page.getByRole("button", { exact: true, name: "Copy error" }),
        ).toBeVisible(),
      );
      const commands = yield* browserEffect(() =>
        page.evaluate(
          () => Reflect.get(window, "__MAIA_BRIDGE_COMMANDS__") as string[],
        ),
      );
      expect(
        commands.filter((command) => command === "voice_realtime_token"),
      ).toHaveLength(0);
    }),
  ));

test("@desktop-webkit installed Realtime SDK recovers after setup failure", ({
  page,
}) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const errors = yield* Ref.make<readonly string[]>([]);
      const recordError = (message: string) => {
        Effect.runSync(
          Ref.update(errors, (values) => [...values, message].slice(-8)),
        );
      };
      const onPageError = (error: Error) => {
        recordError(error.message);
      };
      const onConsole = (message: ConsoleMessage) => {
        if (message.type() === "error") recordError(message.text());
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          page.on("pageerror", onPageError);
          page.on("console", onConsole);
        }),
        () =>
          Effect.sync(() => {
            page.off("pageerror", onPageError);
            page.off("console", onConsole);
          }),
      );
      yield* browserEffect(() =>
        installTauriCompatibilityBridge(page, "token", 1),
      );
      yield* browserEffect(() => page.goto("/"));
      yield* browserEffect(() =>
        page.getByRole("button", { exact: true, name: "Advanced" }).click(),
      );
      yield* browserEffect(() =>
        expect(
          page
            .getByRole("navigation", { name: "Coordinator navigation" })
            .getByText("MaiaOS", { exact: true }),
        ).toBeVisible(),
      );
      yield* browserEffect(() =>
        page.getByRole("button", { name: "Start microphone" }).click(),
      );
      yield* browserEffect(() =>
        expect(
          page.getByText("Realtime voice disconnected safely."),
        ).toBeVisible(),
      );
      yield* browserEffect(() =>
        expect(
          page.getByRole("status", { name: "Voice state: Voice unavailable" }),
        ).toBeVisible(),
      );
      const failedSetup = yield* browserEffect(() =>
        page.evaluate(() => ({
          microphoneStops: Reflect.get(window, "__MAIA_MICROPHONE_STOPS__"),
          sockets: (
            Reflect.get(window, "__MAIA_REALTIME_SOCKETS__") as unknown[]
          ).length,
        })),
      );
      expect(failedSetup).toEqual({ microphoneStops: 1, sockets: 0 });
      yield* browserEffect(() =>
        page.getByRole("button", { name: "Start microphone" }).click(),
      );
      yield* browserEffect(() =>
        expect
          .poll(() =>
            page.evaluate(
              () =>
                (Reflect.get(window, "__MAIA_REALTIME_SOCKETS__") as unknown[])
                  .length,
            ),
          )
          .toBe(1),
      );
      yield* browserEffect(() =>
        expect(
          page.getByRole("button", { name: "Mute microphone" }),
        ).toBeVisible(),
      );
      const retry = yield* browserEffect(() =>
        page.evaluate(() => ({
          initialModalities: Reflect.get(
            window,
            "__MAIA_REALTIME_INITIAL_MODALITIES__",
          ) as unknown,
          tokenRequests: (
            Reflect.get(window, "__MAIA_BRIDGE_COMMANDS__") as string[]
          ).filter((command) => command === "voice_realtime_token").length,
        })),
      );
      expect(retry).toEqual({
        initialModalities: [["text"], ["text"]],
        tokenRequests: 2,
      });
      expect(yield* Ref.get(errors)).toEqual([]);
    }).pipe(Effect.scoped),
  ));

test("@desktop-webkit spoken feedback toggles preserve the Realtime session", ({
  page,
}, testInfo) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const errors = yield* Ref.make<readonly string[]>([]);
      const recordError = (message: string) => {
        Effect.runSync(
          Ref.update(errors, (values) => [...values, message].slice(-8)),
        );
      };
      const onPageError = (error: Error) => {
        recordError(error.message);
      };
      const onConsole = (message: ConsoleMessage) => {
        if (message.type() === "error") recordError(message.text());
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          page.on("pageerror", onPageError);
          page.on("console", onConsole);
        }),
        () =>
          Effect.sync(() => {
            page.off("pageerror", onPageError);
            page.off("console", onConsole);
          }),
      );
      yield* browserEffect(() =>
        installTauriCompatibilityBridge(page, "token"),
      );
      yield* browserEffect(() => page.goto("/"));
      yield* browserEffect(() =>
        page.getByRole("button", { exact: true, name: "Advanced" }).click(),
      );
      yield* browserEffect(() =>
        expect(
          page
            .getByRole("navigation", { name: "Coordinator navigation" })
            .getByText("MaiaOS", { exact: true }),
        ).toBeVisible(),
      );
      yield* browserEffect(() =>
        page.getByRole("button", { name: "Start microphone" }).click(),
      );
      yield* browserEffect(() =>
        expect
          .poll(() =>
            page.evaluate(
              () =>
                (Reflect.get(window, "__MAIA_REALTIME_SOCKETS__") as unknown[])
                  .length,
            ),
          )
          .toBe(1),
      );

      const feedback = page.getByRole("button", {
        name: "Mute spoken feedback",
      });
      yield* browserEffect(() => feedback.focus());
      yield* browserEffect(() => feedback.press("Enter"));
      yield* browserEffect(() =>
        expect(
          page.getByRole("button", { name: "Unmute spoken feedback" }),
        ).toBeVisible(),
      );
      const closes = yield* browserEffect(() =>
        page.evaluate(
          () => Reflect.get(window, "__MAIA_REALTIME_CLOSES__") as number,
        ),
      );
      expect(closes).toBe(0);
      yield* browserEffect(() =>
        expect(page.getByText("Starting", { exact: true })).toBeVisible(),
      );
      yield* browserEffect(() =>
        page
          .getByRole("button", { name: "Unmute spoken feedback" })
          .press("Enter"),
      );
      yield* browserEffect(() => expect(feedback).toBeVisible());
      yield* browserEffect(() =>
        page.screenshot({ path: testInfo.outputPath("feedback-toggle.png") }),
      );
      const state = yield* browserEffect(() =>
        page.evaluate(() => ({
          closes: Reflect.get(window, "__MAIA_REALTIME_CLOSES__") as number,
          initialModalities: Reflect.get(
            window,
            "__MAIA_REALTIME_INITIAL_MODALITIES__",
          ) as unknown,
          microphoneStops: Reflect.get(
            window,
            "__MAIA_MICROPHONE_STOPS__",
          ) as number,
          sockets: (
            Reflect.get(window, "__MAIA_REALTIME_SOCKETS__") as unknown[]
          ).length,
          tokenRequests: (
            Reflect.get(window, "__MAIA_BRIDGE_COMMANDS__") as string[]
          ).filter((command) => command === "voice_realtime_token").length,
        })),
      );
      expect(state).toEqual({
        closes: 0,
        initialModalities: [["text"]],
        microphoneStops: 0,
        sockets: 1,
        tokenRequests: 1,
      });
      expect(yield* Ref.get(errors)).toEqual([]);
    }).pipe(Effect.scoped),
  ));

test("@desktop-webkit managed voice SDK tool requires trusted confirmation and fences stale callbacks", async ({
  page,
}) => {
  await installTauriCompatibilityBridge(page, "token");
  await page.addInitScript(() =>
    Reflect.set(window, "__MAIA_MANAGED_IDLE__", true),
  );
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  await page
    .getByRole("button", { name: "Select managed session session_managed_01" })
    .click();
  await page
    .getByRole("button", { exact: true, name: "Use for voice" })
    .click();
  await page.getByRole("button", { name: "Start microphone" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (Reflect.get(window, "__MAIA_REALTIME_SOCKETS__") as unknown[])
            .length,
      ),
    )
    .toBe(1);
  await page.evaluate(() => {
    (Reflect.get(window, "__MAIA_REALTIME_OPEN__") as (index: number) => void)(
      0,
    );
    const emit = Reflect.get(window, "__MAIA_REALTIME_EVENT__") as (
      index: number,
      event: unknown,
    ) => void;
    emit(0, { session: {}, type: "session-created" });
    emit(0, {
      arguments: JSON.stringify({
        action: "ask",
        utterance: "inspect spoken repository",
      }),
      callId: "spoken_01",
      name: "maia",
      type: "function-call-arguments-done",
    });
  });
  await expect(
    page
      .getByRole("region", { name: "Managed request review" })
      .getByText("inspect spoken repository", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Confirm managed send" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.stringify(Reflect.get(window, "__MAIA_REALTIME_SENT__")),
      ),
    )
    .toContain("maia.voice-managed-preview-result/v1");
  const modelOutput = await page.evaluate(() =>
    JSON.stringify(Reflect.get(window, "__MAIA_REALTIME_SENT__")),
  );
  expect(modelOutput).toContain("awaiting-confirmation");
  expect(modelOutput).not.toContain("b".repeat(43));
  expect(modelOutput).not.toContain("inputDigest");
  expect(await page.locator("body").textContent()).not.toContain(
    "b".repeat(43),
  );
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_MANAGED_SENDS__") as number | undefined,
    ),
  ).toBeUndefined();
  await page.getByRole("button", { name: "Confirm managed send" }).click();
  await expect(
    page.getByText(
      "Queued turn turn_managed_01 · receipt receipt_managed_01. Not completed.",
    ),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_MANAGED_SENDS__") as number | undefined,
    ),
  ).toBe(1);
  await page.getByRole("button", { exact: true, name: "Check result" }).click();
  await expect(
    page.getByText("Node turn: running", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => {
    Reflect.set(window, "__MAIA_TURN_COMPLETED__", true);
    const emit = Reflect.get(window, "__MAIA_REALTIME_EVENT__") as (
      index: number,
      event: unknown,
    ) => void;
    emit(0, {
      arguments: JSON.stringify({ action: "status" }),
      callId: "spoken_status_01",
      name: "maia",
      type: "function-call-arguments-done",
    });
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.stringify(Reflect.get(window, "__MAIA_REALTIME_SENT__")),
      ),
    )
    .toContain("maia.voice-managed-status-result/v1");
  const statusOutput = await page.evaluate(() =>
    JSON.stringify(Reflect.get(window, "__MAIA_REALTIME_SENT__")),
  );
  expect(statusOutput).toContain(
    "Synthetic Node agent result: repository inspected.",
  );
  expect(statusOutput).not.toContain("b".repeat(43));
  expect(statusOutput).not.toContain("inputDigest");
  await expect(
    page.getByText("Node turn: completed", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Synthetic Node agent result: repository inspected.", {
      exact: true,
    }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_MANAGED_SENDS__") as number,
    ),
  ).toBe(1);
  await selectWorkspaceFocus(page, "project_02", "repository_02");
  await expect(
    page.getByText("No managed sessions in this project"),
  ).toBeVisible();
  await expect(
    page.getByText("Synthetic Node agent result: repository inspected.", {
      exact: true,
    }),
  ).toHaveCount(0);
  const methodsBeforeStale = await page.evaluate(
    () => Reflect.get(window, "__MAIA_NATIVE_METHODS__") as string[],
  );
  await page.evaluate(() => {
    const emit = Reflect.get(window, "__MAIA_REALTIME_EVENT__") as (
      index: number,
      event: unknown,
    ) => void;
    emit(0, {
      arguments: JSON.stringify({ action: "ask", utterance: "must not route" }),
      callId: "stale_spoken_02",
      name: "maia",
      type: "function-call-arguments-done",
    });
    // Drain the SDK's asynchronous JSON/reducer callback before negative assertions.
    return new Promise<void>((resolve) =>
      requestAnimationFrame(() => {
        resolve();
      }),
    );
  });
  await expect(
    page.getByText("No managed sessions in this project"),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        Reflect.get(window, "__MAIA_MANAGED_PREVIEWS__") as number | undefined,
    ),
  ).toBe(1);
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_MANAGED_SENDS__") as number | undefined,
    ),
  ).toBe(1);
  const methods = await page.evaluate(
    () => Reflect.get(window, "__MAIA_NATIVE_METHODS__") as string[],
  );
  expect(methods).toEqual(methodsBeforeStale);
  expect(
    methods.filter(
      (method) =>
        method.includes("relay") || method === "voice.orchestrator.call",
    ),
  ).toEqual([]);
});

test("@desktop-webkit coordinator resize preserves draft and session without dispatch", ({
  page,
}, testInfo) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.tryPromise(() =>
        installTauriCompatibilityBridge(page, "deny"),
      );
      yield* Effect.tryPromise(() =>
        page.addInitScript(() =>
          Reflect.set(window, "__MAIA_MANAGED_IDLE__", true),
        ),
      );
      yield* Effect.tryPromise(() =>
        page.setViewportSize({ height: 900, width: 1280 }),
      );
      yield* Effect.tryPromise(() => page.goto("/"));
      yield* Effect.tryPromise(() =>
        page
          .getByRole("button", {
            name: "Select managed session session_managed_01",
          })
          .click(),
      );
      const input = page.getByRole("textbox", {
        name: "Managed agent request",
      });
      const preview = page.getByRole("button", {
        exact: true,
        name: "Preview request",
      });
      const draft = "Keep this unsent synthetic request across layout changes.";
      yield* Effect.tryPromise(() => input.fill(draft));
      yield* Effect.forEach([390, 1280], (width) =>
        Effect.gen(function* () {
          yield* Effect.tryPromise(() =>
            page.setViewportSize({ height: 900, width }),
          );
          yield* Effect.tryPromise(() => expect(input).toHaveValue(draft));
          yield* Effect.tryPromise(() => expect(input).toBeFocused());
          yield* Effect.tryPromise(() => expect(preview).toBeEnabled());
          yield* Effect.tryPromise(() =>
            expect(page.getByRole("dialog")).toHaveCount(0),
          );
          yield* Effect.tryPromise(() =>
            page.screenshot({
              path: testInfo.outputPath(
                `coordinator-retained-${String(width)}.png`,
              ),
            }),
          );
        }),
      );
      const sendsBeforeReview = yield* Effect.tryPromise(() =>
        page.evaluate(
          () =>
            Reflect.get(window, "__MAIA_MANAGED_SENDS__") as number | undefined,
        ),
      );
      expect(sendsBeforeReview).toBeUndefined();
      yield* Effect.tryPromise(() => preview.click());
      yield* Effect.tryPromise(() =>
        expect(
          page.getByText("Session session_managed_01 · revision 1", {
            exact: true,
          }),
        ).toBeVisible(),
      );
      yield* Effect.tryPromise(() =>
        page.getByRole("button", { name: "Confirm managed send" }).click(),
      );
      const evidence = yield* Effect.tryPromise(() =>
        page.evaluate(() => ({
          capture: (
            Reflect.get(window, "__MAIA_BRIDGE_COMMANDS__") as string[]
          ).filter(
            (command) =>
              command === "voice_realtime_token" ||
              command === "microphone_permission",
          ),
          sends: Reflect.get(window, "__MAIA_MANAGED_SENDS__") as
            number | undefined,
        })),
      );
      expect(evidence).toEqual({ capture: [], sends: 1 });
    }),
  ));

test("@desktop-webkit compact managed text needs no microphone or advanced disclosure", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ height: 844, width: 390 });
  await installTauriCompatibilityBridge(page, "deny");
  await page.addInitScript(() =>
    Reflect.set(window, "__MAIA_MANAGED_IDLE__", true),
  );
  await page.goto("/");
  await page
    .getByRole("button", { name: "Select managed session session_managed_01" })
    .click();
  const input = page.getByRole("textbox", { name: "Managed agent request" });
  await input.focus();
  await expect(input).toBeFocused();
  await input.fill("Inspect the repository without changing files.");
  await expect(
    page.getByRole("button", { exact: true, name: "Preview request" }),
  ).toBeEnabled();
  await page.screenshot({
    fullPage: true,
    path: testInfo.outputPath("managed-text-compact.png"),
  });
  expect(
    await page.evaluate(() =>
      (Reflect.get(window, "__MAIA_BRIDGE_COMMANDS__") as string[]).filter(
        (command) =>
          command === "voice_realtime_token" ||
          command === "microphone_permission",
      ),
    ),
  ).toEqual([]);
});

test("@desktop-webkit managed text preview requires explicit confirmation and shows queued receipt", async ({
  page,
}, testInfo) => {
  await installTauriCompatibilityBridge(page, "deny");
  await page.addInitScript(() =>
    Reflect.set(window, "__MAIA_MANAGED_IDLE__", true),
  );
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  await page
    .getByRole("button", { name: "Select managed session session_managed_01" })
    .click();
  const input = page.getByRole("textbox", { name: "Managed agent request" });
  await page
    .getByRole("button", { exact: true, name: "Hide advanced" })
    .click();
  await input.focus();
  await expect(input).toBeFocused();
  await input.fill("  inspect repository  ");
  await page.screenshot({
    fullPage: true,
    path: testInfo.outputPath("managed-text-wide.png"),
  });
  await page
    .getByRole("button", { exact: true, name: "Preview request" })
    .click();
  await expect(
    page.getByText("Session session_managed_01 · revision 1", { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Managed request review" })
      .getByText("inspect repository", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Confirmation expires 2099-08-10T00:00:00.000Z"),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_MANAGED_SENDS__") as number | undefined,
    ),
  ).toBeUndefined();
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  await page.getByRole("button", { name: "Hide advanced" }).click();
  await expect(
    page.getByRole("button", { name: "Confirm managed send" }),
  ).toBeVisible();
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  await input.fill("inspect again");
  await expect(
    page.getByRole("button", { name: "Confirm managed send" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { exact: true, name: "Preview request" })
    .click();
  await page.getByRole("button", { name: "Cancel managed request" }).click();
  await expect(
    page.getByRole("button", { name: "Confirm managed send" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { exact: true, name: "Preview request" })
    .click();
  await page.getByRole("button", { name: "Confirm managed send" }).click();
  await expect(
    page.getByText(
      "Queued turn turn_managed_01 · receipt receipt_managed_01. Not completed.",
    ),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_MANAGED_SENDS__") as number | undefined,
    ),
  ).toBe(1);
});

test("@desktop-webkit uncertain managed confirmation heals only through retained receipt", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await installTauriCompatibilityBridge(page, "deny");
  await page.addInitScript(() => {
    Reflect.set(window, "__MAIA_MANAGED_IDLE__", true);
    Reflect.set(window, "__MAIA_MANAGED_LOST_RESPONSE__", true);
  });
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  await page
    .getByRole("button", { name: "Select managed session session_managed_01" })
    .click();
  await page
    .getByRole("textbox", { name: "Managed agent request" })
    .fill("inspect repository");
  await page
    .getByRole("button", { exact: true, name: "Preview request" })
    .click();
  await page.getByRole("button", { name: "Confirm managed send" }).click();
  await expect(
    page.getByRole("button", { name: "Confirm managed send" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { exact: true, name: "Check receipt" })
    .click();
  await expect(
    page.getByText(
      "Queued turn turn_managed_01 · receipt receipt_managed_01. Not completed.",
    ),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_MANAGED_SENDS__") as number,
    ),
  ).toBe(1);
  expect(errors).toEqual([]);
});

test("@desktop-webkit managed session selection is explicit and fences failed and stale reads", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await installTauriCompatibilityBridge(page, "deny");
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  await expect(
    page.getByText("Select a managed session", { exact: true }),
  ).toBeVisible();
  const target = page.getByRole("button", {
    name: "Select managed session session_managed_01",
  });
  await target.click();
  await expect(
    page.getByText("Selected: session_managed_01 · running · revision 1", {
      exact: true,
    }),
  ).toBeVisible();
  await page.evaluate(() => Reflect.set(window, "__MAIA_MANAGED_FAIL__", true));
  await page.getByRole("button", { name: "Refresh managed sessions" }).click();
  await expect(
    page.getByText("Managed sessions could not be loaded. Refresh to retry."),
  ).toBeVisible();
  await expect(page.getByText(/^Selected:/)).toHaveCount(0);
  await page.evaluate(() =>
    Reflect.set(window, "__MAIA_MANAGED_FAIL__", false),
  );
  await page.getByRole("button", { name: "Refresh managed sessions" }).click();
  await expect(
    page.getByText("Select a managed session", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => Reflect.set(window, "__MAIA_MANAGED_HOLD__", true));
  await target.click();
  await expect
    .poll(() =>
      page.evaluate(
        () => typeof Reflect.get(window, "__MAIA_MANAGED_RELEASE__"),
      ),
    )
    .toBe("function");
  await selectWorkspaceFocus(page, "project_02", "repository_02");
  await expect(
    page.getByText("No managed sessions in this project"),
  ).toBeVisible();
  await page.evaluate(() => {
    (Reflect.get(window, "__MAIA_MANAGED_RELEASE__") as () => void)();
  });
  await expect(page.getByText(/^Selected:/)).toHaveCount(0);
  await selectWorkspaceFocus(page, "project_01", "repository_01");
  await expect(
    page.getByText("Select a managed session", { exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("@desktop-webkit Workspace transitions fence active voice authority", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await installTauriCompatibilityBridge(page, "token");
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Advanced" }).click();
  await expect(
    page.getByRole("button", {
      name: "Repository ID: repository_01; Project ID: project_01, current focus",
    }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Start microphone" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (Reflect.get(window, "__MAIA_REALTIME_SOCKETS__") as unknown[])
            .length,
      ),
    )
    .toBe(1);
  await selectWorkspaceFocus(page, "project_02", "repository_02");
  await expect(
    page.getByRole("button", { name: "Start microphone" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_MICROPHONE_STOPS__") as number,
    ),
  ).toBe(1);

  await page.getByRole("button", { name: "Start microphone" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (Reflect.get(window, "__MAIA_REALTIME_SOCKETS__") as unknown[])
            .length,
      ),
    )
    .toBe(2);
  await selectWorkspaceFocus(page, "project_01", "repository_01");
  await expect(
    page.getByRole("button", { name: "Start microphone" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_MICROPHONE_STOPS__") as number,
    ),
  ).toBe(2);

  await page.getByRole("button", { name: "Start microphone" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (Reflect.get(window, "__MAIA_REALTIME_SOCKETS__") as unknown[])
            .length,
      ),
    )
    .toBe(3);
  expect(
    await page.evaluate(
      () => Reflect.get(window, "__MAIA_ORCHESTRATOR_SCOPES__") as string[],
    ),
  ).toEqual(["1", "2", "3"]);
  await expect
    .poll(() =>
      page.evaluate(
        () => Reflect.get(window, "__MAIA_REALTIME_CLOSES__") as number,
      ),
    )
    .toBe(2);
  await page.getByRole("button", { name: "Mute microphone" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        closes: Reflect.get(window, "__MAIA_REALTIME_CLOSES__") as number,
        stops: Reflect.get(window, "__MAIA_MICROPHONE_STOPS__") as number,
      })),
    )
    .toEqual({ closes: 3, stops: 3 });
  expect(pageErrors).toEqual([]);
});
