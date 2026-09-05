use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    env,
    fs::{self, Metadata, OpenOptions},
    io::{Read, Write},
    net::Shutdown,
    path::{Path, PathBuf},
    ptr,
    sync::{
        atomic::{compiler_fence, AtomicU8, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{State, WebviewWindow};

use crate::renderer_origin::is_trusted_renderer_window;

#[cfg(unix)]
use std::os::unix::{
    ffi::OsStrExt,
    fs::{FileTypeExt, MetadataExt, OpenOptionsExt},
    io::{AsRawFd, FromRawFd, OwnedFd, RawFd},
    net::UnixStream,
};

const MAX_ACTIVE_REQUESTS: usize = 4;
const MAX_CONNECTING_REQUESTS: usize = 16;
const MAX_CANCEL_TOMBSTONES: usize = 16;
const MAX_COMPLETED_REQUESTS: usize = 32;
const MAX_DESCRIPTOR_BYTES: u64 = 8_192;
const MAX_FRAME_BYTES: usize = 1_048_576;
const MAX_RENDERER_REQUEST_BYTES: usize = 512 * 1_024;
const MAX_STATUS_REQUEST_BYTES: usize = 2 * 1_024;
const MAX_STATUS_RESPONSE_BYTES: usize = 128 * 1_024;
const MAX_REQUEST_ID_BYTES: usize = 128;
const MAX_SOCKET_PATH_BYTES: usize = 100;
const MAX_DEADLINE_MS: u64 = 5_000;
const CONNECT_CANCELLATION_POLL_MS: u64 = 10;
const TOKEN_BYTES: usize = 43;
const REQUEST_PRE_DISPATCH: u8 = 0;
const REQUEST_DISPATCHED: u8 = 1;
const REQUEST_CANCELLED_BEFORE_DISPATCH: u8 = 2;
const REQUEST_CANCELLED_AFTER_DISPATCH: u8 = 3;

const REVIEWED_RENDERER_LOCAL_NODE_METHODS: [&str; 15] = [
    "terminal.create",
    "terminal.list",
    "terminal.show",
    "terminal.events.list",
    "terminal.read",
    "terminal.controller.request",
    "terminal.controller.request.show",
    "terminal.controller.acquire",
    "terminal.controller.release",
    "terminal.input.write",
    "terminal.session.resize",
    "terminal.session.signal",
    "terminal.session.close",
    "workspace.context.show",
    "workspace.select",
];

#[derive(Clone, Copy)]
enum RequestEndpoint {
    Control,
    Terminal,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BridgeErrorReason {
    BoundsExceeded,
    CancelledBeforeDispatch,
    CredentialInvalid,
    DeadlineBeforeDispatch,
    DiscoveryInvalid,
    EndpointInvalid,
    OutcomeUnknown,
    PlatformUnsupported,
    RequestDenied,
    ResponseInvalid,
    Saturated,
    TransportFailed,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeError {
    reason: BridgeErrorReason,
    message: &'static str,
}

impl BridgeError {
    fn new(reason: BridgeErrorReason, message: &'static str) -> Self {
        Self { reason, message }
    }
}

#[derive(Clone)]
struct ActiveRequest {
    phase: Arc<AtomicU8>,
    #[cfg(unix)]
    stream: Arc<Mutex<Option<UnixStream>>>,
}

struct AdmittedRequest {
    active: ActiveRequest,
    request_id: String,
    requests: Arc<Mutex<RequestRegistry>>,
}

impl AdmittedRequest {
    fn active(&self) -> &ActiveRequest {
        &self.active
    }

    fn begin_dispatch(&self) -> Result<(), BridgeError> {
        let mut registry = self.requests.lock().map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::TransportFailed,
                "The terminal bridge dispatch state is unavailable.",
            )
        })?;
        let pending = registry
            .pending
            .get(&self.request_id)
            .filter(|pending| pending.is_same(&self.active))
            .cloned()
            .ok_or_else(|| transport_error(false))?;
        self.active.ensure_before_dispatch()?;
        if registry.active.len() >= MAX_ACTIVE_REQUESTS {
            return Err(BridgeError::new(
                BridgeErrorReason::Saturated,
                "The terminal bridge reached its active request bound.",
            ));
        }
        self.active.begin_dispatch()?;
        registry.pending.remove(&self.request_id);
        registry.active.insert(self.request_id.clone(), pending);
        Ok(())
    }
}

impl Drop for AdmittedRequest {
    fn drop(&mut self) {
        if let Ok(mut registry) = self.requests.lock() {
            registry.active.remove(&self.request_id);
            registry.pending.remove(&self.request_id);
            registry.remember_completed(&self.request_id);
        }
    }
}

struct SensitiveBytes {
    bytes: Vec<u8>,
}

impl SensitiveBytes {
    fn new(bytes: Vec<u8>) -> Self {
        Self { bytes }
    }

    fn with_capacity(capacity: usize) -> Self {
        Self::new(Vec::with_capacity(capacity))
    }

    fn len(&self) -> usize {
        self.bytes.len()
    }

    fn as_slice(&self) -> &[u8] {
        &self.bytes
    }

    fn as_mut_slice(&mut self) -> &mut [u8] {
        &mut self.bytes
    }

    fn extend_from_slice(&mut self, bytes: &[u8]) {
        self.bytes.extend_from_slice(bytes);
    }
}

impl Write for SensitiveBytes {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.bytes.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Drop for SensitiveBytes {
    fn drop(&mut self) {
        wipe_bytes(self.as_mut_slice());
    }
}

fn wipe_bytes(bytes: &mut [u8]) {
    for byte in &mut *bytes {
        // Volatile stores plus the compiler fence prevent dead-store removal
        // when the allocation is released immediately after this wipe.
        unsafe { ptr::write_volatile(byte, 0) };
    }
    compiler_fence(Ordering::SeqCst);
    #[cfg(test)]
    SENSITIVE_WIPE_AUDIT.with(|audit| {
        if let Some(records) = audit.borrow().as_ref() {
            if let Ok(mut records) = records.lock() {
                records.push(bytes.to_vec());
            }
        }
    });
}

#[cfg(test)]
type SensitiveWipeRecords = Arc<Mutex<Vec<Vec<u8>>>>;

#[cfg(test)]
std::thread_local! {
    static SENSITIVE_WIPE_AUDIT: std::cell::RefCell<Option<SensitiveWipeRecords>> =
        const { std::cell::RefCell::new(None) };
}

impl ActiveRequest {
    fn new() -> Self {
        Self {
            phase: Arc::new(AtomicU8::new(REQUEST_PRE_DISPATCH)),
            #[cfg(unix)]
            stream: Arc::new(Mutex::new(None)),
        }
    }

    fn is_same(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.phase, &other.phase)
    }

    fn cancel(&self) {
        let _ = self
            .phase
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |phase| match phase {
                REQUEST_PRE_DISPATCH => Some(REQUEST_CANCELLED_BEFORE_DISPATCH),
                REQUEST_DISPATCHED => Some(REQUEST_CANCELLED_AFTER_DISPATCH),
                _ => None,
            });
        #[cfg(unix)]
        if let Ok(stream) = self.stream.lock() {
            if let Some(stream) = stream.as_ref() {
                let _ = stream.shutdown(Shutdown::Both);
            }
        }
    }

    fn ensure_before_dispatch(&self) -> Result<(), BridgeError> {
        if self.phase.load(Ordering::Acquire) == REQUEST_CANCELLED_BEFORE_DISPATCH {
            Err(cancelled_before_dispatch())
        } else {
            Ok(())
        }
    }

    fn begin_dispatch(&self) -> Result<(), BridgeError> {
        match self.phase.compare_exchange(
            REQUEST_PRE_DISPATCH,
            REQUEST_DISPATCHED,
            Ordering::AcqRel,
            Ordering::Acquire,
        ) {
            Ok(_) => Ok(()),
            Err(REQUEST_CANCELLED_BEFORE_DISPATCH) => Err(cancelled_before_dispatch()),
            Err(_) => Err(transport_error(true)),
        }
    }

    #[cfg(unix)]
    fn register_stream(&self, stream: &UnixStream) -> Result<RegisteredStream<'_>, BridgeError> {
        let stream_clone = stream.try_clone().map_err(|_| transport_error(false))?;
        let mut registered = self.stream.lock().map_err(|_| transport_error(false))?;
        if self.phase.load(Ordering::Acquire) != REQUEST_PRE_DISPATCH {
            return Err(cancelled_before_dispatch());
        }
        *registered = Some(stream_clone);
        Ok(RegisteredStream { active: self })
    }
}

