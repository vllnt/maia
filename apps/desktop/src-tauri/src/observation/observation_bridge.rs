//! Native relay for the Node's `observe.events` WebSocket stream.
//!
//! The renderer supplies an unauthenticated subscribe message for the ready
//! Node's own instance scope; this relay adds the bearer, which never reaches
//! JavaScript, and forwards each bounded text frame unchanged. The renderer
//! validates frames with the protocol schema and treats them as change
//! signals only.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::Duration,
};

use futures_util::{
    future::{abortable, AbortHandle, Aborted},
    Sink, SinkExt, Stream, StreamExt,
};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{async_runtime::JoinHandle, ipc::Channel, State, WebviewWindow};
use tokio_tungstenite::tungstenite::{
    client::IntoClientRequest, http::HeaderValue, Error as WsError, Message,
};

use crate::node::node_bridge::{
    validate_window, BridgeError, BridgeErrorReason, DesktopNodeContext, ObservationTarget,
};

pub(crate) const MAX_ACTIVE_OBSERVATIONS: usize = 4;
const MAX_FRAME_BYTES: usize = 262_144;
const MAX_SUBSCRIBE_BYTES: usize = 4096;
const MAX_SUBSCRIPTION_ID_BYTES: usize = 96;
const OBSERVATION_PROTOCOL: &str = "maia.node.observations.v1";
const SUBSCRIBE_KEYS: [&str; 6] = [
    "kind",
    "messageId",
    "operationId",
    "parameters",
    "protocolVersion",
    "schemaVersion",
];

/// One relayed Node frame, or why the relay ended.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RelayEvent {
    Closed { reason: &'static str },
    Frame { text: String },
}

/// How long the loopback observation socket may take to open.
const HANDSHAKE_DEADLINE: Duration = Duration::from_secs(10);

/// One subscription's place in the registry: a socket still opening, or the
/// relay that runs once it opened.
enum Slot {
    Opening { abort: AbortHandle, opening: u64 },
    Relay(JoinHandle<()>),
}

impl Slot {
    fn ended(&self) -> bool {
        matches!(self, Self::Relay(task) if task.inner().is_finished())
    }

    /// Stops it: an opening socket is dropped, a relay is aborted.
    fn stop(self) {
        match self {
            Self::Opening { abort, .. } => abort.abort(),
            Self::Relay(task) => task.abort(),
        }
    }
}

/// Relays by subscription id, bounded so a noisy renderer cannot pile up
/// sockets. A socket counts from before it opens, so the bound, cancel and
/// a new page's cancel-all reach it while its handshake is pending.
pub struct ObservationRegistry {
    handshake: Duration,
    openings: AtomicU64,
    slots: Arc<Mutex<HashMap<String, Slot>>>,
}

impl Default for ObservationRegistry {
    fn default() -> Self {
        Self::with_handshake(HANDSHAKE_DEADLINE)
    }
}

