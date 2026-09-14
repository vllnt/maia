# Mobile connection and pairing proposal

> **Status:** proposal for Task 39; documentation only. This document does not
> register operations, define wire schemas, add dependencies, open listeners,
> expose a remote endpoint, or claim mobile support.

## Current boundary

The implemented Node API is an authenticated HTTP/WebSocket source candidate
bound only to `http://127.0.0.1:<port>`. Its strict descriptor admits that exact
loopback origin and the fixed operation and observation paths. Node restart
rotates the local profile bearer and observation signing key. Native Expo Node
connections, pairing, a native secret-store adapter, managed-device credentials, remote
authentication, and private-network listeners are not implemented.

The target below preserves loopback as the default and adds no authority to the
current endpoint. It must be delivered later as a protocol-first vertical
slice.

## Outcome and invariants

An iPhone Expo development build can register multiple exact Control Nodes,
keep a bounded set concurrently reachable, and explicitly select one for the
current cockpit. Each registration may have approved LAN and private-tailnet
paths. These invariants apply:

- identity is the exact Node ID plus a manually verified Node public-key
  fingerprint, never a hostname, IP address, route, Bonjour result, tailnet
  account, or Tailscale identity;
- each registration has one exact Node-issued device ID and a Node-scoped
  device key; Node-owned grants bind the actor, device, Node audience, allowed
  Projects/capabilities, revision, and expiry independently of network path;
- Tailscale supplies private reachability and enrollment evidence only; it
  never authenticates a Maia principal or authorizes an operation;
- connection health, registered Node, and explicitly selected Node are separate
  states; reconnect or path choice never changes selection;
- paths are deduplicated only inside one already verified Node registration;
  no request, state, receipt, or cursor is deduplicated across Node IDs;
- cached client data is visibly stale, bounded, and non-authoritative. It never
  establishes health, grants, revisions, operation success, or selected server
  state;
- every missing identity, pin, credential, grant, policy revision, or recovery
  fact fails closed.

## Proposed trust bootstrap

Initial trust cannot be established by connecting to an address discovered on
an untrusted LAN or tailnet. The first slice therefore uses no automatic
network discovery and no trust-on-first-use prompt.

1. An already authenticated local administrator asks the Node through the CLI
   to create a short-lived, single-use pending pairing. The CLI displays the
   exact Node ID, full public-key fingerprint, expiry, verification words, and
   optional private locator hints. A QR code may encode the same bounded
   material but is not itself an approval.
2. The user transfers or compares that material through a trusted physical or
   otherwise authenticated channel. The mobile app must show the full
   fingerprint and require manual verification before it sends application
   data. A locator entered or scanned before verification remains untrusted.
3. The phone generates a non-exportable, Node-scoped device key through the
   approved native secret-store adapter. The TLS connection must authenticate
   the displayed Node key before presenting the one-time challenge and device
   public key.
4. Node allocates a pending device ID. The local CLI displays that ID and the
   full device-key fingerprint,
   exact proposed grants, Node ID, and expiry. The user compares the device-key
   fingerprint against the phone through the same trusted channel; the
   administrator explicitly confirms that exact record only after it matches. Merely possessing the challenge cannot approve
   a device or choose grants.
5. Node issues a short-lived, Node-audience-bound managed credential. The phone
   stores only its protected handle and the verified Node pin in the approved
   native store. A first authenticated status read must echo the exact Node ID
   and current grant revision before the registration becomes usable.

The pairing exchange requires authenticated encryption and channel binding.
The repository does not yet have an approved TLS/mTLS provider, certificate
profile, or pinning adapter; implementation must not begin by assuming one.
If the selected iOS networking stack cannot verify the expected key before
application bytes are sent, it is unsuitable for this boundary.

## Identity, keys, and native credential storage

The recommended target uses mutually authenticated TLS after pairing: the Node
presents the pinned server identity and the device presents a short-lived
certificate or equivalent proof bound to its Node-issued device record. Node
still resolves current grants and revocation on every request.

- Long-lived device private keys, managed credentials, and pins live only in an
  approved Keychain-backed `ClientSecretStore` native adapter. They never enter
  Expo AsyncStorage, React state, deep links, clipboard, logs, crash reports,
  project files, protocol results, or backups by default.
- Renderer/application code receives opaque handles and bounded public metadata,
  not secret bytes. Unlock, background accessibility, migration, restore, and
  device-backup behavior require explicit native policy and physical-device
  tests.
- Credential renewal authenticates the same device and Node, rechecks the
  current grant revision, and overlaps old/new credentials only for a bounded
  handoff. Expiry or revocation closes streams and blocks new requests.
- Device-key loss requires local-admin re-pairing under a new device ID and
  explicit revocation of the old device. There is no plaintext recovery export.
- A Node key or certificate pin discontinuity blocks every path. Rotation is an
  explicit ceremony showing old and new fingerprints; continuity may be proven
  by the old key, but still requires local-admin policy and a visible client
  update. If the old key is unavailable, recovery uses the trusted local CLI
  channel and re-pairing. Path failover must never conceal rotation.

## Listener and network policy