#[cfg(unix)]
struct RegisteredStream<'a> {
    active: &'a ActiveRequest,
}

#[cfg(unix)]
impl Drop for RegisteredStream<'_> {
    fn drop(&mut self) {
        if let Ok(mut registered) = self.active.stream.lock() {
            *registered = None;
        }
    }
}

#[derive(Default)]
struct RequestRegistry {
    active: HashMap<String, ActiveRequest>,
    pending: HashMap<String, ActiveRequest>,
    cancel_fenced: bool,
    cancelled_before_admission: HashSet<String>,
    completed: VecDeque<String>,
}

impl RequestRegistry {
    fn remember_completed(&mut self, request_id: &str) {
        if self.completed.len() >= MAX_COMPLETED_REQUESTS {
            self.completed.pop_front();
        }
        self.completed.push_back(request_id.to_owned());
    }

    fn was_completed(&self, request_id: &str) -> bool {
        self.completed
            .iter()
            .any(|completed| completed == request_id)
    }
}

pub struct DesktopNodeContext {
    descriptor_path: Option<PathBuf>,
    requests: Arc<Mutex<RequestRegistry>>,
}

impl DesktopNodeContext {
    pub fn discover() -> Self {
        Self {
            descriptor_path: default_descriptor_path(),
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        }
    }

    fn admit(&self, request_id: &str) -> Result<AdmittedRequest, BridgeError> {
        let mut registry = self.requests.lock().map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::TransportFailed,
                "The terminal bridge admission state is unavailable.",
            )
        })?;
        if registry.cancel_fenced {
            return Err(cancelled_before_dispatch());
        }
        if registry.cancelled_before_admission.remove(request_id) {
            registry.remember_completed(request_id);
            return Err(cancelled_before_dispatch());
        }
        if registry.active.len() >= MAX_ACTIVE_REQUESTS
            || registry.pending.len() >= MAX_CONNECTING_REQUESTS
        {
            return Err(BridgeError::new(
                BridgeErrorReason::Saturated,
                "The terminal bridge reached its concurrency bound.",
            ));
        }
        if registry.active.contains_key(request_id)
            || registry.pending.contains_key(request_id)
            || registry.was_completed(request_id)
        {
            return Err(BridgeError::new(
                BridgeErrorReason::RequestDenied,
                "The terminal bridge request identifier was already registered.",
            ));
        }
        let request = ActiveRequest::new();
        registry
            .pending
            .insert(request_id.to_owned(), request.clone());
        Ok(AdmittedRequest {
            active: request,
            request_id: request_id.to_owned(),
            requests: Arc::clone(&self.requests),
        })
    }

    fn cancel(&self, request_id: &str) -> Result<bool, BridgeError> {
        let mut registry = self.requests.lock().map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::TransportFailed,
                "The terminal bridge cancellation state is unavailable.",
            )
        })?;
        if registry.was_completed(request_id) {
            return Ok(false);
        }
        if let Some(active) = registry
            .active
            .get(request_id)
            .or_else(|| registry.pending.get(request_id))
            .cloned()
        {
            active.cancel();
        } else {
            register_cancellation(&mut registry, request_id);
        }
        Ok(true)
    }
}

fn register_cancellation(registry: &mut RequestRegistry, request_id: &str) {
    if registry.cancel_fenced || registry.cancelled_before_admission.contains(request_id) {
        return;
    }
    if registry.cancelled_before_admission.len() >= MAX_CANCEL_TOMBSTONES {
        // A hostile cancel flood cannot force unbounded memory or evict a real
        // pre-admission cancellation. Permanently fence this renderer bridge;
        // restarting the app is the explicit recovery boundary.
        registry.cancel_fenced = true;
        return;
    }
    registry
        .cancelled_before_admission
        .insert(request_id.to_owned());
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Endpoint {
    address: String,
    transport: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConnectionDescriptor {
    control_endpoint: Endpoint,
    credential_path: String,
    descriptor_version: u8,
    endpoint: Endpoint,
    instance_id: String,
    kind: String,
    lifecycle: String,
    lifecycle_owner: String,
    pid: u32,
    profile: String,
    protocol_version: String,
    started_at: String,
}

#[derive(Serialize)]
struct Authentication<'a> {
    scheme: &'static str,
    token: &'a str,
}

#[derive(Serialize)]
struct AuthenticatedRequest<'a> {
    authentication: Authentication<'a>,
    request: &'a Value,
}

#[tauri::command]
pub async fn terminal_request(
    window: WebviewWindow,
    state: State<'_, DesktopNodeContext>,
    request_id: String,
    envelope: Value,
    deadline_ms: u64,
) -> Result<Value, BridgeError> {
    validate_window(&window)?;
    validate_request_id(&request_id)?;
    validate_envelope(&envelope)?;
    if deadline_ms == 0 || deadline_ms > MAX_DEADLINE_MS {
        return Err(BridgeError::new(
            BridgeErrorReason::BoundsExceeded,
            "The terminal bridge deadline is outside its bound.",
        ));
    }
    let descriptor_path = state.descriptor_path.clone().ok_or_else(|| {
        BridgeError::new(
            BridgeErrorReason::PlatformUnsupported,
            "The terminal bridge is unsupported on this platform.",
        )
    })?;
    let deadline = Instant::now()
        .checked_add(Duration::from_millis(deadline_ms))
        .ok_or_else(|| {
            BridgeError::new(
                BridgeErrorReason::BoundsExceeded,
                "The terminal bridge deadline could not be represented.",
            )
        })?;
    let admission = state.admit(&request_id)?;
    let joined = tauri::async_runtime::spawn_blocking(move || {
        exchange_request(
            &descriptor_path,
            &envelope,
            &admission,
            deadline,
            RequestEndpoint::Terminal,
            MAX_FRAME_BYTES,
        )
    })
    .await;
    joined.map_err(|_| {
        BridgeError::new(
            BridgeErrorReason::TransportFailed,
            "The terminal bridge worker did not complete.",
        )
    })?
}

#[tauri::command]
pub fn terminal_cancel(
    window: WebviewWindow,
    state: State<'_, DesktopNodeContext>,
    request_id: String,
) -> Result<bool, BridgeError> {
    validate_window(&window)?;
    validate_request_id(&request_id)?;
    state.cancel(&request_id)
}