impl ObservationRegistry {
    fn with_handshake(handshake: Duration) -> Self {
        Self {
            handshake,
            openings: AtomicU64::new(0),
            slots: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Refuses a duplicate identifier or a full registry, after dropping
    /// relays that already ended.
    fn admit(slots: &mut HashMap<String, Slot>, subscription_id: &str) -> Result<(), BridgeError> {
        slots.retain(|_, slot| !slot.ended());
        if slots.contains_key(subscription_id) {
            return Err(denied("The observation identifier is already in use."));
        }
        if slots.len() >= MAX_ACTIVE_OBSERVATIONS {
            return Err(BridgeError::new(
                BridgeErrorReason::Saturated,
                "The observation bridge reached its subscription bound.",
            ));
        }
        Ok(())
    }

    fn slots(&self) -> Result<MutexGuard<'_, HashMap<String, Slot>>, BridgeError> {
        self.slots.lock().map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::TransportFailed,
                "The observation bridge state is unavailable.",
            )
        })
    }

    /// Places a running relay in a slot, as an opened socket would: tests
    /// stand in for the socket with it.
    #[cfg(test)]
    pub(crate) fn start<F>(&self, subscription_id: String, relay: F) -> Result<(), BridgeError>
    where
        F: std::future::Future<Output = ()> + Send + 'static,
    {
        let mut slots = self.slots()?;
        Self::admit(&mut slots, &subscription_id)?;
        slots.insert(
            subscription_id,
            Slot::Relay(tauri::async_runtime::spawn(relay)),
        );
        Ok(())
    }

    /// Reserves the identifier and a slot, then opens the loopback socket
    /// within the handshake deadline, so a saturated or duplicate request
    /// never reaches the Node. The subscription is sent only when this very
    /// opening still holds the slot: a cancel, or a new page's cancel-all,
    /// while it opened drops the socket instead.
    pub(crate) async fn open(
        &self,
        subscription_id: String,
        port: u16,
        path: &str,
        message: String,
        emit: impl FnMut(RelayEvent) -> bool + Send + 'static,
    ) -> Result<(), BridgeError> {
        let (connecting, abort) =
            abortable(tokio::time::timeout(self.handshake, connect(port, path)));
        let opening = self.openings.fetch_add(1, Ordering::Relaxed);
        {
            let mut slots = self.slots()?;
            Self::admit(&mut slots, &subscription_id)?;
            slots.insert(subscription_id.clone(), Slot::Opening { abort, opening });
        }
        let opened = match connecting.await {
            Ok(Ok(opened)) => opened,
            Ok(Err(_)) => Err(transport_failed()),
            Err(Aborted) => Err(cancelled_while_opening()),
        };
        let mut slots = self.slots()?;
        let holds = matches!(
            slots.get(&subscription_id),
            Some(Slot::Opening { opening: held, .. }) if *held == opening
        );
        if !holds {
            return Err(cancelled_while_opening());
        }
        match opened {
            Ok(socket) => {
                let relay = tauri::async_runtime::spawn(async move {
                    relay(socket, message, emit).await;
                });
                slots.insert(subscription_id, Slot::Relay(relay));
                Ok(())
            }
            Err(error) => {
                slots.remove(&subscription_id);
                Err(error)
            }
        }
    }

    pub(crate) fn cancel(&self, subscription_id: &str) {
        if let Ok(mut slots) = self.slots.lock() {
            if let Some(slot) = slots.remove(subscription_id) {
                slot.stop();
            }
        }
    }

    /// Ends every relay and every socket still opening. A page that loads
    /// anew cannot cancel what the page before it opened, and a relay to an
    /// idle Node never ends by itself.
    pub(crate) fn cancel_all(&self) {
        if let Ok(mut slots) = self.slots.lock() {
            for (_, slot) in slots.drain() {
                slot.stop();
            }
        }
    }
}

pub(crate) fn denied(message: &'static str) -> BridgeError {
    BridgeError::new(BridgeErrorReason::RequestDenied, message)
}

fn cancelled_while_opening() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::CancelledBeforeDispatch,
        "The observation was cancelled before its subscription was sent.",
    )
}

fn transport_failed() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::TransportFailed,
        "The Node observation connection could not be opened.",
    )
}

fn validate_subscription_id(subscription_id: &str) -> Result<(), BridgeError> {
    let valid = subscription_id.len() <= MAX_SUBSCRIPTION_ID_BYTES
        && subscription_id
            .strip_prefix("observation_")
            .is_some_and(|suffix| {
                !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_alphanumeric())
            });
    if valid {
        Ok(())
    } else {
        Err(denied("The observation identifier is invalid."))
    }
}

/// Admits the renderer's subscribe message and adds the Node credential. It
/// must target exactly the ready Node's instance and carry no authentication.
pub(crate) fn authenticate(
    subscribe: &Value,
    subscription_id: &str,
    target: &ObservationTarget,
) -> Result<String, BridgeError> {
    let admitted = subscribe.as_object().is_some_and(|fields| {
        fields.len() == SUBSCRIBE_KEYS.len()
            && SUBSCRIBE_KEYS.iter().all(|key| fields.contains_key(*key))
    }) && subscribe["kind"] == "subscribe"
        && subscribe["operationId"] == "observe.events"
        && subscribe["messageId"] == subscription_id
        && subscribe["parameters"]["scopes"]
            == json!([{ "instanceId": target.instance_id, "kind": "node" }])
        && serde_json::to_vec(subscribe).is_ok_and(|bytes| bytes.len() <= MAX_SUBSCRIBE_BYTES);
    if !admitted {
        return Err(denied("The observation request is invalid."));
    }
    let mut message = subscribe.clone();
    message["authentication"] =
        json!({ "scheme": "maia.node.bearer/v1", "token": target.token()? });
    serde_json::to_string(&message).map_err(|_| denied("The observation request is invalid."))
}

