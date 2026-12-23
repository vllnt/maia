//! Remote Nodes over the SSH stdio bridge.
//!
//! The renderer names a remote Node only by its registered name. Rust reads
//! the host, profile, root and launcher from the local Node's
//! `node.remote.list`, runs `ssh` with the SDK's hardened options and speaks
//! the protocol's bridge frames (`maia.node.stdio/v1`) over its standard
//! streams, like `maia --node <name>`. Desktop stores no remote credential:
//! `maia-node bridge` on the host adds the remote Node's own bearer. One
//! bridge serves each Node; it opens on the first request and closes when
//! idle.

use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio},
    sync::{mpsc, Arc, Condvar, Mutex, MutexGuard},
    thread,
    time::{Duration, Instant},
};

use crate::node::node_bridge::{
    correlated_response_ok, outcome_unknown, read_local_node, remaining, ActiveRequest,
    AdmittedRequest, BridgeError, BridgeErrorReason,
};
use crate::profile::profile_setting::valid_profile_name;

/// The system ssh, never one found on a renderer-influenced `PATH`.
const SSH_PROGRAM: &str = "/usr/bin/ssh";
const BRIDGE_PROTOCOL: &str = "maia.node.stdio/v1";
/// One Node API body (1 MiB) plus the frame wrapper, as in the protocol.
const MAX_BRIDGE_FRAME_BYTES: usize = 1_048_576 + 64 * 1_024;
/// The bridge server's own admission limit.
const MAX_BRIDGE_IN_FLIGHT: usize = 8;
const HELLO_DEADLINE: Duration = Duration::from_secs(30);
const IDLE_CLOSE: Duration = Duration::from_secs(300);
/// A bridge that failed is not reopened sooner, so a dead host costs one
/// ssh process per interval, whatever the renderer sends.
const RETRY_AFTER: Duration = Duration::from_secs(5);
const SUPERVISION_TICK: Duration = Duration::from_secs(1);
const CANCEL_POLL: Duration = Duration::from_millis(100);
const STDERR_TAIL_BYTES: usize = 512;
const MAX_REASON_CHARS: usize = 240;
const MAX_NAME_BYTES: usize = 63;
const MAX_HOST_BYTES: usize = 253;
const MAX_PATH_BYTES: usize = 513;
const MAX_SEGMENT_BYTES: usize = 128;

/// The SDK's `SSH_OPTIONS` (`@maiaos/sdk/node`): batch mode, a connection of
/// its own and nothing forwarded, environment variables included.
const SSH_OPTIONS: [&str; 26] = [
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=15",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=4",
    "-o",
    "ForwardAgent=no",
    "-o",
    "ForwardX11=no",
    "-o",
    "ClearAllForwardings=yes",
    "-o",
    "GSSAPIDelegateCredentials=no",
    "-o",
    "PermitLocalCommand=no",
    "-o",
    "Tunnel=no",
    "-o",
    "ControlMaster=no",
    "-o",
    "ControlPath=none",
    "-o",
    "SendEnv=-*",
];

/// The SDK's `REMOTE_BOOTSTRAP`: whatever the login shell, it receives one
/// single-quoted word and a base64 word it cannot reinterpret.
const REMOTE_BOOTSTRAP: &str = r#"eval "$(printf %s "$1" | base64 -d)""#;

/// Which Node one renderer request addresses.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum NodeTarget {
    Local,
    Remote(String),
}

impl NodeTarget {
    /// `local` (or nothing) or `remote:<registered name>`; never a host.
    pub(crate) fn parse(value: Option<&str>) -> Result<Self, BridgeError> {
        match value {
            None | Some("local") => Ok(Self::Local),
            Some(value) => value
                .strip_prefix("remote:")
                .filter(|name| valid_node_name(name))
                .map(|name| Self::Remote(name.to_owned()))
                .ok_or_else(|| {
                    BridgeError::new(
                        BridgeErrorReason::RequestDenied,
                        "The node bridge target must be local or a registered Node name.",
                    )
                }),
        }
    }

    /// The key that bounds concurrent requests per Node.
    pub(crate) fn key(&self) -> String {
        match self {
            Self::Local => "local".to_owned(),
            Self::Remote(name) => format!("remote:{name}"),
        }
    }
}

/// A remote Node exactly as the local Node registered it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct RemoteTarget {
    /// When the local Node recorded it: a Node registered again under the
    /// same name, even at the same revision, is another registration.
    pub(crate) created_at: String,
    pub(crate) host: String,
    pub(crate) launcher_path: String,
    pub(crate) name: String,
    pub(crate) profile: String,
    pub(crate) revision: String,
    /// The install root; empty for a Node `maia node register` recorded
    /// (`origin` `registered`), which runs where it was set up.
    pub(crate) root: String,
}

impl RemoteTarget {
    /// Confirmation evidence belongs to this exact registration, not just its name.
    pub(crate) fn confirmation_key(&self) -> String {
        serde_json::json!([
            self.name,
            self.host,
            self.launcher_path,
            self.profile,
            self.revision,
            self.root,
            self.created_at
        ])
        .to_string()
    }

    /// How the native sheet names this Node.
    pub(crate) fn label(&self) -> String {
        format!(
            "{} (over SSH to {}, profile {})",
            self.name, self.host, self.profile
        )
    }

    /// `ssh <options> -T -- <host> sh -c '<bootstrap>' maia-remote <base64>`,
    /// the SDK's `sshCommandArguments` with `bridgeScript(launcherPath)`. The
    /// host follows `--`, so it can never become an option.
    fn ssh_arguments(&self) -> Vec<String> {
        let script = format!("exec {}", shell_quote(&self.launcher_path));
        SSH_OPTIONS
            .iter()
            .map(|option| (*option).to_owned())
            .chain([
                "-T".to_owned(),
                "--".to_owned(),
                self.host.clone(),
                "sh".to_owned(),
                "-c".to_owned(),
                shell_quote(REMOTE_BOOTSTRAP),
                "maia-remote".to_owned(),
                base64(script.as_bytes()),
            ])
            .collect()
    }
}

fn valid_node_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= MAX_NAME_BYTES
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-')
}

/// The protocol's SSH host grammar: no leading `-`, no space or shell syntax.
fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= MAX_HOST_BYTES
        && !host.starts_with('-')
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'@' | b'-'))
}

/// A record time as the Node writes it: a short ISO 8601 text, never empty.
fn valid_recorded_at(at: &str) -> bool {
    !at.is_empty()
        && at.len() <= 64
        && at
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b":.-+".contains(&byte))
}

/// An absolute path whose segments are plain names (no `.`, `..` or `//`).
fn plain_absolute_path(path: &str) -> bool {
    path.len() <= MAX_PATH_BYTES
        && path.strip_prefix('/').is_some_and(|rest| {
            rest.split('/').all(|segment| {
                !segment.is_empty()
                    && segment.len() <= MAX_SEGMENT_BYTES
                    && segment != "."
                    && segment != ".."
                    && segment.bytes().all(|byte| {
                        byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-')
                    })
            })
        })
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', r#"'\''"#))
}

fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut encoded = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let value = chunk
            .iter()
            .enumerate()
            .fold(0_u32, |value, (index, byte)| {
                value | (u32::from(*byte) << (16 - 8 * index))
            });
        for index in 0..4 {
            encoded.push(if index <= chunk.len() {
                char::from(ALPHABET[((value >> (18 - 6 * index)) & 63) as usize])
            } else {
                '='
            });
        }
    }
    encoded
}

/// Printable ASCII only, bounded: ssh and host text reaches the renderer.
fn plain_reason(text: &str) -> String {
    text.trim()
        .chars()
        .take(MAX_REASON_CHARS)
        .map(|character| {
            if character == ' ' || character.is_ascii_graphic() {
                character
            } else {
                '?'
            }
        })
        .collect()
}

fn unreachable(reason: &str) -> BridgeError {
    BridgeError::with_detail(
        BridgeErrorReason::NodeUnreachable,
        "The remote Maia Node is unreachable.",
        plain_reason(reason),
    )
}

fn transport_unavailable() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::TransportFailed,
        "The remote node bridge state is unavailable.",
    )
}

