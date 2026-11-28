//! Local Node lifecycle: use the profile's ready Node, or start
//! `maia-node --desktop --profile <name>` as a supervised child that Desktop
//! stops when it exits. Desktop never installs a service and never stops a
//! Node it did not start; the Node keeps all product authority.

use serde::Serialize;
use serde_json::Value;
use std::{
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, ChildStdout, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{State, WebviewWindow};

use crate::node_bridge::{
    probe_ready_node, validate_window, BridgeError, DesktopNodeProfile, ReadyNode,
};
use crate::profile_setting::valid_profile_name;

const READY_TIMEOUT: Duration = Duration::from_secs(60);
const STOP_GRACE: Duration = Duration::from_secs(10);
const RESTART_INTERVAL: Duration = Duration::from_secs(5);
const POLL_INTERVAL: Duration = Duration::from_millis(50);
const MAX_READY_LINE_BYTES: u64 = 8_192;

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
    supervision: Mutex<Supervision>,
    closing: Arc<AtomicBool>,
}

impl NodeLifecycle {
    /// Starts a Node only from a development build; see `development_executable`.
    pub fn new(profile: &DesktopNodeProfile) -> Self {
        Self::with_executable(profile, development_executable())
    }

    fn with_executable(profile: &DesktopNodeProfile, executable: Option<PathBuf>) -> Self {
        Self {
            descriptor_path: profile.descriptor_path.clone(),
            executable,
            profile: profile.name.clone(),
            closing: Arc::new(AtomicBool::new(false)),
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

    /// Uses a ready Node, or starts and supervises one. Idempotent, and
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
        let Some(executable) = self.executable.clone() else {
            return self.set(self.unavailable(LifecycleReason::NodeNotRunning));
        };
        if !valid_executable(&executable) {
            return self.set(self.unavailable(LifecycleReason::ExecutableInvalid));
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

    /// Stops only the Node this process started, gracefully first.
    pub fn shutdown(&self) {
        self.closing.store(true, Ordering::Release);
        // Even a poisoned state still owns its exact child and must release it.
        let child = self
            .supervision
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .child
            .take();
        drop(child);
    }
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

    #[test]
    fn parent_termination_closes_the_owned_pipe() {
        for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGKILL] {
            let script = script(&format!(
                "[ \"$MAIA_DESKTOP_PARENT_PIPE\" = 1 ] || exit 9\n{}\ncat > /dev/null\necho drained > \"$0.drained\"",
                ready_line("work"),
            ));
            let mut owner = OwnedChild(
                Command::new(env::current_exe().unwrap())
                    .args([
                        "--exact",
                        "node_lifecycle::tests::owner_process_fixture",
                        "--ignored",
                    ])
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
        // Exhaustive, so a new reason must say whether it can hold a profile.
        let holds_profile = |reason| match reason {
            LifecycleReason::ProfileInvalid => false,
            LifecycleReason::ExecutableInvalid
            | LifecycleReason::ExitedBeforeReady
            | LifecycleReason::ExitedAfterReady
            | LifecycleReason::IdentityMismatch
            | LifecycleReason::NodeNotRunning
            | LifecycleReason::PlatformUnsupported
            | LifecycleReason::ReadinessInvalid
            | LifecycleReason::ReadinessTimeout
            | LifecycleReason::SpawnFailed => true,
        };
        let reasons = [
            LifecycleReason::ExecutableInvalid,
            LifecycleReason::ExitedBeforeReady,
            LifecycleReason::ExitedAfterReady,
            LifecycleReason::IdentityMismatch,
            LifecycleReason::NodeNotRunning,
            LifecycleReason::PlatformUnsupported,
            LifecycleReason::ProfileInvalid,
            LifecycleReason::ReadinessInvalid,
            LifecycleReason::ReadinessTimeout,
            LifecycleReason::SpawnFailed,
        ];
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
        for reason in reasons {
            let holds_profile = holds_profile(reason);
            let lifecycle = if holds_profile { &named } else { &unnamed };
            for state in [lifecycle.unavailable(reason), lifecycle.failed(reason)] {
                let json = serde_json::to_value(&state).unwrap();
                let tag = json["state"].as_str().unwrap().to_owned();
                let expected = if holds_profile {
                    serde_json::json!({ "state": tag, "reason": json["reason"], "profile": "work" })
                } else {
                    serde_json::json!({ "state": tag, "reason": "profile_invalid" })
                };
                assert_eq!(json, expected, "{reason:?}");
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
                    .args([
                        "--exact",
                        "node_lifecycle::tests::owner_process_fixture",
                        "--ignored",
                    ])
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
    #[ignore = "requires MAIA_DESKTOP_LIFECYCLE_EXECUTABLE, MAIA_NODE_TEST_RUNTIME_ROOT and a temporary MAIA_HOME"]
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
}
