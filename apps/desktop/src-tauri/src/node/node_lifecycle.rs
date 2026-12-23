//! Local Node lifecycle: use the profile's ready Node, or start
//! `maia-node --desktop --profile <name>` as a supervised child that Desktop
//! stops when it exits. A bundled app first makes the Maia home hold a usable
//! Node and, after installing one, the per-user service (`node_setup`).
//! Desktop never stops a Node it did not start; the Node keeps all product
//! authority.

use serde::Serialize;
use serde_json::Value;
use std::{
    ffi::OsString,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, ChildStdout, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, State, WebviewWindow};

use crate::node::node_bridge::{
    probe_ready_node, validate_window, BridgeError, DesktopNodeProfile, ReadyNode,
};
use crate::node::node_setup::{self, NodeBundle, Prepared};
use crate::profile::profile_setting::valid_profile_name;
use crate::profile::release_channel::ChannelName;

const READY_TIMEOUT: Duration = Duration::from_secs(60);
const STOP_GRACE: Duration = Duration::from_secs(10);
const RESTART_INTERVAL: Duration = Duration::from_secs(5);
const POLL_INTERVAL: Duration = Duration::from_millis(50);
const MAX_READY_LINE_BYTES: u64 = 8_192;
const CAPABILITIES_SCHEMA: &str = "maia.shell/capabilities/v1";
const SERVICE_SHOW_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_SERVICE_SHOW_BYTES: u64 = 65_536;
/// Each setup step: unpacking and flushing the release is the slow one.
const SETUP_STEP_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_SETUP_ANSWER_BYTES: u64 = 1_048_576;
/// How long a Node the service manager starts has to publish its descriptor.
const SERVICE_READY_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeOwner {
    /// Desktop started this Node and stops it on exit.
    Desktop,
    /// Another process started this Node; Desktop never stops it.
    External,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LifecycleReason {
    ExecutableInvalid,
    ExitedBeforeReady,
    ExitedAfterReady,
    IdentityMismatch,
    /// The bundled Node could not be installed or selected; the setup log says why.
    InstallFailed,
    NodeNotRunning,
    PlatformUnsupported,
    ProfileInvalid,
    ReadinessInvalid,
    ReadinessTimeout,
    SpawnFailed,
}

/// What Desktop knows about its Node; never inferred from renderer state.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum NodeLifecycleState {
    Detecting,
    Starting {
        profile: String,
    },
    Ready {
        instance_id: String,
        owner: NodeOwner,
        pid: u32,
        profile: String,
    },
    /// No Node can be used and Desktop is not configured to start one.
    /// `profile` is the shell's valid profile, omitted when it holds none
    /// (`profile_invalid` never carries one).
    Unavailable {
        reason: LifecycleReason,
        #[serde(skip_serializing_if = "Option::is_none")]
        profile: Option<String>,
    },
    /// Starting or keeping the Node failed; `profile` as for `Unavailable`.
    Failed {
        reason: LifecycleReason,
        #[serde(skip_serializing_if = "Option::is_none")]
        profile: Option<String>,
    },
}

/// Retains the private stdin writer and reaps the exact child on every Rust exit.
struct OwnedChild(Child);

impl Drop for OwnedChild {
    fn drop(&mut self) {
        stop_child(&mut self.0, STOP_GRACE);
    }
}

impl OwnedChild {
    fn id(&self) -> u32 {
        self.0.id()
    }
    fn try_wait(&mut self) -> std::io::Result<Option<std::process::ExitStatus>> {
        self.0.try_wait()
    }
}

struct Supervision {
    child: Option<OwnedChild>,
    last_spawn: Option<Instant>,
    state: NodeLifecycleState,
}

pub struct NodeLifecycle {
    descriptor_path: Option<PathBuf>,
    executable: Option<PathBuf>,
    profile: Option<String>,
    /// The release channel the app was built as, for the capability report.
    channel: ChannelName,
    supervision: Mutex<Supervision>,
    closing: Arc<AtomicBool>,
    /// One `service show` at a time, so a renderer cannot pile up processes.
    checking_capabilities: AtomicBool,
    /// The running check's process group, so `shutdown` can end it.
    check_group: Arc<Mutex<Option<libc::pid_t>>>,
    /// The Node release the app carries; none in a build without one.
    bundle: OnceLock<NodeBundle>,
    /// The running setup step's process group, so `shutdown` can end it.
    setup_group: Arc<Mutex<Option<libc::pid_t>>>,
}

/// Where a bundled start goes after setup.
enum Setup {
    /// The service manager started the Node and it is ready.
    Ready(ReadyNode),
    /// Start the home's launcher as a supervised child.
    Start(PathBuf),
    Failed,
}

impl NodeLifecycle {
    /// Starts a Node only from a development build; see `development_executable`.
    pub fn new(profile: &DesktopNodeProfile, channel: ChannelName) -> Self {
        let mut lifecycle = Self::with_executable(profile, development_executable());
        lifecycle.channel = channel;
        lifecycle
    }

    fn with_executable(profile: &DesktopNodeProfile, executable: Option<PathBuf>) -> Self {
        Self {
            descriptor_path: profile.descriptor_path.clone(),
            executable,
            profile: profile.name.clone(),
            channel: ChannelName::Stable,
            closing: Arc::new(AtomicBool::new(false)),
            checking_capabilities: AtomicBool::new(false),
            check_group: Arc::new(Mutex::new(None)),
            bundle: OnceLock::new(),
            setup_group: Arc::new(Mutex::new(None)),
            supervision: Mutex::new(Supervision {
                child: None,
                last_spawn: None,
                state: NodeLifecycleState::Detecting,
            }),
        }
    }

    /// The profile a state may name: the shell's own, and only when valid.
    fn named_profile(&self) -> Option<String> {
        self.profile
            .clone()
            .filter(|profile| valid_profile_name(profile))
    }

    fn unavailable(&self, reason: LifecycleReason) -> NodeLifecycleState {
        NodeLifecycleState::Unavailable {
            reason,
            profile: self.named_profile(),
        }
    }

    fn failed(&self, reason: LifecycleReason) -> NodeLifecycleState {
        NodeLifecycleState::Failed {
            reason,
            profile: self.named_profile(),
        }
    }

    fn set(&self, state: NodeLifecycleState) -> NodeLifecycleState {
        if let Ok(mut supervision) = self.supervision.lock() {
            supervision.state = state.clone();
        }
        state
    }

    /// Reports the child's exit and returns the recorded state.
    fn reap(&self) -> NodeLifecycleState {
        let Ok(mut supervision) = self.supervision.lock() else {
            return self.failed(LifecycleReason::ExitedAfterReady);
        };
        let exited = supervision
            .child
            .as_mut()
            .is_some_and(|child| !matches!(child.try_wait(), Ok(None)));
        if exited {
            supervision.child = None;
            supervision.state = self.failed(LifecycleReason::ExitedAfterReady);
        }
        supervision.state.clone()
    }

    fn supervising(&self) -> bool {
        self.supervision
            .lock()
            .map(|supervision| {
                supervision.child.is_some()
                    || matches!(supervision.state, NodeLifecycleState::Starting { .. })
            })
            .unwrap_or(true)
    }

    async fn detect(&self, descriptor_path: &Path) -> Option<ReadyNode> {
        probe_ready_node(descriptor_path).await.ok()
    }

    /// Re-detects an external Node unless Desktop supervises its own.
    pub async fn status(&self) -> NodeLifecycleState {
        let state = self.reap();
        if self.closing.load(Ordering::Acquire) || self.supervising() {
            return state;
        }
        let Some(descriptor_path) = self.descriptor_path.as_deref() else {
            return state;
        };
        match self.detect(descriptor_path).await {
            Some(node) => self.set(ready(node, NodeOwner::External)),
            None if matches!(state, NodeLifecycleState::Ready { .. }) => {
                self.set(self.unavailable(LifecycleReason::NodeNotRunning))
            }
            None => state,
        }
    }

    /// The release the app carries, from its resource folder; a second call changes nothing.
    pub fn use_bundle(&self, directory: &Path) {
        if let Some(bundle) = NodeBundle::load(directory) {
            let _ = self.bundle.set(bundle);
        }
    }

