/* eslint-disable max-lines-per-function -- Bounded mounted selector and its scope-owned Effect runtime stay together. */
import { useCallback, useEffect, useRef, useState } from "react";

import type { VoiceOrchestratorContext } from "@maiaos/client-core/single-session";
import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { Text, View } from "@tamagui/core";
import { Effect, Layer, ManagedRuntime } from "effect";

import {
  createPlatformManagedSessionReads,
  createPlatformManagedTurnService,
} from "../../platform/platform-managed-session";
import { Button } from "../../ui/atoms/button";
import { ScrollSurface } from "../../ui/atoms/scroll-surface";
import { semanticLabelProps } from "../../ui/atoms/semantic-accessibility";
import { TextField } from "../../ui/atoms/text-field";

import type { GatewayRealtimeSessionProps } from "./gateway-realtime-session.types";
import {
  makeManagedSessionSelection,
  type ManagedSessionSelection,
  ManagedSessionService,
} from "./managed-session-selection";
import {
  makeManagedTurnController,
  ManagedTurnService,
  type ManagedTurnState,
} from "./managed-turn-controller";
import { makeManagedVoiceRoute } from "./managed-voice-route";
import type { VoiceSessionStyles } from "./voice-session-styles";

export function useManagedSessionSelection(scope?: WorkspaceScope) {
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const voiceCapture =
    useRef<GatewayRealtimeSessionProps["captureManagedVoice"]>(undefined);
  const captureVoice = useCallback(
    (context: VoiceOrchestratorContext) =>
      voiceCapture.current?.(context) ??
      Object.assign(() => Effect.fail("Managed voice unavailable"), {
        revoke: () => {
          /* No admitted route exists. */
        },
      }),
    [],
  );
  const [state, setState] = useState<ManagedSessionSelection>();
  const [turn, setTurn] = useState<ManagedTurnState>({
    status: "idle",
    text: "",
  });
  const turnActions = useRef<
    | undefined
    | {
        cancel: () => void;
        checkResult: () => void;
        confirm: () => void;
        edit: (text: string) => void;
        newRequest: () => void;
        preview: () => void;
      }
  >(undefined);
  const actions = useRef<
    undefined | { refresh: () => void; select: (id: string) => void }
  >(undefined);
  useEffect(() => {
    if (scope === undefined) return;
    const reads = createPlatformManagedSessionReads(scope);
    if (reads === undefined) return;
    const service = createPlatformManagedTurnService(scope);
    const turnController = makeManagedTurnController(setTurn);
    const turnRuntime =
      service === undefined
        ? undefined
        : ManagedRuntime.make(Layer.succeed(ManagedTurnService, service));
    voiceCapture.current =
      service === undefined
        ? undefined
        : (context) => {
            const route = makeManagedVoiceRoute(turnController, context);
            return Object.assign(
              (raw: unknown) =>
                route(raw).pipe(
                  Effect.provide(Layer.succeed(ManagedTurnService, service)),
                ),
              { revoke: route.revoke },
            );
          };
    turnActions.current =
      turnRuntime === undefined
        ? undefined
        : {
            cancel: () => {
              turnRuntime.runFork(turnController.cancel());
            },
            checkResult: () => {
              turnRuntime.runFork(turnController.checkResult());
            },
            confirm: () => {
              turnRuntime.runFork(turnController.confirm());
            },
            edit: (text) => {
              turnRuntime.runFork(turnController.edit(text));
            },
            newRequest: () => {
              turnRuntime.runFork(turnController.newRequest());
            },
            preview: () => {
              turnRuntime.runFork(turnController.preview());
            },
          };
    const runtime = ManagedRuntime.make(
      Layer.succeed(ManagedSessionService, reads),
    );
    const selection = makeManagedSessionSelection((next) => {
      setState(next);
      Effect.runSync(turnController.select(next.selected));
    });
    actions.current = {
      refresh: () => {
        runtime.runFork(selection.refresh());
      },
      select: (id) => {
        runtime.runFork(selection.select(id));
      },
    };
    runtime.runFork(selection.refresh());
    return () => {
      actions.current = undefined;
      selection.dispose();
      turnController.dispose();
      voiceCapture.current = undefined;
      turnActions.current = undefined;
      void turnRuntime?.dispose();
      void runtime.dispose();
    };
  }, [scope]);
  return {
    cancel: () => turnActions.current?.cancel(),
    captureVoice: voiceEnabled ? captureVoice : undefined,
    checkResult: () => turnActions.current?.checkResult(),
    confirm: () => turnActions.current?.confirm(),
    edit: (text: string) => turnActions.current?.edit(text),
    newRequest: () => turnActions.current?.newRequest(),
    preview: () => turnActions.current?.preview(),
    refresh: () => actions.current?.refresh(),
    select: (id: string) => actions.current?.select(id),
    setVoiceEnabled,
    state,
    turn,
    voiceEnabled,
  };
}

