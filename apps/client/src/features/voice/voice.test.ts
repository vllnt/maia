import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { Effect } from "effect";

const source = (relativePath: string) =>
  Effect.tryPromise(() =>
    readFile(new URL(relativePath, import.meta.url), "utf8"),
  );

void test("shared voice behavior delegates capture to platform Effect adapters", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const [controller, nativeCapture, webCapture] = yield* Effect.all(
        [
          source("./cockpit/use-controller.ts"),
          source("../../platform/voice-input.ts"),
          source("../../platform/voice-input.web.ts"),
        ],
        { concurrency: 3 },
      );

      assert.match(controller, /yield\* VoiceInput/u);
      assert.match(controller, /runVoiceInputEffect/u);
      assert.doesNotMatch(controller, /navigator|mediaDevices|getUserMedia/u);
      assert.match(nativeCapture, /Effect\.fail/u);
      assert.match(nativeCapture, /Layer\.succeed/u);
      assert.match(nativeCapture, /forkEffect\(\s*Effect\.provideService/u);
      assert.match(nativeCapture, /VoiceInputCaptureError\("unavailable"\)/u);
      assert.match(webCapture, /Effect\.tryPromise/u);
      assert.match(webCapture, /Layer\.succeed/u);
      assert.match(webCapture, /forkEffect\(\s*Effect\.provideService/u);
      assert.match(webCapture, /mediaDevices\.getUserMedia/u);
      assert.match(webCapture, /requestDesktopMicrophonePermission\(\)/u);
      assert.doesNotMatch(webCapture, /@tauri-apps|microphone_permission/u);
    }),
  ));

void test("web Realtime owns one official SDK session per admitted activation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const [nativeGateway, sdkSession, supervisor, webGateway] =
        yield* Effect.all(
          [
            source("./connection/gateway-session.tsx"),
            source("./connection/sdk-session.ts"),
            source("./connection/supervisor.ts"),
            source("./connection/gateway-session.web.tsx"),
          ],
          { concurrency: 4 },
        );

      assert.match(nativeGateway, /useEffect\(onError/u);
      assert.doesNotMatch(
        nativeGateway,
        /@ai-sdk\/(?:gateway|react)|from "ai"/u,
      );
      assert.match(sdkSession, /Experimental_AbstractRealtimeSession/u);
      assert.match(
        sdkSession,
        /class RealtimeSdkSession extends AbstractRealtimeSession/u,
      );
      assert.match(webGateway, /yield\* RealtimeSdkSessionFactory/u);
      assert.match(
        webGateway,
        /Effect\.provide\(RealtimeSdkSessionFactory\.layer\)/u,
      );
      assert.match(sdkSession, /Layer\.succeed/u);
      assert.match(
        webGateway,
        /makeRealtimeConnectionSupervisor<RealtimeSdkSession>/u,
      );
      assert.match(webGateway, /supervisor\.getCurrent\(\) === session/u);
      assert.doesNotMatch(webGateway, /experimental_useRealtime|realtimeRef/u);
      assert.match(supervisor, /semaphore\.withPermit/u);
      assert.match(supervisor, /Effect\.scoped\(ownPermit/u);
      assert.match(supervisor, /Effect\.addFinalizer/u);
      assert.match(supervisor, /Effect\.uninterruptible/u);
      assert.doesNotMatch(supervisor, /WebSocket|\.finally/u);
    }),
  ));

void test("feedback updates preserve SDK constructor identity", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const webGateway = yield* source("./connection/gateway-session.web.tsx");
      // Memoize initial SDK configuration by Node context, not feedback.
      assert.match(
        webGateway,
        /useMemo\(\s*\(\) => makeSessionConfig\(\{ feedbackMuted: true, orchestratorContext \}\),\s*\[orchestratorContext\],?\s*\)/u,
      );
      const hook = (name: string) => {
        const match = new RegExp(`const ${name} = [\\s\\S]*?\\n\\};`, "u").exec(
          webGateway,
        );
        assert.ok(match, `${name} must retain its lifecycle boundary`);
        return match[0];
      };
      const connection = hook("useConnection");
      assert.match(
        connection,
        /useInitialSessionConfig\(props\.orchestratorContext\)/u,
      );
      assert.match(connection, /useEffect\(/u);
      assert.match(connection, /activateConnection\(/u);
      assert.doesNotMatch(connection, /feedbackMuted/u);
      const connectionDependencies = /\[([^\]]*)\],\s*\);/u.exec(connection);
      assert.ok(connectionDependencies);
      assert.doesNotMatch(
        connectionDependencies[1] ?? "",
        /\bprops\b|feedbackMuted/u,
      );

      const capture = hook("useAudioCapture");
      assert.match(capture, /session\.startAudioCapture\(stream\)/u);
      assert.match(capture, /session\.stopAudioCapture\(\)/u);
      assert.doesNotMatch(capture, /feedbackMuted/u);
      assert.match(
        capture,
        /\[callbacks, props\.listening, props\.stream, session, status, supervisor\]/u,
      );

      const feedback = hook("useFeedbackMode");
      assert.match(feedback, /useEffect\(/u);
      assert.match(feedback, /session\.sendSessionUpdate\(/u);
      assert.match(feedback, /config: makeSessionConfig\(props\)/u);
      assert.match(feedback, /\[props, session, status, supervisor\]/u);
      assert.match(
        feedback,
        /if \(props\.feedbackMuted\) session\.stopPlayback\(\)/u,
      );
      assert.doesNotMatch(
        feedback,
        /activateConnection|startAudioCapture|stopAudioCapture/u,
      );
    }),
  ));
