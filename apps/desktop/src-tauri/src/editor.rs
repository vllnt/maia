//! A reviewed window can open an owned worktree on Desktop's local Node.
//! It supplies a Session ID. The local Node supplies the path and the
//! user's profile supplies the executable and arguments.

use serde_json::{json, Value};
use std::{
    fs::{self, File},
    io::Read,
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
};
use tauri::{State, WebviewWindow};

use crate::{
    node_bridge::{
        read_local_node, valid_protocol_identifier, validate_window, BridgeError,
        BridgeErrorReason, DesktopNodeProfile,
    },
    node_lifecycle::{maia_home, valid_executable},
};

const MAX_CONFIG_BYTES: u64 = 32_768;
const MAX_EDITORS: usize = 4;

#[derive(Default)]
pub struct EditorLaunches(Arc<AtomicUsize>);

struct LaunchPermit(Arc<AtomicUsize>);

impl Drop for LaunchPermit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Release);
    }
}

impl EditorLaunches {
    fn admit(&self) -> Result<LaunchPermit, BridgeError> {
        self.0
            .fetch_update(Ordering::Acquire, Ordering::Relaxed, |used| {
                (used < MAX_EDITORS).then_some(used + 1)
            })
            .map_err(|_| {
                BridgeError::new(
                    BridgeErrorReason::Saturated,
                    "Too many editor launches are active.",
                )
            })?;
        Ok(LaunchPermit(Arc::clone(&self.0)))
    }
}

fn config_invalid() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::EditorConfigurationInvalid,
        "Set editors/<profile>.json in Maia home to an array starting with the editor's absolute executable path.",
    )
}

fn editor_command(config: &[u8], path: &str) -> Result<Command, BridgeError> {
    let argv: Vec<String> = serde_json::from_slice(config).map_err(|_| config_invalid())?;
    let Some((program, args)) = argv.split_first() else {
        return Err(config_invalid());
    };
    if argv.len() > 32
        || !program.starts_with('/')
        || argv
            .iter()
            .any(|arg| arg.len() > 1024 || arg.contains('\0'))
    {
        return Err(config_invalid());
    }
    let mut command = Command::new(program);
    command.args(args).arg(path);
    Ok(command)
}

fn configured_command(profile: &str, path: &str) -> Result<Command, BridgeError> {
    let home = maia_home(std::env::var_os("MAIA_HOME"), std::env::var_os("HOME"))
        .ok_or_else(config_invalid)?;
    let directory = home.join("editors");
    let folder = fs::symlink_metadata(&directory).map_err(|_| config_invalid())?;
    if !folder.is_dir() || !user_config(&folder) {
        return Err(config_invalid());
    }
    let file = directory.join(format!("{profile}.json"));
    let meta = fs::symlink_metadata(&file).map_err(|_| config_invalid())?;
    if !meta.is_file() || !user_config(&meta) || meta.len() > MAX_CONFIG_BYTES {
        return Err(config_invalid());
    }
    let mut config = Vec::new();
    File::open(file)
        .map_err(|_| config_invalid())?
        .take(MAX_CONFIG_BYTES + 1)
        .read_to_end(&mut config)
        .map_err(|_| config_invalid())?;
    if config.len() as u64 > MAX_CONFIG_BYTES {
        return Err(config_invalid());
    }
    let command = editor_command(&config, path)?;
    if !valid_executable(Path::new(command.get_program())) {
        return Err(config_invalid());
    }
    Ok(command)
}

#[cfg(unix)]
fn user_config(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    meta.uid() == unsafe { libc::geteuid() } && meta.mode() & 0o022 == 0
}

#[cfg(not(unix))]
fn user_config(_meta: &fs::Metadata) -> bool {
    false
}

fn unavailable_worktree() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::RequestDenied,
        "The Session has no available worktree path on this Node.",
    )
}

fn worktree_path<'a>(answer: &'a Value, session_id: &str) -> Result<&'a str, BridgeError> {
    let result = &answer["payload"]["result"];
    let session = &result["session"];
    let tree = &session["worktree"];
    if answer["payload"]["ok"] != true
        || result["method"] != "session.show"
        || session["id"] != session_id
        || !matches!(tree["state"].as_str(), Some("active" | "archived"))
    {
        return Err(unavailable_worktree());
    }
    tree["path"]
        .as_str()
        .filter(|path| {
            path.starts_with('/')
                && path.len() <= 4096
                && !path.chars().any(char::is_control)
                && !path.split('/').any(|part| part == "..")
        })
        .ok_or_else(unavailable_worktree)
}

#[tauri::command]
pub async fn editor_open(
    window: WebviewWindow,
    profile: State<'_, DesktopNodeProfile>,
    launches: State<'_, EditorLaunches>,
    session_id: String,
) -> Result<(), BridgeError> {
    validate_window(&window)?;
    if !valid_protocol_identifier(&session_id) {
        return Err(unavailable_worktree());
    }
    let permit = launches.admit()?;
    let descriptor = profile
        .descriptor_path
        .as_deref()
        .ok_or_else(unavailable_worktree)?;
    let name = profile.name.as_deref().ok_or_else(config_invalid)?;
    let answer = read_local_node(
        descriptor,
        "desktop_editor_session",
        "session.show",
        json!({ "includeWorktreePath": true, "sessionId": session_id }),
    )
    .await?;
    let path = worktree_path(&answer, &session_id)?;
    validate_window(&window)?;
    let mut command = configured_command(name, path)?;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::TransportFailed,
                "The configured editor could not open the worktree.",
            )
        })?;
    std::thread::spawn(move || {
        let _permit = permit;
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_every_argument_whole() {
        let command = editor_command(br#"["/usr/bin/open", "-a", "My Editor"]"#, "/checkout/a b")
            .expect("editor command");
        assert_eq!(command.get_program(), "/usr/bin/open");
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            ["-a", "My Editor", "/checkout/a b"]
        );
        assert!(editor_command(br#"["editor"]"#, "/checkout").is_err());
        assert!(editor_command(br#"["/editor", "\u0000"]"#, "/checkout").is_err());
    }

    #[test]
    fn opens_only_a_path_for_the_requested_session_and_a_retained_worktree() {
        let mut answer = json!({
            "payload": {
                "ok": true,
                "result": {
                    "method": "session.show",
                    "session": {
                        "id": "session_one",
                        "worktree": {"state": "active", "path": "/checkout/one"}
                    }
                }
            }
        });
        assert_eq!(
            worktree_path(&answer, "session_one").unwrap(),
            "/checkout/one"
        );
        assert!(worktree_path(&answer, "session_other").is_err());
        let tree = &mut answer["payload"]["result"]["session"]["worktree"];
        tree["state"] = json!("removed");
        assert!(worktree_path(&answer, "session_one").is_err());
        answer["payload"]["result"]["session"]["worktree"] = json!({"state": "active"});
        assert!(worktree_path(&answer, "session_one").is_err());
    }
}
