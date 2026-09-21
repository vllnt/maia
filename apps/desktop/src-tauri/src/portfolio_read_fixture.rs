//! Opt-in ordinary reads against an explicitly supplied disposable Node.
use super::*;
use serde_json::json;

fn read(context: &DesktopNodeContext, index: usize, method: &str, parameters: Value) -> Value {
    let id = format!("portfolio_native_{index}");
    let envelope = json!({"kind":"request", "messageId":id,
        "protocolVersion":"maia.protocol/v1alpha1", "payload":{"method":method,"parameters":parameters}});
    validate_envelope(&envelope).expect("exact reviewed read envelope");
    let admission = context.admit(&id).expect("bounded read admission");
    tauri::async_runtime::block_on(dispatch_terminal_request(
        context
            .descriptor_path
            .clone()
            .expect("explicit descriptor"),
        envelope,
        admission,
        Instant::now() + Duration::from_millis(MAX_DEADLINE_MS),
    ))
    .expect("production native read adapter")
}

#[test]
#[ignore = "requires disposable Node descriptor and exact MAIA_PORTFOLIO_CONTAINER_ID/PROJECT_ID"]
#[cfg(unix)]
fn built_node_portfolio_reads_preserve_execution_focus() {
    let descriptor = PathBuf::from(
        env::var_os("MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR").expect("explicit disposable descriptor"),
    );
    assert!(descriptor.is_absolute());
    let container_id = env::var("MAIA_PORTFOLIO_CONTAINER_ID").expect("exact container target");
    let project_id = env::var("MAIA_PORTFOLIO_PROJECT_ID").expect("exact Project target");
    let context = DesktopNodeContext {
        descriptor_path: Some(descriptor),
        requests: Arc::new(Mutex::new(RequestRegistry::default())),
    };
    let before = read(&context, 0, "workspace.context.show", json!({}));
    let listed = read(&context, 1, "container.list", json!({"limit":20}));
    assert_eq!(listed["payload"]["ok"], true);
    assert!(listed["payload"]["result"]["items"]
        .as_array()
        .expect("container page")
        .iter()
        .any(|item| item["id"] == container_id));
    let shown = read(
        &context,
        2,
        "container.show",
        json!({"containerId":container_id,"limit":20}),
    );
    assert_eq!(shown["payload"]["ok"], true);
    assert_eq!(shown["payload"]["result"]["container"]["id"], container_id);
    assert!(shown["payload"]["result"]["projects"]
        .as_array()
        .expect("Project page")
        .iter()
        .any(|item| item["id"] == project_id));
    let sessions = read(
        &context,
        3,
        "session.list",
        json!({"projectId":project_id,"limit":20,"afterCursor":"0"}),
    );
    assert_eq!(sessions["payload"]["ok"], true);
    let items = sessions["payload"]["result"]["items"]
        .as_array()
        .expect("Session page");
    assert!(items.len() <= 20 && items.iter().all(|item| item["projectId"] == project_id));
    if let Ok(session_id) = env::var("MAIA_PORTFOLIO_SESSION_ID") {
        assert!(items.iter().any(|item| item["id"] == session_id));
        let session = read(&context, 4, "session.show", json!({"sessionId":session_id}));
        assert_eq!(session["payload"]["ok"], true);
        assert_eq!(session["payload"]["result"]["session"]["id"], session_id);
        assert_eq!(
            session["payload"]["result"]["session"]["projectId"],
            project_id
        );
    }
    let missing = read(
        &context,
        5,
        "container.show",
        json!({"containerId":"container_portfolio_missing_target","limit":20}),
    );
    assert_eq!(missing["payload"]["ok"], false);
    assert_eq!(missing["payload"]["error"]["code"], "resource_not_found");
    let after = read(&context, 6, "workspace.context.show", json!({}));
    assert_eq!(
        before["payload"], after["payload"],
        "read selection cannot change execution focus"
    );
}
