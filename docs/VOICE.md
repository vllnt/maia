# Realtime voice plan

Status: proposed design. Voice is implemented after the CLI, server, and first Pi worker vertical slice.

## Goal

Voice is a realtime input/output adapter over the same Maia operation registry as CLI, SDK, and HTTP. It is not a conversational shortcut around authorization.

The first voice surface is intentionally simple:

```bash
maia voice start --mode push-to-talk --open
```

The CLI starts or connects to the local server and opens a minimal browser surface. Browser WebRTC gives a fast voice slice before Tauri or Expo exists. Desktop then reuses the browser path; mobile adds its native WebRTC adapter last.

## Cloud realtime path

```text
Browser/Tauri/Expo microphone
          |
          | WebRTC audio + data channel
          v
OpenAI Realtime call
          ^
          | server-created call + sideband control
          |
Maia server on Host22
          |
 generated operation tools -> preview/confirm/apply/receipt
```

1. Client authenticates to Maia and executes `voice.start`.
2. Client creates a WebRTC offer and sends SDP to `/v1/voice/sessions/{id}/webrtc`.
3. Maia creates the OpenAI Realtime call server-side and returns the SDP answer.
4. Maia owns the provider credential, session instructions, allowed tools, and sideband control.
5. The model may select only generated Maia operation tools.
6. Queries execute normally. Consequential tools return a preview, which Maia reads back and displays.
7. Explicit confirmation submits the bound preview digest. Maia applies and returns a receipt.
8. Barge-in sends Realtime cancellation and output-audio clear events, while `voice.interrupt` remains available independently.

OpenAI Realtime currently supports low-latency WebRTC call creation from an SDP offer and server-controlled session configuration. The implementation must follow the current official API at build time rather than freeze examples from this document.

## Isomorphic example

Spoken:

> “Create a task in MaiaOS called Implement factory list.”

Normalized operation:

```json
{
  "operationId": "task.create",
  "input": {
    "factoryId": "fac_maiaos",
    "title": "Implement factory list"
  }
}
```

Equivalent CLI:

```bash
maia task create --factory fac_maiaos --title "Implement factory list"
```

Equivalent API:

```text
POST /v1/operations/task.create/preview
```

The model does not generate a shell command or call a voice-specific mutation.

## Voice modes

| Mode | Initial support | Behavior |
| --- | --- | --- |
| Push-to-talk | required | User explicitly opens/closes each audio turn. |
| Server/semantic VAD | after push-to-talk | Provider detects turn boundaries; visual microphone state is always shown. |
| Wake word | deferred | Local, opt-in, no cloud audio before activation. |
| Background mobile | deferred | Only with explicit OS permission and persistent indicator. |
| Local STT/TTS | later | Host22 provider behind the same `VoiceProvider` interface. |

Push-to-talk is the first mutation-capable mode because it gives the clearest intent and privacy boundary.

## Confirmation grammar

- Queries need no confirmation.
- Session actions such as starting/stopping voice return a receipt but need no second step.
- Consequential commands always produce an exact preview.
- Maia asks: operation, exact targets, important parameters, policy/budget effect, and short digest.
- Accepted confirmation must refer to the active preview: “Confirm preview 7F2A.”
- “Yes” is accepted only when exactly one visible, unexpired preview is awaiting this actor in this voice session.
- Any target, revision, policy, or input change invalidates the preview.
- Broad phrases such as “stop everything” produce a scoped plan and target list; they never directly execute.

## Emergency controls

- “Hold the fleet” maps to `fleet.hold`: stop new admission, preserve active work.
- “Interrupt run `<id>`” maps to exact `run.interrupt` and still receives a concise confirmation.
- A physical UI interrupt button immediately stops audio generation and ends the current voice turn. It does not silently mutate Factory work.

## Server configuration flow

Target operator commands, once implemented:

```bash
maia secret set openai.api-key
maia config set voice.provider openai-realtime --scope user
maia server install
maia server start
maia voice doctor
maia voice start --mode push-to-talk --open
```

For tailnet access:

```bash
maia tailnet setup --https-port 443
maia tailnet status
maia device pair --ttl 10m --qr
```

The underlying initial Serve mapping is:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:4111
tailscale serve status --json
```

Do not configure Tailscale Funnel.

## Platform adapters

### Browser and Tauri

- WebRTC and `getUserMedia` in the webview.
- Tauri/macOS microphone usage description and least-privilege capabilities.
- The renderer imports `packages/client-core`; Rust commands do not implement Maia operations.

### Expo mobile

- Expo Router client with `expo-audio` for permission/session integration.
- Native WebRTC requires a development build; Expo Go is not the production voice target.
- Device credentials live in OS secure storage.
- Background recording remains disabled initially.
- The mobile app connects to Maia through tailnet HTTPS; no OpenAI key is bundled.

The exact native WebRTC package is selected through a short compatibility spike against the current Expo SDK before adding a dependency.

## Provider interface

```ts
interface VoiceProvider {
  createSession(input: VoiceSessionInput): Effect<VoiceSession, VoiceError>;
  negotiateWebRtc(sessionId: string, offerSdp: string): Effect<string, VoiceError>;
  interrupt(sessionId: string): Effect<void, VoiceError>;
  close(sessionId: string): Effect<void, VoiceError>;
}
```

OpenAI Realtime is the first implementation. A local Host22 implementation may later combine local STT, an operation-selection model, and local TTS without changing clients or operation semantics.

## Data policy

- Raw audio is memory-only and not retained by Maia by default.
- Transcript persistence is opt-in per profile/Factory with visible retention.
- Tool inputs and receipts persist because they are control-plane evidence; transcript filler does not need to.
- Logs redact provider keys, bearer tokens, SDP credentials, audio, and transcript content by default.
- Every voice mutation receipt records channel, device, operation, preview digest, confirmation evidence, and result.

## Voice acceptance tests

1. `fleet.status` fixture normalizes identically from voice, CLI, SDK, and HTTP.
2. Ambiguous Factory names return `target_ambiguous` and no preview.
3. Expired or changed previews cannot be confirmed.
4. Barge-in stops output promptly without losing operation state.
5. Reconnect restores the Maia voice/session projection without replaying a mutation.
6. Provider outage leaves CLI/API available and produces a typed voice error.
7. Clients contain no provider secret and server logs contain no raw audio.