#[tauri::command]
pub async fn node_status(
    window: WebviewWindow,
    state: State<'_, DesktopNodeContext>,
    request_id: String,
    envelope: Value,
    deadline_ms: u64,
) -> Result<Value, BridgeError> {
    validate_window(&window)?;
    validate_request_id(&request_id)?;
    validate_status_envelope(&envelope)?;
    if deadline_ms == 0 || deadline_ms > MAX_DEADLINE_MS {
        return Err(BridgeError::new(
            BridgeErrorReason::BoundsExceeded,
            "The node status bridge deadline is outside its bound.",
        ));
    }
    let descriptor_path = state.descriptor_path.clone().ok_or_else(|| {
        BridgeError::new(
            BridgeErrorReason::PlatformUnsupported,
            "The node status bridge is unsupported on this platform.",
        )
    })?;
    let deadline = Instant::now()
        .checked_add(Duration::from_millis(deadline_ms))
        .ok_or_else(|| {
            BridgeError::new(
                BridgeErrorReason::BoundsExceeded,
                "The node status bridge deadline could not be represented.",
            )
        })?;
    let admission = state.admit(&request_id)?;
    let joined = tauri::async_runtime::spawn_blocking(move || {
        exchange_request(
            &descriptor_path,
            &envelope,
            &admission,
            deadline,
            RequestEndpoint::Control,
            MAX_STATUS_RESPONSE_BYTES,
        )
    })
    .await;
    joined.map_err(|_| {
        BridgeError::new(
            BridgeErrorReason::TransportFailed,
            "The node status bridge worker did not complete.",
        )
    })?
}

fn validate_window(window: &WebviewWindow) -> Result<(), BridgeError> {
    if !is_trusted_renderer_window(window) {
        return Err(BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The terminal bridge denied this window or origin.",
        ));
    }
    Ok(())
}

fn validate_request_id(request_id: &str) -> Result<(), BridgeError> {
    let valid = request_id.starts_with("renderer_")
        && request_id.len() <= MAX_REQUEST_ID_BYTES
        && request_id.len() > "renderer_".len()
        && request_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
    if !valid {
        return Err(BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The terminal bridge request identifier is invalid.",
        ));
    }
    Ok(())
}

fn validate_status_envelope(envelope: &Value) -> Result<(), BridgeError> {
    let bytes = serde_json::to_vec(envelope).map_err(|_| {
        BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The node status bridge request could not be encoded.",
        )
    })?;
    if bytes.len() > MAX_STATUS_REQUEST_BYTES {
        return Err(BridgeError::new(
            BridgeErrorReason::BoundsExceeded,
            "The node status bridge request exceeds its byte bound.",
        ));
    }
    let Some(object) = envelope.as_object() else {
        return Err(BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The node status bridge permits only node.status.",
        ));
    };
    let payload = object.get("payload").and_then(Value::as_object);
    let message_id = object.get("messageId").and_then(Value::as_str);
    let exact_payload = payload.is_some_and(|value| {
        value.len() == 2
            && value.get("method").and_then(Value::as_str) == Some("node.status")
            && value
                .get("parameters")
                .and_then(Value::as_object)
                .is_some_and(serde_json::Map::is_empty)
    });
    if object.len() != 4
        || object.get("kind").and_then(Value::as_str) != Some("request")
        || object.get("protocolVersion").and_then(Value::as_str) != Some("maia.protocol/v1alpha1")
        || !message_id.is_some_and(valid_protocol_identifier)
        || !exact_payload
    {
        return Err(BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The node status bridge permits only an exact node.status request.",
        ));
    }
    Ok(())
}

fn valid_protocol_identifier(value: &str) -> bool {
    value.len() <= MAX_REQUEST_ID_BYTES
        && value
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_alphanumeric())
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || byte == b'.'
                || byte == b'_'
                || byte == b':'
                || byte == b'-'
        })
}

fn validate_envelope(envelope: &Value) -> Result<(), BridgeError> {
    let bytes = serde_json::to_vec(envelope).map_err(|_| {
        BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The terminal bridge request could not be encoded.",
        )
    })?;
    if bytes.len() > MAX_RENDERER_REQUEST_BYTES {
        return Err(BridgeError::new(
            BridgeErrorReason::BoundsExceeded,
            "The terminal bridge request exceeds its byte bound.",
        ));
    }
    let method = envelope
        .get("payload")
        .and_then(|payload| payload.get("method"))
        .and_then(Value::as_str);
    if envelope.get("kind").and_then(Value::as_str) != Some("request")
        || envelope.get("messageId").and_then(Value::as_str).is_none()
        || !method
            .is_some_and(|candidate| REVIEWED_RENDERER_LOCAL_NODE_METHODS.contains(&candidate))
    {
        return Err(BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The renderer local-node bridge permits only reviewed methods.",
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn exchange_request(
    descriptor_path: &Path,
    envelope: &Value,
    request: &AdmittedRequest,
    deadline: Instant,
    request_endpoint: RequestEndpoint,
    maximum_response_bytes: usize,
) -> Result<Value, BridgeError> {
    let active = request.active();
    remaining(deadline, false)?;
    active.ensure_before_dispatch()?;
    let descriptor = read_descriptor(descriptor_path)?;
    let credential = read_credential(Path::new(&descriptor.credential_path))?;
    let token = std::str::from_utf8(&credential.as_slice()[..TOKEN_BYTES]).map_err(|_| {
        BridgeError::new(
            BridgeErrorReason::CredentialInvalid,
            "The local Maia credential is invalid.",
        )
    })?;
    let body = AuthenticatedRequest {
        authentication: Authentication {
            scheme: "maia.local.bearer/v1",
            token,
        },
        request: envelope,
    };
    let mut payload = SensitiveBytes::with_capacity(MAX_RENDERER_REQUEST_BYTES + TOKEN_BYTES + 128);
    serde_json::to_writer(&mut payload, &body).map_err(|_| {
        BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The authenticated terminal request could not be encoded.",
        )
    })?;
    if payload.len() > MAX_FRAME_BYTES {
        return Err(BridgeError::new(
            BridgeErrorReason::BoundsExceeded,
            "The authenticated terminal request exceeds the frame bound.",
        ));
    }
    let endpoint = Path::new(match request_endpoint {
        RequestEndpoint::Control => &descriptor.control_endpoint.address,
        RequestEndpoint::Terminal => &descriptor.endpoint.address,
    });
    validate_endpoint(endpoint)?;
    remaining(deadline, false)?;
    let (stream, _registered_stream) = connect_before_deadline(endpoint, active, deadline)?;
    remaining(deadline, false)?;
    stream
        .set_read_timeout(Some(remaining(deadline, false)?))
        .map_err(|_| transport_error(false))?;
    stream
        .set_write_timeout(Some(remaining(deadline, false)?))
        .map_err(|_| transport_error(false))?;
    let mut stream = stream;
    let mut frame = SensitiveBytes::with_capacity(payload.len() + 4);
    frame.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    frame.extend_from_slice(payload.as_slice());
    remaining(deadline, false)?;
    request.begin_dispatch()?;
    write_all_before_deadline(&mut stream, frame.as_slice(), deadline, active)?;
    // `write_all_before_deadline` already applies the remaining absolute
    // deadline for every write; Unix sockets do not require a flush.
    let mut header = [0_u8; 4];
    read_exact_before_deadline(&mut stream, &mut header, deadline, active)?;
    let response_bytes = u32::from_be_bytes(header) as usize;
    if response_bytes > maximum_response_bytes {
        return Err(BridgeError::new(
            BridgeErrorReason::ResponseInvalid,
            "The local Maia response exceeds the frame bound.",
        ));
    }
    let mut response = SensitiveBytes::new(vec![0_u8; response_bytes]);
    read_exact_before_deadline(&mut stream, response.as_mut_slice(), deadline, active)?;
    serde_json::from_slice(response.as_slice()).map_err(|_| {
        BridgeError::new(
            BridgeErrorReason::ResponseInvalid,
            "The local Maia response is not valid JSON.",
        )
    })
}

#[cfg(not(unix))]
fn exchange_request(
    _descriptor_path: &Path,
    _envelope: &Value,
    _request: &AdmittedRequest,
    _deadline: Instant,
    _request_endpoint: RequestEndpoint,
    _maximum_response_bytes: usize,
) -> Result<Value, BridgeError> {
    Err(BridgeError::new(
        BridgeErrorReason::PlatformUnsupported,
        "The terminal bridge is unsupported on this platform.",
    ))
}

fn remaining(deadline: Instant, dispatched: bool) -> Result<Duration, BridgeError> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|remaining| !remaining.is_zero())
        .ok_or_else(|| {
            BridgeError::new(
                if dispatched {
                    BridgeErrorReason::OutcomeUnknown
                } else {
                    BridgeErrorReason::DeadlineBeforeDispatch
                },
                if dispatched {
                    "The terminal bridge deadline expired after dispatch; the outcome is unknown."
                } else {
                    "The terminal bridge deadline expired before dispatch."
                },
            )
        })
}