Loopback remains the default and the existing local descriptor remains local.
Remote access requires a separately approved, explicit private-listener opt-in
that names exact interfaces or private addresses, exposes authenticated
HTTPS/WSS only, and has a visible disable/revoke path. Wildcard/public exposure,
plain HTTP off loopback, automatic router configuration, and Tailscale Funnel
are out of scope. Tailnet and LAN locators are connection candidates, not
identity records. No hosted broker, rendezvous service, relay, or public web
client is proposed.

## Multiple Nodes and path failover

The client directory stores only bounded, non-secret registration metadata:
exact Node/device IDs, opaque pin and secret handles, grant summary/revision,
explicit display label, approved locator candidates, last verified epoch, and
last authoritative watermark. Each Node owns an independent SDK connection and
projection. The UI always names the selected Node; switching selection is an
explicit local action and does not retarget open work or forget another Node.

After TLS and Node-ID verification, LAN and tailnet locators for the same Node
may compete as paths. One path is active per request/stream. A healthy verified
alternative may replace a failed path without changing Node selection. A pin,
Node ID, audience, policy, or epoch mismatch blocks that locator instead of
falling through.

For a read, failover starts a fresh authenticated request or resumes with a
Node-signed cursor; an expired, gapped, wrong-epoch, or wrong-policy cursor
requires a fresh snapshot. For a mutation, the client persists the stable
command ID before dispatch. On disconnect it treats the outcome as unknown,
reconnects to any verified path for that same Node, and reconciles the receipt
before any replay. A replay, when the operation contract permits it, reuses the
same idempotency key. It never sends the command to another Node.

## Mutations and confirmations

Pairing administration, grant changes, credential rotation, revocation, and
forget/recovery actions are consequential. Their future registry contracts
must use exact targets and revisions and follow preview, explicit trusted
confirmation, compare-and-set/idempotency, durable event, and receipt rules.
Confirmation must bind the operation, normalized input digest, actor, device,
Node audience, exact target set, expected revisions, expiry, and command ID.
The mobile app may display and consume a Node-issued proof only through the
qualified human-client path; voice, network discovery, and cached state cannot
confirm.

This proposal refers only to conceptual operation families such as pairing
lifecycle, registration inspection, credential renewal, grant change,
revocation, and recovery. It intentionally does not invent operation IDs or
schemas outside `packages/protocol`.

## Reconnect and bounded resources

Recommended initial admission limits, subject to owner approval and protocol
fixtures, are 16 stored Node registrations, 4 concurrent Node connections, 2
approved paths per Node, 1 aggregate observation stream per connected Node, and
1 in-flight pairing per device/Node pair. Foreground reconnect uses capped
exponential backoff with jitter and one attempt at a time per Node. Authentication,
pin, revocation, or policy failures do not retry automatically. iOS suspension
means disconnected, not healthy; foreground resume reauthenticates before using
cached projections. Memory, queued frames, snapshots, retries, pairing attempts,
and credential-renewal overlap all require hard limits and typed saturation or
reset states.

Forgetting local registration removes only local protected handles and cached
projection after explicit confirmation; it does not delete, revoke, or stop the
Node. Revocation remains Node-owned. If local cleanup is uncertain, the client
shows recovery required and the CLI can inspect/revoke the exact device.

## Owner decisions required before implementation

1. Select and admit the TLS/mTLS implementation, server-key custody, certificate
   profile, pin representation, channel binding, rotation, and clock-skew rules.
2. Approve the native Keychain adapter, key accessibility, biometric policy,
   backup/migration behavior, deletion guarantees, and Expo development-build
   integration. No new dependency is implied by this proposal.
3. Approve the private-listener configuration and interface/firewall semantics,
   including separate LAN and tailnet enablement and emergency disable.
4. Approve the manual fingerprint/verification-words ceremony, challenge TTL,
   retry/lockout policy, grant defaults, credential TTL, and lost-key recovery.
5. Approve the directory/resource limits above and whether background status is
   entirely disabled in the first iOS slice.

## Smallest delivery sequence

After those decisions, deliver one release-disabled read-only vertical slice in
this exact order:

1. **Protocol registry:** define the minimum pairing, device/grant, revocation,
   recovery, authenticated status, errors, risk/exposure, receipt, and bounded
   resource contracts; add conformance and hostile-bootstrap fixtures.
2. **`@maiaos/sdk`:** add one transport-neutral pinned managed-device transport
   and typed pairing/status/reconnect behavior; do not add a mobile-only backend.
3. **Maia Node:** implement the explicit private listener, identity and grant
   authority, secret-store boundary, handlers, revocation, audit evidence, and
   fail-closed restart/recovery behavior while preserving loopback default.
4. **CLI and real-boundary tests:** make the local CLI the first complete
   pairing/revoke/recovery client; prove wrong-server rejection, pin change,
   expiry, revocation, LAN/tailnet path loss, unknown-outcome reconciliation,
   saturation, Node restart, and no-Funnel/default-loopback behavior.
5. **iPhone Expo projection:** compose the approved native secret store and SDK
   transport in a development build and expose only pair, explicit select,
   connection state, and read-only Node status on a physical device.

No mobile mutation, voice, notification, background connection, or broader
cockpit capability is admitted by this slice. Android parity and additional
operations follow only after the iOS trust and recovery evidence passes.