/// The registered Node `name`, from the local Node's `node.remote.list`
/// response. Every field Rust uses is checked again here; a Node that is not
/// `ready` is unreachable.
pub(crate) fn select_remote(response: &Value, name: &str) -> Result<RemoteTarget, BridgeError> {
    let payload = &response["payload"];
    if payload["ok"] != Value::Bool(true) || payload["result"]["method"] != "node.remote.list" {
        // Not proof that the Node is gone: its bridge stays open.
        return Err(BridgeError::new(
            BridgeErrorReason::TransportFailed,
            "The local Node did not list its remote Nodes.",
        ));
    }
    let record = payload["result"]["nodes"]
        .as_array()
        .and_then(|nodes| nodes.iter().find(|node| node["name"] == name))
        .ok_or_else(|| unreachable("No remote Node has this name; see maia node list."))?;
    let text = |key: &str| record[key].as_str().unwrap_or_default().to_owned();
    let state = text("state");
    if state != "ready" {
        return Err(unreachable(&format!("It is {state}, not ready.")));
    }
    let registered = text("origin") == "registered";
    let target = RemoteTarget {
        created_at: text("createdAt"),
        host: text("host"),
        launcher_path: text("launcherPath"),
        name: name.to_owned(),
        profile: text("profile"),
        revision: text("revision"),
        root: text("root"),
    };
    let valid = valid_host(&target.host)
        && plain_absolute_path(&target.launcher_path)
        && (plain_absolute_path(&target.root) || registered && target.root.is_empty())
        && valid_recorded_at(&target.created_at)
        && valid_profile_name(&target.profile)
        && !target.revision.is_empty()
        && target.revision.bytes().all(|byte| byte.is_ascii_digit());
    if !valid {
        return Err(BridgeError::new(
            BridgeErrorReason::DiscoveryInvalid,
            "The registered remote Node record is invalid.",
        ));
    }
    Ok(target)
}

/// Reads the registry of the local Node with Desktop's own credential.
pub(crate) async fn resolve_remote(
    descriptor_path: &Path,
    name: &str,
) -> Result<RemoteTarget, BridgeError> {
    let response = read_local_node(
        descriptor_path,
        "desktop_remote_node_list",
        "node.remote.list",
    )
    .await?;
    select_remote(&response, name)
}

#[derive(Clone, Copy, Debug)]
struct Timing {
    hello: Duration,
    idle: Duration,
    retry_after: Duration,
    tick: Duration,
}

const TIMING: Timing = Timing {
    hello: HELLO_DEADLINE,
    idle: IDLE_CLOSE,
    retry_after: RETRY_AFTER,
    tick: SUPERVISION_TICK,
};

enum Phase {
    Connecting,
    Ready,
    Closed {
        at: Instant,
        reason: String,
        retry_later: bool,
    },
}

enum FrameOutcome {
    Failure(BridgeError),
    Response(Value),
}

type Pending = HashMap<String, mpsc::Sender<FrameOutcome>>;

/// One ssh process speaking the bridge frames to one remote Node.
struct Bridge {
    changed: Condvar,
    child: Mutex<Option<Child>>,
    last_used: Mutex<Instant>,
    opened_at: Instant,
    pending: Mutex<Pending>,
    phase: Mutex<Phase>,
    stderr_tail: Mutex<String>,
    stdin: Mutex<Option<ChildStdin>>,
    target: RemoteTarget,
    /// Dispatched requests waiting to write their frame, or writing it, with
    /// their deadline. A write cannot be interrupted part-way without breaking
    /// the framing, so supervision closes the whole bridge instead.
    writing: Mutex<HashMap<String, Instant>>,
}

fn locked<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>, BridgeError> {
    mutex.lock().map_err(|_| transport_unavailable())
}

impl Bridge {
    fn new(target: RemoteTarget) -> Self {
        Self {
            changed: Condvar::new(),
            child: Mutex::new(None),
            last_used: Mutex::new(Instant::now()),
            opened_at: Instant::now(),
            pending: Mutex::new(HashMap::new()),
            phase: Mutex::new(Phase::Connecting),
            stderr_tail: Mutex::new(String::new()),
            stdin: Mutex::new(None),
            target,
            writing: Mutex::new(HashMap::new()),
        }
    }

    /// Writes one request frame, registered with its deadline while it waits
    /// for the input and while it writes, so supervision or a cancel can end a
    /// write the host never reads. Registering and `abandon` share the
    /// `writing` lock, so a cancel either sees this write and closes the
    /// bridge, or comes first and the frame is never written. A write that
    /// cannot register is not written.
    fn write_before(
        &self,
        message_id: &str,
        envelope: &Value,
        deadline: Instant,
    ) -> Result<(), BridgeError> {
        {
            let mut writing = locked(&self.writing)?;
            if !locked(&self.pending)?.contains_key(message_id) {
                if self.is_closed() {
                    return Err(BridgeError::new(
                        BridgeErrorReason::TransportFailed,
                        "The remote node bridge closed before the request was sent.",
                    ));
                }
                return Err(BridgeError::new(
                    BridgeErrorReason::CancelledBeforeDispatch,
                    "The node bridge request was cancelled before it was written.",
                ));
            }
            writing.insert(message_id.to_owned(), deadline);
        }
        let written = self.write_frame(envelope);
        if let Ok(mut writing) = self.writing.lock() {
            writing.remove(message_id);
        }
        written
    }

    fn write_overdue(&self) -> bool {
        let now = Instant::now();
        self.writing
            .lock()
            .is_ok_and(|writing| writing.values().any(|deadline| *deadline <= now))
    }

    /// A cancelled request stops waiting for its answer. One still waiting to
    /// write or writing closes the bridge, which ends the blocked write; so
    /// does a cancel that cannot tell.
    fn abandon(&self, message_id: &str) {
        let writing = self.writing.lock();
        self.forget(message_id);
        if writing.map_or(true, |writing| writing.contains_key(message_id)) {
            self.close("A cancelled request was still being written.", false);
        }
    }

    /// Ends the bridge once: ssh is stopped and every waiting request learns
    /// that its answer will not come.
    fn close(&self, reason: &str, retry_later: bool) {
        {
            let Ok(mut phase) = self.phase.lock() else {
                return;
            };
            if matches!(*phase, Phase::Closed { .. }) {
                return;
            }
            *phase = Phase::Closed {
                at: Instant::now(),
                reason: plain_reason(reason),
                retry_later,
            };
        }
        self.changed.notify_all();
        // Stopping ssh first ends any write blocked on its standard input,
        // which releases the stdin lock.
        if let Ok(mut child) = self.child.lock() {
            if let Some(mut child) = child.take() {
                stop_process_group(&mut child);
            }
        }
        if let Ok(mut stdin) = self.stdin.lock() {
            stdin.take();
        }
        if let Ok(mut pending) = self.pending.lock() {
            pending.clear();
        }
    }

    fn is_closed(&self) -> bool {
        self.phase
            .lock()
            .map_or(true, |phase| matches!(*phase, Phase::Closed { .. }))
    }

    /// Why a failed bridge may not reopen yet, if so.
    fn refusal(&self, retry_after: Duration) -> Option<String> {
        let phase = self.phase.lock().ok()?;
        match &*phase {
            Phase::Closed {
                at,
                reason,
                retry_later: true,
            } if at.elapsed() < retry_after => Some(reason.clone()),
            _ => None,
        }
    }

    /// Waits for the ready frame until `deadline`; a cancelled request stops
    /// waiting within `CANCEL_POLL`.
    fn await_ready(&self, deadline: Instant, active: &ActiveRequest) -> Result<(), BridgeError> {
        let mut phase = locked(&self.phase)?;
        loop {
            match &*phase {
                Phase::Ready => return Ok(()),
                Phase::Closed { reason, .. } => return Err(unreachable(reason)),
                Phase::Connecting => {}
            }
            active.ensure_before_dispatch()?;
            let now = Instant::now();
            if now >= deadline {
                return Err(BridgeError::with_detail(
                    BridgeErrorReason::NodeConnecting,
                    "The remote Maia Node is still connecting.",
                    plain_reason(&format!("Connecting to {} over SSH.", self.target.host)),
                ));
            }
            phase = self
                .changed
                .wait_timeout(phase, (deadline - now).min(CANCEL_POLL))
                .map_err(|_| transport_unavailable())?
                .0;
        }
    }

    fn reserve(&self, message_id: &str) -> Result<mpsc::Receiver<FrameOutcome>, BridgeError> {
        if !matches!(*locked(&self.phase)?, Phase::Ready) {
            return Err(unreachable("The bridge closed."));
        }
        let mut pending = locked(&self.pending)?;
        if pending.contains_key(message_id) {
            return Err(BridgeError::new(
                BridgeErrorReason::RequestDenied,
                "A bridged request with this message ID is already in flight.",
            ));
        }
        if pending.len() >= MAX_BRIDGE_IN_FLIGHT {
            return Err(BridgeError::new(
                BridgeErrorReason::Saturated,
                "The remote node bridge reached its concurrency bound.",
            ));
        }
        let (sender, receiver) = mpsc::channel();
        pending.insert(message_id.to_owned(), sender);
        Ok(receiver)
    }