    /// Uses a ready Node, or starts and supervises one, after making the Maia
    /// home hold the bundled Node when the app carries one. Idempotent, and
    /// rate-limited so a hostile renderer cannot cause a spawn storm.
    pub async fn start(&self) -> NodeLifecycleState {
        let state = self.reap();
        if self.closing.load(Ordering::Acquire) || self.supervising() {
            return state;
        }
        let (Some(profile), Some(descriptor_path)) =
            (self.profile.clone(), self.descriptor_path.clone())
        else {
            return self.set(self.unavailable(if self.profile.is_none() {
                LifecycleReason::ProfileInvalid
            } else {
                LifecycleReason::PlatformUnsupported
            }));
        };
        if let Some(node) = self.detect(&descriptor_path).await {
            return self.set(ready(node, NodeOwner::External));
        }
        let bundle = self.bundle.get().cloned();
        match &self.executable {
            None if bundle.is_none() => {
                return self.set(self.unavailable(LifecycleReason::NodeNotRunning))
            }
            Some(executable) if !valid_executable(executable) => {
                return self.set(self.unavailable(LifecycleReason::ExecutableInvalid))
            }
            _ => {}
        }
        {
            let Ok(mut supervision) = self.supervision.lock() else {
                return state;
            };
            if self.closing.load(Ordering::Acquire)
                || supervision.child.is_some()
                || matches!(supervision.state, NodeLifecycleState::Starting { .. })
                || supervision
                    .last_spawn
                    .is_some_and(|last| last.elapsed() < RESTART_INTERVAL)
            {
                return supervision.state.clone();
            }
            supervision.last_spawn = Some(Instant::now());
            supervision.state = NodeLifecycleState::Starting {
                profile: profile.clone(),
            };
        }
        let executable = match (self.executable.clone(), bundle) {
            (Some(executable), _) => executable,
            (None, Some(bundle)) => match self.set_up(bundle, &profile, &descriptor_path).await {
                Setup::Ready(node) => return self.set(ready(node, NodeOwner::External)),
                Setup::Start(launcher) if valid_executable(&launcher) => launcher,
                Setup::Start(_) => {
                    return self.set(self.failed(LifecycleReason::ExecutableInvalid))
                }
                Setup::Failed => return self.set(self.failed(LifecycleReason::InstallFailed)),
            },
            (None, None) => return self.set(self.unavailable(LifecycleReason::NodeNotRunning)),
        };
        if self.closing.load(Ordering::Acquire) {
            return self.set(self.failed(LifecycleReason::SpawnFailed));
        }
        let spawned = {
            let profile = profile.clone();
            let closing = Arc::clone(&self.closing);
            tauri::async_runtime::spawn_blocking(move || {
                start_child_until_closed(&executable, &profile, READY_TIMEOUT, &closing)
            })
            .await
        };
        let (child, record) = match spawned {
            Ok(Ok(started)) => started,
            Ok(Err(reason)) => return self.set(self.failed(reason)),
            Err(_) => return self.set(self.failed(LifecycleReason::SpawnFailed)),
        };
        match self.detect(&descriptor_path).await {
            Some(node) if node.pid == child.id() && node.instance_id == record.instance_id => {
                if let Ok(mut supervision) = self.supervision.lock() {
                    if !self.closing.load(Ordering::Acquire) {
                        supervision.child = Some(child);
                        supervision.state = ready(node, NodeOwner::Desktop);
                        return supervision.state.clone();
                    }
                }
                let _ = tauri::async_runtime::spawn_blocking(move || drop(child)).await;
                self.reap()
            }
            _ => {
                // Stopping waits up to the grace period; keep it off the async runtime.
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    drop(child);
                })
                .await;
                self.set(self.failed(LifecycleReason::IdentityMismatch))
            }
        }
    }

    /// Runs one setup step in its own process group, with `MAIA_HOME` set to
    /// `home`, killed at its limit or when the shell closes.
    fn setup_runner(
        &self,
        home: &Path,
    ) -> impl Fn(&Path, &[OsString]) -> Result<Vec<u8>, String> + Send + 'static {
        let group = Arc::clone(&self.setup_group);
        let closing = Arc::clone(&self.closing);
        let home = home.as_os_str().to_owned();
        move |program: &Path, arguments: &[OsString]| {
            run_bounded(
                program,
                arguments,
                &[("MAIA_HOME", home.clone())],
                SETUP_STEP_TIMEOUT,
                MAX_SETUP_ANSWER_BYTES,
                &group,
                &closing,
            )
            .map(|(success, stdout, stderr)| if success { stdout } else { stderr })
        }
    }

    /// Makes the Maia home hold a usable Node (`node_setup::prepare`), then
    /// settles its service (`after_prepare`).
    async fn set_up(&self, bundle: NodeBundle, profile: &str, descriptor_path: &Path) -> Setup {
        let Some(home) = maia_home(std::env::var_os("MAIA_HOME"), std::env::var_os("HOME")) else {
            node_setup::log(profile, "setup failed: no absolute Maia home");
            return Setup::Failed;
        };
        let launcher = home.join("bin").join("maia-node");
        let run = self.setup_runner(&home);
        let prepared = {
            let owned = profile.to_owned();
            let version = bundle.version().to_owned();
            let started = Instant::now();
            let result = tauri::async_runtime::spawn_blocking(move || {
                node_setup::prepare(&bundle, &home, &owned, &run)
            })
            .await
            .unwrap_or_else(|_| Err("setup stopped".into()));
            node_setup::log(
                profile,
                &format!(
                    "bundled Node {version}: {} in {} ms",
                    match &result {
                        Ok(Prepared::Kept) => "kept the installed Node".to_owned(),
                        Ok(Prepared::Installed) => "installed and selected".to_owned(),
                        Err(why) => format!("setup failed: {why}"),
                    },
                    started.elapsed().as_millis()
                ),
            );
            result
        };
        match prepared {
            Err(_) => Setup::Failed,
            Ok(prepared) => {
                self.after_prepare(
                    prepared,
                    &launcher,
                    profile,
                    descriptor_path,
                    SERVICE_READY_TIMEOUT,
                )
                .await
            }
        }
    }

    /// On macOS the Node runs as the per-user service, which starts it now
    /// and at each login: one Node for the profile, never a second one racing
    /// the service for its lock. A Node setup just installed gets the
    /// service. A kept Node gets it too when `service show` says it has none
    /// and no definition Maia did not write: the app may have quit between
    /// `release use` and `service install`, or the install failed once, and
    /// without this every later open would run a window-bound child. Other
    /// platforms, and a kept Node with a service or an unclear answer, start
    /// the Node as the window's supervised child.
    async fn after_prepare(
        &self,
        prepared: Prepared,
        launcher: &Path,
        profile: &str,
        descriptor_path: &Path,
        ready_within: Duration,
    ) -> Setup {
        let install = cfg!(target_os = "macos")
            && match prepared {
                Prepared::Installed => true,
                Prepared::Kept => self.service_missing(launcher, profile).await,
            };
        if !install {
            return Setup::Start(launcher.to_path_buf());
        }
        if prepared == Prepared::Kept {
            node_setup::log(profile, "the kept Node has no service; installing it");
        }
        self.start_service(launcher, profile, descriptor_path, ready_within)
            .await
    }

    /// Whether the launcher answers `service show` with no service and no
    /// foreign definition; any other answer, or none, keeps things as they are.
    async fn service_missing(&self, launcher: &Path, profile: &str) -> bool {
        if !valid_executable(launcher) {
            return false;
        }
        let (launcher, profile) = (launcher.to_path_buf(), profile.to_owned());
        let group = Arc::clone(&self.setup_group);
        let closing = Arc::clone(&self.closing);
        tauri::async_runtime::spawn_blocking(move || {
            service_show(&launcher, &profile, SERVICE_SHOW_TIMEOUT, &group, &closing)
        })
        .await
        .ok()
        .flatten()
        .is_some_and(|stdout| service_absent(&stdout))
    }

    /// The service's Node once it is ready, within `within`; none otherwise.
    async fn service_node(&self, descriptor_path: &Path, within: Duration) -> Option<ReadyNode> {
        let started = Instant::now();
        while started.elapsed() < within && !self.closing.load(Ordering::Acquire) {
            if let Some(node) = self.detect(descriptor_path).await {
                return Some(node);
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        None
    }

    async fn service_step(
        &self,
        launcher: &Path,
        step: &'static str,
        profile: &str,
    ) -> Result<(), String> {
        let Some(home) = launcher.parent().and_then(Path::parent) else {
            return Err("no Maia home".into());
        };
        let run = self.setup_runner(home);
        let (launcher, profile) = (launcher.to_path_buf(), profile.to_owned());
        tauri::async_runtime::spawn_blocking(move || {
            node_setup::service(&launcher, step, &profile, &run)
        })
        .await
        .unwrap_or_else(|_| Err("setup stopped".into()))
    }

    /// Installs the service and waits for its Node. A service that fails to
    /// install is logged and the window starts the Node as its child. A
    /// service whose Node is not ready in time is removed first; when the
    /// removal fails, launchd may still start that Node, so the shell waits
    /// for it once more and otherwise fails: never a child beside a service.
    async fn start_service(
        &self,
        launcher: &Path,
        profile: &str,
        descriptor_path: &Path,
        ready_within: Duration,
    ) -> Setup {
        if !valid_executable(launcher) {
            return Setup::Start(launcher.to_path_buf());
        }
        let started = Instant::now();
        if let Err(why) = self.service_step(launcher, "install", profile).await {
            node_setup::log(
                profile,
                &format!("{why}; starting the Node for this window instead"),
            );
            return Setup::Start(launcher.to_path_buf());
        }
        if let Some(node) = self.service_node(descriptor_path, ready_within).await {
            node_setup::log(
                profile,
                &format!(
                    "service installed; its Node was ready in {} ms",
                    started.elapsed().as_millis()
                ),
            );
            return Setup::Ready(node);
        }
        let waited = ready_within.as_secs();
        if let Err(why) = self.service_step(launcher, "remove", profile).await {
            node_setup::log(
                profile,
                &format!("the service's Node was not ready within {waited} s and {why}; waiting for that Node instead of starting a second one"),
            );
            return match self.service_node(descriptor_path, ready_within).await {
                Some(node) => Setup::Ready(node),
                None => {
                    node_setup::log(profile, "the service's Node never became ready");
                    Setup::Failed
                }
            };
        }
        node_setup::log(
            profile,
            &format!("the service's Node was not ready within {waited} s; service removed; starting the Node for this window instead"),
        );
        Setup::Start(launcher.to_path_buf())
    }

    /// Stops only the Node this process started, gracefully first.
    pub fn shutdown(&self) {
        self.closing.store(true, Ordering::SeqCst);
        for slot in [&self.check_group, &self.setup_group] {
            let group = slot.lock().unwrap_or_else(|error| error.into_inner());
            if let Some(leader) = *group {
                // SAFETY: a registered leader is our child and stays unreaped until
                // `CheckChild::drop` clears the slot under this lock, so the ID names
                // its group and the leader itself, even if it left that group. The
                // results are ignored on purpose: ESRCH means the group is empty or
                // the leader has already exited.
                unsafe {
                    libc::kill(-leader, libc::SIGKILL);
                    libc::kill(leader, libc::SIGKILL);
                }
            }
        }
        // Even a poisoned state still owns its exact child and must release it.
        let child = self
            .supervision
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .child
            .take();
        drop(child);
    }

    /// Which Node service steps the page may offer: only what the Maia home's
    /// installed Node answers to `maia-node service show --profile <p> --json`
    /// now. It installs, starts and writes nothing, keeps no earlier answer, and
    /// reads every failure, slow answer or concurrent call as unconfirmed.
    pub async fn capabilities(&self) -> ShellCapabilities {
        let home = maia_home(std::env::var_os("MAIA_HOME"), std::env::var_os("HOME"));
        self.capabilities_in(home, SERVICE_SHOW_TIMEOUT).await
    }

    async fn capabilities_in(&self, home: Option<PathBuf>, timeout: Duration) -> ShellCapabilities {
        let (Some(profile), Some(home)) = (self.profile.clone(), home) else {
            return ShellCapabilities::answered(self.channel, None);
        };
        if self.closing.load(Ordering::Acquire)
            || self.checking_capabilities.swap(true, Ordering::AcqRel)
        {
            return ShellCapabilities::answered(self.channel, None);
        }
        // Clears the flag however this call ends, including when it is dropped.
        struct Checking<'a>(&'a AtomicBool);
        impl Drop for Checking<'_> {
            fn drop(&mut self) {
                self.0.store(false, Ordering::Release);
            }
        }
        let _checking = Checking(&self.checking_capabilities);
        let executable = home.join("bin").join("maia-node");
        let installed = if valid_executable(&executable) {
            let group = Arc::clone(&self.check_group);
            let closing = Arc::clone(&self.closing);
            tauri::async_runtime::spawn_blocking(move || {
                service_show(&executable, &profile, timeout, &group, &closing)
            })
            .await
            .ok()
            .flatten()
            .and_then(|stdout| service_installed(&stdout))
        } else {
            None
        };
        ShellCapabilities::answered(self.channel, installed)
    }
}

