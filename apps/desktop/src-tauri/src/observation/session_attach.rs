//! Native relay for one Session's `session.attach` item stream.
//!
//! It reuses the observation relay's socket and bounds: the renderer supplies
//! an unauthenticated subscribe message for exactly one Session, this relay
//! adds the bearer, which never reaches JavaScript, and forwards each bounded
//! text frame unchanged. The renderer validates every frame with the protocol
//! schema; attach is view-only, so input and approvals stay with `node_request`.

use serde_json::{json, Map, Value};
use tauri::{ipc::Channel, State, WebviewWindow};

use crate::node::node_bridge::{
    validate_window, BridgeError, DesktopNodeContext, ObservationTarget,
};
use crate::observation::observation_bridge::{denied, ObservationRegistry, RelayEvent};

const MAX_ATTACH_ID_BYTES: usize = 96;
const MAX_IDENTIFIER_BYTES: usize = 128;
const MAX_SUBSCRIBE_BYTES: usize = 4096;
const SUBSCRIBE_KEYS: [&str; 6] = [
    "kind",
    "messageId",
    "operationId",
    "parameters",
    "protocolVersion",
    "schemaVersion",
];

/// Live attachments by id, bounded like observations and kept apart from them.
#[derive(Default)]
pub struct AttachRegistry(ObservationRegistry);

impl AttachRegistry {
    /// Ends every attachment, as `ObservationRegistry::cancel_all` does.
    pub(crate) fn cancel_all(&self) {
        self.0.cancel_all();
    }
}

fn validate_attach_id(attach_id: &str) -> Result<(), BridgeError> {
    let valid = attach_id.len() <= MAX_ATTACH_ID_BYTES
        && attach_id.strip_prefix("attach_").is_some_and(|suffix| {
            !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_alphanumeric())
        });
    if valid {
        Ok(())
    } else {
        Err(denied("The attachment identifier is invalid."))
    }
}

/// A protocol identifier: 1 to 128 bytes of `[A-Za-z0-9._:-]`, starting alphanumeric.
fn is_identifier(value: &Value) -> bool {
    value.as_str().is_some_and(|text| {
        !text.is_empty()
            && text.len() <= MAX_IDENTIFIER_BYTES
            && text.as_bytes()[0].is_ascii_alphanumeric()
            && text
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte))
    })
}

/// `{ epoch, sequence }`: the cursor a reattach resumes after.
fn is_cursor(value: &Value) -> bool {
    value.as_object().is_some_and(|cursor| {
        cursor.len() == 2
            && cursor.get("epoch").is_some_and(is_identifier)
            && cursor
                .get("sequence")
                .and_then(Value::as_u64)
                .is_some_and(|sequence| sequence < (1 << 53))
    })
}

/// `{ sessionId, after? }` and nothing else.
fn is_attach_parameters(parameters: &Map<String, Value>) -> bool {
    parameters
        .keys()
        .all(|key| key == "sessionId" || key == "after")
        && parameters.get("sessionId").is_some_and(is_identifier)
        && parameters.get("after").is_none_or(is_cursor)
}

/// Admits the renderer's subscribe message and adds the Node credential. It
/// must attach to exactly one Session and carry no authentication.
pub(crate) fn authenticate(
    subscribe: &Value,
    attach_id: &str,
    target: &ObservationTarget,
) -> Result<String, BridgeError> {
    let admitted = subscribe.as_object().is_some_and(|fields| {
        fields.len() == SUBSCRIBE_KEYS.len()
            && SUBSCRIBE_KEYS.iter().all(|key| fields.contains_key(*key))
    }) && subscribe["kind"] == "subscribe"
        && subscribe["operationId"] == "session.attach"
        && subscribe["messageId"] == attach_id
        && subscribe["parameters"]
            .as_object()
            .is_some_and(is_attach_parameters)
        && serde_json::to_vec(subscribe).is_ok_and(|bytes| bytes.len() <= MAX_SUBSCRIBE_BYTES);
    if !admitted {
        return Err(denied("The attach request is invalid."));
    }
    let mut message = subscribe.clone();
    message["authentication"] =
        json!({ "scheme": "maia.node.bearer/v1", "token": target.token()? });
    serde_json::to_string(&message).map_err(|_| denied("The attach request is invalid."))
}

#[tauri::command]
pub async fn session_attach(
    window: WebviewWindow,
    node: State<'_, DesktopNodeContext>,
    registry: State<'_, AttachRegistry>,
    attach_id: String,
    subscribe: Value,
    frames: Channel<RelayEvent>,
) -> Result<(), BridgeError> {
    validate_window(&window)?;
    validate_attach_id(&attach_id)?;
    let (message, port, path) = {
        let target = node.observation_target()?;
        let message = authenticate(&subscribe, &attach_id, &target)?;
        (message, target.port, target.path.clone())
    };
    registry
        .0
        .open(attach_id, port, &path, message, move |event| {
            frames.send(event).is_ok()
        })
        .await
}

