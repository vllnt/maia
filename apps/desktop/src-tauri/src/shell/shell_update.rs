//! The shell's own updates, behind one interface (D-416 tier 3, DU).
//!
//! An `UpdateSource` says whether a newer native shell is downloaded,
//! verified and ready, and installs it for the next launch; a failed install
//! leaves the running app and its bundle as they were. The shell restarts
//! onto an installed update only when the page reports itself idle, or when
//! the person chose to update now. The page decides what busy means: a
//! running turn, or unsent text.
//!
//! No source downloads anything yet. The transport (the updater plugin with
//! signed artifacts, or a verified download of our own) waits on D-DU, so
//! the app runs with `NoSource` and answers that no update is ready.

use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{Manager, State, WebviewWindow};

use crate::node::node_bridge::{validate_window, BridgeError, BridgeErrorReason};

/// The longest version text the page decodes (the SDK's bound).
const MAX_VERSION_CHARACTERS: usize = 128;

/// A newer native shell the source holds, verified and ready to install.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ReadyUpdate {
    pub(crate) version: String,
}

/// Where native updates come from. Each call answers at once: a source
/// downloads and verifies in the background, never inside these calls.
pub(crate) trait UpdateSource: Send + Sync {
    /// The update ready to install, if one is.
    fn ready(&self) -> Option<ReadyUpdate>;
    /// Installs `update` for the next launch. A source installs only an
    /// updater artifact whose signature verified against the public key in
    /// the app's config, and refuses any other. On failure the running app
    /// and its bundle stay as they were, so the next launch is the same
    /// version. An install may take seconds and blocks its thread.
    fn install(&self, update: &ReadyUpdate) -> Result<(), &'static str>;
}

/// The source until D-DU chooses a transport: nothing is ever ready.
struct NoSource;

impl UpdateSource for NoSource {
    fn ready(&self) -> Option<ReadyUpdate> {
        None
    }

    fn install(&self, _update: &ReadyUpdate) -> Result<(), &'static str> {
        Err("No update source is configured.")
    }
}

/// When the page asks the shell to apply a ready update.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ApplyWhen {
    Idle,
    Now,
}

/// What the shell did with an apply.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Applied {
    /// Applying now would interrupt the busy page; nothing changed.
    Busy,
    NothingReady,
    /// The update is installed and the app restarts onto it.
    Restarting,
    /// The update installs and the app restarts once the page reports itself idle.
    WaitingForIdle,
}

#[derive(Debug, Serialize)]
pub struct ApplyAnswer {
    outcome: Applied,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct NativeUpdate {
    ready: bool,
    version: String,
}

/// The status record `readShellUpdateStatus` decodes. The shell keeps no
/// bundle store yet (ZU3a), so it reports no pending bundle and no fallback.
#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    bundle_version: String,
    fallback: Option<()>,
    native_update: Option<NativeUpdate>,
    pending_bundle: Option<()>,
}

struct PageState {
    busy: bool,
    waiting_for_idle: bool,
}

/// A page counts as busy until it reports itself idle, so an update never
/// interrupts a turn the shell has not heard about.
impl Default for PageState {
    fn default() -> Self {
        Self {
            busy: true,
            waiting_for_idle: false,
        }
    }
}

/// Process-wide update state: the source and what the page last reported.
#[derive(Clone)]
pub struct ShellUpdates {
    source: Arc<dyn UpdateSource>,
    page: Arc<Mutex<PageState>>,
}

impl Default for ShellUpdates {
    fn default() -> Self {
        Self::with_source(Box::new(NoSource))
    }
}

fn usable_version(version: &str) -> bool {
    let length = version.chars().count();
    (1..=MAX_VERSION_CHARACTERS).contains(&length) && !version.chars().any(char::is_control)
}

fn unavailable() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::TransportFailed,
        "The update state is unavailable.",
    )
}

impl ShellUpdates {
    pub(crate) fn with_source(source: Box<dyn UpdateSource>) -> Self {
        Self {
            source: Arc::from(source),
            page: Arc::new(Mutex::new(PageState::default())),
        }
    }