/// The capability report (D-395). A false `node_service` means the shell could
/// not confirm the service now, not that it is absent: a page that needs to
/// know asks again, at boot and after a service step, never in a loop.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellCapabilities {
    schema_version: &'static str,
    /// The shell shows its native folder chooser (`folder_pick`).
    folder_picker: bool,
    /// The installed Node answered `service show` now: it has the per-user service.
    node_service: bool,
    /// That answer's `installed`; false whenever `node_service` is false.
    node_service_installed: bool,
    /// The release channel the app was built as; the page badges all but Stable.
    channel: ChannelName,
    /// A person may type a secret's value for this machine's Node: the
    /// bridge sends `secret.set.*` to the local Node alone and the native
    /// sheet hides the value (D-356).
    secret_entry: bool,
    /// The app's version, which About shows beside the channel.
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    /// The commit the app was built from; a development build has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    build_commit: Option<&'static str>,
}

impl ShellCapabilities {
    fn answered(channel: ChannelName, installed: Option<bool>) -> Self {
        Self {
            schema_version: CAPABILITIES_SCHEMA,
            channel,
            folder_picker: crate::dialogs::folder_picker::offered(),
            node_service: installed.is_some(),
            node_service_installed: installed == Some(true),
            secret_entry: true,
            version: None,
            build_commit: crate::shell::desktop_ready::BUILD_COMMIT,
        }
    }

    /// The report of an app of `version`.
    fn built_as(self, version: String) -> Self {
        Self {
            version: Some(version),
            ..self
        }
    }
}

/// The Maia home the CLI uses: `MAIA_HOME`, else `~/.maia`. A relative or
/// empty value names no home, so the shell reports no capability.
pub(crate) fn maia_home(
    maia_home: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
) -> Option<PathBuf> {
    match maia_home {
        Some(value) => Some(PathBuf::from(value)).filter(|path| path.is_absolute()),
        None => home
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .map(|path| path.join(".maia")),
    }
}

/// `result.installed` of a successful `service show --json` answer, else none.
fn service_installed(stdout: &[u8]) -> Option<bool> {
    let answer: Value = serde_json::from_slice(stdout).ok()?;
    if answer.get("ok") != Some(&Value::Bool(true)) {
        return None;
    }
    answer.get("result")?.get("installed")?.as_bool()
}

/// Whether a `service show --json` answer says the profile has no service
/// and no definition Maia did not write (`foreign`), which an install refuses.
fn service_absent(stdout: &[u8]) -> bool {
    let foreign = serde_json::from_slice::<Value>(stdout)
        .ok()
        .and_then(|answer| answer.get("result")?.get("foreign")?.as_bool());
    service_installed(stdout) == Some(false) && foreign != Some(true)
}

/// A short-lived check in a process group of its own, which is killed as a
/// whole when dropped, together with the leader even if it left the group.
/// A helper that itself left the group is not killed and can outlive the
/// check. Its exit
/// is only observed with `WNOWAIT`, so the leader stays unreaped, and its ID
/// names this group alone, until the group is killed here.
#[cfg(unix)]
struct CheckChild {
    child: Child,
    leader: libc::pid_t,
    group: Arc<Mutex<Option<libc::pid_t>>>,
}

#[cfg(unix)]
impl CheckChild {
    /// Whether the leader exited and with status 0, without reaping it.
    fn exited(&self) -> std::io::Result<Option<bool>> {
        // SAFETY: `info` is a zeroed out-parameter; waitid only writes to it.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let flags = libc::WEXITED | libc::WNOHANG | libc::WNOWAIT;
        // SAFETY: waitid on our own child's ID, leaving it waitable.
        if unsafe { libc::waitid(libc::P_PID, self.leader as libc::id_t, &mut info, flags) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: waitid filled `info` for a child's exit (CLD_*), where the
        // pid and status fields are the ones set.
        let (pid, status) = unsafe { siginfo_child(&info) };
        Ok((pid != 0).then_some(info.si_code == libc::CLD_EXITED && status == 0))
    }
}

/// The pid and status of a child's `siginfo_t`: fields on macOS, accessors
/// over the union on Linux.
///
/// # Safety
/// `info` must come from `waitid` for a child.
#[cfg(target_os = "macos")]
unsafe fn siginfo_child(info: &libc::siginfo_t) -> (libc::pid_t, libc::c_int) {
    (info.si_pid, info.si_status)
}

#[cfg(all(unix, not(target_os = "macos")))]
unsafe fn siginfo_child(info: &libc::siginfo_t) -> (libc::pid_t, libc::c_int) {
    (info.si_pid(), info.si_status())
}

#[cfg(unix)]
impl Drop for CheckChild {
    fn drop(&mut self) {
        let mut slot = self.group.lock().unwrap_or_else(|error| error.into_inner());
        *slot = None;
        // SAFETY: the leader is our unreaped child, so the ID names its group,
        // and the leader itself even if it moved to another group. The results
        // are ignored on purpose: ESRCH means the group is empty or the leader
        // has already exited.
        unsafe {
            libc::kill(-self.leader, libc::SIGKILL);
            libc::kill(self.leader, libc::SIGKILL);
        }
        drop(slot);
        let _ = self.child.wait();
    }
}

/// Reads at most `limit + 1` bytes, so a longer answer is seen as too long
/// without holding more of it.
#[cfg(unix)]
fn read_bounded(reader: impl std::io::Read, limit: u64) -> std::io::Result<Vec<u8>> {
    use std::io::Read;

    let mut bytes = Vec::new();
    reader.take(limit + 1).read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// Runs `service show` and returns its bounded stdout when it exits 0 in time.
fn service_show(
    executable: &Path,
    profile: &str,
    timeout: Duration,
    group: &Arc<Mutex<Option<libc::pid_t>>>,
    closing: &AtomicBool,
) -> Option<Vec<u8>> {
    let arguments = ["service", "show", "--profile", profile, "--json"].map(OsString::from);
    match run_bounded(
        executable,
        &arguments,
        &[],
        timeout,
        MAX_SERVICE_SHOW_BYTES,
        group,
        closing,
    ) {
        Ok((true, stdout, _)) => Some(stdout),
        _ => None,
    }
}

/// Runs one program in a process group of its own, with `environment` added
/// to the shell's, and returns whether it exited 0, its stdout and its stderr
/// (where `maia-node --json` writes a failed answer) once it exits within
/// `timeout` with at most `limit` bytes on each. The group is registered
/// for `shutdown` before `closing` is read again, so a run either sees the
/// shell closing or is killed by it.
#[cfg(unix)]
fn run_bounded(
    executable: &Path,
    arguments: &[OsString],
    environment: &[(&str, OsString)],
    timeout: Duration,
    limit: u64,
    group: &Arc<Mutex<Option<libc::pid_t>>>,
    closing: &AtomicBool,
) -> Result<(bool, Vec<u8>, Vec<u8>), String> {
    use std::os::unix::process::CommandExt;

    let mut child = Command::new(executable)
        .process_group(0)
        .args(arguments)
        .envs(environment.iter().map(|(key, value)| (key, value)))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("could not start {}: {error}", executable.display()))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    // Fail closed: `kill` with 0 or -1 would reach this process's group or
    // every process it may signal.
    let Some(leader) = libc::pid_t::try_from(child.id())
        .ok()
        .filter(|leader| *leader > 1)
    else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("the process had no usable ID".into());
    };
    let check = CheckChild {
        child,
        leader,
        group: Arc::clone(group),
    };
    *group.lock().unwrap_or_else(|error| error.into_inner()) = Some(leader);
    if closing.load(Ordering::SeqCst) {
        return Err("the app is closing".into());
    }
    let (Some(stdout), Some(stderr)) = (stdout, stderr) else {
        return Err("no output pipe".into());
    };
    let read = |pipe: Box<dyn std::io::Read + Send>| {
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            let _ = sender.send(read_bounded(pipe, limit));
        });
        receiver
    };
    let receivers = [read(Box::new(stdout)), read(Box::new(stderr))];
    let deadline = Instant::now() + timeout;
    let success = loop {
        match check.exited() {
            Ok(Some(success)) => break success,
            Ok(None) if Instant::now() < deadline => thread::sleep(POLL_INTERVAL),
            Ok(None) => {
                return Err(format!(
                    "{} did not finish within {} s",
                    executable.display(),
                    timeout.as_secs()
                ))
            }
            Err(error) => return Err(error.to_string()),
        }
    };
    let mut outputs = Vec::with_capacity(2);
    for receiver in receivers {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let bytes = receiver
            .recv_timeout(remaining.max(POLL_INTERVAL))
            .map_err(|_| "its output did not end".to_owned())?
            .map_err(|error| error.to_string())?;
        if bytes.len() as u64 > limit {
            return Err(format!("its answer was longer than {limit} bytes"));
        }
        outputs.push(bytes);
    }
    let stderr = outputs.pop().unwrap_or_default();
    let stdout = outputs.pop().unwrap_or_default();
    Ok((success, stdout, stderr))
}

