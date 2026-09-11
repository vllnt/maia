import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

import { expect, test } from "@playwright/test";
import { Deferred, Effect, Semaphore } from "effect";

test.use({ screenshot: "off", trace: "off", video: "off" });
process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";

const RESPONSE_PREFIX = "MAIA_LIVE_RESPONSE:";

const settleChild = (owned: ChildProcess) =>
  Effect.tryPromise({
    catch: (error) =>
      error instanceof Error
        ? error
        : new Error("Native fixture cleanup failed"),
    try: () =>
      new Promise<void>((resolveChild, reject) => {
        let settled = false;
        const finish = (error?: Error) => {
          if (settled) return;
          settled = true;
          if (error) reject(error);
          else resolveChild();
        };
        owned.once("exit", () => {
          finish();
        });
        try {
          owned.stdin.end();
        } catch {
          // Stdin can already have ended.
        }
        if (owned.exitCode === null && owned.signalCode === null) owned.kill();
        setTimeout(() => {
          if (owned.exitCode !== null || owned.signalCode !== null) finish();
          else finish(new Error("Native fixture did not exit"));
        }, 2000);
      }),
  });

// Explicit paid gate. No capture, trace, screenshot, token, or transcript artifacts.
test("@desktop-webkit live Node and Gateway return greeting audio", ({
  page,
}) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        test.skip(
          process.env.MAIA_LIVE_VOICE !== "1",
          "explicit live authorization only",
        );
        test.setTimeout(120_000);
        process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
        const child = yield* Effect.acquireRelease(
          Effect.sync(() =>
            spawn(
              process.env.MAIA_LIVE_NATIVE_TEST_BINARY ??
                "missing-native-test-binary",
              [
                "terminal_bridge::live_voice_fixture::renderer_uses_real_native_adapters",
                "--ignored",
                "--exact",
                "--nocapture",
              ],
              {
                cwd: resolve("../desktop"),
                stdio: ["pipe", "pipe", "ignore"],
              },
            ),
          ),
          settleChild,
        );
        yield* Effect.addFinalizer(() =>
          Effect.tryPromise(() =>
            page.evaluate(() => ({
              startupCode: /\[voice:[a-z-]+:[a-z_]+\]/u.exec(
                document.body.textContent ?? "",
              )?.[0],
              transport: Reflect.get(
                window,
                "__LIVE_VOICE_EVIDENCE__",
              ) as unknown,
              voiceState: document
                .querySelector('[role="status"][aria-label^="Voice state:"]')
                ?.getAttribute("aria-label"),
            })),
          ).pipe(
            Effect.timeout("2 seconds"),
            Effect.tap((metadata) =>
              Effect.sync(() => {
                console.info("Live voice bounded metadata", metadata);
              }),
            ),
            Effect.ignore,
            Effect.ensuring(
              Effect.tryPromise(() => page.close()).pipe(
                Effect.timeout("2 seconds"),
                Effect.ignore,
              ),
            ),
          ),
        );
        const semaphore = Semaphore.makeUnsafe(1);
        let pending: Deferred.Deferred<unknown, Error> | undefined;
        let fixtureError: Error | undefined;
        let buffered = "";
        const failFixture = (error: Error) => {
          fixtureError ??= error;
          if (pending) Effect.runSync(Deferred.fail(pending, error));
        };
        child.stdout.on("data", (chunk: Buffer) => {
          buffered += chunk.toString("utf8");
          if (buffered.length > 65_536) {
            failFixture(new Error("Native fixture output bound"));
            child.kill();
            return;
          }
          const lines = buffered.split("\n");
          buffered = lines.pop() ?? "";
          lines.forEach((line) => {
            const start = line.indexOf(RESPONSE_PREFIX);
            if (start < 0 || !pending) return;
            try {
              Effect.runSync(
                Deferred.succeed(
                  pending,
                  JSON.parse(
                    line.slice(start + RESPONSE_PREFIX.length),
                  ) as unknown,
                ),
              );
            } catch {
              failFixture(new Error("Invalid native fixture response"));
            }
          });
        });
        child.on("exit", (code) => {
          console.info("Native fixture exit", code);
          failFixture(new Error("Native fixture exited"));
        });
        child.on("error", () => {
          failFixture(new Error("Native fixture unavailable"));
        });
        child.stdin.on("error", () => {
          failFixture(new Error("Native fixture stdin closed"));
        });
        yield* Effect.tryPromise(() =>
          page.exposeFunction(
            "nativeLiveInvoke",
            (command: string, parameters: unknown) =>
              Effect.runPromise(
                semaphore.withPermit(
                  Effect.gen(function* () {
                    console.info("Native fixture command", command);
                    if (command === "terminal_cancel") return true;
                    if (fixtureError) return yield* Effect.fail(fixtureError);
                    pending = yield* Deferred.make<unknown, Error>();
                    child.stdin.write(
                      `${JSON.stringify({ command, parameters })}\n`,
                    );
                    return yield* Deferred.await(pending).pipe(
                      Effect.timeout("60 seconds"),
                    );
                  }),
                ),
              ),
          ),
        );
        yield* Effect.tryPromise(() =>
          page.addInitScript(() => {
            Reflect.set(window, "__TAURI_INTERNALS__", {
              invoke: Reflect.get(window, "nativeLiveInvoke"),
            });
            type LiveEvidence = {
              audioFrames: number;
              errors: string[];
              responseRequested: number;
              sessionUpdated: number;
              socketClosed: boolean;
              socketOpened: boolean;
              sockets: number;
              textFrames: number;
              types: string[];
            };
            const recordType = (evidence: LiveEvidence, type: string) => {
              if (evidence.types.length < 16 && !evidence.types.includes(type))
                evidence.types.push(type.slice(0, 64));
            };
            Reflect.set(window, "__LIVE_VOICE_EVIDENCE__", {
              audioFrames: 0,
              errors: [],
              responseRequested: 0,
              sessionUpdated: 0,
              socketClosed: false,
              socketOpened: false,
              sockets: 0,
              textFrames: 0,
              types: [],
            });
            const nativeSocket = WebSocket;
            class ObservedSocket extends nativeSocket {
              send(data: ArrayBuffer | ArrayBufferView | Blob | string): void {
                let event: undefined | { type?: string };
                if (typeof data === "string") {
                  try {
                    event = JSON.parse(data) as { type?: string };
                  } catch {
                    event = undefined;
                  }
                }
                const evidence = Reflect.get(
                  window,
                  "__LIVE_VOICE_EVIDENCE__",
                ) as LiveEvidence;
                if (typeof event?.type === "string")
                  recordType(evidence, event.type);
                if (
                  event?.type === "response.create" ||
                  event?.type === "response-create"
                )
                  evidence.responseRequested += 1;
                super.send(data);
              }
              constructor(url: string | URL, protocols?: string | string[]) {
                super(url, protocols);
                const evidence = Reflect.get(
                  window,
                  "__LIVE_VOICE_EVIDENCE__",
                ) as LiveEvidence;
                evidence.sockets += 1;
                this.addEventListener("open", () => {
                  evidence.socketOpened = true;
                });
                this.addEventListener("close", () => {
                  evidence.socketClosed = true;
                });
                this.addEventListener("error", () => {
                  if (evidence.errors.length < 4)
                    evidence.errors.push("socket_error");
                });
                this.addEventListener(
                  "message",
                  (event: MessageEvent<string>) => {
                    let message:
                      | undefined
                      | {
                          error?: { code?: string };
                          type?: string;
                        };
                    if (typeof event.data === "string") {
                      try {
                        message = JSON.parse(event.data) as {
                          error?: { code?: string };
                          type?: string;
                        };
                      } catch {
                        message = undefined;
                      }
                    }
                    if (typeof message?.type === "string")
                      recordType(evidence, message.type);
                    if (
                      message?.type === "response.output_audio.delta" ||
                      message?.type === "response.audio.delta" ||
                      message?.type === "audio-delta"
                    )
                      evidence.audioFrames += 1;
                    if (
                      message?.type ===
                        "response.output_audio_transcript.delta" ||
                      message?.type === "response.audio_transcript.delta" ||
                      message?.type === "response.output_text.delta" ||
                      message?.type === "audio-transcript-delta" ||
                      message?.type === "text-delta"
                    )
                      evidence.textFrames += 1;
                    if (
                      message?.type === "session.updated" ||
                      message?.type === "session-updated"
                    )
                      evidence.sessionUpdated += 1;
                    if (message?.type === "error" && evidence.errors.length < 4)
                      evidence.errors.push(
                        message.error?.code?.slice(0, 64) ?? "provider_error",
                      );
                  },
                );
              }
            }
            Reflect.set(window, "WebSocket", ObservedSocket);
            // Inert microphone source; SDK playback uses the real Web Audio boundary.
            Object.defineProperty(navigator, "mediaDevices", {
              configurable: true,
              value: {
                getUserMedia: () => {
                  const audio = new AudioContext();
                  const destination = audio.createMediaStreamDestination();
                  destination.stream.getTracks().forEach((track) => {
                    const stop = track.stop.bind(track);
                    track.stop = () => {
                      stop();
                      void audio.close();
                    };
                  });
                  return Promise.resolve(destination.stream);
                },
              },
            });
          }),
        );
        yield* Effect.tryPromise(() => page.goto("/"));
        yield* Effect.tryPromise(() =>
          expect(
            page.getByRole("button", { name: "Start microphone" }),
          ).toBeVisible({ timeout: 60_000 }),
        );
        yield* Effect.tryPromise(() =>
          page.getByRole("button", { name: "Start microphone" }).click(),
        );
        yield* Effect.tryPromise(() =>
          expect
            .poll(
              () =>
                page.evaluate(() => {
                  const evidence = Reflect.get(
                    window,
                    "__LIVE_VOICE_EVIDENCE__",
                  ) as {
                    audioFrames: number;
                    errors: string[];
                    textFrames: number;
                  };
                  if (evidence.errors.length > 0) return "provider_error";
                  return evidence.audioFrames > 0 && evidence.textFrames > 0
                    ? "response"
                    : "pending";
                }),
              { timeout: 30_000 },
            )
            .toBe("response"),
        );
        const evidence = yield* Effect.tryPromise(() =>
          page.evaluate(
            () =>
              Reflect.get(window, "__LIVE_VOICE_EVIDENCE__") as {
                audioFrames: number;
                errors: string[];
                sockets: number;
                textFrames: number;
              },
          ),
        );
        expect(evidence.sockets).toBe(1);
        expect(evidence.errors).toEqual([]);
        console.info("Live Node/Gateway metadata", evidence);
        yield* Effect.tryPromise(() =>
          page.getByRole("button", { name: "Mute microphone" }).click(),
        );
      }),
    ).pipe(Effect.timeout("110 seconds")),
  ));