    /// Runs `work` on the blocking pool: an install swaps the app bundle on
    /// disk while it holds the page's lock, which must not stall an async
    /// worker of the runtime.
    async fn off_the_runtime<T: Send + 'static>(
        &self,
        work: impl FnOnce(&Self) -> Result<T, BridgeError> + Send + 'static,
    ) -> Result<T, BridgeError> {
        let updates = self.clone();
        tauri::async_runtime::spawn_blocking(move || work(&updates))
            .await
            .map_err(|_| unavailable())?
    }

    /// A ready update whose version the page can read; any other is none.
    fn ready(&self) -> Option<ReadyUpdate> {
        self.source
            .ready()
            .filter(|update| usable_version(&update.version))
    }

    pub(crate) fn status(&self, bundle_version: &str) -> UpdateStatus {
        UpdateStatus {
            bundle_version: bundle_version.to_owned(),
            fallback: None,
            native_update: self.ready().map(|update| NativeUpdate {
                ready: true,
                version: update.version,
            }),
            pending_bundle: None,
        }
    }

    /// Installs the ready update. A failed install keeps the running version
    /// and clears a wait, so the shell never restarts onto a half install.
    fn install(&self, page: &mut PageState) -> Result<Applied, BridgeError> {
        page.waiting_for_idle = false;
        let Some(update) = self.ready() else {
            return Ok(Applied::NothingReady);
        };
        self.source.install(&update).map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::TransportFailed,
                "The update could not be installed; the app keeps its version.",
            )
        })?;
        Ok(Applied::Restarting)
    }

    /// Applies the ready update `now`, or when the page is `idle`.
    pub(crate) fn apply(&self, when: ApplyWhen) -> Result<Applied, BridgeError> {
        let mut page = self.page.lock().map_err(|_| unavailable())?;
        if self.ready().is_none() {
            page.waiting_for_idle = false;
            return Ok(Applied::NothingReady);
        }
        match (when, page.busy) {
            (ApplyWhen::Now, true) => Ok(Applied::Busy),
            (ApplyWhen::Idle, true) => {
                page.waiting_for_idle = true;
                Ok(Applied::WaitingForIdle)
            }
            (_, false) => self.install(&mut page),
        }
    }

    /// Records whether the page is busy. Answers `true` when the shell
    /// should restart now: the page became idle with an update waiting.
    pub(crate) fn page_busy(&self, busy: bool) -> Result<bool, BridgeError> {
        let mut page = self.page.lock().map_err(|_| unavailable())?;
        page.busy = busy;
        if busy || !page.waiting_for_idle {
            return Ok(false);
        }
        Ok(self.install(&mut page)? == Applied::Restarting)
    }
}

/// Asks the app to restart through its exit path, so the Node's child and
/// the remote tunnels shut down as on a quit.
fn restart(window: &WebviewWindow) {
    window.app_handle().request_restart();
}

/// What the shell knows about updates of the page and of itself.
#[tauri::command]
pub async fn shell_update_status(
    window: WebviewWindow,
    updates: State<'_, ShellUpdates>,
) -> Result<UpdateStatus, BridgeError> {
    validate_window(&window)?;
    let version = window.app_handle().package_info().version.to_string();
    Ok(updates.status(&version))
}

/// The page reports whether it is busy; becoming idle applies an update
/// that waits for it.
#[tauri::command]
pub async fn page_busy_set(
    window: WebviewWindow,
    updates: State<'_, ShellUpdates>,
    busy: bool,
) -> Result<(), BridgeError> {
    validate_window(&window)?;
    let restart_now = updates
        .off_the_runtime(move |updates| updates.page_busy(busy))
        .await?;
    if restart_now {
        restart(&window);
    }
    Ok(())
}