/// Opens the loopback observation socket: exact host, path and subprotocol,
/// no browser `Origin`, as the Node requires.
pub(crate) async fn connect(
    port: u16,
    path: &str,
) -> Result<
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
    BridgeError,
> {
    let mut request = format!("ws://127.0.0.1:{port}{path}")
        .into_client_request()
        .map_err(|_| transport_failed())?;
    request.headers_mut().insert(
        "sec-websocket-protocol",
        HeaderValue::from_static(OBSERVATION_PROTOCOL),
    );
    let (socket, _) = tokio_tungstenite::connect_async(request)
        .await
        .map_err(|_| transport_failed())?;
    Ok(socket)
}

/// Sends the subscription, then forwards bounded text frames until the Node,
/// the renderer or the transport ends the stream.
pub(crate) async fn relay<S>(
    mut socket: S,
    message: String,
    mut emit: impl FnMut(RelayEvent) -> bool,
) where
    S: Stream<Item = Result<Message, WsError>> + Sink<Message> + Unpin,
{
    if socket.send(Message::text(message)).await.is_err() {
        emit(RelayEvent::Closed {
            reason: "transport_failed",
        });
        return;
    }
    let reason = loop {
        match socket.next().await {
            None | Some(Ok(Message::Close(_))) => break "closed",
            Some(Ok(Message::Text(text))) => {
                if text.len() > MAX_FRAME_BYTES {
                    break "frame_too_large";
                }
                if !emit(RelayEvent::Frame {
                    text: text.to_string(),
                }) {
                    break "renderer_closed";
                }
            }
            Some(Ok(Message::Binary(_))) => break "frame_invalid",
            Some(Ok(_)) => {}
            Some(Err(_)) => break "transport_failed",
        }
    };
    let _ = socket.close().await;
    emit(RelayEvent::Closed { reason });
}

#[tauri::command]
pub async fn observation_subscribe(
    window: WebviewWindow,
    node: State<'_, DesktopNodeContext>,
    registry: State<'_, ObservationRegistry>,
    subscription_id: String,
    subscribe: Value,
    frames: Channel<RelayEvent>,
) -> Result<(), BridgeError> {
    validate_window(&window)?;
    validate_subscription_id(&subscription_id)?;
    let (message, port, path) = {
        let target = node.observation_target()?;
        let message = authenticate(&subscribe, &subscription_id, &target)?;
        (message, target.port, target.path.clone())
    };
    registry
        .open(subscription_id, port, &path, message, move |event| {
            frames.send(event).is_ok()
        })
        .await
}

