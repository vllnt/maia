//! Opt-in, test-binary-only pipe to the existing native adapters. No listener,
//! production command, credential file, or renderer authority is added.
use super::*;
use std::io::{BufRead, BufReader};

#[test]
#[ignore = "requires MAIA_LIVE_VOICE=1, authorized Gateway key and running default Node"]
fn renderer_uses_real_native_adapters() {
    assert_eq!(env::var("MAIA_LIVE_VOICE").as_deref(), Ok("1"));
    let context = DesktopNodeContext::discover();
    let descriptor = context
        .descriptor_path
        .clone()
        .expect("default Node descriptor");
    let mut input = BufReader::new(std::io::stdin());
    let mut minted = false;
    for index in 0..12 {
        let mut line = String::new();
        input
            .by_ref()
            .take(32_769)
            .read_line(&mut line)
            .expect("bounded test input");
        if line.is_empty() {
            return;
        }
        assert!(line.len() <= 32_768);
        let request: Value = serde_json::from_str(&line).expect("test request JSON");
        let command = request["command"].as_str().expect("command");
        let result = if command == "voice_realtime_token" {
            assert!(!minted, "only one paid activation per run");
            minted = true;
            serde_json::to_value(tauri::async_runtime::block_on(
                crate::voice_bridge::mint_live_test_token(),
            ))
            .expect("ephemeral setup")
        } else {
            assert!(command == "node_status" || command == "terminal_request");
            let envelope = request["parameters"]["envelope"].clone();
            let method = envelope["payload"]["method"]
                .as_str()
                .expect("SDK operation");
            assert!(matches!(
                method,
                "node.status"
                    | "workspace.context.show"
                    | "voice.orchestrator.context.show"
                    | "session.list"
            ));
            let admission = context
                .admit(&format!("live_voice_{index}"))
                .expect("bounded admission");
            let deadline = Instant::now() + Duration::from_millis(MAX_DEADLINE_MS);
            if command == "node_status" {
                validate_status_envelope(&envelope).expect("SDK status envelope");
                tauri::async_runtime::block_on(dispatch_node_status(
                    descriptor.clone(),
                    envelope,
                    admission,
                    deadline,
                ))
            } else {
                validate_envelope(&envelope).expect("SDK operation envelope");
                tauri::async_runtime::block_on(dispatch_terminal_request(
                    descriptor.clone(),
                    envelope,
                    admission,
                    deadline,
                ))
            }
            .expect("real authenticated Node adapter")
        };
        // The caller captures this pipe privately. Never run with inherited stdout:
        // this carries a short-lived token, but never a Node or Gateway credential.
        println!(
            "MAIA_LIVE_RESPONSE:{}",
            serde_json::to_string(&result).expect("response")
        );
        std::io::stdout().flush().expect("private response pipe");
    }
    panic!("live fixture request bound exceeded");
}
