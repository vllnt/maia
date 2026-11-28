//! Native relay for the Node's `observe.events` WebSocket stream.
//!
//! The renderer supplies an unauthenticated subscribe message for the ready
//! Node's own instance scope; this relay adds the bearer, which never reaches
//! JavaScript, and forwards each bounded text frame unchanged. The renderer
//! validates frames with the protocol schema and treats them as change
//! signals only.

use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex, MutexGuard},
};

use futures_util::{Sink, SinkExt, Stream, StreamExt};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{async_runtime::JoinHandle, ipc::Channel, State, WebviewWindow};
use tokio_tungstenite::tungstenite::{
    client::IntoClientRequest, http::HeaderValue, Error as WsError, Message,
};

use crate::node_bridge::{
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

/// Live relays by subscription id, bounded so a noisy renderer cannot pile up sockets.
#[derive(Default)]
pub struct ObservationRegistry {
    tasks: Arc<Mutex<HashMap<String, JoinHandle<()>>>>,
}

impl ObservationRegistry {
    /// Refuses a duplicate identifier or a full registry, after dropping
    /// relays that already ended.
    fn admit(
        tasks: &mut HashMap<String, JoinHandle<()>>,
        subscription_id: &str,
    ) -> Result<(), BridgeError> {
        tasks.retain(|_, task| !task.inner().is_finished());
        if tasks.contains_key(subscription_id) {
            return Err(denied("The observation identifier is already in use."));
        }
        if tasks.len() >= MAX_ACTIVE_OBSERVATIONS {
            return Err(BridgeError::new(
                BridgeErrorReason::Saturated,
                "The observation bridge reached its subscription bound.",
            ));
        }
        Ok(())
    }

    fn tasks(&self) -> Result<MutexGuard<'_, HashMap<String, JoinHandle<()>>>, BridgeError> {
        self.tasks.lock().map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::TransportFailed,
                "The observation bridge state is unavailable.",
            )
        })
    }

    pub(crate) fn start<F>(&self, subscription_id: String, relay: F) -> Result<(), BridgeError>
    where
        F: Future<Output = ()> + Send + 'static,
    {
        let mut tasks = self.tasks()?;
        Self::admit(&mut tasks, &subscription_id)?;
        tasks.insert(subscription_id, tauri::async_runtime::spawn(relay));
        Ok(())
    }

    /// Checks the bound before opening the loopback socket, so a saturated
    /// or duplicate request never reaches the Node; `start` checks again for
    /// a request that raced this one while the socket opened.
    pub(crate) async fn open(
        &self,
        subscription_id: String,
        port: u16,
        path: &str,
        message: String,
        emit: impl FnMut(RelayEvent) -> bool + Send + 'static,
    ) -> Result<(), BridgeError> {
        Self::admit(&mut *self.tasks()?, &subscription_id)?;
        let socket = connect(port, path).await?;
        self.start(subscription_id, async move {
            relay(socket, message, emit).await;
        })
    }

    pub(crate) fn cancel(&self, subscription_id: &str) {
        if let Ok(mut tasks) = self.tasks.lock() {
            if let Some(task) = tasks.remove(subscription_id) {
                task.abort();
            }
        }
    }

    /// Ends every relay. A page that loads anew cannot cancel the relays of
    /// the page before it, and a relay to an idle Node never ends by itself.
    pub(crate) fn cancel_all(&self) {
        if let Ok(mut tasks) = self.tasks.lock() {
            for (_, task) in tasks.drain() {
                task.abort();
            }
        }
    }
}

pub(crate) fn denied(message: &'static str) -> BridgeError {
    BridgeError::new(BridgeErrorReason::RequestDenied, message)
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
    use crate::node_bridge::observation_target_for_test;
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