export function ManagedSessionSelector({
  managed,
  styles,
  voiceActive,
}: {
  readonly managed: ReturnType<typeof useManagedSessionSelection>;
  readonly styles: VoiceSessionStyles;
  readonly voiceActive: boolean;
}) {
  const {
    cancel,
    checkResult,
    confirm,
    edit,
    newRequest,
    preview,
    refresh,
    select,
    setVoiceEnabled,
    state,
    turn,
    voiceEnabled,
  } = managed;
  return (
    <View style={styles.managedConversation}>
      <Text style={styles.workspaceContextTitle}>Message a Maia Agent</Text>
      <Text style={styles.workspaceContextDetail}>
        Select an idle Node session for a reviewed text request
      </Text>
      <Text role="status" style={styles.workspaceContextDetail}>
        {state === undefined
          ? "Managed text unavailable on this platform"
          : state.status === "loading"
            ? "Loading managed sessions…"
            : state.status === "error"
              ? "Managed sessions could not be loaded. Refresh to retry."
              : state.items.length === 0
                ? "No managed sessions in this project"
                : state.selected === undefined
                  ? "Select a managed session"
                  : `Selected: ${state.selected.id} · ${state.selected.state} · revision ${state.selected.revision}`}
      </Text>
      {state === undefined ? null : (
        <>
          <ScrollSurface
            accessibilityLabel="Managed sessions"
            style={{ maxHeight: 96 }}
          >
            {state.items.map((session) => (
              <Button
                accessibilityLabel={`Select managed session ${session.id}`}
                disabled={state.status === "loading"}
                key={session.id}
                onPress={() => select(session.id)}
              >
                {session.id} · {session.state}
              </Button>
            ))}
          </ScrollSurface>
          <Button disabled={state.status === "loading"} onPress={refresh}>
            Refresh managed sessions
          </Button>
        </>
      )}
      {state?.selected === undefined ? null : (
        <View>
          <TextField
            accessibilityLabel="Managed agent request"
            editable={
              state.selected.state === "idle" &&
              turn.status !== "sending" &&
              !turn.submission
            }
            maxLength={8000}
            multiline
            onChangeText={edit}
            placeholder="Text request to selected managed session"
            style={styles.managedInput}
            value={turn.text}
          />
          <Button
            disabled={
              state.selected.state !== "idle" ||
              !turn.text.trim() ||
              turn.status !== "idle"
            }
            onPress={preview}
          >
            Preview request
          </Button>
          {turn.summary === undefined ? null : (
            <View
              {...semanticLabelProps("Managed request review")}
              role="region"
            >
              <Text style={styles.workspaceContextDetail}>
                {`Session ${turn.summary.sessionId} · revision ${turn.summary.revision}`}
              </Text>
              <Text style={styles.workspaceContextDetail}>
                {turn.summary.text}
              </Text>
              <Text style={styles.workspaceContextDetail}>
                {`Confirmation expires ${turn.summary.expiresAt}`}
              </Text>
              <Button disabled={turn.status !== "review"} onPress={confirm}>
                Confirm managed send
              </Button>
            </View>
          )}
          <Button
            disabled={turn.status === "sending" || !!turn.submission}
            onPress={cancel}
          >
            Cancel managed request
          </Button>
          {turn.submission ? (
            <View>
              <Button
                disabled={
                  turn.status === "sending" || state.selected.state !== "idle"
                }
                onPress={newRequest}
              >
                New managed request
              </Button>
              <Text style={styles.workspaceContextDetail}>
                Refresh managed sessions before a new request. An uncertain send
                is not retried.
              </Text>
              <Button
                disabled={
                  (!turn.submission.turnId && turn.status !== "uncertain") ||
                  turn.submission.sessionId !== state.selected.id ||
                  turn.resultRead === "loading"
                }
                onPress={checkResult}
              >
                {turn.status === "uncertain" ? "Check receipt" : "Check result"}
              </Button>
              <Text role="status" style={styles.workspaceContextDetail}>
                {turn.resultRead === "loading"
                  ? "Checking Node result…"
                  : turn.resultRead === "unknown"
                    ? "Result unavailable; current state unknown. Submission receipt retained. Check result again manually."
                    : turn.result
                      ? `Node turn: ${turn.result.phase}${turn.result.reason ? ` · ${turn.result.reason}` : ""}`
                      : ""}
              </Text>
              {turn.result?.text === undefined ? null : (
                <ScrollSurface
                  accessibilityLabel="Managed agent result"
                  style={{ maxHeight: 240 }}
                >
                  <Text style={styles.workspaceContextDetail}>
                    {turn.result.text || "Node returned an empty response."}
                  </Text>
                </ScrollSurface>
              )}
            </View>
          ) : null}
          <Text role="status" style={styles.workspaceContextDetail}>
            {turn.status === "queued"
              ? `Queued turn ${turn.turnId} · receipt ${turn.receiptId}. Not completed.`
              : turn.status === "uncertain"
                ? "Send outcome uncertain. Check receipt is read-only; no matching receipt does not make resending safe."
                : turn.status === "error"
                  ? "Preview unavailable. Cancel or edit to review again."
                  : turn.status === "previewing"
                    ? "Preparing managed request…"
                    : turn.status === "sending"
                      ? "Sending managed request…"
                      : ""}
          </Text>
        </View>
      )}
      {state?.selected === undefined ? null : (
        <View>
          <Text style={styles.workspaceContextDetail}>
            Optional voice destination:{" "}
            {voiceEnabled
              ? "Managed Maia Agent"
              : "External Pi Relay (review only)"}
            . Choose before connecting; reconnect after changing targets.
          </Text>
          <Button
            disabled={
              voiceActive || (!voiceEnabled && state.selected.state !== "idle")
            }
            onPress={() => {
              setVoiceEnabled(!voiceEnabled);
            }}
          >
            {voiceEnabled ? "Use External Pi Relay for voice" : "Use for voice"}
          </Button>
        </View>
      )}
    </View>
  );
}