    fn forget(&self, message_id: &str) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(message_id);
        }
    }

    fn touch(&self) {
        if let Ok(mut last_used) = self.last_used.lock() {
            *last_used = Instant::now();
        }
    }

    /// Writes one request frame. Nothing written is a plain transport
    /// failure; a broken write may have delivered the frame.
    fn write_frame(&self, envelope: &Value) -> Result<(), BridgeError> {
        let mut frame = serde_json::to_vec(&json!({ "envelope": envelope, "type": "request" }))
            .map_err(|_| transport_unavailable())?;
        frame.push(b'\n');
        let mut stdin = locked(&self.stdin)?;
        let Some(writer) = stdin.as_mut() else {
            return Err(BridgeError::new(
                BridgeErrorReason::TransportFailed,
                "The remote node bridge closed before the request was sent.",
            ));
        };
        if writer
            .write_all(&frame)
            .and_then(|()| writer.flush())
            .is_err()
        {
            drop(stdin);
            self.close("The bridge stopped accepting requests.", true);
            return Err(outcome_unknown());
        }
        Ok(())
    }

    fn accept_frame(&self, line: &[u8]) -> Result<(), String> {
        let frame: Value = serde_json::from_slice(line)
            .map_err(|_| "The bridge sent an invalid frame.".to_owned())?;
        let connecting = matches!(
            *self.phase.lock().map_err(|_| String::new())?,
            Phase::Connecting
        );
        if connecting {
            self.accept_hello(&frame)?;
            if let Ok(mut phase) = self.phase.lock() {
                if matches!(*phase, Phase::Connecting) {
                    *phase = Phase::Ready;
                }
            }
            self.touch();
            self.changed.notify_all();
            return Ok(());
        }
        self.settle(&frame)
    }

    fn accept_hello(&self, frame: &Value) -> Result<(), String> {
        if frame["protocol"] != BRIDGE_PROTOCOL {
            return Err("The bridge speaks another protocol.".to_owned());
        }
        if frame["type"] == "unavailable" {
            return Err(frame["message"]
                .as_str()
                .unwrap_or("The remote Node is unavailable.")
                .to_owned());
        }
        let status = &frame["status"];
        let greeted = frame["type"] == "ready"
            && frame["version"]
                .as_str()
                .is_some_and(|version| !version.is_empty())
            && status["method"] == "node.status"
            && status["lifecycle"] == "ready"
            && status["instanceId"]
                .as_str()
                .is_some_and(|id| !id.is_empty());
        if !greeted {
            return Err("The bridge greeted without a valid node.status.".to_owned());
        }
        if status["profile"] != self.target.profile.as_str() {
            return Err("The bridge answers for another profile.".to_owned());
        }
        Ok(())
    }

    fn settle(&self, frame: &Value) -> Result<(), String> {
        let (key, outcome) = match frame["type"].as_str() {
            Some("response") => (
                frame["envelope"]["correlationId"].as_str(),
                FrameOutcome::Response(frame["envelope"].clone()),
            ),
            Some("failure") => (
                frame["messageId"].as_str(),
                FrameOutcome::Failure(failure_error(frame)),
            ),
            _ => (None, FrameOutcome::Response(Value::Null)),
        };
        let key = key.ok_or_else(|| "The bridge sent an invalid frame.".to_owned())?;
        let sender = self.pending.lock().map_err(|_| String::new())?.remove(key);
        if let Some(sender) = sender {
            let _ = sender.send(outcome);
        }
        Ok(())
    }

    /// The last line ssh or the host printed, if any.
    fn stderr_reason(&self) -> Option<String> {
        let tail = self.stderr_tail.lock().ok()?;
        tail.lines()
            .rev()
            .map(str::trim)
            .find(|line| !line.is_empty())
            .map(plain_reason)
    }
}

