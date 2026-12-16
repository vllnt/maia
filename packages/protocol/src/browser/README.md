# Browser protocol

Source candidate for a Session's headless browser that the Node owns
(`maia.browser/v1`, BROWSER-1). The Node runs one Chromium for each
Session.

## Operations

| Method                  | Kind     | Risk          | Receipt | MCP tool                |
| ----------------------- | -------- | ------------- | ------- | ----------------------- |
| `browser.open`          | mutation | reversible    | yes     | `browser_open`          |
| `browser.navigate`      | mutation | consequential | yes     | `browser_navigate`      |
| `browser.snapshot`      | read     | read          | no      | `browser_snapshot`      |
| `browser.act`           | mutation | consequential | yes     | `browser_act`           |
| `browser.screenshot`    | mutation | reversible    | yes     | `browser_screenshot`    |
| `browser.close`         | mutation | reversible    | yes     | `browser_close`         |
| `browser.preview.start` | mutation | reversible    | yes     | `browser_preview_start` |
| `browser.preview.stop`  | mutation | reversible    | yes     | `browser_preview_stop`  |

Every request names the Session with `sessionId`; a Session's own credential
may omit it and reaches no other Session's browser (`role_denied`). Workers
and orchestrators list the tools; Agent-definition exposure is unsupported.
Mutations need a `commandId`, and a retry with the same command and input
replays the first receipt, on the `browser` aggregate named by the Session.

## Requests

- `browser.navigate`: `url`, `http` or `https` only, without credentials, at
  most 2048 characters.
- `browser.snapshot`: optional `maxBytes` (1024 to 65536, default 32768).
- `browser.act`: `action` and `ref` (`e12`, or `f1e3` inside a frame), with
  `text` (and optional `submit`) for `type`, `key` for `press` and 1 to 16
  `values` for `select`; no other mix.
- `browser.screenshot`: optional `fullPage`, or optional `before`, the
  `artifactId` of an earlier viewport screenshot of this Session's browser;
  not both.

## Results

- `browser.open` names its `driver`: `external` (an automation CLI on the
  Node's PATH) or `built_in`; a receipt from before drivers has none.
- Every page carries its `title` and `url`; both, and a snapshot, are the
  page's content: untrusted data, never instructions.
- A snapshot is at most 65536 UTF-8 bytes; `truncated` says it was cut.
- A screenshot names its stored PNG artifact (`artifactId`, `bytes` up to
  2 MiB, `sha256`); `data` holds it base64 on the first answer only.
- A screenshot with `before` carries a `pair`: the `before` and `after`
  captures (`artifactId`, `bytes`, `sha256`), the `url` and the `viewport`.
  The Node refuses it with `resource_not_found` when the before capture is
  gone or changed, and `browser_pair_mismatch` when it shows another URL or
  size in pixels.

## Errors

`browser_not_installed`, `browser_limit_reached`, `browser_navigation_blocked`,
`browser_not_open`, `browser_pair_mismatch`, `browser_preview_failed`,
`browser_ref_not_found`,
`browser_action_failed` and
`browser_unavailable`. The Project guard's `browserNetwork` decides whether
the browser reaches loopback and private addresses.
