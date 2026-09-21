//! Opt-in record-only native transport checks against an explicit disposable Node.
use super::*;
use serde_json::json;

fn request(context: &DesktopNodeContext, index: usize, method: &str, parameters: Value) -> Value {
    let id = format!("interaction_native_{index}");
    let envelope = json!({"kind":"request","messageId":id,"protocolVersion":"maia.protocol/v1alpha1",
        "payload":{"method":method,"parameters":parameters}});
    validate_envelope(&envelope).expect("reviewed exact parameters");
    let admission = context.admit(&id).expect("bounded native admission");
    tauri::async_runtime::block_on(dispatch_terminal_request(
        context
            .descriptor_path
            .clone()
            .expect("explicit disposable descriptor"),
        envelope,
        admission,
        Instant::now() + Duration::from_millis(MAX_DEADLINE_MS),
    ))
    .expect("production native transport")
}

#[test]
#[ignore = "requires disposable Node descriptor and exact MAIA_INTERACTION_TEST_ID"]
#[cfg(unix)]
fn built_node_interaction_answer_is_record_only_and_replayable() {
    let descriptor = PathBuf::from(
        env::var_os("MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR").expect("explicit disposable descriptor"),
    );
    assert!(descriptor.is_absolute());
    let interaction_id = env::var("MAIA_INTERACTION_TEST_ID").expect("exact synthetic question");
    let context = DesktopNodeContext {
        descriptor_path: Some(descriptor),
        requests: Arc::new(Mutex::new(RequestRegistry::default())),
    };
    let shown = request(
        &context,
        0,
        "interaction.show",
        json!({"interactionId":interaction_id}),
    );
    assert_eq!(shown["payload"]["ok"], true);
    let original = &shown["payload"]["result"]["interaction"];
    assert_eq!(
        original["subject"],
        "Native bridge synthetic interaction fixture"
    );
    assert_eq!(original["kind"], "selection");
    assert_eq!(original["lifecycleStatus"], "pending");
    let session_id = &original["sessionId"];
    let scope = json!({"projectId":original["projectId"],"sessionId":session_id,"limit":8});
    let before = request(&context, 1, "session.show", json!({"sessionId":session_id}));
    let input = json!({"commandId":"command_native_interaction_fixture","interactionId":interaction_id,
        "expectedRevision":original["revision"],"answer":{"kind":"selection","optionIds":["yes"]}});
    let answered = request(&context, 2, "interaction.respond", input.clone());
    assert_eq!(answered["payload"]["ok"], true);
    let result = &answered["payload"]["result"];
    assert_eq!(result["delivery"], "new");
    assert_eq!(result["interaction"]["lifecycleStatus"], "answered");
    assert_eq!(result["interaction"]["answer"], input["answer"]);
    assert_eq!(result["interaction"]["activationId"], Value::Null);
    assert_eq!(result["interaction"]["wakeDisposition"], "record-only");
    assert!(result["receipt"].get("answer").is_none());
    let duplicate = request(&context, 3, "interaction.respond", input.clone());
    assert_eq!(duplicate["payload"]["ok"], true);
    assert_eq!(duplicate["payload"]["result"]["delivery"], "duplicate");
    assert_eq!(duplicate["payload"]["result"]["receipt"], result["receipt"]);
    assert_eq!(
        duplicate["payload"]["result"]["interaction"],
        result["interaction"]
    );
    let mut changed = input;
    changed["answer"] = json!({"kind":"selection","optionIds":["no"]});
    let conflict = request(&context, 4, "interaction.respond", changed);
    assert_eq!(conflict["payload"]["ok"], false);
    assert_eq!(conflict["payload"]["error"]["code"], "storage_conflict");
    let listed = request(&context, 5, "interaction.list", scope);
    assert_eq!(listed["payload"]["ok"], true);
    let row = listed["payload"]["result"]["items"]
        .as_array()
        .expect("bounded page")
        .iter()
        .find(|item| item["interactionId"] == interaction_id)
        .expect("answered row");
    assert_eq!(row["lifecycleStatus"], "answered");
    assert!(row.get("answer").is_none());
    let detail = request(
        &context,
        6,
        "interaction.show",
        json!({"interactionId":interaction_id}),
    );
    assert_eq!(
        detail["payload"]["result"]["interaction"]["answer"],
        json!({"kind":"selection","optionIds":["yes"]})
    );
    let after = request(&context, 7, "session.show", json!({"sessionId":session_id}));
    assert_eq!(
        before["payload"], after["payload"],
        "answering never activates or revises a Session"
    );
}