#[tauri::command]
pub fn session_detach(
    window: WebviewWindow,
    registry: State<'_, AttachRegistry>,
    attach_id: String,
) -> Result<(), BridgeError> {
    validate_window(&window)?;
    validate_attach_id(&attach_id)?;
    registry.0.cancel(&attach_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::node::node_bridge::observation_target_for_test;

    fn subscribe(parameters: Value) -> Value {
        json!({
            "kind": "subscribe",
            "messageId": "attach_abc",
            "operationId": "session.attach",
            "parameters": parameters,
            "protocolVersion": "maia.protocol/v1alpha1",
            "schemaVersion": "maia.node-api/v1",
        })
    }

    #[test]
    fn admits_one_session_and_adds_the_bearer() {
        let target = observation_target_for_test("instance_one", 1, "/api/v1/observations");
        for parameters in [
            json!({ "sessionId": "session_1" }),
            json!({ "after": { "epoch": "instance_one", "sequence": 42 }, "sessionId": "session_1" }),
        ] {
            let message = authenticate(&subscribe(parameters), "attach_abc", &target).unwrap();
            let sent: Value = serde_json::from_str(&message).unwrap();
            assert_eq!(sent["authentication"]["scheme"], "maia.node.bearer/v1");
            assert_eq!(sent["authentication"]["token"], target.token().unwrap());
            assert_eq!(sent["operationId"], "session.attach");
        }
    }

    #[test]
    fn refuses_other_operations_forged_credentials_and_loose_parameters() {
        let target = observation_target_for_test("instance_one", 1, "/api/v1/observations");
        let mut forged = subscribe(json!({ "sessionId": "session_1" }));
        forged["authentication"] = json!({ "scheme": "maia.node.bearer/v1", "token": "x" });
        let mut observe = subscribe(json!({ "sessionId": "session_1" }));
        observe["operationId"] = json!("observe.events");
        for rejected in [
            forged,
            observe,
            subscribe(json!({})),
            subscribe(json!({ "sessionId": "" })),
            subscribe(json!({ "sessionId": "-leading" })),
            subscribe(json!({ "sessionId": "a b" })),
            subscribe(json!({ "sessionId": "x".repeat(129) })),
            subscribe(json!({ "sessionId": "session_1", "scopes": [] })),
            subscribe(json!({ "after": { "epoch": "e", "sequence": -1 }, "sessionId": "s" })),
            subscribe(json!({ "after": { "epoch": "e" }, "sessionId": "s" })),
            subscribe(
                json!({ "after": { "epoch": "e", "sequence": 1, "x": 1 }, "sessionId": "s" }),
            ),
            subscribe(json!(["session_1"])),
            json!("subscribe"),
        ] {
            assert!(
                authenticate(&rejected, "attach_abc", &target).is_err(),
                "{rejected}"
            );
        }
        assert!(authenticate(
            &subscribe(json!({ "sessionId": "session_1" })),
            "attach_other",
            &target
        )
        .is_err());
    }

    #[test]
    fn a_new_page_ends_every_attachment_the_page_before_it_held() {
        use crate::observation::observation_bridge::tests::{all_stopped, held_relay};
        use crate::observation::observation_bridge::MAX_ACTIVE_OBSERVATIONS;

        tauri::async_runtime::block_on(async {
            let registry = AttachRegistry::default();
            let mut flags = Vec::new();
            for index in 0..MAX_ACTIVE_OBSERVATIONS {
                let (relay, released) = held_relay();
                registry
                    .0
                    .start(format!("attach_old{index}"), relay)
                    .unwrap();
                flags.push(released);
            }
            assert!(registry
                .0
                .start("attach_new0".to_string(), std::future::pending())
                .is_err());
            registry.cancel_all();
            assert!(
                all_stopped(&flags).await,
                "a released attachment kept running"
            );
            for index in 0..MAX_ACTIVE_OBSERVATIONS {
                registry
                    .0
                    .start(format!("attach_new{index}"), std::future::pending())
                    .unwrap_or_else(|error| panic!("slot {index} still held: {:?}", error.reason));
            }
        });
    }

    #[test]
    fn attach_ids_are_bounded_tokens() {
        assert!(validate_attach_id("attach_0a1B").is_ok());
        for invalid in [
            "attach_",
            "observation_abc",
            "attach_a-b",
            &format!("attach_{}", "a".repeat(96)),
        ] {
            assert!(validate_attach_id(invalid).is_err());
        }
    }
}