#[cfg(unix)]
fn connect_before_deadline<'a>(
    endpoint: &Path,
    active: &'a ActiveRequest,
    deadline: Instant,
) -> Result<(UnixStream, RegisteredStream<'a>), BridgeError> {
    let stream = create_nonblocking_unix_stream()?;
    // Registration and phase inspection share the same mutex used by cancel.
    // A cancellation can therefore happen before registration or observe the
    // registered socket, but cannot fall into a gap between those states.
    let registered = active.register_stream(&stream)?;
    active.ensure_before_dispatch()?;
    remaining(deadline, false)?;
    let (address, address_length) = unix_socket_address(endpoint)?;
    let connected = unsafe {
        libc::connect(
            stream.as_raw_fd(),
            (&raw const address).cast::<libc::sockaddr>(),
            address_length,
        )
    };
    if connected != 0 {
        let error = std::io::Error::last_os_error();
        let retryable = error.raw_os_error().is_some_and(|code| {
            [
                libc::EINPROGRESS,
                libc::EALREADY,
                libc::EWOULDBLOCK,
                libc::EAGAIN,
                libc::EINTR,
            ]
            .contains(&code)
        });
        if !retryable {
            return Err(endpoint_unavailable());
        }
        wait_for_connect(stream.as_raw_fd(), active, deadline, poll_connect_once)?;
    }
    active.ensure_before_dispatch()?;
    remaining(deadline, false)?;
    stream
        .set_nonblocking(false)
        .map_err(|_| transport_error(false))?;
    Ok((stream, registered))
}

#[cfg(unix)]
fn create_nonblocking_unix_stream() -> Result<UnixStream, BridgeError> {
    let raw_fd = unsafe { libc::socket(libc::AF_UNIX, libc::SOCK_STREAM, 0) };
    if raw_fd < 0 {
        return Err(transport_error(false));
    }
    let owned_fd = unsafe { OwnedFd::from_raw_fd(raw_fd) };
    let descriptor_flags = unsafe { libc::fcntl(owned_fd.as_raw_fd(), libc::F_GETFD) };
    if descriptor_flags < 0
        || unsafe {
            libc::fcntl(
                owned_fd.as_raw_fd(),
                libc::F_SETFD,
                descriptor_flags | libc::FD_CLOEXEC,
            )
        } < 0
    {
        return Err(transport_error(false));
    }
    let status_flags = unsafe { libc::fcntl(owned_fd.as_raw_fd(), libc::F_GETFL) };
    if status_flags < 0
        || unsafe {
            libc::fcntl(
                owned_fd.as_raw_fd(),
                libc::F_SETFL,
                status_flags | libc::O_NONBLOCK,
            )
        } < 0
    {
        return Err(transport_error(false));
    }
    Ok(UnixStream::from(owned_fd))
}

#[cfg(unix)]
fn unix_socket_address(
    endpoint: &Path,
) -> Result<(libc::sockaddr_un, libc::socklen_t), BridgeError> {
    let path = endpoint.as_os_str().as_bytes();
    let address_length = std::mem::offset_of!(libc::sockaddr_un, sun_path)
        .checked_add(path.len())
        .and_then(|length| length.checked_add(1))
        .filter(|length| *length <= std::mem::size_of::<libc::sockaddr_un>())
        .ok_or_else(endpoint_invalid)?;
    if path.contains(&0) {
        return Err(endpoint_invalid());
    }
    let mut address = unsafe { std::mem::zeroed::<libc::sockaddr_un>() };
    address.sun_family = libc::AF_UNIX as libc::sa_family_t;
    #[cfg(target_os = "macos")]
    {
        address.sun_len = u8::try_from(address_length).map_err(|_| endpoint_invalid())?;
    }
    unsafe {
        ptr::copy_nonoverlapping(
            path.as_ptr(),
            address.sun_path.as_mut_ptr().cast::<u8>(),
            path.len(),
        );
    }
    let address_length =
        libc::socklen_t::try_from(address_length).map_err(|_| endpoint_invalid())?;
    Ok((address, address_length))
}

#[cfg(unix)]
fn wait_for_connect<P>(
    raw_fd: RawFd,
    active: &ActiveRequest,
    deadline: Instant,
    mut poll_once: P,
) -> Result<(), BridgeError>
where
    P: FnMut(RawFd, Duration) -> std::io::Result<bool>,
{
    loop {
        active.ensure_before_dispatch()?;
        let wait =
            remaining(deadline, false)?.min(Duration::from_millis(CONNECT_CANCELLATION_POLL_MS));
        match poll_once(raw_fd, wait) {
            Ok(false) => continue,
            Ok(true) => {
                active.ensure_before_dispatch()?;
                remaining(deadline, false)?;
                return socket_connect_result(raw_fd);
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => {
                active.ensure_before_dispatch()?;
                return Err(endpoint_unavailable());
            }
        }
    }
}

#[cfg(unix)]
fn poll_connect_once(raw_fd: RawFd, wait: Duration) -> std::io::Result<bool> {
    let mut descriptor = libc::pollfd {
        fd: raw_fd,
        events: libc::POLLOUT,
        revents: 0,
    };
    let timeout_ms = wait.as_millis().clamp(1, libc::c_int::MAX as u128) as libc::c_int;
    let result = unsafe { libc::poll(&mut descriptor, 1, timeout_ms) };
    if result < 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(result > 0)
    }
}

#[cfg(unix)]
fn socket_connect_result(raw_fd: RawFd) -> Result<(), BridgeError> {
    let mut socket_error: libc::c_int = 0;
    let mut option_length = std::mem::size_of::<libc::c_int>() as libc::socklen_t;
    let result = unsafe {
        libc::getsockopt(
            raw_fd,
            libc::SOL_SOCKET,
            libc::SO_ERROR,
            (&raw mut socket_error).cast(),
            &raw mut option_length,
        )
    };
    if result == 0 && socket_error == 0 {
        Ok(())
    } else {
        Err(endpoint_unavailable())
    }
}

fn endpoint_invalid() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::EndpointInvalid,
        "The local Maia terminal endpoint path is invalid.",
    )
}

fn endpoint_unavailable() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::TransportFailed,
        "The local Maia terminal endpoint is unavailable.",
    )
}

#[cfg(unix)]
fn write_all_before_deadline(
    stream: &mut UnixStream,
    mut bytes: &[u8],
    deadline: Instant,
    active: &ActiveRequest,
) -> Result<(), BridgeError> {
    while !bytes.is_empty() {
        stream
            .set_write_timeout(Some(remaining(deadline, true)?))
            .map_err(|_| transport_error(true))?;
        let written = stream
            .write(bytes)
            .map_err(|_| transport_or_cancelled(active, true))?;
        if written == 0 {
            return Err(transport_or_cancelled(active, true));
        }
        bytes = &bytes[written..];
    }
    Ok(())
}

#[cfg(unix)]
fn read_exact_before_deadline(
    stream: &mut UnixStream,
    bytes: &mut [u8],
    deadline: Instant,
    active: &ActiveRequest,
) -> Result<(), BridgeError> {
    let mut offset = 0;
    while offset < bytes.len() {
        stream
            .set_read_timeout(Some(remaining(deadline, true)?))
            .map_err(|_| transport_error(true))?;
        let read = stream
            .read(&mut bytes[offset..])
            .map_err(|_| transport_or_cancelled(active, true))?;
        if read == 0 {
            return Err(transport_or_cancelled(active, true));
        }
        offset += read;
    }
    Ok(())
}