#[tauri::command]
pub fn observation_cancel(
    window: WebviewWindow,
    registry: State<'_, ObservationRegistry>,
    subscription_id: String,
) -> Result<(), BridgeError> {
    validate_window(&window)?;
    validate_subscription_id(&subscription_id)?;
    registry.cancel(&subscription_id);
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::node::node_bridge::observation_target_for_test;
    use std::future::Future;
    use tokio_tungstenite::tungstenite::handshake::server::{
        Callback, ErrorResponse, Request, Response,
    };

    /// Records whether the upgrade carried exactly the headers the Node admits.
    struct NodeHeaders {
        port: u16,
        seen: Arc<Mutex<bool>>,
    }

    impl Callback for NodeHeaders {
        fn on_request(
            self,
            request: &Request,
            mut response: Response,
        ) -> Result<Response, ErrorResponse> {
            let headers = request.headers();
            let host = format!("127.0.0.1:{}", self.port);
            *self.seen.lock().unwrap() = request.uri().path() == "/api/v1/observations"
                && headers.get("origin").is_none()
                && headers
                    .get("host")
                    .is_some_and(|value| value == host.as_str())
                && headers
                    .get("sec-websocket-protocol")
                    .is_some_and(|value| value == OBSERVATION_PROTOCOL);
            response.headers_mut().insert(
                "sec-websocket-protocol",
                HeaderValue::from_static(OBSERVATION_PROTOCOL),
            );
            Ok(response)
        }
    }

    fn subscribe(instance: &str) -> Value {
        json!({
            "kind": "subscribe",
            "messageId": "observation_abc",
            "operationId": "observe.events",
            "parameters": { "maxBatchRecords": 64, "scopes": [{ "instanceId": instance, "kind": "node" }] },
            "protocolVersion": "maia.protocol/v1alpha1",
            "schemaVersion": "maia.node-api/v1",
        })
    }

    #[test]
    fn admits_only_the_ready_instance_and_adds_the_bearer() {
        let target = observation_target_for_test("instance_one", 1, "/api/v1/observations");
        let message = authenticate(&subscribe("instance_one"), "observation_abc", &target).unwrap();
        let sent: Value = serde_json::from_str(&message).unwrap();
        assert_eq!(sent["authentication"]["scheme"], "maia.node.bearer/v1");
        assert_eq!(sent["authentication"]["token"], target.token().unwrap());
        let mut forged = subscribe("instance_one");
        forged["authentication"] = json!({ "scheme": "maia.node.bearer/v1", "token": "x" });
        let mut extra = subscribe("instance_one");
        extra["parameters"]["scopes"] = json!([{ "instanceId": "instance_one", "kind": "node" }, { "aggregateId": "a", "aggregateType": "session", "kind": "aggregate" }]);
        for rejected in [
            subscribe("instance_other"),
            forged,
            extra,
            json!("subscribe"),
        ] {
            assert!(authenticate(&rejected, "observation_abc", &target).is_err());
        }
        assert!(authenticate(&subscribe("instance_one"), "observation_other", &target).is_err());
    }

    #[test]
    fn subscription_ids_are_bounded_tokens() {
        assert!(validate_subscription_id("observation_0a1B").is_ok());
        for invalid in [
            "observation_",
            "renderer_abc",
            "observation_a-b",
            &format!("observation_{}", "a".repeat(96)),
        ] {
            assert!(validate_subscription_id(invalid).is_err());
        }
    }

    #[test]
    fn a_full_or_duplicate_registry_refuses_before_opening_a_socket() {
        tauri::async_runtime::block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let registry = ObservationRegistry::default();
            for index in 0..MAX_ACTIVE_OBSERVATIONS {
                registry
                    .start(format!("observation_{index}"), std::future::pending())
                    .unwrap();
            }
            for (subscription_id, reason) in [
                ("observation_new", BridgeErrorReason::Saturated),
                ("observation_0", BridgeErrorReason::RequestDenied),
            ] {
                let refused = registry
                    .open(
                        subscription_id.to_string(),
                        port,
                        "/api/v1/observations",
                        "{}".to_string(),
                        |_| true,
                    )
                    .await
                    .unwrap_err();
                assert_eq!(refused.reason, reason);
            }
            let accepted =
                tokio::time::timeout(std::time::Duration::from_millis(200), listener.accept())
                    .await;
            assert!(accepted.is_err(), "a refused request opened a socket");
            registry.cancel("observation_0");
            assert!(registry
                .start("observation_new".to_string(), std::future::pending())
                .is_ok());
        });
    }

    /// A loopback server that accepts sockets and never answers their upgrade.
    /// It counts what it accepted and what the client side has closed since.
    struct StalledUpgrades {
        port: u16,
        accepted: Arc<std::sync::atomic::AtomicUsize>,
        closed: Arc<std::sync::atomic::AtomicUsize>,
    }

    impl StalledUpgrades {
        async fn start() -> Self {
            use std::sync::atomic::{AtomicUsize, Ordering};
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let (accepted, closed) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
            let (counted, ended) = (accepted.clone(), closed.clone());
            tauri::async_runtime::spawn(async move {
                while let Ok((stream, _)) = listener.accept().await {
                    counted.fetch_add(1, Ordering::AcqRel);
                    let ended = ended.clone();
                    tauri::async_runtime::spawn(async move {
                        // Read the upgrade request and anything after it, never
                        // answer, and note when the client side closes.
                        let mut buffer = [0_u8; 1024];
                        loop {
                            if stream.readable().await.is_err() {
                                break;
                            }
                            match stream.try_read(&mut buffer) {
                                Ok(0) => break,
                                Ok(_) => {}
                                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {}
                                Err(_) => break,
                            }
                        }
                        ended.fetch_add(1, Ordering::AcqRel);
                    });
                }
            });
            Self {
                port,
                accepted,
                closed,
            }
        }

        fn accepted(&self) -> usize {
            self.accepted.load(std::sync::atomic::Ordering::Acquire)
        }

        fn closed(&self) -> usize {
            self.closed.load(std::sync::atomic::Ordering::Acquire)
        }
    }

    /// Waits up to 5 seconds for `condition`.
    async fn soon(condition: impl Fn() -> bool) -> bool {
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while !condition() {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        })
        .await
        .is_ok()
    }

    /// The result of an open, which must settle within 5 seconds.
    async fn settled(
        open: tauri::async_runtime::JoinHandle<Result<(), BridgeError>>,
    ) -> Result<(), BridgeError> {
        tokio::time::timeout(std::time::Duration::from_secs(5), open)
            .await
            .expect("the open did not settle")
            .unwrap()
    }

    fn opening(
        registry: &Arc<ObservationRegistry>,
        server: &StalledUpgrades,
        subscription_id: &str,
    ) -> tauri::async_runtime::JoinHandle<Result<(), BridgeError>> {
        let (registry, port, subscription_id) = (
            Arc::clone(registry),
            server.port,
            subscription_id.to_owned(),
        );
        tauri::async_runtime::spawn(async move {
            registry
                .open(
                    subscription_id,
                    port,
                    "/api/v1/observations",
                    "{}".to_string(),
                    |_| true,
                )
                .await
        })
    }

    #[test]
    fn opens_still_handshaking_hold_their_slot_and_cancelling_closes_their_socket() {
        tauri::async_runtime::block_on(async {
            let server = StalledUpgrades::start().await;
            let registry = Arc::new(ObservationRegistry::default());
            let opens: Vec<_> = (0..MAX_ACTIVE_OBSERVATIONS)
                .map(|index| opening(&registry, &server, &format!("observation_{index}")))
                .collect();
            assert!(soon(|| server.accepted() == MAX_ACTIVE_OBSERVATIONS).await);
            // A fifth open and a duplicate of a pending one are refused, and
            // neither reaches the server.
            for (subscription_id, reason) in [
                ("observation_new", BridgeErrorReason::Saturated),
                ("observation_0", BridgeErrorReason::RequestDenied),
            ] {
                let refused = settled(opening(&registry, &server, subscription_id))
                    .await
                    .unwrap_err();
                assert_eq!(refused.reason, reason, "{subscription_id}");
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            assert_eq!(server.accepted(), MAX_ACTIVE_OBSERVATIONS);
            // Cancel one pending open, then the rest as a new page does.
            let mut opens = opens.into_iter();
            let first = opens.next().unwrap();
            registry.cancel("observation_0");
            assert!(settled(first).await.is_err());
            assert!(
                soon(|| server.closed() == 1).await,
                "the cancelled open kept its socket"
            );
            registry.cancel_all();
            for open in opens {
                assert!(settled(open).await.is_err());
            }
            assert!(
                soon(|| server.closed() == MAX_ACTIVE_OBSERVATIONS).await,
                "a pending open of the page before kept its socket"
            );
            // No relay of the page before holds a slot.
            for index in 0..MAX_ACTIVE_OBSERVATIONS {
                registry
                    .start(format!("observation_next{index}"), std::future::pending())
                    .unwrap_or_else(|error| panic!("slot {index} still held: {:?}", error.reason));
            }
        });
    }

    #[test]
    fn an_upgrade_never_answered_fails_at_the_handshake_deadline_and_frees_its_slot() {
        tauri::async_runtime::block_on(async {
            let server = StalledUpgrades::start().await;
            let registry = Arc::new(ObservationRegistry::with_handshake(
                std::time::Duration::from_millis(300),
            ));
            let started = std::time::Instant::now();
            let failed = settled(opening(&registry, &server, "observation_slow"))
                .await
                .unwrap_err();
            assert_eq!(failed.reason, BridgeErrorReason::TransportFailed);
            assert!(started.elapsed() < std::time::Duration::from_secs(2));
            assert!(
                soon(|| server.closed() == 1).await,
                "the expired open kept its socket"
            );
            for index in 0..MAX_ACTIVE_OBSERVATIONS {
                registry
                    .start(format!("observation_next{index}"), std::future::pending())
                    .unwrap_or_else(|error| panic!("slot {index} still held: {:?}", error.reason));
            }
        });
    }

    #[test]
    fn an_open_whose_slot_changed_during_its_handshake_sends_nothing() {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        tauri::async_runtime::block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let requested = Arc::new(AtomicBool::new(false));
            let release = Arc::new(AtomicBool::new(false));
            let frames = Arc::new(AtomicUsize::new(0));
            let closed = Arc::new(AtomicBool::new(false));
            let server = {
                let (requested, release, frames, closed) = (
                    requested.clone(),
                    release.clone(),
                    frames.clone(),
                    closed.clone(),
                );
                tauri::async_runtime::spawn(async move {
                    let (stream, _) = listener.accept().await.unwrap();
                    // Hold the upgrade request, unanswered, until released.
                    let mut peeked = [0_u8; 1];
                    stream.peek(&mut peeked).await.unwrap();
                    requested.store(true, Ordering::Release);
                    while !release.load(Ordering::Acquire) {
                        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                    }
                    let seen = Arc::new(Mutex::new(false));
                    let mut socket =
                        tokio_tungstenite::accept_hdr_async(stream, NodeHeaders { port, seen })
                            .await
                            .unwrap();
                    while let Some(Ok(message)) = socket.next().await {
                        if message.is_text() || message.is_binary() {
                            frames.fetch_add(1, Ordering::AcqRel);
                        }
                    }
                    closed.store(true, Ordering::Release);
                })
            };
            let registry = Arc::new(ObservationRegistry::default());
            let open = {
                let registry = Arc::clone(&registry);
                tauri::async_runtime::spawn(async move {
                    registry
                        .open(
                            "observation_0".to_owned(),
                            port,
                            "/api/v1/observations",
                            "{}".to_string(),
                            |_| true,
                        )
                        .await
                })
            };
            assert!(soon(|| requested.load(Ordering::Acquire)).await);
            // The page changed while the upgrade was pending: another
            // opening now holds the identifier.
            registry.slots.lock().unwrap().insert(
                "observation_0".to_owned(),
                Slot::Opening {
                    abort: AbortHandle::new_pair().0,
                    opening: u64::MAX,
                },
            );
            release.store(true, Ordering::Release);
            let refused = settled(open).await.unwrap_err();
            assert_eq!(refused.reason, BridgeErrorReason::CancelledBeforeDispatch);
            assert!(
                soon(|| closed.load(Ordering::Acquire)).await,
                "the superseded open kept its socket"
            );
            server.await.unwrap();
            assert_eq!(frames.load(Ordering::Acquire), 0, "a subscription was sent");
            assert!(matches!(
                registry.slots.lock().unwrap().get("observation_0"),
                Some(Slot::Opening {
                    opening: u64::MAX,
                    ..
                })
            ));
        });
    }

    /// Sets its flag when the relay that owns it is dropped.
    pub(crate) struct Released(pub(crate) Arc<std::sync::atomic::AtomicBool>);

    impl Drop for Released {
        fn drop(&mut self) {
            self.0.store(true, std::sync::atomic::Ordering::Release);
        }
    }

    /// A relay that runs until it is aborted, and a flag set when it stops.
    pub(crate) fn held_relay() -> (
        impl Future<Output = ()> + Send + 'static,
        Arc<std::sync::atomic::AtomicBool>,
    ) {
        let released = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let held = Released(released.clone());
        (
            async move {
                let _held = held;
                std::future::pending::<()>().await;
            },
            released,
        )
    }

    /// Waits up to 5 seconds for every relay to stop.
    pub(crate) async fn all_stopped(flags: &[Arc<std::sync::atomic::AtomicBool>]) -> bool {
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while !flags
                .iter()
                .all(|flag| flag.load(std::sync::atomic::Ordering::Acquire))
            {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        })
        .await
        .is_ok()
    }

    #[test]
    fn a_cancelled_relay_stops_rather_than_only_freeing_its_slot() {
        tauri::async_runtime::block_on(async {
            let registry = ObservationRegistry::default();
            let released = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let held = Released(released.clone());
            registry
                .start("observation_abc".to_string(), async move {
                    let _held = held;
                    std::future::pending::<()>().await;
                })
                .unwrap();
            tokio::task::yield_now().await;
            assert!(!released.load(std::sync::atomic::Ordering::Acquire));
            registry.cancel("observation_abc");
            let stopped = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                while !released.load(std::sync::atomic::Ordering::Acquire) {
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
            })
            .await;
            assert!(stopped.is_ok(), "the cancelled relay kept running");
        });
    }

    #[test]
    fn a_new_page_frees_every_slot_the_page_before_it_held() {
        tauri::async_runtime::block_on(async {
            let registry = ObservationRegistry::default();
            let mut flags = Vec::new();
            for index in 0..MAX_ACTIVE_OBSERVATIONS {
                let (relay, released) = held_relay();
                registry
                    .start(format!("observation_old{index}"), relay)
                    .unwrap();
                flags.push(released);
            }
            let held = registry
                .start("observation_new0".to_string(), std::future::pending())
                .unwrap_err();
            assert_eq!(held.reason, BridgeErrorReason::Saturated);
            tokio::task::yield_now().await;
            assert!(!flags
                .iter()
                .any(|flag| flag.load(std::sync::atomic::Ordering::Acquire)));
            registry.cancel_all();
            assert!(all_stopped(&flags).await, "a released relay kept running");
            for index in 0..MAX_ACTIVE_OBSERVATIONS {
                registry
                    .start(format!("observation_new{index}"), std::future::pending())
                    .unwrap_or_else(|error| panic!("slot {index} still held: {:?}", error.reason));
            }
        });
    }

    #[test]
    fn relays_text_frames_over_a_loopback_socket_with_node_headers() {
        tauri::async_runtime::block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let server = tauri::async_runtime::spawn(async move {
                let (stream, _) = listener.accept().await.unwrap();
                let checked = Arc::new(Mutex::new(false));
                let mut socket = tokio_tungstenite::accept_hdr_async(
                    stream,
                    NodeHeaders {
                        port,
                        seen: checked.clone(),
                    },
                )
                .await
                .unwrap();
                let first = socket.next().await.unwrap().unwrap();
                socket
                    .send(Message::text("{\"kind\":\"snapshot\"}"))
                    .await
                    .unwrap();
                socket
                    .send(Message::text("{\"kind\":\"event\"}"))
                    .await
                    .unwrap();
                socket.close(None).await.unwrap();
                let headers_ok = *checked.lock().unwrap();
                (headers_ok, first.into_text().unwrap().to_string())
            });
            let socket = connect(port, "/api/v1/observations").await.unwrap();
            let mut events = Vec::new();
            relay(socket, "{\"hello\":1}".to_string(), |event| {
                events.push(event);
                true
            })
            .await;
            let (headers_ok, first) = server.await.unwrap();
            assert!(headers_ok);
            assert_eq!(first, "{\"hello\":1}");
            assert_eq!(
                events,
                vec![
                    RelayEvent::Frame {
                        text: "{\"kind\":\"snapshot\"}".into()
                    },
                    RelayEvent::Frame {
                        text: "{\"kind\":\"event\"}".into()
                    },
                    RelayEvent::Closed { reason: "closed" },
                ]
            );
        });
    }
}