/// ssh runs in a process group of its own; the whole group stops, so no
/// helper it started (a `ProxyCommand`, say) outlives the bridge. The child
/// is not reaped before the signal, so its group ID cannot have been reused.
fn stop_process_group(child: &mut Child) {
    #[cfg(unix)]
    if let Ok(group) = libc::pid_t::try_from(child.id()) {
        // SAFETY: kill(2) with a negative ID signals our own unreaped child's group.
        unsafe { libc::kill(-group, libc::SIGKILL) };
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn read_frames(bridge: &Bridge, stdout: ChildStdout, stderr_done: &mpsc::Receiver<()>) {
    let mut reader = BufReader::new(stdout);
    let failure = loop {
        let mut line = Vec::new();
        let limit = (MAX_BRIDGE_FRAME_BYTES + 1) as u64;
        match Read::by_ref(&mut reader)
            .take(limit)
            .read_until(b'\n', &mut line)
        {
            Ok(0) | Err(_) => break None,
            Ok(_) if !line.ends_with(b"\n") => {
                break Some(if line.len() > MAX_BRIDGE_FRAME_BYTES {
                    "The bridge sent an oversized frame.".to_owned()
                } else {
                    "The bridge ended inside a frame.".to_owned()
                })
            }
            Ok(_) => {
                if let Err(reason) = bridge.accept_frame(&line) {
                    break Some(reason);
                }
            }
        }
    };
    // ssh prints why it failed just before it exits.
    let _ = stderr_done.recv_timeout(Duration::from_millis(500));
    let reason = failure
        .or_else(|| bridge.stderr_reason())
        .unwrap_or_else(|| "The bridge closed.".to_owned());
    bridge.close(&reason, true);
}

fn keep_stderr_tail(bridge: Arc<Bridge>, mut stderr: ChildStderr) -> mpsc::Receiver<()> {
    let (done, finished) = mpsc::channel();
    thread::spawn(move || {
        let mut chunk = [0_u8; 512];
        while let Ok(read) = stderr.read(&mut chunk) {
            if read == 0 {
                break;
            }
            if let Ok(mut tail) = bridge.stderr_tail.lock() {
                tail.push_str(&String::from_utf8_lossy(&chunk[..read]));
                let excess = tail.len().saturating_sub(STDERR_TAIL_BYTES);
                let cut = (excess..=tail.len())
                    .find(|index| tail.is_char_boundary(*index))
                    .unwrap_or(tail.len());
                tail.drain(..cut);
            }
        }
        let _ = done.send(());
    });
    finished
}

/// Closes a bridge that never greeted, one with a request frame still unwritten
/// at its deadline, or one idle with nothing in flight.
fn supervise(bridge: &Bridge, timing: Timing) {
    loop {
        thread::sleep(timing.tick);
        if bridge.write_overdue() {
            bridge.close("A request could not be written before its deadline.", true);
            return;
        }
        let idle = bridge
            .pending
            .lock()
            .is_ok_and(|pending| pending.is_empty())
            && bridge
                .last_used
                .lock()
                .is_ok_and(|used| used.elapsed() >= timing.idle);
        let close = match bridge.phase.lock().as_deref() {
            Ok(Phase::Closed { .. }) | Err(_) => return,
            Ok(Phase::Connecting) => (bridge.opened_at.elapsed() >= timing.hello)
                .then_some(("The bridge did not greet in time.", true)),
            Ok(Phase::Ready) => idle.then_some(("Closed after being idle.", false)),
        };
        if let Some((reason, retry_later)) = close {
            bridge.close(reason, retry_later);
            return;
        }
    }
}

struct Supervisor {
    bridges: Mutex<HashMap<String, Arc<Bridge>>>,
    ssh_program: PathBuf,
    timing: Timing,
}

impl Supervisor {
    fn spawn(&self, target: RemoteTarget) -> Arc<Bridge> {
        let bridge = Arc::new(Bridge::new(target));
        let mut command = Command::new(&self.ssh_program);
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        let spawned = command
            .args(bridge.target.ssh_arguments())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn();
        let mut child = match spawned {
            Ok(child) => child,
            Err(_) => {
                bridge.close("ssh could not start.", true);
                return bridge;
            }
        };
        let (Some(stdin), Some(stdout), Some(stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            stop_process_group(&mut child);
            bridge.close("ssh could not start.", true);
            return bridge;
        };
        if let (Ok(mut slot), Ok(mut process)) = (bridge.stdin.lock(), bridge.child.lock()) {
            *slot = Some(stdin);
            *process = Some(child);
        }
        let stderr_done = keep_stderr_tail(Arc::clone(&bridge), stderr);
        let reader = Arc::clone(&bridge);
        thread::spawn(move || read_frames(&reader, stdout, &stderr_done));
        let watched = Arc::clone(&bridge);
        let timing = self.timing;
        thread::spawn(move || supervise(&watched, timing));
        bridge
    }

    /// The open bridge to `target`, opening one if needed, once it greeted.
    fn bridge(
        &self,
        target: &RemoteTarget,
        deadline: Instant,
        active: &ActiveRequest,
    ) -> Result<Arc<Bridge>, BridgeError> {
        let bridge = {
            let mut bridges = locked(&self.bridges)?;
            let current = bridges.get(&target.name).cloned();
            match current {
                Some(bridge) if bridge.target == *target && !bridge.is_closed() => bridge,
                current => {
                    if let Some(previous) = current {
                        if previous.target == *target {
                            if let Some(reason) = previous.refusal(self.timing.retry_after) {
                                return Err(unreachable(&reason));
                            }
                        }
                        previous.close("The registered Node changed.", false);
                    }
                    let bridge = self.spawn(target.clone());
                    bridges.insert(target.name.clone(), Arc::clone(&bridge));
                    bridge
                }
            }
        };
        bridge.await_ready(deadline, active)?;
        bridge.touch();
        Ok(bridge)
    }

    /// One request over the bridge, from readiness to its correlated answer.
    fn exchange(
        &self,
        target: &RemoteTarget,
        envelope: &Value,
        request: &AdmittedRequest,
        deadline: Instant,
        sent: &Mutex<Option<Arc<Bridge>>>,
    ) -> Result<Value, BridgeError> {
        let bridge = self.bridge(target, deadline, request.active())?;
        let message_id = envelope["messageId"].as_str().unwrap_or_default();
        *locked(sent)? = Some(Arc::clone(&bridge));
        let receiver = bridge.reserve(message_id)?;
        let dispatched = remaining(deadline, false)
            .and_then(|_| request.begin_dispatch())
            .and_then(|()| bridge.write_before(message_id, envelope, deadline));
        if let Err(error) = dispatched {
            bridge.forget(message_id);
            return Err(error);
        }
        bridge.touch();
        let outcome = remaining(deadline, true)
            .and_then(|wait| receiver.recv_timeout(wait).map_err(|_| outcome_unknown()));
        bridge.forget(message_id);
        bridge.touch();
        match outcome? {
            FrameOutcome::Response(response) => correlated_response_ok(&response, envelope)
                .map(|_| response)
                .ok_or_else(outcome_unknown),
            FrameOutcome::Failure(error) => Err(error),
        }
    }
}

/// A bridge failure frame: refusals the bridge answered without forwarding,
/// and the remote Node's own refusals before it ran anything (a rejected
/// credential, or its connection limit), stay definite; anything else may
/// have reached the Node. The SDK passes a Node refusal on only as
/// `remote_error`, and the Node always marks its connection limit retryable.
/// It checks less of `remoteError`'s shape than the local path checks of the
/// Node's answer (extra fields, `resource`); that is not widened here.
fn failure_error(frame: &Value) -> BridgeError {
    let remote = &frame["remoteError"];
    match (
        frame["code"].as_str(),
        remote["code"].as_str(),
        remote["saturation"].as_str(),
        remote["retryable"].as_bool(),
    ) {
        (Some("saturated"), _, _, _) => BridgeError::new(
            BridgeErrorReason::Saturated,
            "The remote node bridge reached its concurrency bound.",
        ),
        (Some("remote_error"), Some("saturated"), Some("admission"), Some(true)) => {
            BridgeError::new(
                BridgeErrorReason::Saturated,
                "The remote Maia Node refused the request at its connection limit.",
            )
        }
        (Some("invalid_request"), _, _, _) => BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The remote node bridge refused the request.",
        ),
        (Some("remote_error"), Some("authentication_failed"), _, _) => BridgeError::new(
            BridgeErrorReason::CredentialInvalid,
            "The remote Node rejected its bridge credential.",
        ),
        _ => outcome_unknown(),
    }
}

/// The bridges to every remote Node this Desktop process addresses.
#[derive(Clone)]
pub struct RemoteNodes {
    inner: Arc<Supervisor>,
}

impl Default for RemoteNodes {
    fn default() -> Self {
        Self::with(ssh_program(), TIMING)
    }
}

/// The system ssh. The SYNC-HIDDEN probe build alone takes a stand-in from
/// its launch environment (`MAIA_DESKTOP_SYNC_SSH`, an absolute path), so
/// the harness reaches a second test Node on this machine as a remote one.
#[cfg(all(feature = "dev-sync-probe", target_os = "macos"))]
fn ssh_program() -> PathBuf {
    std::env::var_os("MAIA_DESKTOP_SYNC_SSH")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| PathBuf::from(SSH_PROGRAM))
}

#[cfg(not(all(feature = "dev-sync-probe", target_os = "macos")))]
fn ssh_program() -> PathBuf {
    PathBuf::from(SSH_PROGRAM)
}

impl RemoteNodes {
    fn with(ssh_program: PathBuf, timing: Timing) -> Self {
        Self {
            inner: Arc::new(Supervisor {
                bridges: Mutex::new(HashMap::new()),
                ssh_program,
                timing,
            }),
        }
    }

    /// Sends one admitted request to `target` and waits for its answer.
    pub(crate) async fn dispatch(
        &self,
        target: RemoteTarget,
        envelope: Value,
        admission: AdmittedRequest,
        deadline: Instant,
    ) -> Result<Value, BridgeError> {
        let active = admission.active().clone();
        let sent = Arc::new(Mutex::new(None::<Arc<Bridge>>));
        let message_id = envelope["messageId"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        let cancelled = Arc::clone(&sent);
        active.register_abort(Arc::new(move || {
            if let Ok(sent) = cancelled.lock() {
                if let Some(bridge) = sent.as_ref() {
                    bridge.abandon(&message_id);
                }
            }
        }))?;
        let supervisor = Arc::clone(&self.inner);
        let joined = tauri::async_runtime::spawn_blocking(move || {
            supervisor.exchange(&target, &envelope, &admission, deadline, &sent)
        })
        .await;
        active.clear_abort();
        joined.map_err(|_| outcome_unknown())?
    }

    /// Closes the bridge of a Node the local Node no longer offers.
    pub(crate) fn release(&self, name: &str) {
        let bridge = self
            .inner
            .bridges
            .lock()
            .ok()
            .and_then(|mut bridges| bridges.remove(name));
        if let Some(bridge) = bridge {
            bridge.close("The Node is no longer registered.", false);
        }
    }

    /// Stops every bridge when Desktop quits.
    pub fn shutdown(&self) {
        let bridges = self
            .inner
            .bridges
            .lock()
            .map(|mut bridges| {
                bridges
                    .drain()
                    .map(|(_, bridge)| bridge)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        for bridge in bridges {
            bridge.close("Maia Desktop quit.", false);
        }
    }
}

#[cfg(all(test, unix))]
pub(crate) mod testing {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// A temporary directory with a fake `ssh` that runs the remote command
    /// words locally, exactly as a login shell on the host would, and a
    /// launcher script standing in for `maia-node bridge`.
    pub(crate) struct FakeHost {
        pub(crate) directory: PathBuf,
    }

    impl Drop for FakeHost {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.directory);
        }
    }

    impl FakeHost {
        pub(crate) fn new(launcher: &str) -> Self {
            use std::sync::atomic::{AtomicU64, Ordering};
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let directory = std::env::temp_dir().join(format!(
                "maia-remote-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir_all(&directory).expect("fake host directory");
            let write = |name: &str, body: &str| {
                let path = directory.join(name);
                std::fs::write(&path, body).expect("write fake host script");
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))
                    .expect("fake host script mode");
            };
            write(
                "ssh",
                "#!/bin/sh\n\
                 printf '%s\\n' \"$@\" > \"$(dirname \"$0\")/ssh-arguments\"\n\
                 while [ \"$#\" -gt 0 ] && [ \"$1\" != \"--\" ]; do shift; done\n\
                 shift; shift\n\
                 exec /bin/sh -c \"$*\"\n",
            );
            write("launcher", launcher);
            Self { directory }
        }

        pub(crate) fn launcher_path(&self) -> String {
            self.directory.join("launcher").display().to_string()
        }

        pub(crate) fn remotes(&self, timing_scale: Duration) -> RemoteNodes {
            RemoteNodes::with(
                self.directory.join("ssh"),
                Timing {
                    hello: timing_scale * 4,
                    idle: timing_scale * 4,
                    retry_after: timing_scale * 4,
                    tick: timing_scale / 4,
                },
            )
        }

        pub(crate) fn target(&self) -> RemoteTarget {
            RemoteTarget {
                created_at: "2026-12-01T09:00:00.000Z".to_owned(),
                host: "deploy@vps.example".to_owned(),
                launcher_path: self.launcher_path(),
                name: "vps".to_owned(),
                profile: "default".to_owned(),
                revision: "3".to_owned(),
                root: "/home/deploy/.maia".to_owned(),
            }
        }
    }

    /// A bridge that greets as `profile` and answers every request with a
    /// correlated success, logging each request line and its own process ID.
    pub(crate) fn answering_launcher(profile: &str) -> String {
        replying_launcher(
            profile,
            "printf '{\"envelope\":{\"correlationId\":\"%s\",\"kind\":\"response\",\"messageId\":\"response_%s\",\"payload\":{\"ok\":true,\"result\":{\"remote\":true}},\"protocolVersion\":\"maia.protocol/v1alpha1\"},\"type\":\"response\"}\\n' \"$id\" \"$id\"",
        )
    }

    /// A bridge that greets as `profile` and answers each request with the
    /// shell command `reply`, which reads the request's ID from `$id`.
    pub(crate) fn replying_launcher(profile: &str, reply: &str) -> String {
        format!(
            "#!/bin/sh\n\
             here=$(dirname \"$0\")\n\
             echo $$ > \"$here/launcher-pid\"\n\
             printf '%s\\n' '{{\"protocol\":\"maia.node.stdio/v1\",\"status\":{{\"instanceId\":\"instance_remote\",\"lifecycle\":\"ready\",\"method\":\"node.status\",\"profile\":\"{profile}\"}},\"type\":\"ready\",\"version\":\"0.1.0\"}}'\n\
             while IFS= read -r line; do\n\
               printf '%s\\n' \"$line\" >> \"$here/requests\"\n\
               id=$(printf '%s' \"$line\" | sed -n 's/.*\"messageId\":\"\\([^\"]*\\)\".*/\\1/p')\n\
               {reply}\n\
             done\n"
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listed(nodes: Value) -> Value {
        json!({
            "correlationId": "desktop_remote_node_list", "kind": "response",
            "messageId": "response_list", "protocolVersion": "maia.protocol/v1alpha1",
            "payload": { "ok": true, "result": { "method": "node.remote.list", "nodes": nodes } }
        })
    }

    fn record(name: &str, host: &str, launcher: &str, state: &str) -> Value {
        json!({
            "createdAt": "2026-12-01T09:00:00.000Z", "host": host, "launcherPath": launcher,
            "name": name, "profile": "default", "revision": "3", "root": "/home/deploy/.maia",
            "state": state
        })
    }

    #[test]
    fn targets_name_a_registered_node_and_never_a_host() {
        assert_eq!(NodeTarget::parse(None).expect("default"), NodeTarget::Local);
        assert_eq!(
            NodeTarget::parse(Some("local")).expect("local"),
            NodeTarget::Local
        );
        assert_eq!(
            NodeTarget::parse(Some("remote:vps-1")).expect("remote"),
            NodeTarget::Remote("vps-1".to_owned())
        );
        for hostile in [
            "",
            "remote:",
            "remote:-oProxyCommand=sh",
            "remote:VPS",
            "remote:vps 1",
            "remote:vps;id",
            "remote:../vps",
            "remote:deploy@vps.example",
            "remote:vps.example",
            "remote:$(id)",
            "vps",
            "ssh:vps",
        ] {
            assert_eq!(
                NodeTarget::parse(Some(hostile)).expect_err(hostile).reason,
                BridgeErrorReason::RequestDenied,
                "{hostile}"
            );
        }
        assert_ne!(
            NodeTarget::Local.key(),
            NodeTarget::Remote("local".to_owned()).key()
        );
    }

    #[test]
    fn the_target_comes_only_from_the_exact_registered_record() {
        let response = listed(json!([
            record(
                "vps",
                "deploy@vps.example",
                "/home/deploy/.maia/bin/maia-node",
                "ready"
            ),
            record("vps-2", "other.example", "/opt/maia/bin/maia-node", "ready"),
        ]));
        let target = select_remote(&response, "vps").expect("registered");
        assert_eq!(target.host, "deploy@vps.example");
        assert_eq!(target.launcher_path, "/home/deploy/.maia/bin/maia-node");
        assert_eq!(
            target.label(),
            "vps (over SSH to deploy@vps.example, profile default)"
        );
        assert_eq!(
            select_remote(&response, "vp").expect_err("prefix").reason,
            BridgeErrorReason::NodeUnreachable
        );
        let installing = listed(json!([record(
            "vps",
            "deploy@vps.example",
            "/opt/maia/bin/maia-node",
            "installing"
        )]));
        let error = select_remote(&installing, "vps").expect_err("not ready");
        assert_eq!(error.reason, BridgeErrorReason::NodeUnreachable);
        assert_eq!(error.detail(), Some("It is installing, not ready."));
        let refused = json!({"payload": {"ok": false, "error": {"code": "saturated"}}});
        assert_eq!(
            select_remote(&refused, "vps").expect_err("refused").reason,
            BridgeErrorReason::TransportFailed,
            "a refused listing is not proof the Node is gone"
        );
    }

    /// `maia node register` records a running Node without an install root.
    fn registered(created_at: &str) -> Value {
        let mut node = record(
            "vps",
            "deploy@vps.example",
            "/opt/maia/bin/maia-node",
            "ready",
        );
        node.as_object_mut().expect("record").remove("root");
        node["origin"] = json!("registered");
        node["createdAt"] = json!(created_at);
        node
    }

    #[test]
    fn a_registered_node_without_an_install_root_is_a_target_bound_to_its_registration() {
        let first = select_remote(
            &listed(json!([registered("2026-12-08T01:00:00.000Z")])),
            "vps",
        )
        .expect("a registered Node has no root");
        let again = select_remote(
            &listed(json!([registered("2026-12-08T02:00:00.000Z")])),
            "vps",
        )
        .expect("registered again");
        assert_eq!(first.launcher_path, "/opt/maia/bin/maia-node");
        assert_ne!(
            first.confirmation_key(),
            again.confirmation_key(),
            "the same name, host and revision registered again is another Node"
        );
        let mut installed = record(
            "vps",
            "deploy@vps.example",
            "/opt/maia/bin/maia-node",
            "ready",
        );
        installed.as_object_mut().expect("record").remove("root");
        let mut unanchored = registered("2026-12-08T01:00:00.000Z");
        unanchored
            .as_object_mut()
            .expect("record")
            .remove("createdAt");
        let mut rooted = registered("2026-12-08T01:00:00.000Z");
        rooted["root"] = json!("relative/root");
        for invalid in [installed, unanchored, rooted] {
            assert_eq!(
                select_remote(&listed(json!([invalid])), "vps")
                    .expect_err("invalid")
                    .reason,
                BridgeErrorReason::DiscoveryInvalid,
                "{invalid}"
            );
        }
    }

    #[test]
    fn a_record_that_could_inject_ssh_options_or_shell_text_is_refused() {
        for (host, launcher) in [
            ("-oProxyCommand=sh", "/opt/maia/bin/maia-node"),
            ("vps example", "/opt/maia/bin/maia-node"),
            ("vps;id", "/opt/maia/bin/maia-node"),
            ("$(id)", "/opt/maia/bin/maia-node"),
            ("vps\n-oProxyCommand=sh", "/opt/maia/bin/maia-node"),
            ("", "/opt/maia/bin/maia-node"),
            ("vps", "relative/maia-node"),
            ("vps", "/opt/maia/../bin/maia-node"),
            ("vps", "/opt//maia-node"),
            ("vps", "/opt/maia/'; id; '"),
            ("vps", "/opt/maia/$(id)"),
            ("vps", "/opt/maia/bin/"),
        ] {
            let response = listed(json!([record("vps", host, launcher, "ready")]));
            assert_eq!(
                select_remote(&response, "vps").expect_err(host).reason,
                BridgeErrorReason::DiscoveryInvalid,
                "{host} {launcher}"
            );
        }
    }

    /// The local Node's registry through Desktop's own credential.
    #[test]
    #[ignore = "requires an externally started disposable built Maia Node and MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR"]
    #[cfg(unix)]
    fn built_node_registry_resolves_only_registered_names() {
        let descriptor = PathBuf::from(
            std::env::var_os("MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR").expect("descriptor"),
        );
        let listed = tauri::async_runtime::block_on(read_local_node(
            &descriptor,
            "desktop_remote_node_list",
            "node.remote.list",
        ))
        .expect("native registry read");
        assert_eq!(listed["payload"]["ok"], true, "{listed}");
        assert!(listed["payload"]["result"]["nodes"].is_array());
        let error = tauri::async_runtime::block_on(resolve_remote(&descriptor, "not-registered"))
            .expect_err("unregistered");
        assert_eq!(error.reason, BridgeErrorReason::NodeUnreachable);
        assert_eq!(
            error.detail(),
            Some("No remote Node has this name; see maia node list.")
        );
    }

    #[test]
    fn ssh_arguments_match_the_sdk_bridge_command() {
        let target = RemoteTarget {
            created_at: "2026-12-01T09:00:00.000Z".to_owned(),
            host: "deploy@vps.example".to_owned(),
            launcher_path: "/home/maia/.maia/remote/bin/maia-node-default".to_owned(),
            name: "vps".to_owned(),
            profile: "default".to_owned(),
            revision: "1".to_owned(),
            root: "/home/maia/.maia".to_owned(),
        };
        // `sshCommandArguments({ host, script: bridgeScript(launcherPath) })`
        // from `@maiaos/sdk/node`, printed by Node.js for this exact record.
        let expected: Vec<String> = serde_json::from_str(
            r#"["-o","BatchMode=yes","-o","ConnectTimeout=15","-o","ServerAliveInterval=15","-o","ServerAliveCountMax=4","-o","ForwardAgent=no","-o","ForwardX11=no","-o","ClearAllForwardings=yes","-o","GSSAPIDelegateCredentials=no","-o","PermitLocalCommand=no","-o","Tunnel=no","-o","ControlMaster=no","-o","ControlPath=none","-o","SendEnv=-*","-T","--","deploy@vps.example","sh","-c","'eval \"$(printf %s \"$1\" | base64 -d)\"'","maia-remote","ZXhlYyAnL2hvbWUvbWFpYS8ubWFpYS9yZW1vdGUvYmluL21haWEtbm9kZS1kZWZhdWx0Jw=="]"#,
        )
        .expect("expected arguments");
        assert_eq!(target.ssh_arguments(), expected);
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
    }

    #[test]
    fn bridge_failures_answered_without_forwarding_stay_definite() {
        // As `maia-node bridge` sends them (`failureFrame` in
        // `services/node/src/remote/bridge/server.ts`).
        let frame = |code: &str, remote: Option<Value>| {
            let mut frame = json!({
                "code": code,
                "message": "Refused.",
                "messageId": "request_remote",
                "type": "failure"
            });
            if let Some(remote) = remote {
                frame["remoteError"] = remote;
            }
            frame
        };
        let admission = json!({
            "code": "saturated",
            "message": "Full.",
            "retryable": true,
            "saturation": "admission"
        });
        let definite = [
            (
                "bridge bound",
                frame("saturated", None),
                BridgeErrorReason::Saturated,
            ),
            (
                "remote connection limit",
                frame("remote_error", Some(admission.clone())),
                BridgeErrorReason::Saturated,
            ),
            (
                "bridge refusal",
                frame("invalid_request", None),
                BridgeErrorReason::RequestDenied,
            ),
            (
                "remote credential",
                frame(
                    "remote_error",
                    Some(
                        json!({ "code": "authentication_failed", "message": "No.", "retryable": false }),
                    ),
                ),
                BridgeErrorReason::CredentialInvalid,
            ),
        ];
        for (label, frame, reason) in definite {
            assert_eq!(failure_error(&frame).reason, reason, "{label}");
        }
        // The two `saturated` arms differ only in what they tell the page.
        let message =
            |frame: &Value| serde_json::to_value(failure_error(frame)).unwrap()["message"].clone();
        assert_eq!(
            message(&frame("saturated", None)),
            "The remote node bridge reached its concurrency bound."
        );
        assert_eq!(
            message(&frame("remote_error", Some(admission.clone()))),
            "The remote Maia Node refused the request at its connection limit."
        );
        let mut account = admission.clone();
        account["saturation"] = json!("account");
        let mut node = admission.clone();
        node["saturation"] = json!("node");
        let mut not_retryable = admission.clone();
        not_retryable["retryable"] = json!(false);
        let credential =
            json!({ "code": "authentication_failed", "message": "No.", "retryable": false });
        let mut unnamed = admission.clone();
        unnamed.as_object_mut().unwrap().remove("saturation");
        let unknown = [
            ("transport failure", frame("transport_failure", None)),
            ("outcome unknown", frame("outcome_unknown", None)),
            ("deadline", frame("deadline_exceeded", None)),
            ("account saturation", frame("remote_error", Some(account))),
            ("node saturation", frame("remote_error", Some(node))),
            ("saturation unnamed", frame("remote_error", Some(unnamed))),
            (
                "admission not retryable",
                frame("remote_error", Some(not_retryable)),
            ),
            (
                "admission from another code",
                frame("transport_failure", Some(admission)),
            ),
            (
                "credential from another code",
                frame("transport_failure", Some(credential)),
            ),
        ];
        for (label, frame) in unknown {
            assert_eq!(
                failure_error(&frame).reason,
                BridgeErrorReason::OutcomeUnknown,
                "{label}"
            );
        }
    }

    #[test]
    fn a_request_cancelled_before_its_write_is_never_written_and_keeps_the_bridge() {
        let bridge = ready_bridge();
        let _receiver = bridge.reserve("message_1").expect("reserve");
        bridge.abandon("message_1");
        let refused = bridge
            .write_before("message_1", &json!({}), soon())
            .expect_err("a cancelled request is not written");
        assert_eq!(refused.reason, BridgeErrorReason::CancelledBeforeDispatch);
        assert!(!bridge.write_overdue());
        assert!(!bridge.is_closed());
    }

    #[test]
    fn a_request_whose_bridge_closed_before_its_write_is_a_transport_failure() {
        let bridge = ready_bridge();
        let _receiver = bridge.reserve("message_1").expect("reserve");
        bridge.close("The Node is no longer registered.", false);
        let refused = bridge
            .write_before("message_1", &json!({}), soon())
            .expect_err("a closed bridge writes nothing");
        assert_eq!(refused.reason, BridgeErrorReason::TransportFailed);
    }

    #[test]
    fn a_request_cancelled_and_then_closed_before_its_write_is_a_transport_failure() {
        // The bridge keeps no record of the cancel once the request is
        // forgotten, so a close after it reads as the close. Either reason
        // means the frame was never sent.
        let bridge = ready_bridge();
        let _receiver = bridge.reserve("message_1").expect("reserve");
        bridge.abandon("message_1");
        assert!(
            !bridge.is_closed(),
            "a cancel before the write keeps the bridge"
        );
        bridge.close("The Node is no longer registered.", false);
        let refused = bridge
            .write_before("message_1", &json!({}), soon())
            .expect_err("nothing is written");
        assert_eq!(refused.reason, BridgeErrorReason::TransportFailed);
    }

    #[test]
    fn a_write_that_cannot_register_its_deadline_is_not_written() {
        let bridge = Arc::new(ready_bridge());
        let _receiver = bridge.reserve("message_1").expect("reserve");
        let poisoner = Arc::clone(&bridge);
        thread::spawn(move || {
            let _writing = poisoner.writing.lock().expect("writing");
            panic!("poison the writing lock");
        })
        .join()
        .expect_err("poisoned");
        let refused = bridge
            .write_before("message_1", &json!({}), soon())
            .expect_err("an unregistered write is refused");
        assert_eq!(refused.reason, BridgeErrorReason::TransportFailed);
        // A cancel that cannot tell whether the request is being written
        // closes the bridge.
        bridge.abandon("message_1");
        assert!(bridge.is_closed());
    }

    fn ready_bridge() -> Bridge {
        let bridge = Bridge::new(RemoteTarget {
            created_at: "2026-12-01T09:00:00.000Z".to_owned(),
            host: "vps-1".to_owned(),
            launcher_path: "/opt/maia/bin/maia".to_owned(),
            name: "vps-1".to_owned(),
            profile: "default".to_owned(),
            revision: "3".to_owned(),
            root: "/home/deploy/.maia".to_owned(),
        });
        *bridge.phase.lock().expect("phase") = Phase::Ready;
        bridge
    }

    fn soon() -> Instant {
        Instant::now() + Duration::from_secs(5)
    }

    #[test]
    fn reasons_shown_to_the_renderer_are_plain_and_bounded() {
        assert_eq!(
            plain_reason("ssh: \u{1b}[31mdenied\u{7}\n"),
            "ssh: ?[31mdenied?"
        );
        assert_eq!(plain_reason(&"x".repeat(1_000)).len(), MAX_REASON_CHARS);
    }

    #[cfg(unix)]
    mod supervision {
        use super::super::testing::{answering_launcher, replying_launcher, FakeHost};
        use super::*;
        use crate::node::node_bridge::testing::{active_requests, admit_on, admitted, context};

        /// Hello and idle deadlines are four times this, retries too.
        const SCALE: Duration = Duration::from_millis(500);

        fn request(id: &str) -> Value {
            json!({
                "kind": "request", "messageId": id,
                "payload": { "method": "session.list", "parameters": {} },
                "protocolVersion": "maia.protocol/v1alpha1"
            })
        }

        fn send(
            remotes: &RemoteNodes,
            target: &RemoteTarget,
            id: &str,
        ) -> Result<Value, BridgeError> {
            let (admission, _registry) = admitted(&format!("renderer_{id}"), "remote:vps");
            tauri::async_runtime::block_on(remotes.dispatch(
                target.clone(),
                request(id),
                admission,
                Instant::now() + Duration::from_secs(5),
            ))
        }

        fn alive(pid_file: &Path) -> bool {
            std::fs::read_to_string(pid_file)
                .ok()
                .and_then(|pid| pid.trim().parse::<i32>().ok())
                .is_some_and(|pid| unsafe { libc::kill(pid, 0) } == 0)
        }

        fn eventually(condition: impl Fn() -> bool) -> bool {
            let until = Instant::now() + Duration::from_secs(10);
            while Instant::now() < until {
                if condition() {
                    return true;
                }
                thread::sleep(Duration::from_millis(20));
            }
            false
        }

        #[test]
        fn a_remote_connection_limit_refusal_frame_reaches_the_page_as_saturated() {
            // As `maia-node bridge` frames the remote Node's refusals; the
            // request's ID picks the refusal.
            let reply = "case \"$id\" in\n\
                 msg_admission) remote='{\"code\":\"saturated\",\"message\":\"Full.\",\"retryable\":true,\"saturation\":\"admission\"}' ;;\n\
                 *) remote='{\"code\":\"saturated\",\"message\":\"Full.\",\"retryable\":true,\"saturation\":\"account\"}' ;;\n\
               esac\n\
               printf '{\"code\":\"remote_error\",\"message\":\"Refused.\",\"messageId\":\"%s\",\"remoteError\":%s,\"type\":\"failure\"}\\n' \"$id\" \"$remote\"";
            let host = FakeHost::new(&replying_launcher("default", reply));
            let remotes = host.remotes(SCALE);
            let target = host.target();
            let reason = |id| send(&remotes, &target, id).expect_err("refused").reason;
            assert_eq!(reason("msg_admission"), BridgeErrorReason::Saturated);
            assert_eq!(reason("msg_account"), BridgeErrorReason::OutcomeUnknown);
        }

        #[test]
        fn one_bridge_serves_requests_with_the_exact_ssh_words_and_closes_when_idle() {
            let host = FakeHost::new(&answering_launcher("default"));
            let remotes = host.remotes(SCALE);
            let target = host.target();
            for id in ["msg_1", "msg_2", "msg_3"] {
                let response = send(&remotes, &target, id).expect("bridged");
                assert_eq!(response["correlationId"], id);
                assert_eq!(response["payload"]["result"]["remote"], true);
            }
            let requests =
                std::fs::read_to_string(host.directory.join("requests")).expect("requests");
            assert_eq!(requests.lines().count(), 3, "one launcher served all");
            let first: Value =
                serde_json::from_str(requests.lines().next().expect("line")).expect("frame");
            assert_eq!(
                first,
                json!({"envelope": request("msg_1"), "type": "request"})
            );
            let arguments =
                std::fs::read_to_string(host.directory.join("ssh-arguments")).expect("args");
            assert_eq!(
                arguments.lines().map(str::to_owned).collect::<Vec<_>>(),
                target.ssh_arguments()
            );
            let pid_file = host.directory.join("launcher-pid");
            assert!(alive(&pid_file));
            assert!(eventually(|| !alive(&pid_file)), "idle bridge closed");
            // A closed idle bridge reopens on the next request at once.
            std::fs::remove_file(&pid_file).expect("forget pid");
            assert_eq!(
                send(&remotes, &target, "msg_4").expect("reopened")["correlationId"],
                "msg_4"
            );
            assert!(alive(&pid_file));
            remotes.shutdown();
            assert!(eventually(|| !alive(&pid_file)), "shutdown stops ssh");
        }

        /// The real `maia-node bridge` behind the fake ssh: the frame codec,
        /// greeting and profile check against a running disposable Node.
        #[test]
        #[ignore = "requires MAIA_DESKTOP_REMOTE_LAUNCHER (runs maia-node bridge for a disposable Node) and MAIA_DESKTOP_REMOTE_PROFILE"]
        fn built_node_bridge_answers_reads_over_the_ssh_words() {
            let launcher = std::env::var("MAIA_DESKTOP_REMOTE_LAUNCHER").expect("launcher");
            assert!(Path::new(&launcher).is_absolute());
            let profile = std::env::var("MAIA_DESKTOP_REMOTE_PROFILE").expect("profile");
            let host = FakeHost::new(&format!("#!/bin/sh\nexec {}\n", shell_quote(&launcher)));
            let remotes = host.remotes(Duration::from_secs(10));
            let target = RemoteTarget {
                profile,
                ..host.target()
            };
            for (id, method, parameters) in [
                ("msg_containers", "container.list", json!({"limit": 20})),
                ("msg_connections", "connection.list", json!({"limit": 20})),
                ("msg_observe", "session.observe", json!({})),
            ] {
                let (admission, _registry) = admitted(&format!("renderer_{id}"), "remote:vps");
                let envelope = json!({
                    "kind": "request", "messageId": id,
                    "payload": { "method": method, "parameters": parameters },
                    "protocolVersion": "maia.protocol/v1alpha1"
                });
                let response = tauri::async_runtime::block_on(remotes.dispatch(
                    target.clone(),
                    envelope,
                    admission,
                    Instant::now() + Duration::from_secs(20),
                ))
                .expect("bridged read");
                assert_eq!(response["correlationId"], id);
                assert_eq!(response["payload"]["ok"], true, "{response}");
                assert_eq!(response["payload"]["result"]["method"], method);
            }
            let wrong = RemoteTarget {
                profile: "not-this-profile".to_owned(),
                revision: "9".to_owned(),
                ..target
            };
            let (admission, _registry) = admitted("renderer_msg_wrong", "remote:vps");
            let error = tauri::async_runtime::block_on(remotes.dispatch(
                wrong,
                request("msg_wrong"),
                admission,
                Instant::now() + Duration::from_secs(20),
            ))
            .expect_err("another profile");
            assert_eq!(error.reason, BridgeErrorReason::NodeUnreachable);
            remotes.shutdown();
        }

        #[test]
        fn a_bridge_for_another_profile_or_an_unavailable_node_is_unreachable() {
            let host = FakeHost::new(&answering_launcher("staging"));
            let error = send(&host.remotes(SCALE), &host.target(), "msg_1").expect_err("profile");
            assert_eq!(error.reason, BridgeErrorReason::NodeUnreachable);
            assert_eq!(
                error.detail(),
                Some("The bridge answers for another profile.")
            );

            let host = FakeHost::new(
                "#!/bin/sh\nprintf '%s\\n' '{\"message\":\"No ready Maia Node answers for profile default on this host.\",\"protocol\":\"maia.node.stdio/v1\",\"reason\":\"node_unavailable\",\"type\":\"unavailable\"}'\n",
            );
            let error = send(&host.remotes(SCALE), &host.target(), "msg_1").expect_err("down");
            assert_eq!(error.reason, BridgeErrorReason::NodeUnreachable);
            assert_eq!(
                error.detail(),
                Some("No ready Maia Node answers for profile default on this host.")
            );
        }

        #[test]
        fn an_ssh_failure_reports_its_last_line_and_is_not_retried_at_once() {
            let host = FakeHost::new(
                "#!/bin/sh\necho 'ssh: connect to host vps.example port 22: Connection refused' >&2\nexit 255\n",
            );
            let remotes = host.remotes(Duration::from_secs(3));
            let error = send(&remotes, &host.target(), "msg_1").expect_err("refused");
            assert_eq!(error.reason, BridgeErrorReason::NodeUnreachable);
            assert_eq!(
                error.detail(),
                Some("ssh: connect to host vps.example port 22: Connection refused")
            );
            std::fs::remove_file(host.directory.join("ssh-arguments")).expect("forget");
            let again = send(&remotes, &host.target(), "msg_2").expect_err("backoff");
            assert_eq!(again.reason, BridgeErrorReason::NodeUnreachable);
            assert!(
                !host.directory.join("ssh-arguments").exists(),
                "no second ssh within the retry interval"
            );
        }

        #[test]
        fn a_silent_bridge_is_connecting_until_the_hello_deadline_closes_it() {
            let host = FakeHost::new(
                "#!/bin/sh\necho $$ > \"$(dirname \"$0\")/launcher-pid\"\nexec sleep 30\n",
            );
            let remotes = host.remotes(SCALE);
            let (admission, _registry) = admitted("renderer_msg_1", "remote:vps");
            let error = tauri::async_runtime::block_on(remotes.dispatch(
                host.target(),
                request("msg_1"),
                admission,
                Instant::now() + SCALE,
            ))
            .expect_err("connecting");
            assert_eq!(error.reason, BridgeErrorReason::NodeConnecting);
            let pid_file = host.directory.join("launcher-pid");
            assert!(eventually(|| alive(&pid_file)));
            assert!(
                eventually(|| !alive(&pid_file)),
                "hello deadline closes ssh"
            );
            let error = send(&remotes, &host.target(), "msg_2").expect_err("closed");
            assert_eq!(error.detail(), Some("The bridge did not greet in time."));
        }

        #[test]
        fn a_changed_registration_replaces_the_bridge() {
            let host = FakeHost::new(&answering_launcher("default"));
            let remotes = host.remotes(SCALE);
            let target = host.target();
            send(&remotes, &target, "msg_1").expect("first");
            let first_pid =
                std::fs::read_to_string(host.directory.join("launcher-pid")).expect("pid");
            let moved = RemoteTarget {
                revision: "4".to_owned(),
                ..target
            };
            send(&remotes, &moved, "msg_2").expect("second");
            let second_pid =
                std::fs::read_to_string(host.directory.join("launcher-pid")).expect("pid");
            assert_ne!(first_pid, second_pid);
            assert!(eventually(|| !alive_pid(&first_pid)));
            remotes.release("vps");
            assert!(eventually(|| !alive_pid(&second_pid)));
        }

        fn alive_pid(pid: &str) -> bool {
            pid.trim()
                .parse::<i32>()
                .is_ok_and(|pid| unsafe { libc::kill(pid, 0) } == 0)
        }

        #[test]
        fn cancelling_after_dispatch_is_outcome_unknown_without_waiting_for_the_deadline() {
            let host = FakeHost::new(
                "#!/bin/sh\nprintf '%s\\n' '{\"protocol\":\"maia.node.stdio/v1\",\"status\":{\"instanceId\":\"instance_remote\",\"lifecycle\":\"ready\",\"method\":\"node.status\",\"profile\":\"default\"},\"type\":\"ready\",\"version\":\"0.1.0\"}'\nIFS= read -r line\nprintf '%s\\n' \"$line\" > \"$(dirname \"$0\")/requests\"\nexec sleep 30\n",
            );
            let remotes = host.remotes(Duration::from_secs(5));
            let (admission, registry) = admitted("renderer_msg_1", "remote:vps");
            let received = host.directory.join("requests");
            let started = Instant::now();
            // Cancel once the host holds the request, so it was surely sent.
            let canceller = thread::spawn(move || {
                assert!(eventually(|| received.exists()), "request delivered");
                registry.cancel("renderer_msg_1").expect("cancel");
            });
            let error = tauri::async_runtime::block_on(remotes.dispatch(
                host.target(),
                request("msg_1"),
                admission,
                Instant::now() + Duration::from_secs(20),
            ))
            .expect_err("cancelled");
            canceller.join().expect("canceller");
            assert_eq!(error.reason, BridgeErrorReason::OutcomeUnknown);
            assert!(started.elapsed() < Duration::from_secs(15));
            remotes.shutdown();
        }

        /// Greets, then keeps its standard input open without reading it.
        const UNREAD_LAUNCHER: &str = "#!/bin/sh\nprintf '%s\\n' '{\"protocol\":\"maia.node.stdio/v1\",\"status\":{\"instanceId\":\"instance_remote\",\"lifecycle\":\"ready\",\"method\":\"node.status\",\"profile\":\"default\"},\"type\":\"ready\",\"version\":\"0.1.0\"}'\nexec sleep 30\n";

        /// Greets, answers one request, then keeps its standard input open
        /// without reading it.
        const ONE_ANSWER_LAUNCHER: &str = "#!/bin/sh\nprintf '%s\\n' '{\"protocol\":\"maia.node.stdio/v1\",\"status\":{\"instanceId\":\"instance_remote\",\"lifecycle\":\"ready\",\"method\":\"node.status\",\"profile\":\"default\"},\"type\":\"ready\",\"version\":\"0.1.0\"}'\nIFS= read -r line\nid=$(printf '%s' \"$line\" | sed -n 's/.*\"messageId\":\"\\([^\"]*\\)\".*/\\1/p')\nprintf '{\"envelope\":{\"correlationId\":\"%s\",\"kind\":\"response\",\"messageId\":\"response_%s\",\"payload\":{\"ok\":true,\"result\":{\"remote\":true}},\"protocolVersion\":\"maia.protocol/v1alpha1\"},\"type\":\"response\"}\\n' \"$id\" \"$id\"\nexec sleep 30\n";

        /// Whether a bridge has a registered frame and a writer holding its
        /// input: with a frame larger than the pipe, that write blocks.
        fn write_blocked(remotes: &RemoteNodes) -> bool {
            remotes.inner.bridges.lock().is_ok_and(|bridges| {
                bridges.values().any(|bridge| {
                    bridge
                        .writing
                        .lock()
                        .is_ok_and(|writing| writing.len() == 1)
                        && matches!(
                            bridge.stdin.try_lock(),
                            Err(std::sync::TryLockError::WouldBlock)
                        )
                })
            })
        }

        /// A request whose frame is larger than any pipe buffer, so writing it
        /// to a host that stops reading blocks.
        fn large_request(id: &str) -> Value {
            json!({
                "kind": "request", "messageId": id,
                "payload": { "method": "session.list", "parameters": { "padding": "x".repeat(1 << 20) } },
                "protocolVersion": "maia.protocol/v1alpha1"
            })
        }

        #[test]
        fn writes_a_host_never_reads_settle_at_their_deadline_and_free_every_slot() {
            let host = FakeHost::new(ONE_ANSWER_LAUNCHER);
            // As `host.remotes(SCALE)`, but the bridge never closes for being
            // idle between the first request and the writes.
            let remotes = RemoteNodes::with(
                host.directory.join("ssh"),
                Timing {
                    hello: SCALE * 4,
                    idle: Duration::from_secs(60),
                    retry_after: SCALE * 4,
                    tick: SCALE / 4,
                },
            );
            let context = context();
            // A first request opens the bridge, so the deadlines below cover
            // only the writes, not starting ssh and its greeting.
            let warm = send(&remotes, &host.target(), "msg_warm").expect("bridged");
            assert_eq!(warm["correlationId"], "msg_warm");
            let started = Instant::now();
            // As many requests as one Node admits at once.
            let senders: Vec<_> = (1..=4)
                .map(|n| {
                    let admission = admit_on(&context, &format!("renderer_msg_{n}"), "remote:vps");
                    let (remotes, target) = (remotes.clone(), host.target());
                    thread::spawn(move || {
                        tauri::async_runtime::block_on(remotes.dispatch(
                            target,
                            large_request(&format!("msg_{n}")),
                            admission,
                            Instant::now() + Duration::from_secs(1),
                        ))
                    })
                })
                .collect();
            let reasons: Vec<_> = senders
                .into_iter()
                .map(|sender| sender.join().expect("sender").expect_err("stalled").reason)
                .collect();
            assert!(
                started.elapsed() < Duration::from_secs(4),
                "settled after {:?}",
                started.elapsed()
            );
            // The frame being written may have reached the host; the frames
            // still waiting to be written were never sent.
            assert!(reasons.contains(&BridgeErrorReason::OutcomeUnknown));
            assert!(reasons.iter().all(|reason| matches!(
                reason,
                BridgeErrorReason::OutcomeUnknown
                    | BridgeErrorReason::TransportFailed
                    | BridgeErrorReason::NodeUnreachable
            )));
            assert_eq!(active_requests(&context), 0);
            remotes.shutdown();
        }

        #[test]
        fn cancelling_a_write_the_host_never_reads_settles_at_once() {
            let host = FakeHost::new(UNREAD_LAUNCHER);
            let remotes = host.remotes(Duration::from_secs(5));
            let context = Arc::new(context());
            let admission = admit_on(&context, "renderer_msg_1", "remote:vps");
            let canceller = {
                let (context, remotes) = (Arc::clone(&context), remotes.clone());
                thread::spawn(move || {
                    // Cancel once the frame is being written: it fills the
                    // host's pipe, so the write blocks.
                    assert!(eventually(|| write_blocked(&remotes)), "writing");
                    let cancelled = Instant::now();
                    context.cancel("renderer_msg_1").expect("cancel");
                    cancelled
                })
            };
            let error = tauri::async_runtime::block_on(remotes.dispatch(
                host.target(),
                large_request("msg_1"),
                admission,
                Instant::now() + Duration::from_secs(20),
            ))
            .expect_err("cancelled");
            let settled = Instant::now();
            // Measured from the cancel, so starting ssh is not counted.
            let after_cancel =
                settled.saturating_duration_since(canceller.join().expect("canceller"));
            assert_eq!(error.reason, BridgeErrorReason::OutcomeUnknown);
            assert!(
                after_cancel < Duration::from_secs(3),
                "settled {after_cancel:?} after the cancel"
            );
            assert_eq!(active_requests(&context), 0);
            remotes.shutdown();
        }
    }
}