fn cancelled_before_dispatch() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::CancelledBeforeDispatch,
        "The terminal bridge request was cancelled before dispatch.",
    )
}

fn transport_error(dispatched: bool) -> BridgeError {
    BridgeError::new(
        if dispatched {
            BridgeErrorReason::OutcomeUnknown
        } else {
            BridgeErrorReason::TransportFailed
        },
        if dispatched {
            "The terminal request outcome is unknown."
        } else {
            "The local Maia terminal transport failed."
        },
    )
}

fn transport_or_cancelled(active: &ActiveRequest, dispatched: bool) -> BridgeError {
    if active.phase.load(Ordering::Acquire) == REQUEST_CANCELLED_BEFORE_DISPATCH && !dispatched {
        cancelled_before_dispatch()
    } else {
        transport_error(dispatched)
    }
}

#[cfg(unix)]
fn default_descriptor_path() -> Option<PathBuf> {
    if let Some(path) = env::var_os("MAIA_DESKTOP_NODE_DESCRIPTOR_PATH") {
        let path = PathBuf::from(path);
        return path.is_absolute().then_some(path);
    }
    let uid = unsafe { libc::geteuid() };
    let runtime_root = if cfg!(target_os = "linux") {
        env::var_os("XDG_RUNTIME_DIR")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .map(|path| path.join("maia"))
            .unwrap_or_else(|| env::temp_dir().join(format!("maia-{uid}")))
    } else {
        env::temp_dir().join(format!("maia-{uid}"))
    };
    let hash = Sha256::digest(format!("{uid}:default").as_bytes());
    let profile_hash = hash[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    Some(runtime_root.join(profile_hash).join("connection.json"))
}

#[cfg(not(unix))]
fn default_descriptor_path() -> Option<PathBuf> {
    None
}

#[cfg(unix)]
fn read_descriptor(path: &Path) -> Result<ConnectionDescriptor, BridgeError> {
    validate_private_parent(path, BridgeErrorReason::DiscoveryInvalid)?;
    let bytes = read_private_file(
        path,
        MAX_DESCRIPTOR_BYTES,
        BridgeErrorReason::DiscoveryInvalid,
    )?;
    let descriptor: ConnectionDescriptor =
        serde_json::from_slice(bytes.as_slice()).map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::DiscoveryInvalid,
                "The local Maia connection descriptor is invalid.",
            )
        })?;
    validate_descriptor(path, &descriptor)?;
    Ok(descriptor)
}