/// Applies the ready native update now, or once the page is idle.
#[tauri::command]
pub async fn shell_update_apply(
    window: WebviewWindow,
    updates: State<'_, ShellUpdates>,
    when: ApplyWhen,
) -> Result<ApplyAnswer, BridgeError> {
    validate_window(&window)?;
    let outcome = updates
        .off_the_runtime(move |updates| updates.apply(when))
        .await?;
    if outcome == Applied::Restarting {
        restart(&window);
    }
    Ok(ApplyAnswer { outcome })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    /// A source with a scripted ready update that records each install.
    #[derive(Default)]
    struct ScriptedSource {
        ready: Mutex<Option<ReadyUpdate>>,
        installs: Mutex<Vec<String>>,
        install_threads: Mutex<Vec<std::thread::ThreadId>>,
        fails: bool,
    }

    impl UpdateSource for Arc<ScriptedSource> {
        fn ready(&self) -> Option<ReadyUpdate> {
            self.ready.lock().expect("ready").clone()
        }

        fn install(&self, update: &ReadyUpdate) -> Result<(), &'static str> {
            self.install_threads
                .lock()
                .expect("threads")
                .push(std::thread::current().id());
            if self.fails {
                return Err("bad signature");
            }
            self.installs
                .lock()
                .expect("installs")
                .push(update.version.clone());
            Ok(())
        }
    }

    fn scripted(version: Option<&str>, fails: bool) -> (ShellUpdates, Arc<ScriptedSource>) {
        let source = Arc::new(ScriptedSource {
            ready: Mutex::new(version.map(|version| ReadyUpdate {
                version: version.to_owned(),
            })),
            fails,
            ..ScriptedSource::default()
        });
        (
            ShellUpdates::with_source(Box::new(Arc::clone(&source))),
            source,
        )
    }

    fn installs(source: &ScriptedSource) -> Vec<String> {
        source.installs.lock().expect("installs").clone()
    }

    #[test]
    fn with_no_source_the_status_names_the_bundle_and_nothing_ready() {
        let updates = ShellUpdates::default();
        assert_eq!(
            serde_json::to_value(updates.status("1.4.0")).expect("json"),
            serde_json::json!({
                "bundleVersion": "1.4.0",
                "fallback": null,
                "nativeUpdate": null,
                "pendingBundle": null,
            })
        );
        assert_eq!(
            updates.apply(ApplyWhen::Now).expect("apply"),
            Applied::NothingReady
        );
        assert_eq!(
            updates.apply(ApplyWhen::Idle).expect("apply"),
            Applied::NothingReady
        );
        assert!(!updates.page_busy(false).expect("busy"));
    }

    #[test]
    fn a_ready_update_shows_in_the_status_and_one_with_an_unusable_version_does_not() {
        let (updates, _) = scripted(Some("0.1.0-canary.92"), false);
        assert_eq!(
            serde_json::to_value(updates.status("0.1.0-canary.91")).expect("json")["nativeUpdate"],
            serde_json::json!({ "ready": true, "version": "0.1.0-canary.92" })
        );
        for version in ["", "1.0\n", &"9".repeat(MAX_VERSION_CHARACTERS + 1)] {
            let (updates, source) = scripted(Some(version), false);
            assert_eq!(updates.status("1").native_update, None);
            assert_eq!(
                updates.apply(ApplyWhen::Now).expect("apply"),
                Applied::NothingReady
            );
            assert!(installs(&source).is_empty());
        }
    }

    #[test]
    fn a_page_that_has_not_reported_idle_counts_as_busy() {
        let (updates, source) = scripted(Some("2.0.0"), false);
        assert_eq!(updates.apply(ApplyWhen::Now).expect("apply"), Applied::Busy);
        assert_eq!(
            updates.apply(ApplyWhen::Idle).expect("apply"),
            Applied::WaitingForIdle
        );
        assert!(installs(&source).is_empty());
    }

    #[test]
    fn a_page_that_reported_idle_applies_now_or_on_idle_at_once() {
        for when in [ApplyWhen::Now, ApplyWhen::Idle] {
            let (updates, source) = scripted(Some("2.0.0"), false);
            assert!(!updates.page_busy(false).expect("idle"));
            assert_eq!(updates.apply(when).expect("apply"), Applied::Restarting);
            assert_eq!(installs(&source), ["2.0.0"]);
        }
    }

    #[test]
    fn an_install_runs_off_the_thread_that_awaits_it() {
        let (updates, source) = scripted(Some("2.0.0"), false);
        updates.page_busy(false).expect("idle");
        let outcome = tauri::async_runtime::block_on(
            updates.off_the_runtime(|updates| updates.apply(ApplyWhen::Now)),
        )
        .expect("apply");
        assert_eq!(outcome, Applied::Restarting);
        let threads = source.install_threads.lock().expect("threads").clone();
        assert_eq!(threads.len(), 1);
        assert_ne!(threads[0], std::thread::current().id());
    }

    #[test]
    fn a_busy_page_refuses_now_and_waits_for_idle_before_it_installs() {
        let (updates, source) = scripted(Some("2.0.0"), false);
        assert!(!updates.page_busy(true).expect("busy"));
        assert_eq!(updates.apply(ApplyWhen::Now).expect("apply"), Applied::Busy);
        assert_eq!(
            updates.apply(ApplyWhen::Idle).expect("apply"),
            Applied::WaitingForIdle
        );
        assert!(!updates.page_busy(true).expect("still busy"));
        assert!(installs(&source).is_empty());
        assert!(updates.page_busy(false).expect("idle"));
        assert_eq!(installs(&source), ["2.0.0"]);
        assert!(!updates.page_busy(true).expect("busy again"));
        assert!(!updates.page_busy(false).expect("idle again"));
        assert_eq!(installs(&source), ["2.0.0"]);
    }

    #[test]
    fn a_failed_install_keeps_the_version_restarts_nothing_and_ends_the_wait() {
        let (updates, source) = scripted(Some("2.0.0"), true);
        updates.page_busy(false).expect("idle");
        let refused = updates.apply(ApplyWhen::Now).expect_err("a refusal");
        assert!(matches!(refused.reason, BridgeErrorReason::TransportFailed));
        updates.page_busy(true).expect("busy");
        assert_eq!(
            updates.apply(ApplyWhen::Idle).expect("apply"),
            Applied::WaitingForIdle
        );
        assert!(updates.page_busy(false).is_err());
        assert!(!updates.page_busy(false).expect("no wait left"));
        assert!(installs(&source).is_empty());
    }

    #[test]
    fn an_update_withdrawn_while_waiting_restarts_nothing() {
        let (updates, source) = scripted(Some("2.0.0"), false);
        updates.page_busy(true).expect("busy");
        updates.apply(ApplyWhen::Idle).expect("apply");
        *source.ready.lock().expect("ready") = None;
        assert!(!updates.page_busy(false).expect("idle"));
        assert!(installs(&source).is_empty());
    }

    #[test]
    fn apply_when_and_the_outcome_use_the_sdk_spelling() {
        assert_eq!(
            serde_json::from_value::<ApplyWhen>(serde_json::json!("idle")).expect("idle"),
            ApplyWhen::Idle
        );
        assert!(serde_json::from_value::<ApplyWhen>(serde_json::json!("later")).is_err());
        assert_eq!(
            serde_json::to_value(ApplyAnswer {
                outcome: Applied::WaitingForIdle
            })
            .expect("json"),
            serde_json::json!({ "outcome": "waiting_for_idle" })
        );
    }
}