/// Process groups and bounded setup steps exist on Unix alone.
#[cfg(not(unix))]
fn run_bounded(
    _executable: &Path,
    _arguments: &[OsString],
    _environment: &[(&str, OsString)],
    _timeout: Duration,
    _limit: u64,
    _group: &Arc<Mutex<Option<libc::pid_t>>>,
    _closing: &AtomicBool,
) -> Result<(bool, Vec<u8>, Vec<u8>), String> {
    Err("not supported on this platform".into())
}

/// A development build (`pnpm dev:desktop` enables `dev-node-executable`) starts
/// the absolute `maia-node` that `MAIA_DESKTOP_NODE_EXECUTABLE` names. Every
/// other build reads no override: it uses the profile's ready Node or reports
/// `node_not_running`.
#[cfg(feature = "dev-node-executable")]
fn development_executable() -> Option<PathBuf> {
    std::env::var_os("MAIA_DESKTOP_NODE_EXECUTABLE").map(PathBuf::from)
}

#[cfg(not(feature = "dev-node-executable"))]
fn development_executable() -> Option<PathBuf> {
    None
}

impl Drop for NodeLifecycle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn ready(node: ReadyNode, owner: NodeOwner) -> NodeLifecycleState {
    NodeLifecycleState::Ready {
        instance_id: node.instance_id,
        owner,
        pid: node.pid,
        profile: node.profile,
    }
}

#[tauri::command]
pub async fn node_lifecycle_status(
    window: WebviewWindow,
    lifecycle: State<'_, NodeLifecycle>,
) -> Result<NodeLifecycleState, BridgeError> {
    validate_window(&window)?;
    Ok(lifecycle.status().await)
}

#[tauri::command]
pub async fn node_lifecycle_start(
    window: WebviewWindow,
    lifecycle: State<'_, NodeLifecycle>,
) -> Result<NodeLifecycleState, BridgeError> {
    validate_window(&window)?;
    Ok(lifecycle.start().await)
}

/// Which Node service steps the installed Node supports, as it answers now (D-395).
#[tauri::command]
pub async fn shell_capabilities(
    window: WebviewWindow,
    lifecycle: State<'_, NodeLifecycle>,
) -> Result<ShellCapabilities, BridgeError> {
    validate_window(&window)?;
    let version = window.app_handle().package_info().version.to_string();
    Ok(lifecycle.capabilities().await.built_as(version))
}

/// An absolute regular file this user can execute and nobody else can alter.
#[cfg(unix)]
fn valid_executable(path: &Path) -> bool {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    let uid = unsafe { libc::geteuid() };
    path.is_absolute()
        && std::fs::metadata(path).is_ok_and(|metadata| {
            let mode = metadata.permissions().mode();
            metadata.is_file()
                && mode & 0o111 != 0
                && mode & 0o022 == 0
                && (metadata.uid() == uid || metadata.uid() == 0)
        })
}

#[cfg(not(unix))]
fn valid_executable(_path: &Path) -> bool {
    false
}

/// The Node's first stdout line once it is ready.
#[derive(Debug, Eq, PartialEq)]
struct ReadyRecord {
    instance_id: String,
}

fn parse_ready_record(line: &[u8], pid: u32, profile: &str) -> Option<ReadyRecord> {
    let record: Value = serde_json::from_slice(line).ok()?;
    let valid = record["kind"] == "maia.node-api.ready"
        && record["lifecycle"] == "ready"
        && record["pid"].as_u64() == Some(u64::from(pid))
        && record["profile"] == profile
        && valid_profile_name(profile);
    let instance_id = record["instanceId"].as_str()?;
    (valid
        && !instance_id.is_empty()
        && instance_id.len() <= 128
        && instance_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-')))
    .then(|| ReadyRecord {
        instance_id: instance_id.to_owned(),
    })
}

/// Reads one bounded line, then drains stdout so the Node never blocks on it.
fn watch_stdout(stdout: ChildStdout, ready: mpsc::Sender<Option<Vec<u8>>>) {
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = Vec::new();
        let read = std::io::Read::take(std::io::Read::by_ref(&mut reader), MAX_READY_LINE_BYTES)
            .read_until(b'\n', &mut line);
        let complete = matches!(read, Ok(length) if length > 0) && line.ends_with(b"\n");
        let _ = ready.send(complete.then_some(line));
        let _ = std::io::copy(&mut reader, &mut std::io::sink());
    });
}

#[cfg(all(test, unix))]
fn start_child(
    executable: &Path,
    profile: &str,
    timeout: Duration,
) -> Result<(OwnedChild, ReadyRecord), LifecycleReason> {
    start_child_until_closed(executable, profile, timeout, &AtomicBool::new(false))
}