#[cfg(unix)]
fn validate_descriptor(path: &Path, descriptor: &ConnectionDescriptor) -> Result<(), BridgeError> {
    let parent = path.parent().ok_or_else(|| {
        BridgeError::new(
            BridgeErrorReason::DiscoveryInvalid,
            "The local Maia connection descriptor path is invalid.",
        )
    })?;
    let endpoint = Path::new(&descriptor.endpoint.address);
    let credential = Path::new(&descriptor.credential_path);
    let valid = descriptor.descriptor_version == 2
        && descriptor.kind == "maia.node.connection"
        && descriptor.lifecycle == "ready"
        && descriptor.lifecycle_owner == "desktop"
        && descriptor.profile == "default"
        && descriptor.protocol_version == "maia.protocol/v1alpha1"
        && descriptor.pid > 0
        && !descriptor.instance_id.is_empty()
        && descriptor.instance_id.len() <= 128
        && descriptor.started_at.len() >= 20
        && descriptor.started_at.len() <= 64
        && descriptor.endpoint.transport == "unix"
        && descriptor.control_endpoint.transport == "unix"
        && endpoint == parent.join("node.sock")
        && credential == parent.join("auth.token")
        && descriptor.control_endpoint.address == parent.join("control.sock").to_string_lossy();
    if !valid {
        return Err(BridgeError::new(
            BridgeErrorReason::DiscoveryInvalid,
            "The local Maia connection descriptor does not match the default profile.",
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn read_credential(path: &Path) -> Result<SensitiveBytes, BridgeError> {
    validate_private_parent(path, BridgeErrorReason::CredentialInvalid)?;
    let bytes = read_private_file(
        path,
        (TOKEN_BYTES + 1) as u64,
        BridgeErrorReason::CredentialInvalid,
    )?;
    if bytes.len() != TOKEN_BYTES + 1
        || bytes.as_slice()[TOKEN_BYTES] != b'\n'
        || !bytes.as_slice()[..TOKEN_BYTES]
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'_' || *byte == b'-')
    {
        return Err(BridgeError::new(
            BridgeErrorReason::CredentialInvalid,
            "The local Maia credential is invalid.",
        ));
    }
    Ok(bytes)
}

#[cfg(unix)]
fn read_private_file(
    path: &Path,
    maximum_bytes: u64,
    reason: BridgeErrorReason,
) -> Result<SensitiveBytes, BridgeError> {
    let before = fs::symlink_metadata(path)
        .map_err(|_| BridgeError::new(reason, "A private local Maia file is unavailable."))?;
    validate_private_file_metadata(&before, maximum_bytes, reason)?;
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_CLOEXEC | libc::O_NOFOLLOW)
        .open(path)
        .map_err(|_| BridgeError::new(reason, "A private local Maia file could not be opened."))?;
    let opened = file.metadata().map_err(|_| {
        BridgeError::new(reason, "A private local Maia file could not be inspected.")
    })?;
    validate_private_file_metadata(&opened, maximum_bytes, reason)?;
    if !same_metadata(&before, &opened) {
        return Err(BridgeError::new(
            reason,
            "A private local Maia file changed while being opened.",
        ));
    }
    let mut bytes = SensitiveBytes::with_capacity((maximum_bytes + 1) as usize);
    std::io::Read::by_ref(&mut file)
        .take(maximum_bytes + 1)
        .read_to_end(&mut bytes.bytes)
        .map_err(|_| BridgeError::new(reason, "A private local Maia file could not be read."))?;
    let after = file.metadata().map_err(|_| {
        BridgeError::new(
            reason,
            "A private local Maia file could not be re-inspected.",
        )
    })?;
    let current = fs::symlink_metadata(path).map_err(|_| {
        BridgeError::new(
            reason,
            "A private local Maia file changed while being read.",
        )
    })?;
    if bytes.len() as u64 > maximum_bytes
        || !same_metadata(&opened, &after)
        || !same_metadata(&after, &current)
    {
        return Err(BridgeError::new(
            reason,
            "A private local Maia file exceeded its bound or changed while being read.",
        ));
    }
    Ok(bytes)
}

#[cfg(unix)]
fn validate_private_parent(path: &Path, reason: BridgeErrorReason) -> Result<(), BridgeError> {
    let parent = path.parent().ok_or_else(|| {
        BridgeError::new(reason, "A private local Maia path has no parent directory.")
    })?;
    let metadata = fs::symlink_metadata(parent)
        .map_err(|_| BridgeError::new(reason, "A private local Maia directory is unavailable."))?;
    if !metadata.is_dir()
        || metadata.file_type().is_symlink()
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & 0o077 != 0
    {
        return Err(BridgeError::new(
            reason,
            "A private local Maia directory is unsafe.",
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn validate_private_file_metadata(
    metadata: &Metadata,
    maximum_bytes: u64,
    reason: BridgeErrorReason,
) -> Result<(), BridgeError> {
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.nlink() != 1
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & 0o077 != 0
        || metadata.len() > maximum_bytes
    {
        return Err(BridgeError::new(
            reason,
            "A private local Maia file is unsafe.",
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn same_metadata(left: &Metadata, right: &Metadata) -> bool {
    left.dev() == right.dev()
        && left.ino() == right.ino()
        && left.len() == right.len()
        && left.ctime() == right.ctime()
        && left.ctime_nsec() == right.ctime_nsec()
        && left.mtime() == right.mtime()
        && left.mtime_nsec() == right.mtime_nsec()
}

#[cfg(unix)]
fn validate_endpoint(path: &Path) -> Result<(), BridgeError> {
    if !path.is_absolute() || path.as_os_str().as_encoded_bytes().len() > MAX_SOCKET_PATH_BYTES {
        return Err(BridgeError::new(
            BridgeErrorReason::EndpointInvalid,
            "The local Maia terminal endpoint path is invalid.",
        ));
    }
    validate_private_parent(path, BridgeErrorReason::EndpointInvalid)?;
    let metadata = fs::symlink_metadata(path).map_err(|_| {
        BridgeError::new(
            BridgeErrorReason::EndpointInvalid,
            "The local Maia terminal endpoint is unavailable.",
        )
    })?;
    if !metadata.file_type().is_socket()
        || metadata.file_type().is_symlink()
        || metadata.nlink() != 1
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & 0o077 != 0
    {
        return Err(BridgeError::new(
            BridgeErrorReason::EndpointInvalid,
            "The local Maia terminal endpoint is unsafe.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        sync::{Arc, Barrier},
        thread,
    };

    #[test]
    fn cancellation_before_dispatch_is_distinct_from_unknown_after_dispatch() {
        let before = ActiveRequest::new();
        before.cancel();
        assert_eq!(
            before
                .begin_dispatch()
                .expect_err("cancelled request")
                .reason,
            BridgeErrorReason::CancelledBeforeDispatch
        );

        let after = ActiveRequest::new();
        after.begin_dispatch().expect("dispatch boundary");
        after.cancel();
        assert_eq!(
            transport_or_cancelled(&after, true).reason,
            BridgeErrorReason::OutcomeUnknown
        );
    }

    #[test]
    fn duplicate_pending_request_is_rejected_and_cancellation_stays_bound() {
        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let original = context
            .admit("renderer_duplicate_pending")
            .expect("original admission");
        let duplicate = match context.admit("renderer_duplicate_pending") {
            Ok(_) => panic!("duplicate pending request was admitted"),
            Err(error) => error,
        };
        assert_eq!(duplicate.reason, BridgeErrorReason::RequestDenied);
        assert!(context
            .cancel("renderer_duplicate_pending")
            .expect("cancel original"));
        assert_eq!(
            original
                .begin_dispatch()
                .expect_err("cancelled original crossed dispatch")
                .reason,
            BridgeErrorReason::CancelledBeforeDispatch
        );
    }

    #[test]
    fn active_request_capacity_is_enforced_and_released() {
        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let mut admissions = (0..=MAX_ACTIVE_REQUESTS)
            .map(|index| {
                context
                    .admit(&format!("renderer_active_{index}"))
                    .expect("bounded admission")
            })
            .collect::<Vec<_>>();
        for admission in admissions.iter().take(MAX_ACTIVE_REQUESTS) {
            admission.begin_dispatch().expect("active request");
        }
        assert_eq!(
            admissions[MAX_ACTIVE_REQUESTS]
                .begin_dispatch()
                .expect_err("active capacity exceeded")
                .reason,
            BridgeErrorReason::Saturated
        );
        drop(admissions.remove(0));
        admissions[MAX_ACTIVE_REQUESTS - 1]
            .begin_dispatch()
            .expect("released active capacity");
        let registry = context.requests.lock().expect("request registry");
        assert_eq!(registry.active.len(), MAX_ACTIVE_REQUESTS);
        assert!(registry.pending.is_empty());
    }

    #[test]
    fn cancellation_tombstone_fences_a_request_cancelled_before_admission() {
        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        assert!(context.cancel("renderer_before_admit").expect("cancel"));
        let admission = match context.admit("renderer_before_admit") {
            Ok(_) => panic!("cancelled request was admitted"),
            Err(error) => error,
        };
        assert_eq!(admission.reason, BridgeErrorReason::CancelledBeforeDispatch);
        assert!(!context
            .cancel("renderer_before_admit")
            .expect("late cancellation"));
    }

    #[test]
    fn cancellation_tombstones_are_bounded_and_saturate_fail_closed() {
        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        for index in 0..=MAX_CANCEL_TOMBSTONES {
            assert!(context
                .cancel(&format!("renderer_cancel_{index}"))
                .expect("bounded cancellation"));
        }
        let registry = context.requests.lock().expect("request registry");
        assert_eq!(
            registry.cancelled_before_admission.len(),
            MAX_CANCEL_TOMBSTONES
        );
        assert!(registry.cancel_fenced);
        drop(registry);
        let admission = match context.admit("renderer_new_request") {
            Ok(_) => panic!("cancel-fenced request was admitted"),
            Err(error) => error,
        };
        assert_eq!(admission.reason, BridgeErrorReason::CancelledBeforeDispatch);
    }

    #[test]
    fn absolute_deadline_classification_depends_on_dispatch_boundary() {
        let expired = Instant::now();
        assert_eq!(
            remaining(expired, false)
                .expect_err("pre-dispatch deadline")
                .reason,
            BridgeErrorReason::DeadlineBeforeDispatch
        );
        assert_eq!(
            remaining(expired, true)
                .expect_err("post-dispatch deadline")
                .reason,
            BridgeErrorReason::OutcomeUnknown
        );
    }

    #[test]
    #[cfg(unix)]
    fn stalled_connect_obeys_one_absolute_wall_time_deadline() {
        let active = ActiveRequest::new();
        let started = Instant::now();
        let result = wait_for_connect(
            -1,
            &active,
            started + Duration::from_millis(40),
            |_raw_fd, wait| {
                thread::sleep(wait);
                Ok(false)
            },
        );
        let elapsed = started.elapsed();
        assert_eq!(
            result.expect_err("stalled connect deadline").reason,
            BridgeErrorReason::DeadlineBeforeDispatch
        );
        assert!(elapsed >= Duration::from_millis(35), "elapsed: {elapsed:?}");
        assert!(elapsed < Duration::from_millis(250), "elapsed: {elapsed:?}");
    }

    #[test]
    #[cfg(unix)]
    fn cancellation_interrupts_the_bounded_connect_wait() {
        let active = ActiveRequest::new();
        let cancel_active = active.clone();
        let canceller = thread::spawn(move || {
            thread::sleep(Duration::from_millis(25));
            cancel_active.cancel();
        });
        let started = Instant::now();
        let result = wait_for_connect(
            -1,
            &active,
            started + Duration::from_secs(1),
            |_raw_fd, wait| {
                thread::sleep(wait);
                Ok(false)
            },
        );
        canceller.join().expect("canceller join");
        assert_eq!(
            result.expect_err("cancelled connect").reason,
            BridgeErrorReason::CancelledBeforeDispatch
        );
        assert!(started.elapsed() < Duration::from_millis(250));
    }

    #[test]
    #[cfg(unix)]
    fn cancellation_and_stream_registration_have_no_race_gap() {
        for _ in 0..64 {
            let active = ActiveRequest::new();
            let cancel_active = active.clone();
            let (stream, _peer) = UnixStream::pair().expect("socket pair");
            let barrier = Arc::new(Barrier::new(2));
            let cancel_barrier = Arc::clone(&barrier);
            let canceller = thread::spawn(move || {
                cancel_barrier.wait();
                cancel_active.cancel();
            });
            barrier.wait();
            let registration = active.register_stream(&stream);
            canceller.join().expect("canceller join");
            assert_eq!(
                active.phase.load(Ordering::Acquire),
                REQUEST_CANCELLED_BEFORE_DISPATCH
            );
            match registration {
                Ok(registered) => {
                    assert!(active.stream.lock().expect("registered stream").is_some());
                    drop(registered);
                }
                Err(error) => {
                    assert_eq!(error.reason, BridgeErrorReason::CancelledBeforeDispatch);
                    assert!(active.stream.lock().expect("empty stream").is_none());
                }
            }
        }
    }

    #[test]
    #[cfg(unix)]
    fn four_stalled_connects_release_every_admission_after_their_deadline() {
        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let mut workers = Vec::new();
        for index in 0..MAX_ACTIVE_REQUESTS {
            let admission = context
                .admit(&format!("renderer_stalled_{index}"))
                .expect("bounded admission");
            workers.push(thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_millis(40);
                let result = wait_for_connect(-1, admission.active(), deadline, |_raw_fd, wait| {
                    thread::sleep(wait);
                    Ok(false)
                });
                assert_eq!(
                    result.expect_err("stalled connect deadline").reason,
                    BridgeErrorReason::DeadlineBeforeDispatch
                );
            }));
        }
        let fifth = context
            .admit("renderer_while_saturated")
            .expect("connect stalls do not consume active admission");
        drop(fifth);
        for worker in workers {
            worker.join().expect("stalled worker join");
        }
        assert!(context.admit("renderer_after_deadlines").is_ok());
    }

    #[test]
    #[cfg(unix)]
    fn unavailable_native_socket_fails_within_the_absolute_deadline() {
        use std::os::unix::{fs::PermissionsExt, net::UnixListener};
        use std::time::{SystemTime, UNIX_EPOCH};

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .subsec_nanos();
        let root =
            Path::new("/var/tmp").join(format!("mdtb-unavailable-{}-{nonce}", std::process::id()));
        fs::create_dir(&root).expect("create fixture root");
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).expect("private root");
        let socket_path = root.join("node.sock");
        let listener = UnixListener::bind(&socket_path).expect("bind fixture socket");
        fs::set_permissions(&socket_path, fs::Permissions::from_mode(0o600))
            .expect("private socket");
        drop(listener);
        validate_endpoint(&socket_path).expect("stale socket remains structurally valid");

        let active = ActiveRequest::new();
        let started = Instant::now();
        let error = match connect_before_deadline(
            &socket_path,
            &active,
            started + Duration::from_millis(250),
        ) {
            Ok(_) => panic!("unavailable endpoint connected"),
            Err(error) => error,
        };
        assert_eq!(error.reason, BridgeErrorReason::TransportFailed);
        assert!(started.elapsed() < Duration::from_millis(250));
        assert!(active.stream.lock().expect("stream registry").is_none());

        fs::remove_file(&socket_path).expect("remove socket");
        fs::remove_dir(&root).expect("remove fixture root");
    }

    #[test]
    fn sensitive_allocations_are_wiped_on_success_and_question_mark_errors() {
        fn early_error() -> Result<(), BridgeError> {
            let _sensitive = SensitiveBytes::new(b"secret-on-error".to_vec());
            Err(transport_error(false))?;
            Ok(())
        }

        let records = Arc::new(Mutex::new(Vec::new()));
        SENSITIVE_WIPE_AUDIT.with(|audit| {
            *audit.borrow_mut() = Some(Arc::clone(&records));
        });
        {
            let _sensitive = SensitiveBytes::new(b"secret-on-success".to_vec());
        }
        assert_eq!(
            early_error().expect_err("question-mark propagation").reason,
            BridgeErrorReason::TransportFailed
        );
        SENSITIVE_WIPE_AUDIT.with(|audit| {
            *audit.borrow_mut() = None;
        });
        let records = records.lock().expect("wipe audit");
        assert_eq!(records.len(), 2);
        assert!(records
            .iter()
            .all(|bytes| { !bytes.is_empty() && bytes.iter().all(|byte| *byte == 0) }));
    }

    #[test]
    fn bridge_allows_only_reviewed_renderer_local_node_methods() {
        for accepted in [
            "terminal.read",
            "workspace.context.show",
            "workspace.select",
        ] {
            let envelope = json!({
                "kind": "request",
                "messageId": "message-1",
                "payload": { "method": accepted, "parameters": {} },
                "protocolVersion": "maia.protocol/v1alpha1"
            });
            assert!(validate_envelope(&envelope).is_ok(), "denied {accepted}");
        }
        for denied in [
            "node.status",
            "terminal.controller.renew",
            "terminal.observer.attach",
            "terminal.observer.resync",
            "terminal.session.delete",
            "terminal.session.restart",
            "terminal.mutation.reconcile",
            "workspace.create",
            "workspace.list",
            "workspace.show",
            "workspace.update",
            "workspace.delete",
            "workspace.context.update",
            "project.list",
            "project.show",
            "project.create",
            "run.list",
            "run.show",
            "run.create",
            "session.list",
            "session.show",
            "session.create",
            "turn.list",
            "turn.show",
            "turn.create",
            "voice.pi.relay",
            "voice.pi.relay.preview",
            "voice.pi.relay.reconcile",
        ] {
            let envelope = json!({
                "kind": "request",
                "messageId": "message-1",
                "payload": { "method": denied, "parameters": {} },
                "protocolVersion": "maia.protocol/v1alpha1"
            });
            assert!(
                matches!(
                    validate_envelope(&envelope),
                    Err(BridgeError {
                        reason: BridgeErrorReason::RequestDenied,
                        ..
                    })
                ),
                "accepted {denied}"
            );
        }
    }

    #[test]
    fn node_status_bridge_allows_only_the_exact_bounded_status_request() {
        let status = json!({
            "kind": "request",
            "messageId": "desktop_node_status_1",
            "payload": { "method": "node.status", "parameters": {} },
            "protocolVersion": "maia.protocol/v1alpha1"
        });
        assert!(validate_status_envelope(&status).is_ok());
        for denied in [
            json!({
                "kind": "request",
                "messageId": "desktop_node_status_2",
                "payload": { "method": "node.shutdown", "parameters": {} },
                "protocolVersion": "maia.protocol/v1alpha1"
            }),
            json!({
                "kind": "request",
                "messageId": "desktop_node_status_3",
                "payload": { "method": "node.status", "parameters": { "all": true } },
                "protocolVersion": "maia.protocol/v1alpha1"
            }),
            json!({
                "kind": "request",
                "messageId": "desktop_node_status_4",
                "payload": { "method": "node.status", "parameters": {} },
                "protocolVersion": "maia.protocol/v1alpha1",
                "unexpected": true
            }),
        ] {
            assert!(matches!(
                validate_status_envelope(&denied),
                Err(BridgeError {
                    reason: BridgeErrorReason::RequestDenied,
                    ..
                })
            ));
        }
        assert!(matches!(
            validate_status_envelope(&json!({
                "kind": "request",
                "messageId": "desktop_node_status_oversized",
                "payload": {
                    "method": "node.status",
                    "parameters": {},
                    "padding": "x".repeat(MAX_STATUS_REQUEST_BYTES)
                },
                "protocolVersion": "maia.protocol/v1alpha1"
            })),
            Err(BridgeError {
                reason: BridgeErrorReason::BoundsExceeded,
                ..
            })
        ));
    }

    #[test]
    fn request_identifiers_and_byte_bounds_fail_closed() {
        assert!(validate_request_id("renderer_abc123").is_ok());
        assert!(validate_request_id("other_abc123").is_err());
        assert!(validate_request_id(&format!("renderer_{}", "a".repeat(128))).is_err());
        let oversized = json!({
            "kind": "request",
            "messageId": "message-1",
            "payload": {
                "method": "terminal.input.write",
                "parameters": { "bytesBase64": "a".repeat(MAX_RENDERER_REQUEST_BYTES) }
            }
        });
        assert!(matches!(
            validate_envelope(&oversized),
            Err(BridgeError {
                reason: BridgeErrorReason::BoundsExceeded,
                ..
            })
        ));
    }

    #[test]
    fn default_descriptor_matches_the_node_profile_locator() {
        let path = default_descriptor_path().expect("unix descriptor path");
        assert_eq!(
            path.file_name().and_then(|name| name.to_str()),
            Some("connection.json")
        );
        assert_eq!(
            path.parent()
                .and_then(Path::file_name)
                .and_then(|name| name.to_str())
                .map(str::len),
            Some(16)
        );
    }

    #[test]
    #[cfg(unix)]
    fn native_exchange_keeps_credentials_out_of_the_renderer_response() {
        use std::os::unix::{fs::PermissionsExt, net::UnixListener};
        use std::thread;
        use std::time::{SystemTime, UNIX_EPOCH};

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .subsec_nanos();
        let root = Path::new("/var/tmp").join(format!("mdtb-{}-{nonce}", std::process::id()));
        fs::create_dir(&root).expect("create fixture root");
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).expect("private root");
        let socket_path = root.join("node.sock");
        let listener = UnixListener::bind(&socket_path).expect("bind fixture socket");
        fs::set_permissions(&socket_path, fs::Permissions::from_mode(0o600))
            .expect("private socket");
        let credential_path = root.join("auth.token");
        let token = "a".repeat(TOKEN_BYTES);
        fs::write(&credential_path, format!("{token}\n")).expect("write credential");
        fs::set_permissions(&credential_path, fs::Permissions::from_mode(0o600))
            .expect("private credential");
        let descriptor_path = root.join("connection.json");
        fs::write(
            &descriptor_path,
            serde_json::to_vec(&json!({
                "controlEndpoint": {
                    "address": root.join("control.sock"),
                    "transport": "unix"
                },
                "credentialPath": credential_path,
                "descriptorVersion": 2,
                "endpoint": { "address": socket_path, "transport": "unix" },
                "instanceId": "instance_bridge_test",
                "kind": "maia.node.connection",
                "lifecycle": "ready",
                "lifecycleOwner": "desktop",
                "pid": std::process::id(),
                "profile": "default",
                "protocolVersion": "maia.protocol/v1alpha1",
                "startedAt": "2026-08-12T00:00:00.000Z"
            }))
            .expect("encode descriptor"),
        )
        .expect("write descriptor");
        fs::set_permissions(&descriptor_path, fs::Permissions::from_mode(0o600))
            .expect("private descriptor");

        let server_token = token.clone();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept bridge");
            let mut header = [0_u8; 4];
            stream.read_exact(&mut header).expect("request header");
            let mut body = vec![0_u8; u32::from_be_bytes(header) as usize];
            stream.read_exact(&mut body).expect("request body");
            let request: Value = serde_json::from_slice(&body).expect("authenticated request");
            assert_eq!(request["authentication"]["token"], server_token);
            let response = serde_json::to_vec(&json!({ "rendererSafe": true })).expect("response");
            stream
                .write_all(&(response.len() as u32).to_be_bytes())
                .expect("response header");
            stream.write_all(&response).expect("response body");
            stream
                .shutdown(Shutdown::Write)
                .expect("finish response frame");
            let mut peer_close = [0_u8; 1];
            assert_eq!(stream.read(&mut peer_close).expect("peer close"), 0);
        });
        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let admission = context
            .admit("renderer_native_exchange")
            .expect("native exchange admission");
        let response = exchange_request(
            &descriptor_path,
            &json!({
                "kind": "request",
                "messageId": "message-1",
                "payload": {
                    "method": "terminal.show",
                    "parameters": { "terminalId": "terminal-1" }
                },
                "protocolVersion": "maia.protocol/v1alpha1"
            }),
            &admission,
            Instant::now() + Duration::from_secs(2),
            RequestEndpoint::Terminal,
            MAX_FRAME_BYTES,
        );
        server.join().expect("server join");
        let response = response.expect("native exchange");
        assert_eq!(response, json!({ "rendererSafe": true }));
        assert!(!response.to_string().contains(&token));
        fs::remove_file(&descriptor_path).expect("remove descriptor");
        fs::remove_file(&credential_path).expect("remove credential");
        fs::remove_file(&socket_path).expect("remove socket");
        fs::remove_dir(&root).expect("remove fixture root");
    }

    #[test]
    #[cfg(unix)]
    fn node_status_exchange_uses_only_the_control_endpoint() {
        use std::os::unix::{fs::PermissionsExt, net::UnixListener};
        use std::thread;
        use std::time::{SystemTime, UNIX_EPOCH};

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .subsec_nanos();
        let root = Path::new("/var/tmp").join(format!("mdsb-{}-{nonce}", std::process::id()));
        fs::create_dir(&root).expect("create fixture root");
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).expect("private root");
        let control_path = root.join("control.sock");
        let listener = UnixListener::bind(&control_path).expect("bind control socket");
        fs::set_permissions(&control_path, fs::Permissions::from_mode(0o600))
            .expect("private control socket");
        let credential_path = root.join("auth.token");
        let token = "a".repeat(TOKEN_BYTES);
        fs::write(&credential_path, format!("{token}\n")).expect("write credential");
        fs::set_permissions(&credential_path, fs::Permissions::from_mode(0o600))
            .expect("private credential");
        let descriptor_path = root.join("connection.json");
        fs::write(
            &descriptor_path,
            serde_json::to_vec(&json!({
                "controlEndpoint": { "address": control_path, "transport": "unix" },
                "credentialPath": credential_path,
                "descriptorVersion": 2,
                "endpoint": { "address": root.join("node.sock"), "transport": "unix" },
                "instanceId": "instance_status_bridge_test",
                "kind": "maia.node.connection",
                "lifecycle": "ready",
                "lifecycleOwner": "desktop",
                "pid": std::process::id(),
                "profile": "default",
                "protocolVersion": "maia.protocol/v1alpha1",
                "startedAt": "2026-08-21T00:00:00.000Z"
            }))
            .expect("encode descriptor"),
        )
        .expect("write descriptor");
        fs::set_permissions(&descriptor_path, fs::Permissions::from_mode(0o600))
            .expect("private descriptor");

        let server_token = token.clone();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept status bridge");
            let mut header = [0_u8; 4];
            stream.read_exact(&mut header).expect("request header");
            let mut body = vec![0_u8; u32::from_be_bytes(header) as usize];
            stream.read_exact(&mut body).expect("request body");
            let request: Value = serde_json::from_slice(&body).expect("authenticated request");
            assert_eq!(request["authentication"]["token"], server_token);
            assert_eq!(request["request"]["payload"]["method"], "node.status");
            let response =
                serde_json::to_vec(&json!({ "controlEndpoint": true })).expect("status response");
            stream
                .write_all(&(response.len() as u32).to_be_bytes())
                .expect("response header");
            stream.write_all(&response).expect("response body");
            stream
                .shutdown(Shutdown::Write)
                .expect("finish response frame");
            let mut peer_close = [0_u8; 1];
            assert_eq!(stream.read(&mut peer_close).expect("peer close"), 0);
        });
        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let admission = context
            .admit("renderer_status_control")
            .expect("status exchange admission");
        let response = exchange_request(
            &descriptor_path,
            &json!({
                "kind": "request",
                "messageId": "desktop_node_status_control",
                "payload": { "method": "node.status", "parameters": {} },
                "protocolVersion": "maia.protocol/v1alpha1"
            }),
            &admission,
            Instant::now() + Duration::from_secs(2),
            RequestEndpoint::Control,
            MAX_STATUS_RESPONSE_BYTES,
        );
        server.join().expect("server join");
        assert_eq!(
            response.expect("control exchange"),
            json!({ "controlEndpoint": true })
        );
        fs::remove_file(&descriptor_path).expect("remove descriptor");
        fs::remove_file(&credential_path).expect("remove credential");
        fs::remove_file(&control_path).expect("remove control socket");
        fs::remove_dir(&root).expect("remove fixture root");
    }
}
