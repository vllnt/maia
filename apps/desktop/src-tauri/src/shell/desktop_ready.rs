use std::env;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::WebviewWindow;

use crate::shell::renderer_origin::is_trusted_renderer_window;

/// Set by a local self-update follower; an ordinary launch never has it.
const READY_FILE_VARIABLE: &str = "MAIA_DESKTOP_READY_FILE";

/// Baked in by `build.rs`; absent in a development build.
pub(crate) const BUILD_COMMIT: Option<&str> = option_env!("MAIA_DESKTOP_BUILD_COMMIT");
const BUILD_TREE: Option<&str> = option_env!("MAIA_DESKTOP_BUILD_TREE");

#[derive(Debug, Serialize)]
pub struct DesktopReadyError {
    message: &'static str,
}

fn ready_record(pid: u32, ready_at: u64) -> Value {
    json!({
        "commit": BUILD_COMMIT,
        "tree": BUILD_TREE,
        "pid": pid,
        "readyAt": ready_at,
    })
}

fn unix_millis() -> u64 {
    match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(elapsed) => u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX),
        Err(_) => 0,
    }
}

fn write_then_rename(temporary: &Path, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = fs::File::create(temporary)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    fs::rename(temporary, path)
}

/// Writes through a sibling temporary file so a reader never sees a partial record.
fn write_ready_file(path: &Path, record: &Value) -> std::io::Result<()> {
    let temporary = path.with_extension(format!("tmp-{}", process::id()));
    let result = write_then_rename(&temporary, path, record.to_string().as_bytes());
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

/// The command's decision, apart from the window and the environment it reads:
/// an untrusted window and a relative path are refused, and with no path set
/// there is nothing to record.
fn report_ready(trusted: bool, path: Option<PathBuf>, pid: u32) -> Result<(), DesktopReadyError> {
    if !trusted {
        return Err(DesktopReadyError {
            message: "Desktop readiness denied this window or origin.",
        });
    }
    let Some(path) = path else {
        return Ok(());
    };
    if !path.is_absolute() {
        return Err(DesktopReadyError {
            message: "The readiness file path must be absolute.",
        });
    }
    write_ready_file(&path, &ready_record(pid, unix_millis())).map_err(|_| DesktopReadyError {
        message: "The readiness record could not be written.",
    })
}

/// Records that the renderer mounted, for the follower that launched this
/// build. Without `MAIA_DESKTOP_READY_FILE` it does nothing.
#[tauri::command]
pub async fn shell_ready(window: WebviewWindow) -> Result<(), DesktopReadyError> {
    report_ready(
        is_trusted_renderer_window(&window),
        env::var_os(READY_FILE_VARIABLE).map(PathBuf::from),
        process::id(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let leaf = format!("maia-desktop-ready-{name}-{}", process::id());
        env::temp_dir().join(leaf)
    }

    #[test]
    fn the_record_is_written_whole_and_leaves_no_temporary_file() {
        let directory = scratch("whole");
        fs::create_dir_all(&directory).expect("create directory");
        let path = directory.join("ready.json");
        let record = ready_record(42, 7);
        write_ready_file(&path, &record).expect("write record");
        let text = fs::read_to_string(&path).expect("read record");
        let written: Value = serde_json::from_str(&text).expect("parse record");
        assert_eq!(written["pid"], 42);
        assert_eq!(written["readyAt"], 7);
        let entries = fs::read_dir(&directory).expect("list directory");
        assert_eq!(entries.count(), 1);
        fs::remove_dir_all(&directory).expect("remove directory");
    }

    #[test]
    fn a_missing_directory_is_an_error_and_leaves_nothing_behind() {
        let directory = scratch("absent");
        let path = directory.join("ready.json");
        let record = ready_record(1, 1);
        assert!(write_ready_file(&path, &record).is_err());
        assert!(!directory.exists());
    }

    #[test]
    fn a_trusted_window_with_an_absolute_path_records_its_process() {
        let directory = scratch("report");
        fs::create_dir_all(&directory).expect("create directory");
        let path = directory.join("ready.json");
        report_ready(true, Some(path.clone()), 9).expect("report ready");
        let text = fs::read_to_string(&path).expect("read record");
        let written: Value = serde_json::from_str(&text).expect("parse record");
        assert_eq!(written["pid"], 9);
        fs::remove_dir_all(&directory).expect("remove directory");
    }

    #[test]
    fn an_untrusted_window_is_denied_and_nothing_is_written() {
        let directory = scratch("untrusted");
        fs::create_dir_all(&directory).expect("create directory");
        let path = directory.join("ready.json");
        assert!(report_ready(false, Some(path.clone()), 9).is_err());
        assert!(!path.exists());
        fs::remove_dir_all(&directory).expect("remove directory");
    }

    #[test]
    fn a_relative_path_is_refused_and_nothing_is_written() {
        let path = PathBuf::from(format!(
            "maia-desktop-ready-relative-{}.json",
            process::id()
        ));
        assert!(report_ready(true, Some(path.clone()), 9).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn without_a_readiness_file_there_is_nothing_to_record() {
        assert!(report_ready(true, None, 9).is_ok());
    }
}