#[cfg(unix)]
fn start_child_until_closed(
    executable: &Path,
    profile: &str,
    timeout: Duration,
    closing: &AtomicBool,
) -> Result<(OwnedChild, ReadyRecord), LifecycleReason> {
    if closing.load(Ordering::Acquire) {
        return Err(LifecycleReason::SpawnFailed);
    }
    let mut child = OwnedChild(
        Command::new(executable)
            .args(["--desktop", "--profile", profile])
            .env("MAIA_DESKTOP_PARENT_PIPE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .map_err(|_| LifecycleReason::SpawnFailed)?,
    );
    let Some(stdout) = child.0.stdout.take() else {
        return Err(LifecycleReason::SpawnFailed);
    };
    let (sender, receiver) = mpsc::channel();
    watch_stdout(stdout, sender);
    let deadline = Instant::now() + timeout;
    let failure = loop {
        if closing.load(Ordering::Acquire) {
            break LifecycleReason::SpawnFailed;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        let received = receiver.recv_timeout(remaining.min(POLL_INTERVAL));
        if matches!(received, Err(mpsc::RecvTimeoutError::Timeout)) && Instant::now() < deadline {
            continue;
        }
        break match received {
            Ok(Some(line)) => match parse_ready_record(&line, child.id(), profile) {
                Some(record) => return Ok((child, record)),
                None => LifecycleReason::ReadinessInvalid,
            },
            Ok(None) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    LifecycleReason::ExitedBeforeReady
                } else {
                    LifecycleReason::ReadinessInvalid
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => LifecycleReason::ReadinessTimeout,
        };
    };
    Err(failure)
}

#[cfg(not(unix))]
fn start_child_until_closed(
    _executable: &Path,
    _profile: &str,
    _timeout: Duration,
    _closing: &AtomicBool,
) -> Result<(OwnedChild, ReadyRecord), LifecycleReason> {
    Err(LifecycleReason::PlatformUnsupported)
}

/// SIGTERM lets the Node drain and clean its own descendants; SIGKILL follows
/// only after `grace`.
#[cfg(unix)]
fn stop_child(child: &mut Child, grace: Duration) {
    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }
    if let Ok(pid) = libc::pid_t::try_from(child.id()) {
        unsafe { libc::kill(pid, libc::SIGTERM) };
    }
    let deadline = Instant::now() + grace;
    while Instant::now() < deadline {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        thread::sleep(POLL_INTERVAL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(not(unix))]
fn stop_child(child: &mut Child, _grace: Duration) {
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::env;
    use std::os::unix::fs::PermissionsExt;

    struct Script {
        directory: PathBuf,
        path: PathBuf,
    }

    impl Drop for Script {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.directory);
        }
    }

    fn script(body: &str) -> Script {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let directory = env::temp_dir().join(format!(
            "maia-lifecycle-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&directory).expect("script directory");
        let path = directory.join("maia-node");
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).expect("write script");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))
            .expect("executable script");
        Script { directory, path }
    }

    fn ready_line(profile: &str) -> String {
        format!(
            "printf '{{\"kind\":\"maia.node-api.ready\",\"lifecycle\":\"ready\",\"pid\":%s,\"profile\":\"{profile}\",\"instanceId\":\"instance_test\"}}\\n' $$"
        )
    }

    fn alive(pid: u32) -> bool {
        unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
    }

    #[test]
    fn a_ready_child_reports_its_own_pid_and_stops_on_sigterm() {
        let script = script(&format!(
            "[ \"$1 $2 $3\" = \"--desktop --profile work\" ] || exit 9\n{}\ntrap 'exit 0' TERM\nwhile :; do sleep 0.05; done",
            ready_line("work")
        ));
        let (mut child, record) =
            start_child(&script.path, "work", Duration::from_secs(5)).expect("ready child");
        assert_eq!(record.instance_id, "instance_test");
        let pid = child.id();
        assert!(alive(pid));
        let started = Instant::now();
        stop_child(&mut child.0, Duration::from_secs(5));
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(!alive(pid));
    }

    #[test]
    fn dropping_the_lifecycle_stops_only_its_owned_child() {
        let script = script(&format!(
            "trap 'exit 0' TERM\n{}\nwhile :; do sleep 0.05; done",
            ready_line("work")
        ));
        let (child, _) =
            start_child(&script.path, "work", Duration::from_secs(5)).expect("ready child");
        let pid = child.id();
        let lifecycle = NodeLifecycle::with_executable(&profile(Path::new("/missing")), None);
        lifecycle.supervision.lock().unwrap().child = Some(child);
        drop(lifecycle);
        let stopped = !alive(pid);
        if !stopped {
            unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) };
            unsafe { libc::waitpid(pid as libc::pid_t, std::ptr::null_mut(), 0) };
        }
        assert!(stopped, "dropping Desktop ownership orphaned its child");
    }

    #[test]
    fn attached_nodes_survive_shutdown_and_drop() {
        let script = script(&format!(
            "{}\nwhile :; do sleep 0.05; done",
            ready_line("work")
        ));
        let (external, _) = start_child(&script.path, "work", Duration::from_secs(5)).unwrap();
        let lifecycle = NodeLifecycle::with_executable(&profile(Path::new("/missing")), None);
        lifecycle.set(NodeLifecycleState::Ready {
            owner: NodeOwner::External,
            pid: external.id(),
            profile: "work".into(),
            instance_id: "external".into(),
        });
        lifecycle.shutdown();
        lifecycle.shutdown();
        drop(lifecycle);
        assert!(alive(external.id()), "an attached Node was stopped");
    }

    fn wait_until(check: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !check() {
            assert!(Instant::now() < deadline, "process fixture deadline");
            thread::sleep(POLL_INTERVAL);
        }
    }

    #[test]
    fn shutdown_cancels_a_start_waiting_for_readiness() {
        let script = script("echo $$ > \"$(dirname \"$0\")/pid\"\nwhile :; do sleep 0.05; done");
        let lifecycle = Arc::new(NodeLifecycle::with_executable(
            &profile(&script.directory.join("missing")),
            Some(script.path.clone()),
        ));
        let starting = Arc::clone(&lifecycle);
        let worker = thread::spawn(move || tauri::async_runtime::block_on(starting.start()));
        wait_until(|| script.directory.join("pid").exists());
        lifecycle.shutdown();
        assert!(matches!(
            worker.join().unwrap(),
            NodeLifecycleState::Failed { .. }
        ));
        let pid: u32 = std::fs::read_to_string(script.directory.join("pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert!(!alive(pid));
        // A renderer racing quit cannot restart a child after shutdown.
        let state = tauri::async_runtime::block_on(lifecycle.start());
        assert!(matches!(state, NodeLifecycleState::Failed { .. }));
    }

    // A separate process runs the production spawn path; the OS must close its
    // private writer even when Rust destructors and Tauri callbacks cannot run.
    #[test]
    #[ignore = "subprocess fixture launched by parent_termination_closes_the_owned_pipe"]
    fn owner_process_fixture() {
        let executable = PathBuf::from(env::var_os("MAIA_LIFECYCLE_PIPE_FIXTURE").unwrap());
        let (child, _) = start_child(&executable, "work", Duration::from_secs(30)).unwrap();
        std::fs::write(
            executable.with_extension("owner-ready"),
            child.id().to_string(),
        )
        .unwrap();
        loop {
            thread::park();
        }
    }

    /// `owner_process_fixture` as the test binary names it: the module path
    /// without the crate name, so a move of this file keeps the name true.
    fn owner_fixture() -> String {
        let (_, path) = module_path!().split_once("::").unwrap();
        format!("{path}::owner_process_fixture")
    }

    #[test]
    fn the_owner_fixture_is_a_test_the_binary_lists() {
        let name = owner_fixture();
        let listed = Command::new(env::current_exe().unwrap())
            .args(["--list", "--ignored", "--exact", &name])
            .output()
            .unwrap();
        let text = String::from_utf8(listed.stdout).unwrap();
        assert!(
            text.lines().any(|line| line == format!("{name}: test")),
            "no ignored test is named {name}: {text:?}"
        );
    }

    #[test]
    fn parent_termination_closes_the_owned_pipe() {
        for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGKILL] {
            let script = script(&format!(
                "[ \"$MAIA_DESKTOP_PARENT_PIPE\" = 1 ] || exit 9\n{}\ncat > /dev/null\necho drained > \"$0.drained\"",
                ready_line("work"),
            ));
            let mut owner = OwnedChild(
                Command::new(env::current_exe().unwrap())
                    .args(["--exact", &owner_fixture(), "--ignored"])
                    .env("MAIA_LIFECYCLE_PIPE_FIXTURE", &script.path)
                    .stdout(Stdio::null())
                    .stderr(Stdio::inherit())
                    .spawn()
                    .unwrap(),
            );
            wait_until(|| script.path.with_extension("owner-ready").exists());
            unsafe {
                libc::kill(owner.id() as libc::pid_t, signal);
            }
            owner.0.wait().unwrap();
            wait_until(|| script.path.with_extension("drained").exists());
        }
    }

    #[test]
    fn honest_failures_never_leave_a_child_running() {
        for (body, reason) in [
            ("exit 3".to_owned(), LifecycleReason::ExitedBeforeReady),
            (
                "echo not-json\nwhile :; do sleep 0.05; done".to_owned(),
                LifecycleReason::ReadinessInvalid,
            ),
            (
                format!("{}\nwhile :; do sleep 0.05; done", ready_line("other")),
                LifecycleReason::ReadinessInvalid,
            ),
            (
                "while :; do sleep 0.05; done".to_owned(),
                LifecycleReason::ReadinessTimeout,
            ),
        ] {
            let script = script(&body);
            assert_eq!(
                start_child(&script.path, "work", Duration::from_millis(500))
                    .map(|(child, _)| child.id())
                    .expect_err("unready child accepted"),
                reason,
                "{body}"
            );
        }
    }

    #[test]
    fn a_child_ignoring_sigterm_is_killed_after_the_grace_period() {
        let script = script(&format!(
            "trap '' TERM\n{}\nwhile :; do sleep 0.05; done",
            ready_line("work")
        ));
        let (mut child, _) =
            start_child(&script.path, "work", Duration::from_secs(5)).expect("ready child");
        let pid = child.id();
        stop_child(&mut child.0, Duration::from_millis(200));
        assert!(!alive(pid));
    }

    #[test]
    fn ready_records_bind_pid_profile_and_identifier() {
        let line = br#"{"kind":"maia.node-api.ready","lifecycle":"ready","pid":42,"profile":"work","instanceId":"instance_1"}"#;
        assert!(parse_ready_record(line, 42, "work").is_some());
        assert!(parse_ready_record(line, 43, "work").is_none());
        assert!(parse_ready_record(line, 42, "default").is_none());
        for invalid in [
            br#"{"kind":"maia.node-api.ready","lifecycle":"starting","pid":42,"profile":"work","instanceId":"instance_1"}"#.as_slice(),
            br#"{"kind":"maia.node-api.ready","lifecycle":"ready","pid":42,"profile":"work","instanceId":"../x"}"#,
            br#"{"kind":"other","lifecycle":"ready","pid":42,"profile":"work","instanceId":"instance_1"}"#,
            b"not json",
        ] {
            assert!(parse_ready_record(invalid, 42, "work").is_none());
        }
    }

    #[test]
    fn only_a_private_absolute_executable_is_started() {
        let script = script("exit 0");
        assert!(valid_executable(&script.path));
        assert!(!valid_executable(Path::new("maia-node")));
        assert!(!valid_executable(&script.directory));
        for mode in [0o600, 0o722, 0o702] {
            std::fs::set_permissions(&script.path, std::fs::Permissions::from_mode(mode))
                .expect("chmod");
            assert!(!valid_executable(&script.path), "{mode:o}");
        }
    }

    fn profile(descriptor_path: &Path) -> DesktopNodeProfile {
        DesktopNodeProfile {
            name: Some("work".to_owned()),
            descriptor_path: Some(descriptor_path.to_path_buf()),
        }
    }

    #[test]
    fn without_a_node_or_executable_the_state_is_honestly_unavailable() {
        let missing = env::temp_dir().join("maia-lifecycle-missing/connection.json");
        let lifecycle = NodeLifecycle::with_executable(&profile(&missing), None);
        assert_eq!(
            tauri::async_runtime::block_on(lifecycle.start()),
            NodeLifecycleState::Unavailable {
                reason: LifecycleReason::NodeNotRunning,
                profile: Some("work".into()),
            }
        );
        let invalid = NodeLifecycle::with_executable(
            &DesktopNodeProfile {
                name: None,
                descriptor_path: None,
            },
            None,
        );
        assert_eq!(
            tauri::async_runtime::block_on(invalid.start()),
            NodeLifecycleState::Unavailable {
                reason: LifecycleReason::ProfileInvalid,
                profile: None,
            }
        );
        let relative = NodeLifecycle::with_executable(&profile(&missing), Some("maia-node".into()));
        assert_eq!(
            tauri::async_runtime::block_on(relative.start()),
            NodeLifecycleState::Unavailable {
                reason: LifecycleReason::ExecutableInvalid,
                profile: Some("work".into()),
            }
        );
    }

    /// Every reason a state can report, and whether the shell can hold a
    /// valid profile alongside it: only `profile_invalid` means it holds none.
    #[test]
    fn failed_and_unavailable_name_the_profile_only_when_the_shell_holds_a_valid_one() {
        // Every reason, walked through an exhaustive match: the compiler
        // requires an arm for a new reason, and the order assertion below
        // fails until that reason is linked into the chain.
        let next = |reason| match reason {
            LifecycleReason::ExecutableInvalid => Some(LifecycleReason::ExitedBeforeReady),
            LifecycleReason::ExitedBeforeReady => Some(LifecycleReason::ExitedAfterReady),
            LifecycleReason::ExitedAfterReady => Some(LifecycleReason::IdentityMismatch),
            LifecycleReason::IdentityMismatch => Some(LifecycleReason::InstallFailed),
            LifecycleReason::InstallFailed => Some(LifecycleReason::NodeNotRunning),
            LifecycleReason::NodeNotRunning => Some(LifecycleReason::PlatformUnsupported),
            LifecycleReason::PlatformUnsupported => Some(LifecycleReason::ProfileInvalid),
            LifecycleReason::ProfileInvalid => Some(LifecycleReason::ReadinessInvalid),
            LifecycleReason::ReadinessInvalid => Some(LifecycleReason::ReadinessTimeout),
            LifecycleReason::ReadinessTimeout => Some(LifecycleReason::SpawnFailed),
            LifecycleReason::SpawnFailed => None,
        };
        let reasons = std::iter::successors(Some(LifecycleReason::ExecutableInvalid), |reason| {
            next(*reason)
        })
        .collect::<Vec<_>>();
        // The exact wire string of each reason, and whether the shell can hold
        // a valid profile with it: only `profile_invalid` means it holds none.
        let table = [
            (
                LifecycleReason::ExecutableInvalid,
                "executable_invalid",
                true,
            ),
            (
                LifecycleReason::ExitedBeforeReady,
                "exited_before_ready",
                true,
            ),
            (
                LifecycleReason::ExitedAfterReady,
                "exited_after_ready",
                true,
            ),
            (LifecycleReason::IdentityMismatch, "identity_mismatch", true),
            (LifecycleReason::InstallFailed, "install_failed", true),
            (LifecycleReason::NodeNotRunning, "node_not_running", true),
            (
                LifecycleReason::PlatformUnsupported,
                "platform_unsupported",
                true,
            ),
            (LifecycleReason::ProfileInvalid, "profile_invalid", false),
            (LifecycleReason::ReadinessInvalid, "readiness_invalid", true),
            (LifecycleReason::ReadinessTimeout, "readiness_timeout", true),
            (LifecycleReason::SpawnFailed, "spawn_failed", true),
        ];
        assert_eq!(
            table
                .iter()
                .map(|(reason, _, _)| *reason)
                .collect::<Vec<_>>(),
            reasons
        );
        let named = NodeLifecycle::with_executable(&profile(Path::new("/missing")), None);
        let unnamed = NodeLifecycle::with_executable(
            &DesktopNodeProfile {
                name: None,
                descriptor_path: None,
            },
            None,
        );
        let forged = NodeLifecycle::with_executable(
            &DesktopNodeProfile {
                name: Some("../work".into()),
                descriptor_path: None,
            },
            None,
        );
        for (reason, wire, holds_profile) in table {
            let lifecycle = if holds_profile { &named } else { &unnamed };
            for (state, tag) in [
                (lifecycle.unavailable(reason), "unavailable"),
                (lifecycle.failed(reason), "failed"),
            ] {
                let expected = if holds_profile {
                    serde_json::json!({ "state": tag, "reason": wire, "profile": "work" })
                } else {
                    serde_json::json!({ "state": tag, "reason": wire })
                };
                assert_eq!(
                    serde_json::to_value(&state).unwrap(),
                    expected,
                    "{reason:?}"
                );
            }
            for state in [forged.unavailable(reason), forged.failed(reason)] {
                let json = serde_json::to_value(&state).unwrap();
                assert!(json.get("profile").is_none(), "{reason:?}");
            }
        }
        // The real paths: no profile yields `profile_invalid` without one,
        // and a missing descriptor path keeps the valid profile.
        assert_eq!(
            tauri::async_runtime::block_on(unnamed.start()),
            unnamed.unavailable(LifecycleReason::ProfileInvalid)
        );
        let no_descriptor = NodeLifecycle::with_executable(
            &DesktopNodeProfile {
                name: Some("work".into()),
                descriptor_path: None,
            },
            None,
        );
        assert_eq!(
            serde_json::to_value(tauri::async_runtime::block_on(no_descriptor.start())).unwrap(),
            serde_json::json!({ "state": "unavailable", "reason": "platform_unsupported", "profile": "work" })
        );
    }

    #[test]
    fn only_a_successful_answer_with_a_boolean_installed_counts() {
        assert_eq!(
            service_installed(br#"{"ok":true,"result":{"installed":true,"foreign":false}}"#),
            Some(true)
        );
        assert_eq!(
            service_installed(br#"{"ok":true,"result":{"installed":false,"foreign":true}}"#),
            Some(false)
        );
        for refused in [
            &br#"{"ok":false,"result":{"installed":true}}"#[..],
            br#"{"ok":"true","result":{"installed":true}}"#,
            br#"{"result":{"installed":true}}"#,
            br#"{"ok":true,"result":{"installed":"yes"}}"#,
            br#"{"ok":true,"result":{}}"#,
            br#"{"ok":true}"#,
            br#"[true]"#,
            b"installed",
            b"",
        ] {
            assert_eq!(
                service_installed(refused),
                None,
                "{}",
                String::from_utf8_lossy(refused)
            );
        }
    }

    #[test]
    fn the_report_has_six_keys_and_is_never_installed_without_the_service() {
        // The build's commit has its own test: a development build records none.
        let report = |installed| {
            let mut value =
                serde_json::to_value(ShellCapabilities::answered(ChannelName::Stable, installed))
                    .unwrap();
            value.as_object_mut().unwrap().remove("buildCommit");
            value
        };
        let expected = |service: bool, installed: bool| {
            serde_json::json!({
                "schemaVersion": "maia.shell/capabilities/v1",
                "channel": "stable",
                "folderPicker": cfg!(target_os = "macos"),
                "nodeService": service,
                "nodeServiceInstalled": installed,
                "secretEntry": true,
            })
        };
        assert_eq!(report(None), expected(false, false));
        assert_eq!(report(Some(false)), expected(true, false));
        assert_eq!(report(Some(true)), expected(true, true));
        let nightly = ShellCapabilities::answered(ChannelName::Nightly, None);
        assert_eq!(serde_json::to_value(nightly).unwrap()["channel"], "nightly");
    }

    #[test]
    fn the_report_names_the_app_version_and_the_commit_the_build_records() {
        let report = serde_json::to_value(
            ShellCapabilities::answered(ChannelName::Nightly, None)
                .built_as("0.1.0-canary.195".to_owned()),
        )
        .unwrap();
        assert_eq!(report["version"], "0.1.0-canary.195");
        assert_eq!(
            report.get("buildCommit").and_then(Value::as_str),
            crate::shell::desktop_ready::BUILD_COMMIT
        );
    }

    #[test]
    fn the_maia_home_is_an_absolute_maia_home_or_dot_maia() {
        let some = |value: &str| Some(std::ffi::OsString::from(value));
        assert_eq!(
            maia_home(some("/srv/maia"), some("/Users/a")),
            Some(PathBuf::from("/srv/maia"))
        );
        assert_eq!(
            maia_home(None, some("/Users/a")),
            Some(PathBuf::from("/Users/a/.maia"))
        );
        assert_eq!(maia_home(some("relative"), some("/Users/a")), None);
        assert_eq!(maia_home(some(""), some("/Users/a")), None);
        assert_eq!(maia_home(None, some("relative")), None);
        assert_eq!(maia_home(None, None), None);
    }

    /// A Maia home whose `bin/maia-node` runs `body`.
    #[cfg(target_os = "macos")]
    fn maia_home_with(body: &str) -> (Script, PathBuf) {
        let script = script(body);
        let home = script.directory.join("home");
        std::fs::create_dir_all(home.join("bin")).expect("bin directory");
        std::fs::rename(&script.path, home.join("bin/maia-node")).expect("launcher");
        (script, home)
    }

    #[cfg(target_os = "macos")]
    const SHOW_ARGUMENTS: &str = "[ \"$*\" = \"service show --profile work --json\" ] || exit 9";

    /// `service_show` outside a lifecycle: no registered group, not closing.
    #[cfg(target_os = "macos")]
    fn show(executable: &Path, profile: &str, timeout: Duration) -> Option<Vec<u8>> {
        show_in(executable, profile, timeout, &Arc::new(Mutex::new(None)))
    }

    /// `show` with a group slot the caller keeps, to see the check released.
    #[cfg(target_os = "macos")]
    fn show_in(
        executable: &Path,
        profile: &str,
        timeout: Duration,
        group: &Arc<Mutex<Option<libc::pid_t>>>,
    ) -> Option<Vec<u8>> {
        service_show(executable, profile, timeout, group, &AtomicBool::new(false))
    }

    /// The process ID a fixture wrote to `directory/helper`, once it is there
    /// in full: `echo` creates the file before it writes the line, so a file
    /// that exists may still be empty. Waits with the fixture deadline.
    #[cfg(target_os = "macos")]
    fn written_pid(directory: &Path) -> u32 {
        let read = || {
            std::fs::read_to_string(directory.join("helper"))
                .ok()
                .filter(|text| text.ends_with('\n'))
                .and_then(|text| text.trim().parse().ok())
        };
        wait_until(|| read().is_some());
        read().expect("helper pid")
    }

    /// `executable` spawned as `service_show` spawns it, held as its check.
    #[cfg(target_os = "macos")]
    fn spawn_check(executable: &Path) -> (CheckChild, Arc<Mutex<Option<libc::pid_t>>>) {
        use std::os::unix::process::CommandExt;

        let child = Command::new(executable)
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn check");
        let leader = libc::pid_t::try_from(child.id()).expect("leader pid");
        let group = Arc::new(Mutex::new(Some(leader)));
        let check = CheckChild {
            child,
            leader,
            group: Arc::clone(&group),
        };
        (check, group)
    }

    #[cfg(target_os = "macos")]
    const SLOW_WITH_HELPER: &str = "sleep 30 &\necho $! > \"$(dirname \"$0\")/helper\"\nsleep 30";

    #[cfg(target_os = "macos")]
    #[test]
    fn service_show_returns_only_a_prompt_successful_bounded_answer() {
        let timeout = Duration::from_secs(5);
        let answer = br#"{"ok":true,"result":{"installed":true}}"#;
        let ok = script(&format!(
            "{SHOW_ARGUMENTS}\nprintf '%s' '{}'",
            String::from_utf8_lossy(answer)
        ));
        // `service_show` registers its check in the slot, and only dropping
        // the check (`CheckChild::drop`) clears it again.
        let group = Arc::new(Mutex::new(None));
        assert_eq!(
            show_in(&ok.path, "work", timeout, &group).as_deref(),
            Some(&answer[..])
        );
        assert!(group.lock().unwrap().is_none());
        assert_eq!(show(&ok.path, "other", timeout), None);
        let failed = script(&format!(
            "printf '%s' '{}'\nexit 1",
            String::from_utf8_lossy(answer)
        ));
        assert_eq!(show(&failed.path, "work", timeout), None);
        let largest = script("head -c 65536 /dev/zero");
        assert_eq!(
            show(&largest.path, "work", timeout).map(|bytes| bytes.len()),
            Some(65_536)
        );
        let oversized = script("head -c 65537 /dev/zero");
        assert_eq!(show(&oversized.path, "work", timeout), None);
        // A helper the check started holds stdout open; the check still ends
        // at its limit. Killing the helper is pinned below.
        let slow = script(SLOW_WITH_HELPER);
        let started = Instant::now();
        assert_eq!(
            show_in(&slow.path, "work", Duration::from_millis(200), &group),
            None
        );
        assert!(started.elapsed() >= Duration::from_millis(200));
        assert!(started.elapsed() < Duration::from_secs(3));
        // It dropped its check at the limit, which kills what the two tests
        // below name; the drop runs before the return, so no load can race it.
        assert!(group.lock().unwrap().is_none());
    }

    // The two tests below stop a check the way `service_show` does when its
    // limit passes: by dropping it. `service_show` starts counting its limit
    // when it spawns the launcher, so these hold the check themselves and
    // drop it only once the launcher is ready; a loaded machine cannot make
    // them pass without testing what they name, or fail before it.

    #[cfg(target_os = "macos")]
    #[test]
    fn a_stopped_check_kills_the_helpers_in_its_group() {
        let slow = script(SLOW_WITH_HELPER);
        let (check, group) = spawn_check(&slow.path);
        let helper = written_pid(&slow.directory);
        assert!(alive(helper));
        drop(check);
        wait_until(|| !alive(helper));
        assert!(group.lock().unwrap().is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_launcher_that_leaves_its_group_still_stops_at_the_limit() {
        let moved = script(LEAVES_ITS_GROUP);
        let (check, group) = spawn_check(&moved.path);
        let launcher = written_pid(&moved.directory);
        assert_eq!(launcher as libc::pid_t, check.leader);
        // Ready: it left its own group for the test's, out of the group kill.
        // SAFETY: getpgid and getpgrp only read process groups.
        wait_until(|| unsafe { libc::getpgid(check.leader) } == unsafe { libc::getpgrp() });
        let stopped = Instant::now();
        drop(check);
        // Without the leader kill, the drop waits for `sleep 30`.
        assert!(stopped.elapsed() < Duration::from_secs(3));
        assert!(!alive(launcher));
        assert!(group.lock().unwrap().is_none());
    }

    /// A launcher that joins the test's own group, out of reach of the group
    /// kill, and keeps stdout open.
    #[cfg(target_os = "macos")]
    const LEAVES_ITS_GROUP: &str = "echo $$ > \"$(dirname \"$0\")/helper\"\n\
        exec perl -e 'use POSIX; setpgid(0, getpgrp(getppid())) or die; exec \"sleep\", \"30\"'";

    #[cfg(target_os = "macos")]
    #[test]
    fn shutdown_kills_a_launcher_that_left_its_group() {
        let (_moved, home) = maia_home_with(LEAVES_ITS_GROUP);
        let bin = home.join("bin");
        let lifecycle = Arc::new(NodeLifecycle::with_executable(
            &profile(Path::new("/missing")),
            None,
        ));
        let checking = Arc::clone(&lifecycle);
        let worker = thread::spawn(move || {
            tauri::async_runtime::block_on(
                checking.capabilities_in(Some(home), Duration::from_secs(30)),
            )
        });
        let launcher = written_pid(&bin);
        // SAFETY: getpgid only reads the group of a process ID.
        wait_until(
            || unsafe { libc::getpgid(launcher as libc::pid_t) } == unsafe { libc::getpgrp() },
        );
        wait_until(|| lifecycle.check_group.lock().unwrap().is_some());
        let stopped = Instant::now();
        lifecycle.shutdown();
        wait_until(|| !alive(launcher));
        assert!(stopped.elapsed() < Duration::from_secs(5));
        assert!(!worker.join().expect("check thread").node_service);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_check_registered_after_the_shell_began_closing_returns_nothing() {
        let ok = script("printf '%s' '{\"ok\":true,\"result\":{\"installed\":true}}'");
        let group = Arc::new(Mutex::new(None));
        let closing = AtomicBool::new(true);
        let timeout = Duration::from_secs(5);
        assert_eq!(
            service_show(&ok.path, "work", timeout, &group, &closing),
            None
        );
        assert!(group.lock().unwrap().is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_endless_answer_is_read_only_one_byte_past_the_limit() {
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            let _ = sender.send(read_bounded(std::io::repeat(b'x'), MAX_SERVICE_SHOW_BYTES));
        });
        let bytes = receiver
            .recv_timeout(Duration::from_secs(5))
            .expect("the read is bounded")
            .expect("read");
        assert_eq!(bytes.len() as u64, MAX_SERVICE_SHOW_BYTES + 1);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn shutdown_kills_a_check_that_is_still_running() {
        let (_slow, home) = maia_home_with(SLOW_WITH_HELPER);
        let bin = home.join("bin");
        let lifecycle = Arc::new(NodeLifecycle::with_executable(
            &profile(Path::new("/missing")),
            None,
        ));
        let checking = Arc::clone(&lifecycle);
        let started = Instant::now();
        let worker = thread::spawn(move || {
            tauri::async_runtime::block_on(
                checking.capabilities_in(Some(home), Duration::from_secs(30)),
            )
        });
        let helper = written_pid(&bin);
        wait_until(|| lifecycle.check_group.lock().unwrap().is_some());
        lifecycle.shutdown();
        let answer = worker.join().expect("check thread");
        assert!(!answer.node_service);
        assert!(started.elapsed() < Duration::from_secs(10));
        wait_until(|| !alive(helper));
        assert!(lifecycle.check_group.lock().unwrap().is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn capabilities_report_what_the_installed_node_answers_now() {
        let timeout = Duration::from_secs(5);
        let lifecycle = NodeLifecycle::with_executable(&profile(Path::new("/missing")), None);
        let report = |home: Option<PathBuf>| {
            let report = tauri::async_runtime::block_on(lifecycle.capabilities_in(home, timeout));
            (report.node_service, report.node_service_installed)
        };
        let (_installed, installed_home) = maia_home_with(&format!(
            "{SHOW_ARGUMENTS}\nprintf '%s' '{{\"ok\":true,\"result\":{{\"installed\":true}}}}'"
        ));
        let (_absent, absent_home) = maia_home_with(&format!(
            "{SHOW_ARGUMENTS}\nprintf '%s' '{{\"ok\":true,\"result\":{{\"installed\":false}}}}'"
        ));
        let (_old, old_home) = maia_home_with("echo 'unknown command' >&2\nexit 2");
        assert_eq!(report(Some(installed_home.clone())), (true, true));
        assert_eq!(report(Some(absent_home)), (true, false));
        assert_eq!(report(Some(old_home)), (false, false));
        assert_eq!(report(Some(PathBuf::from("/missing"))), (false, false));
        // A launcher someone else could alter is never run.
        let (_shared, shared_home) = maia_home_with(&format!(
            "{SHOW_ARGUMENTS}\nprintf '%s' '{{\"ok\":true,\"result\":{{\"installed\":true}}}}'"
        ));
        for mode in [0o722, 0o775] {
            std::fs::set_permissions(
                shared_home.join("bin/maia-node"),
                std::fs::Permissions::from_mode(mode),
            )
            .expect("chmod");
            assert_eq!(
                report(Some(shared_home.clone())),
                (false, false),
                "{mode:o}"
            );
        }
        assert_eq!(report(None), (false, false));
        // A true answer is never kept past a later failure.
        let launcher = installed_home.join("bin/maia-node");
        std::fs::write(&launcher, "#!/bin/sh\nexit 1\n").expect("rewrite launcher");
        assert_eq!(report(Some(installed_home.clone())), (false, false));
        std::fs::write(
            &launcher,
            "#!/bin/sh\nprintf '%s' '{\"ok\":true,\"result\":{\"installed\":true}}'\n",
        )
        .expect("rewrite launcher");
        // A call while another runs, or while the shell closes, answers no.
        lifecycle
            .checking_capabilities
            .store(true, Ordering::Release);
        assert_eq!(report(Some(installed_home.clone())), (false, false));
        lifecycle
            .checking_capabilities
            .store(false, Ordering::Release);
        assert_eq!(report(Some(installed_home.clone())), (true, true));
        assert!(!lifecycle.checking_capabilities.load(Ordering::Acquire));
        lifecycle.closing.store(true, Ordering::Release);
        assert_eq!(report(Some(installed_home.clone())), (false, false));
        // Without a profile there is nothing to ask about.
        let unnamed = NodeLifecycle::with_executable(
            &DesktopNodeProfile {
                name: None,
                descriptor_path: None,
            },
            None,
        );
        let answer =
            tauri::async_runtime::block_on(unnamed.capabilities_in(Some(installed_home), timeout));
        assert!(!answer.node_service);
    }

    #[test]
    fn a_spawned_child_without_a_matching_descriptor_is_stopped_and_not_retried_at_once() {
        let missing = env::temp_dir().join("maia-lifecycle-missing/connection.json");
        let script = script(&format!(
            "echo $$ > \"$(dirname \"$0\")/pid\"\n{}\ntrap 'exit 0' TERM\nwhile :; do sleep 0.05; done",
            ready_line("work")
        ));
        let lifecycle =
            NodeLifecycle::with_executable(&profile(&missing), Some(script.path.clone()));
        assert_eq!(
            tauri::async_runtime::block_on(lifecycle.start()),
            NodeLifecycleState::Failed {
                reason: LifecycleReason::IdentityMismatch,
                profile: Some("work".into()),
            }
        );
        let pid: u32 = std::fs::read_to_string(script.directory.join("pid"))
            .expect("child pid")
            .trim()
            .parse()
            .expect("numeric pid");
        assert!(!alive(pid));
        assert_eq!(
            tauri::async_runtime::block_on(lifecycle.start()),
            NodeLifecycleState::Failed {
                reason: LifecycleReason::IdentityMismatch,
                profile: Some("work".into()),
            }
        );
        lifecycle.shutdown();
    }

    #[test]
    #[ignore = "requires an isolated built Node wrapper, runtime root and MAIA_HOME"]
    fn built_node_drains_after_owner_termination() {
        let executable = PathBuf::from(env::var_os("MAIA_DESKTOP_LIFECYCLE_EXECUTABLE").unwrap());
        let descriptor = PathBuf::from(env::var_os("MAIA_DESKTOP_NODE_DESCRIPTOR_PATH").unwrap());
        for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGKILL] {
            let marker = executable.with_extension("owner-ready");
            let _ = std::fs::remove_file(&marker);
            let mut owner = OwnedChild(
                Command::new(env::current_exe().unwrap())
                    .args(["--exact", &owner_fixture(), "--ignored"])
                    .env("MAIA_LIFECYCLE_PIPE_FIXTURE", &executable)
                    .stdout(Stdio::null())
                    .stderr(Stdio::inherit())
                    .spawn()
                    .unwrap(),
            );
            wait_until(|| marker.exists());
            let pid: u32 = std::fs::read_to_string(&marker).unwrap().parse().unwrap();
            assert!(descriptor.exists());
            unsafe {
                libc::kill(owner.id() as libc::pid_t, signal);
            }
            owner.0.wait().unwrap();
            wait_until(|| !alive(pid));
            assert!(!descriptor.exists(), "Node did not drain its descriptor");
            assert!(!descriptor.with_file_name("auth.token").exists());
            assert!(!descriptor.with_file_name("instance.lock").exists());
            let events =
                std::fs::read_to_string(descriptor.with_file_name("events.ndjson")).unwrap();
            assert!(events.contains("ready->draining"));
        }
    }

    /// Spawns a real built Node in an isolated runtime root, proves it through
    /// the production probe, then stops it.
    #[test]
    #[ignore = "requires MAIA_DESKTOP_LIFECYCLE_EXECUTABLE and a temporary MAIA_HOME whose config.toml sets runtime.root"]
    fn built_node_is_spawned_probed_and_stopped() {
        let executable = PathBuf::from(
            env::var_os("MAIA_DESKTOP_LIFECYCLE_EXECUTABLE").expect("built maia-node wrapper"),
        );
        let descriptor_path = PathBuf::from(
            env::var_os("MAIA_DESKTOP_NODE_DESCRIPTOR_PATH").expect("isolated descriptor path"),
        );
        let lifecycle = NodeLifecycle::with_executable(
            &DesktopNodeProfile {
                name: Some(env::var("MAIA_PROFILE").expect("isolated profile")),
                descriptor_path: Some(descriptor_path.clone()),
            },
            Some(executable),
        );
        let state = tauri::async_runtime::block_on(lifecycle.start());
        let NodeLifecycleState::Ready {
            owner: NodeOwner::Desktop,
            pid,
            ..
        } = state
        else {
            panic!("the built Node did not become ready: {state:?}");
        };
        assert!(alive(pid));
        assert_eq!(tauri::async_runtime::block_on(lifecycle.status()), state);
        let attached = NodeLifecycle::with_executable(
            &DesktopNodeProfile {
                name: Some(env::var("MAIA_PROFILE").unwrap()),
                descriptor_path: Some(descriptor_path.clone()),
            },
            None,
        );
        assert!(matches!(
            tauri::async_runtime::block_on(attached.start()),
            NodeLifecycleState::Ready {
                owner: NodeOwner::External,
                ..
            }
        ));
        attached.shutdown();
        drop(attached);
        assert!(alive(pid), "an attached lifecycle stopped the owned Node");
        lifecycle.shutdown();
        assert!(!alive(pid));
        assert!(!descriptor_path.exists(), "the Node left its descriptor");
    }

    /// The Node writes a failed `--json` answer to stderr; a setup step must
    /// read it, or every refusal is logged as "not JSON" and its reason lost.
    #[test]
    fn a_failed_setup_step_answers_with_the_nodes_json_error() {
        let refusal = r#"{"error":{"code":"release_refused","message":"The Maia home must be private to its owner; run chmod 700 on it.","retryable":false},"ok":false}"#;
        let script = script(&format!(
            "[ \"$MAIA_HOME\" = \"/tmp/maia-home\" ] || exit 9\necho 'progress' >&1\nprintf '%s\\n' '{refusal}' >&2\nexit 70"
        ));
        let missing = env::temp_dir().join("maia-lifecycle-missing/connection.json");
        let lifecycle = NodeLifecycle::with_executable(&profile(&missing), None);
        let run = lifecycle.setup_runner(Path::new("/tmp/maia-home"));
        let answer = run(&script.path, &[]).expect("an answer");
        assert_eq!(String::from_utf8_lossy(&answer).trim(), refusal);
        let ok = script_ok();
        assert_eq!(
            String::from_utf8_lossy(&run(&ok.path, &[]).expect("an answer")).trim(),
            r#"{"ok":true,"result":{}}"#
        );
    }

    fn script_ok() -> Script {
        script(r#"printf '%s\n' '{"ok":true,"result":{}}'; echo 'noise' >&2"#)
    }

    #[cfg(target_os = "macos")]
    const SHOW_NO_SERVICE: &str = r#"printf '%s\n' '{"ok":true,"result":{"installed":false}}'"#;
    #[cfg(target_os = "macos")]
    const ANSWER_OK: &str = r#"printf '%s\n' '{"ok":true,"result":{}}'"#;
    #[cfg(target_os = "macos")]
    const REMOVE_REFUSED: &str = r#"printf '%s\n' '{"error":{"code":"service_failed","message":"the service manager refused the removal"},"ok":false}' >&2; exit 70"#;

    /// A home launcher that logs each call to `calls` beside it and answers
    /// `service show` with `show`, `service install` with ok and `service
    /// remove` with `remove` (shell commands).
    #[cfg(target_os = "macos")]
    fn service_launcher(show: &str, remove: &str) -> (Script, PathBuf) {
        let (script, home) = maia_home_with(&format!(
            "echo \"$*\" >> \"$(dirname \"$0\")/calls\"\ncase \"$1 $2\" in\n  'service show') {show} ;;\n  'service install') {ANSWER_OK} ;;\n  'service remove') {remove} ;;\nesac"
        ));
        (script, home.join("bin/maia-node"))
    }

    #[cfg(target_os = "macos")]
    fn calls(launcher: &Path) -> Vec<String> {
        std::fs::read_to_string(launcher.with_file_name("calls"))
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    /// What a start does after `prepare`, with no Node ever ready.
    #[cfg(target_os = "macos")]
    fn settle(prepared: Prepared, launcher: &Path) -> Setup {
        let missing = launcher.with_file_name("missing/connection.json");
        let lifecycle = NodeLifecycle::with_executable(&profile(&missing), None);
        tauri::async_runtime::block_on(lifecycle.after_prepare(
            prepared,
            launcher,
            "work",
            &missing,
            Duration::from_millis(300),
        ))
    }

    #[cfg(target_os = "macos")]
    const SHOW: &str = "service show --profile work --json";
    #[cfg(target_os = "macos")]
    const INSTALL: &str = "service install --profile work --yes --json";
    #[cfg(target_os = "macos")]
    const REMOVE: &str = "service remove --profile work --yes --json";

    /// The app quit between `release use` and `service install`, or the
    /// install failed once: the next open installs the service, instead of
    /// running a window-bound child forever.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_kept_node_without_its_service_gets_it_installed() {
        let (_script, launcher) = service_launcher(SHOW_NO_SERVICE, ANSWER_OK);
        let setup = settle(Prepared::Kept, &launcher);
        assert_eq!(calls(&launcher), [SHOW, INSTALL, REMOVE]);
        // No Node became ready and the removal worked: the window's child.
        assert!(matches!(setup, Setup::Start(path) if path == launcher));
    }

    /// A kept Node with its service, a definition Maia did not write, or an
    /// unclear answer installs nothing and starts the window's child.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_kept_node_installs_nothing_unless_the_service_is_plainly_missing() {
        for show in [
            r#"printf '%s\n' '{"ok":true,"result":{"installed":true}}'"#,
            r#"printf '%s\n' '{"ok":true,"result":{"foreign":true,"installed":false}}'"#,
            r#"printf '%s\n' '{"ok":false,"error":{"message":"no"}}'"#,
            "exit 70",
        ] {
            let (_script, launcher) = service_launcher(show, ANSWER_OK);
            let setup = settle(Prepared::Kept, &launcher);
            assert_eq!(calls(&launcher), [SHOW], "{show}");
            assert!(matches!(setup, Setup::Start(_)), "{show}");
        }
    }

    /// launchd keeps a service it could not remove alive, so a child would
    /// race its Node for the profile lock: the start fails instead.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_service_that_cannot_be_removed_never_gets_a_child_beside_it() {
        let (_script, launcher) = service_launcher(SHOW_NO_SERVICE, REMOVE_REFUSED);
        let setup = settle(Prepared::Installed, &launcher);
        assert_eq!(calls(&launcher), [INSTALL, REMOVE]);
        assert!(matches!(setup, Setup::Failed));
    }

    #[test]
    fn only_a_plain_missing_service_counts_as_absent() {
        assert!(service_absent(
            br#"{"ok":true,"result":{"installed":false}}"#
        ));
        for answer in [
            &br#"{"ok":true,"result":{"installed":true}}"#[..],
            br#"{"ok":true,"result":{"foreign":true,"installed":false}}"#,
            br#"{"ok":false,"result":{"installed":false}}"#,
            br#"{"ok":true,"result":{}}"#,
            b"not json",
        ] {
            assert!(
                !service_absent(answer),
                "{}",
                String::from_utf8_lossy(answer)
            );
        }
    }
}
