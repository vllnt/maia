use reqwest::{
    header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE},
    redirect::Policy,
    Client,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    env,
    fs::{self, Metadata, OpenOptions},
    io::{Read, Write},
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

#[cfg(test)]
#[path = "live_voice_fixture.rs"]
mod live_voice_fixture;

#[cfg(test)]
#[path = "portfolio_read_fixture.rs"]
mod portfolio_read_fixture;

#[cfg(all(test, unix))]
#[path = "interaction_native_fixture.rs"]
mod interaction_native_fixture;

#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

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
const MAX_DEADLINE_MS: u64 = 5_000;
const TOKEN_BYTES: usize = 43;
const NODE_API_DESCRIPTOR_VERSION: u8 = 1;
const NODE_API_KIND: &str = "maia.node-api.connection";
const NODE_API_SCHEMA_VERSION: &str = "maia.node-api/v1";
const NODE_API_TRANSPORT: &str = "http-websocket";
const NODE_API_OPERATION_PATH: &str = "/api/v1/operations";
const NODE_API_OBSERVATION_PATH: &str = "/api/v1/observations";
const REQUEST_PRE_DISPATCH: u8 = 0;
const REQUEST_DISPATCHED: u8 = 1;
const REQUEST_CANCELLED_BEFORE_DISPATCH: u8 = 2;
const REQUEST_CANCELLED_AFTER_DISPATCH: u8 = 3;

const REVIEWED_RENDERER_LOCAL_NODE_METHODS: [&str; 35] = [
    "container.list",
    "container.show",
    "interaction.list",
    "interaction.show",
    "interaction.respond",
    "presentation.catalog.show",
    "presentation.workspace-directory.show",
    "presentation.project-list.show",
    "presentation.session-list.show",
    "receipt.get",
    "session.list",
    "session.show",
    "turn.show",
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
    "voice.orchestrator.context.show",
    "voice.orchestrator.tool.call",
    "voice.pi.relay",
    "voice.pi.relay.preview",
    "voice.pi.relay.reconcile",
    "voice.managed-turn.preview",
    "voice.managed-turn.confirm",
    "workspace.context.show",
    "workspace.select",
];

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BridgeErrorReason {
    BoundsExceeded,
    CancelledBeforeDispatch,
    CredentialInvalid,
    DeadlineBeforeDispatch,
    DiscoveryInvalid,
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
    pub(crate) fn new(reason: BridgeErrorReason, message: &'static str) -> Self {
        Self { reason, message }
    }
}

type CancelAction = Arc<dyn Fn() + Send + Sync>;

#[derive(Clone)]
struct ActiveRequest {
    phase: Arc<AtomicU8>,
    abort: Arc<Mutex<Option<CancelAction>>>,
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
            abort: Arc::new(Mutex::new(None)),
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
        if let Ok(abort) = self.abort.lock() {
            if let Some(abort) = abort.as_ref() {
                abort();
            }
        }
    }

    fn register_abort(&self, abort: CancelAction) -> Result<(), BridgeError> {
        let mut registered = self.abort.lock().map_err(|_| status_transport_error())?;
        if self.phase.load(Ordering::Acquire) != REQUEST_PRE_DISPATCH {
            abort();
            return Err(status_cancellation(self));
        }
        *registered = Some(abort);
        Ok(())
    }

    fn clear_abort(&self) {
        if let Ok(mut registered) = self.abort.lock() {
            *registered = None;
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

    /// Reads the validated descriptor and credential for one observation.
    pub(crate) fn observation_target(&self) -> Result<ObservationTarget, BridgeError> {
        let path = self.descriptor_path.as_deref().ok_or_else(|| {
            BridgeError::new(
                BridgeErrorReason::PlatformUnsupported,
                "The observation bridge is unsupported on this platform.",
            )
        })?;
        let snapshot = read_node_api_snapshot(path)?;
        let port = validate_loopback_origin(&snapshot.descriptor.endpoint.origin)
            .ok_or_else(discovery_invalid)?;
        Ok(ObservationTarget {
            credential: snapshot.credential,
            instance_id: snapshot.descriptor.instance_id.clone(),
            path: snapshot.descriptor.endpoint.observation_path.clone(),
            port,
        })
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

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NodeApiEndpoint {
    observation_path: String,
    operation_path: String,
    origin: String,
    transport: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NodeApiConnectionDescriptor {
    credential_path: String,
    descriptor_version: u8,
    endpoint: NodeApiEndpoint,
    instance_id: String,
    kind: String,
    lifecycle: String,
    lifecycle_owner: String,
    pid: u32,
    profile: String,
    protocol_version: String,
    schema_version: String,
    started_at: String,
}

struct NodeApiSnapshot {
    credential: SensitiveBytes,
    descriptor: NodeApiConnectionDescriptor,
}

/// The ready Node's observation endpoint and credential, for the native relay.
pub(crate) struct ObservationTarget {
    credential: SensitiveBytes,
    pub(crate) instance_id: String,
    pub(crate) path: String,
    pub(crate) port: u16,
}

#[cfg(test)]
pub(crate) fn observation_target_for_test(
    instance_id: &str,
    port: u16,
    path: &str,
) -> ObservationTarget {
    ObservationTarget {
        credential: SensitiveBytes::new(vec![b'a'; TOKEN_BYTES]),
        instance_id: instance_id.to_string(),
        path: path.to_string(),
        port,
    }
}

impl ObservationTarget {
    /// The bearer token; it never leaves the native process.
    pub(crate) fn token(&self) -> Result<&str, BridgeError> {
        std::str::from_utf8(&self.credential.as_slice()[..TOKEN_BYTES]).map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::CredentialInvalid,
                "The local Maia credential is invalid.",
            )
        })
    }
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
    dispatch_terminal_request(
        descriptor_path,
        envelope,
        state.admit(&request_id)?,
        deadline,
    )
    .await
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
    dispatch_node_status(
        descriptor_path,
        envelope,
        state.admit(&request_id)?,
        deadline,
    )
    .await
}

async fn dispatch_node_status(
    descriptor_path: PathBuf,
    envelope: Value,
    admission: AdmittedRequest,
    deadline: Instant,
) -> Result<Value, BridgeError> {
    let active = admission.active().clone();
    let (start, mut started) = tauri::async_runtime::channel(1);
    let worker = tauri::async_runtime::spawn(async move {
        started.recv().await.ok_or_else(status_transport_error)?;
        exchange_node_status(&descriptor_path, &envelope, &admission, deadline).await
    });
    let abort_handle = worker.inner().abort_handle();
    active.register_abort(Arc::new(move || abort_handle.abort()))?;
    if start.send(()).await.is_err() {
        active.clear_abort();
        return Err(status_transport_error());
    }
    let joined = worker.await;
    active.clear_abort();
    joined.map_err(|_| status_cancellation(&active))?
}

pub(crate) fn validate_window(window: &WebviewWindow) -> Result<(), BridgeError> {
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

#[derive(Clone, Copy, Eq, PartialEq)]
enum HttpRequestPhase {
    Preflight,
    Status,
    Operation,
}

fn build_node_api_client() -> Result<Client, BridgeError> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    Client::builder()
        .http1_only()
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_millis(MAX_DEADLINE_MS))
        .build()
        .map_err(|_| status_transport_error())
}

async fn dispatch_terminal_request(
    descriptor_path: PathBuf,
    envelope: Value,
    admission: AdmittedRequest,
    deadline: Instant,
) -> Result<Value, BridgeError> {
    let active = admission.active().clone();
    let (start, mut started) = tauri::async_runtime::channel(1);
    let worker = tauri::async_runtime::spawn(async move {
        started.recv().await.ok_or_else(status_transport_error)?;
        exchange_terminal_request(&descriptor_path, &envelope, &admission, deadline).await
    });
    let abort_handle = worker.inner().abort_handle();
    active.register_abort(Arc::new(move || abort_handle.abort()))?;
    if start.send(()).await.is_err() {
        active.clear_abort();
        return Err(status_transport_error());
    }
    let joined = worker.await;
    active.clear_abort();
    joined.map_err(|_| terminal_worker_failure(&active))?
}

async fn exchange_terminal_request(
    descriptor_path: &Path,
    envelope: &Value,
    request: &AdmittedRequest,
    deadline: Instant,
) -> Result<Value, BridgeError> {
    remaining(deadline, false)?;
    request.active().ensure_before_dispatch()?;
    let snapshot = read_node_api_snapshot(descriptor_path)?;
    let client = build_node_api_client()?;
    let probe = status_preflight_envelope(envelope)?;
    let status = send_node_api_http_request(
        &client,
        &snapshot,
        &probe,
        request.active(),
        deadline,
        HttpRequestPhase::Preflight,
        MAX_STATUS_RESPONSE_BYTES,
    )
    .await?;
    validate_status_result(&status, &probe, &snapshot.descriptor)?;

    remaining(deadline, false)?;
    request.active().ensure_before_dispatch()?;
    let current = read_node_api_snapshot(descriptor_path)?;
    if current.descriptor != snapshot.descriptor {
        return Err(discovery_invalid());
    }
    if current.credential.as_slice() != snapshot.credential.as_slice() {
        return Err(BridgeError::new(
            BridgeErrorReason::CredentialInvalid,
            "The local Maia credential changed before dispatch.",
        ));
    }
    remaining(deadline, false)?;
    request.begin_dispatch()?;
    send_node_api_http_request(
        &client,
        &snapshot,
        envelope,
        request.active(),
        deadline,
        HttpRequestPhase::Operation,
        MAX_FRAME_BYTES,
    )
    .await
}

async fn exchange_node_status(
    descriptor_path: &Path,
    envelope: &Value,
    request: &AdmittedRequest,
    deadline: Instant,
) -> Result<Value, BridgeError> {
    remaining(deadline, false)?;
    request.active().ensure_before_dispatch()?;
    let snapshot = read_node_api_snapshot(descriptor_path)?;
    let client = build_node_api_client()?;
    remaining(deadline, false)?;
    request.begin_dispatch()?;
    let response = send_node_api_http_request(
        &client,
        &snapshot,
        envelope,
        request.active(),
        deadline,
        HttpRequestPhase::Status,
        MAX_STATUS_RESPONSE_BYTES,
    )
    .await?;
    validate_status_result(&response, envelope, &snapshot.descriptor)?;
    Ok(response)
}

fn status_preflight_envelope(envelope: &Value) -> Result<Value, BridgeError> {
    let actual_id = envelope
        .get("messageId")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            BridgeError::new(
                BridgeErrorReason::RequestDenied,
                "The terminal bridge request identifier is invalid.",
            )
        })?;
    let message_id = if actual_id == "desktop_terminal_preflight" {
        "desktop_terminal_preflight_2"
    } else {
        "desktop_terminal_preflight"
    };
    Ok(serde_json::json!({
        "kind": "request",
        "messageId": message_id,
        "payload": { "method": "node.status", "parameters": {} },
        "protocolVersion": "maia.protocol/v1alpha1"
    }))
}

fn read_node_api_snapshot(path: &Path) -> Result<NodeApiSnapshot, BridgeError> {
    let descriptor = read_node_api_descriptor(path)?;
    let credential = read_credential(Path::new(&descriptor.credential_path))?;
    Ok(NodeApiSnapshot {
        credential,
        descriptor,
    })
}

fn authorization_headers(snapshot: &NodeApiSnapshot) -> Result<HeaderMap, BridgeError> {
    let token =
        std::str::from_utf8(&snapshot.credential.as_slice()[..TOKEN_BYTES]).map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::CredentialInvalid,
                "The local Maia credential is invalid.",
            )
        })?;
    let mut authorization = SensitiveBytes::with_capacity(7 + TOKEN_BYTES);
    authorization.extend_from_slice(b"Bearer ");
    authorization.extend_from_slice(token.as_bytes());
    let mut authorization_header =
        HeaderValue::from_bytes(authorization.as_slice()).map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::CredentialInvalid,
                "The local Maia credential is invalid.",
            )
        })?;
    authorization_header.set_sensitive(true);
    let mut headers = HeaderMap::new();
    headers.insert(AUTHORIZATION, authorization_header);
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    Ok(headers)
}

async fn send_node_api_http_request(
    client: &Client,
    snapshot: &NodeApiSnapshot,
    envelope: &Value,
    active: &ActiveRequest,
    deadline: Instant,
    phase: HttpRequestPhase,
    maximum_response_bytes: usize,
) -> Result<Value, BridgeError> {
    let body = serde_json::to_vec(envelope).map_err(|_| {
        BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The local Maia request could not be encoded.",
        )
    })?;
    let request_url = format!(
        "{}{}",
        snapshot.descriptor.endpoint.origin, snapshot.descriptor.endpoint.operation_path
    );
    let timeout = remaining(deadline, phase == HttpRequestPhase::Operation)?;
    let mut response = client
        .post(&request_url)
        .headers(authorization_headers(snapshot)?)
        .timeout(timeout)
        .body(body)
        .send()
        .await
        .map_err(|error| http_request_failure(&error, phase, active))?;
    if response.url().as_str() != request_url
        || response.headers().get(CONTENT_TYPE)
            != Some(&HeaderValue::from_static("application/json"))
    {
        return Err(http_response_invalid(phase));
    }
    let expected_length = exact_content_length(response.headers(), phase)?;
    if expected_length.is_some_and(|length| length > maximum_response_bytes) {
        return Err(http_response_too_large(phase));
    }
    let status = response.status().as_u16();
    let mut bytes = SensitiveBytes::with_capacity(expected_length.unwrap_or(512));
    while let Some(chunk) = response.chunk().await.map_err(|error| {
        if phase == HttpRequestPhase::Status
            && active.phase.load(Ordering::Acquire) == REQUEST_DISPATCHED
        {
            status_response_invalid()
        } else {
            http_request_failure(&error, phase, active)
        }
    })? {
        if bytes.len().saturating_add(chunk.len()) > maximum_response_bytes {
            return Err(http_response_too_large(phase));
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.len() == 0 || expected_length.is_some_and(|length| length != bytes.len()) {
        return Err(http_response_invalid(phase));
    }
    let value: Value =
        serde_json::from_slice(bytes.as_slice()).map_err(|_| http_response_invalid(phase))?;
    validate_protocol_http_response(status, &value, envelope, phase)?;
    Ok(value)
}

fn exact_content_length(
    headers: &HeaderMap,
    phase: HttpRequestPhase,
) -> Result<Option<usize>, BridgeError> {
    let mut values = headers.get_all(CONTENT_LENGTH).iter();
    let first = values.next();
    if values.next().is_some() {
        return Err(http_response_invalid(phase));
    }
    first
        .map(|value| {
            value
                .to_str()
                .ok()
                .filter(|value| {
                    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
                })
                .and_then(|value| value.parse::<usize>().ok())
                .ok_or_else(|| http_response_invalid(phase))
        })
        .transpose()
}

fn validate_protocol_http_response(
    status: u16,
    response: &Value,
    request: &Value,
    phase: HttpRequestPhase,
) -> Result<(), BridgeError> {
    if is_uncorrelated_authentication_rejection(status, response) {
        return Err(BridgeError::new(
            BridgeErrorReason::CredentialInvalid,
            "The local Maia credential was rejected.",
        ));
    }
    let object = response
        .as_object()
        .ok_or_else(|| http_response_invalid(phase))?;
    let payload = object
        .get("payload")
        .and_then(Value::as_object)
        .ok_or_else(|| http_response_invalid(phase))?;
    let expected_correlation = request
        .get("messageId")
        .and_then(Value::as_str)
        .ok_or_else(|| http_response_invalid(phase))?;
    let common_valid = object.len() == 5
        && object.get("kind").and_then(Value::as_str) == Some("response")
        && object.get("protocolVersion").and_then(Value::as_str) == Some("maia.protocol/v1alpha1")
        && object
            .get("messageId")
            .and_then(Value::as_str)
            .is_some_and(valid_protocol_identifier)
        && object.get("correlationId").and_then(Value::as_str) == Some(expected_correlation);
    let success = status == 200
        && payload.len() == 2
        && payload.get("ok").and_then(Value::as_bool) == Some(true)
        && payload.contains_key("result");
    let rejection = (400..=599).contains(&status)
        && payload.len() == 2
        && payload.get("ok").and_then(Value::as_bool) == Some(false)
        && payload
            .get("error")
            .and_then(Value::as_object)
            .is_some_and(valid_protocol_error);
    if !common_valid || (!success && !rejection) {
        return Err(http_response_invalid(phase));
    }
    Ok(())
}

fn valid_protocol_error(error: &serde_json::Map<String, Value>) -> bool {
    error.len() == 3
        && error
            .get("code")
            .and_then(Value::as_str)
            .is_some_and(valid_protocol_identifier)
        && error.get("message").and_then(Value::as_str).is_some()
        && error.get("retryable").and_then(Value::as_bool).is_some()
}

fn is_uncorrelated_authentication_rejection(status: u16, response: &Value) -> bool {
    let Some(object) = response.as_object() else {
        return false;
    };
    let Some(payload) = object.get("payload").and_then(Value::as_object) else {
        return false;
    };
    status == 401
        && object.len() == 4
        && !object.contains_key("correlationId")
        && object.get("kind").and_then(Value::as_str) == Some("response")
        && object.get("protocolVersion").and_then(Value::as_str) == Some("maia.protocol/v1alpha1")
        && object
            .get("messageId")
            .and_then(Value::as_str)
            .is_some_and(valid_protocol_identifier)
        && payload.len() == 2
        && payload.get("ok").and_then(Value::as_bool) == Some(false)
        && payload
            .get("error")
            .and_then(Value::as_object)
            .is_some_and(|error| {
                valid_protocol_error(error)
                    && error.get("code").and_then(Value::as_str) == Some("authentication_failed")
            })
}

fn validate_status_result(
    response: &Value,
    request: &Value,
    descriptor: &NodeApiConnectionDescriptor,
) -> Result<(), BridgeError> {
    let expected_correlation = request.get("messageId").and_then(Value::as_str);
    let result = response
        .as_object()
        .filter(|object| {
            object.get("correlationId").and_then(Value::as_str) == expected_correlation
        })
        .and_then(|object| object.get("payload"))
        .and_then(Value::as_object)
        .filter(|payload| payload.get("ok").and_then(Value::as_bool) == Some(true))
        .and_then(|payload| payload.get("result"))
        .and_then(Value::as_object)
        .ok_or_else(status_response_invalid)?;
    let matches_identity = result.get("method").and_then(Value::as_str) == Some("node.status")
        && result.get("instanceId").and_then(Value::as_str)
            == Some(descriptor.instance_id.as_str())
        && result.get("pid").and_then(Value::as_u64) == Some(u64::from(descriptor.pid))
        && result.get("profile").and_then(Value::as_str) == Some(descriptor.profile.as_str())
        && result.get("startedAt").and_then(Value::as_str) == Some(descriptor.started_at.as_str())
        && result.get("lifecycle").and_then(Value::as_str) == Some("ready");
    if !matches_identity {
        return Err(BridgeError::new(
            BridgeErrorReason::ResponseInvalid,
            "The node status response identity does not match discovery.",
        ));
    }
    Ok(())
}

fn terminal_worker_failure(active: &ActiveRequest) -> BridgeError {
    match active.phase.load(Ordering::Acquire) {
        REQUEST_CANCELLED_BEFORE_DISPATCH => cancelled_before_dispatch(),
        REQUEST_DISPATCHED | REQUEST_CANCELLED_AFTER_DISPATCH => outcome_unknown(),
        _ => status_transport_error(),
    }
}

fn status_cancellation(active: &ActiveRequest) -> BridgeError {
    match active.phase.load(Ordering::Acquire) {
        REQUEST_CANCELLED_BEFORE_DISPATCH => cancelled_before_dispatch(),
        REQUEST_CANCELLED_AFTER_DISPATCH => BridgeError::new(
            BridgeErrorReason::TransportFailed,
            "The read-only node status request was cancelled after dispatch and may be retried.",
        ),
        _ => status_transport_error(),
    }
}

fn http_request_failure(
    error: &reqwest::Error,
    phase: HttpRequestPhase,
    active: &ActiveRequest,
) -> BridgeError {
    if error.is_timeout()
        && phase == HttpRequestPhase::Preflight
        && active.phase.load(Ordering::Acquire) != REQUEST_CANCELLED_BEFORE_DISPATCH
    {
        return BridgeError::new(
            BridgeErrorReason::DeadlineBeforeDispatch,
            "The terminal bridge deadline expired before dispatch.",
        );
    }
    http_transport_failure(phase, active)
}

fn http_transport_failure(phase: HttpRequestPhase, active: &ActiveRequest) -> BridgeError {
    match phase {
        HttpRequestPhase::Operation => outcome_unknown(),
        HttpRequestPhase::Status => status_cancellation(active),
        HttpRequestPhase::Preflight => {
            if active.phase.load(Ordering::Acquire) == REQUEST_CANCELLED_BEFORE_DISPATCH {
                cancelled_before_dispatch()
            } else {
                status_transport_error()
            }
        }
    }
}

fn http_response_invalid(phase: HttpRequestPhase) -> BridgeError {
    if phase == HttpRequestPhase::Operation {
        outcome_unknown()
    } else {
        status_response_invalid()
    }
}

fn http_response_too_large(phase: HttpRequestPhase) -> BridgeError {
    if phase == HttpRequestPhase::Operation {
        outcome_unknown()
    } else {
        status_response_too_large()
    }
}

fn cancelled_before_dispatch() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::CancelledBeforeDispatch,
        "The terminal bridge request was cancelled before dispatch.",
    )
}

fn transport_error(dispatched: bool) -> BridgeError {
    if dispatched {
        outcome_unknown()
    } else {
        BridgeError::new(
            BridgeErrorReason::TransportFailed,
            "The local Maia terminal transport failed.",
        )
    }
}

fn outcome_unknown() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::OutcomeUnknown,
        "The terminal request outcome is unknown.",
    )
}

fn status_transport_error() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::TransportFailed,
        "The authenticated local node status transport failed.",
    )
}

fn status_response_invalid() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::ResponseInvalid,
        "The local node status response is invalid.",
    )
}

fn status_response_too_large() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::BoundsExceeded,
        "The local node status response exceeds its byte bound.",
    )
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

#[derive(Deserialize)]
#[serde(tag = "method", content = "parameters", deny_unknown_fields)]
enum PortfolioReadRequest {
    #[serde(rename = "container.list")]
    List {
        limit: u8,
        #[serde(rename = "afterCursor", default)]
        after_cursor: Option<String>,
    },
    #[serde(rename = "container.show")]
    Show {
        #[serde(rename = "containerId")]
        container_id: String,
        limit: u8,
        #[serde(rename = "afterCursor", default)]
        after_cursor: Option<String>,
    },
}

fn valid_portfolio_read(payload: &Value) -> bool {
    // Explicit null is not an omitted optional protocol field.
    if payload["parameters"]
        .get("afterCursor")
        .is_some_and(Value::is_null)
    {
        return false;
    }
    let valid_page = |limit: u8, cursor: Option<String>| {
        (1..=100).contains(&limit) && cursor.is_none_or(|value| valid_protocol_identifier(&value))
    };
    match serde_json::from_value::<PortfolioReadRequest>(payload.clone()) {
        Ok(PortfolioReadRequest::List {
            limit,
            after_cursor,
        }) => valid_page(limit, after_cursor),
        Ok(PortfolioReadRequest::Show {
            container_id,
            limit,
            after_cursor,
        }) => {
            container_id.starts_with("container_")
                && container_id.len() > "container_".len()
                && container_id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
                && valid_protocol_identifier(&container_id)
                && valid_page(limit, after_cursor)
        }
        Err(_) => false,
    }
}

#[derive(Deserialize)]
#[serde(tag = "method", content = "parameters", deny_unknown_fields)]
enum SessionReadRequest {
    #[serde(rename = "receipt.get")]
    Receipt(ReceiptGetParameters),
    #[serde(rename = "session.list")]
    List(SessionListParameters),
    #[serde(rename = "session.show")]
    Show(SessionShowParameters),
    #[serde(rename = "turn.show")]
    Turn(TurnShowParameters),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionListParameters {
    after_cursor: String,
    limit: u8,
    project_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionShowParameters {
    session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TurnShowParameters {
    turn_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReceiptGetParameters {
    command_id: String,
}

fn valid_session_read(payload: &Value) -> bool {
    match serde_json::from_value::<SessionReadRequest>(payload.clone()) {
        Ok(SessionReadRequest::List(parameters)) => {
            valid_protocol_identifier(&parameters.project_id)
                && (1..=100).contains(&parameters.limit)
                && parameters.after_cursor.parse::<i64>().is_ok_and(|cursor| {
                    cursor >= 0 && cursor.to_string() == parameters.after_cursor
                })
        }
        Ok(SessionReadRequest::Show(parameters)) => {
            valid_protocol_identifier(&parameters.session_id)
        }
        Ok(SessionReadRequest::Turn(parameters)) => valid_protocol_identifier(&parameters.turn_id),
        Ok(SessionReadRequest::Receipt(parameters)) => {
            valid_protocol_identifier(&parameters.command_id)
        }
        Err(_) => false,
    }
}

#[derive(Deserialize)]
#[serde(tag = "method", content = "parameters", deny_unknown_fields)]
enum ManagedTurnRequest {
    #[serde(rename = "voice.managed-turn.preview")]
    Preview(ManagedTurnParameters),
    #[serde(rename = "voice.managed-turn.confirm")]
    Confirm(ManagedTurnConfirmParameters),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ManagedTurnParameters {
    expected_session_revision: String,
    project_id: String,
    scope_id: String,
    session_id: String,
    system_prompt_sha256: String,
    tool_call_id: String,
    utterance: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ManagedTurnConfirmParameters {
    expected_session_revision: String,
    project_id: String,
    scope_id: String,
    session_id: String,
    system_prompt_sha256: String,
    tool_call_id: String,
    utterance: String,
    confirmation: ManagedTurnConfirmation,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ManagedTurnConfirmation {
    action: String,
    command_id: String,
    input_digest: String,
    proof: String,
    session_id: String,
}

fn valid_hex_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn valid_managed_turn(parameters: &ManagedTurnParameters) -> bool {
    [
        &parameters.project_id,
        &parameters.scope_id,
        &parameters.session_id,
        &parameters.tool_call_id,
    ]
    .iter()
    .all(|value| valid_protocol_identifier(value))
        && parameters
            .expected_session_revision
            .parse::<i64>()
            .is_ok_and(|revision| {
                revision > 0 && revision.to_string() == parameters.expected_session_revision
            })
        && parameters
            .system_prompt_sha256
            .strip_prefix("sha256:")
            .is_some_and(valid_hex_digest)
        && !parameters.utterance.trim().is_empty()
        && parameters.utterance.len() <= 4096
        && !parameters.utterance.contains('\0')
}

fn valid_managed_turn_request(payload: &Value) -> bool {
    match serde_json::from_value::<ManagedTurnRequest>(payload.clone()) {
        Ok(ManagedTurnRequest::Preview(parameters)) => valid_managed_turn(&parameters),
        Ok(ManagedTurnRequest::Confirm(parameters)) => {
            let confirmation = parameters.confirmation;
            confirmation.action == "turn.send"
                && valid_protocol_identifier(&confirmation.command_id)
                && confirmation.session_id == parameters.session_id
                && valid_hex_digest(&confirmation.input_digest)
                && confirmation.proof.len() == 43
                && confirmation
                    .proof
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
                && valid_managed_turn(&ManagedTurnParameters {
                    expected_session_revision: parameters.expected_session_revision,
                    project_id: parameters.project_id,
                    scope_id: parameters.scope_id,
                    session_id: parameters.session_id,
                    system_prompt_sha256: parameters.system_prompt_sha256,
                    tool_call_id: parameters.tool_call_id,
                    utterance: parameters.utterance,
                })
        }
        Err(_) => false,
    }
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
    if matches!(
        method,
        Some("voice.managed-turn.preview" | "voice.managed-turn.confirm")
    ) && !valid_managed_turn_request(&envelope["payload"])
    {
        return Err(BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The managed turn parameters are invalid.",
        ));
    }
    if matches!(method, Some("container.list" | "container.show"))
        && !valid_portfolio_read(&envelope["payload"])
    {
        return Err(BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The portfolio read parameters are invalid.",
        ));
    }
    if matches!(
        method,
        Some(
            "presentation.catalog.show"
                | "presentation.workspace-directory.show"
                | "presentation.project-list.show"
                | "presentation.session-list.show"
        )
    ) && (envelope.get("invocation").is_some()
        || !crate::presentation_request::valid_request(
            &envelope["payload"],
            valid_protocol_identifier,
        ))
    {
        return Err(BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The presentation parameters are invalid.",
        ));
    }
    if matches!(
        method,
        Some("interaction.list" | "interaction.show" | "interaction.respond")
    ) && !crate::interaction_request::valid_request(
        &envelope["payload"],
        valid_protocol_identifier,
    ) {
        return Err(BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The interaction parameters are invalid.",
        ));
    }
    if matches!(
        method,
        Some("session.list" | "session.show" | "turn.show" | "receipt.get")
    ) && !valid_session_read(&envelope["payload"])
    {
        return Err(BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The managed Session read parameters are invalid.",
        ));
    }
    Ok(())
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
fn read_node_api_descriptor(path: &Path) -> Result<NodeApiConnectionDescriptor, BridgeError> {
    validate_private_parent(path, BridgeErrorReason::DiscoveryInvalid)?;
    let bytes = read_private_file(
        path,
        MAX_DESCRIPTOR_BYTES,
        BridgeErrorReason::DiscoveryInvalid,
    )?;
    let descriptor: NodeApiConnectionDescriptor = serde_json::from_slice(bytes.as_slice())
        .map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::DiscoveryInvalid,
                "The local Maia Node API connection descriptor is invalid.",
            )
        })?;
    validate_node_api_descriptor(path, &descriptor)?;
    Ok(descriptor)
}

#[cfg(not(unix))]
fn read_node_api_descriptor(_path: &Path) -> Result<NodeApiConnectionDescriptor, BridgeError> {
    Err(BridgeError::new(
        BridgeErrorReason::PlatformUnsupported,
        "The node status bridge is unsupported on this platform.",
    ))
}

#[cfg(unix)]
fn validate_node_api_descriptor(
    path: &Path,
    descriptor: &NodeApiConnectionDescriptor,
) -> Result<(), BridgeError> {
    let parent = path.parent().ok_or_else(discovery_invalid)?;
    let credential = Path::new(&descriptor.credential_path);
    let valid = descriptor.descriptor_version == NODE_API_DESCRIPTOR_VERSION
        && descriptor.kind == NODE_API_KIND
        && descriptor.lifecycle == "ready"
        && descriptor.lifecycle_owner == "desktop"
        && descriptor.profile == "default"
        && descriptor.protocol_version == "maia.protocol/v1alpha1"
        && descriptor.schema_version == NODE_API_SCHEMA_VERSION
        && descriptor.pid > 0
        && valid_protocol_identifier(&descriptor.instance_id)
        && descriptor.started_at.len() >= 20
        && descriptor.started_at.len() <= 64
        && descriptor.endpoint.transport == NODE_API_TRANSPORT
        && descriptor.endpoint.operation_path == NODE_API_OPERATION_PATH
        && descriptor.endpoint.observation_path == NODE_API_OBSERVATION_PATH
        && validate_loopback_origin(&descriptor.endpoint.origin).is_some()
        && credential == parent.join("auth.token");
    if !valid {
        return Err(discovery_invalid());
    }
    Ok(())
}

fn validate_loopback_origin(origin: &str) -> Option<u16> {
    let port = origin.strip_prefix("http://127.0.0.1:")?;
    if port.is_empty()
        || port.len() > 5
        || port.starts_with('0')
        || !port.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    port.parse::<u16>().ok().filter(|port| *port > 0)
}

fn discovery_invalid() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::DiscoveryInvalid,
        "The local Maia connection descriptor does not match the default profile.",
    )
}

#[cfg(not(unix))]
fn read_credential(_path: &Path) -> Result<SensitiveBytes, BridgeError> {
    Err(BridgeError::new(
        BridgeErrorReason::PlatformUnsupported,
        "The node status bridge is unsupported on this platform.",
    ))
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        io::{Read, Write},
        sync::{
            atomic::{AtomicU64, Ordering},
            mpsc, Arc,
        },
        thread,
    };

    #[cfg(unix)]
    struct NodeApiFixture {
        descriptor_path: PathBuf,
        root: PathBuf,
        token: String,
    }

    #[cfg(unix)]
    fn node_api_fixture(port: u16) -> NodeApiFixture {
        use std::os::unix::fs::PermissionsExt;
        use std::time::{SystemTime, UNIX_EPOCH};

        static NEXT_FIXTURE_ID: AtomicU64 = AtomicU64::new(0);

        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let fixture_id = NEXT_FIXTURE_ID.fetch_add(1, Ordering::Relaxed);
        let root =
            Path::new("/var/tmp").join(format!("mdns-{}-{nonce}-{fixture_id}", std::process::id()));
        fs::create_dir(&root).expect("create node status fixture root");
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700))
            .expect("private fixture root");
        let token = "a".repeat(TOKEN_BYTES);
        let credential_path = root.join("auth.token");
        fs::write(&credential_path, format!("{token}\n")).expect("write credential");
        fs::set_permissions(&credential_path, fs::Permissions::from_mode(0o600))
            .expect("private credential");
        let descriptor_path = root.join("connection.json");
        write_node_api_descriptor(&descriptor_path, &root, port);
        NodeApiFixture {
            descriptor_path,
            root,
            token,
        }
    }

    #[cfg(unix)]
    fn write_node_api_descriptor(path: &Path, root: &Path, port: u16) {
        use std::os::unix::fs::PermissionsExt;

        fs::write(
            path,
            serde_json::to_vec(&json!({
                "credentialPath": root.join("auth.token"),
                "descriptorVersion": NODE_API_DESCRIPTOR_VERSION,
                "endpoint": {
                    "observationPath": NODE_API_OBSERVATION_PATH,
                    "operationPath": NODE_API_OPERATION_PATH,
                    "origin": format!("http://127.0.0.1:{port}"),
                    "transport": NODE_API_TRANSPORT
                },
                "instanceId": "instance_node_status_test",
                "kind": NODE_API_KIND,
                "lifecycle": "ready",
                "lifecycleOwner": "desktop",
                "pid": 123,
                "profile": "default",
                "protocolVersion": "maia.protocol/v1alpha1",
                "schemaVersion": NODE_API_SCHEMA_VERSION,
                "startedAt": "2026-09-04T00:00:00.000Z"
            }))
            .expect("encode descriptor"),
        )
        .expect("write descriptor");
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).expect("private descriptor");
    }

    #[cfg(unix)]
    fn remove_node_api_fixture(fixture: &NodeApiFixture) {
        fs::remove_file(&fixture.descriptor_path).expect("remove descriptor");
        fs::remove_file(fixture.root.join("auth.token")).expect("remove credential");
        fs::remove_dir(&fixture.root).expect("remove fixture root");
    }

    fn status_envelope() -> Value {
        json!({
            "kind": "request",
            "messageId": "desktop_node_status_http",
            "payload": { "method": "node.status", "parameters": {} },
            "protocolVersion": "maia.protocol/v1alpha1"
        })
    }

    fn status_success_for(message_id: &str, instance_id: &str) -> Value {
        json!({
            "correlationId": message_id,
            "kind": "response",
            "messageId": "response_node_status_http",
            "payload": {
                "ok": true,
                "result": {
                    "instanceId": instance_id,
                    "lifecycle": "ready",
                    "method": "node.status",
                    "pid": 123,
                    "profile": "default",
                    "startedAt": "2026-09-04T00:00:00.000Z"
                }
            },
            "protocolVersion": "maia.protocol/v1alpha1"
        })
    }

    fn status_success(instance_id: &str) -> Value {
        status_success_for("desktop_node_status_http", instance_id)
    }

    fn terminal_envelope() -> Value {
        json!({
            "kind": "request",
            "messageId": "terminal_operation_http",
            "payload": {
                "method": "workspace.context.show",
                "parameters": {}
            },
            "protocolVersion": "maia.protocol/v1alpha1"
        })
    }

    #[test]
    #[ignore = "requires an externally started disposable built Maia Node and MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR"]
    #[cfg(unix)]
    fn built_node_status_production_adapter_matches_sdk_wire() {
        let descriptor_path = PathBuf::from(
            std::env::var_os("MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR").expect(
                "MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR must name the disposable Node descriptor",
            ),
        );
        assert!(
            descriptor_path.is_absolute(),
            "MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR must be absolute"
        );
        let descriptor =
            read_node_api_descriptor(&descriptor_path).expect("private disposable Node descriptor");
        let context = DesktopNodeContext {
            descriptor_path: Some(descriptor_path.clone()),
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let envelope = status_envelope();
        validate_status_envelope(&envelope).expect("valid SDK node.status request wire");
        let admission = context
            .admit("renderer_built_node_status")
            .expect("status admission");
        let response = tauri::async_runtime::block_on(dispatch_node_status(
            context
                .descriptor_path
                .clone()
                .expect("explicit disposable descriptor path"),
            envelope.clone(),
            admission,
            Instant::now() + Duration::from_millis(MAX_DEADLINE_MS),
        ))
        .expect("built Node status through the production Desktop adapter");

        assert_eq!(response["kind"], "response");
        assert_eq!(response["protocolVersion"], envelope["protocolVersion"]);
        assert_eq!(response["correlationId"], envelope["messageId"]);
        assert_eq!(response["payload"]["ok"], true);
        let result = response["payload"]["result"]
            .as_object()
            .expect("SDK node.status result wire");
        assert_eq!(
            result.get("method").and_then(Value::as_str),
            Some("node.status")
        );
        assert_eq!(
            result.get("instanceId").and_then(Value::as_str),
            Some(descriptor.instance_id.as_str())
        );
        assert_eq!(
            result.get("pid").and_then(Value::as_u64),
            Some(u64::from(descriptor.pid))
        );
        assert_eq!(
            result.get("profile").and_then(Value::as_str),
            Some(descriptor.profile.as_str())
        );
        assert_eq!(
            result.get("startedAt").and_then(Value::as_str),
            Some(descriptor.started_at.as_str())
        );
        assert_eq!(
            result.get("lifecycle").and_then(Value::as_str),
            Some("ready")
        );
    }

    #[test]
    #[ignore = "requires an externally started disposable built Maia Node and MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR"]
    #[cfg(unix)]
    fn built_node_terminal_production_adapter_matches_sdk_wire() {
        let descriptor_path = PathBuf::from(
            std::env::var_os("MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR").expect(
                "MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR must name the disposable Node descriptor",
            ),
        );
        assert!(descriptor_path.is_absolute());
        let context = DesktopNodeContext {
            descriptor_path: Some(descriptor_path.clone()),
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let envelope = terminal_envelope();
        validate_envelope(&envelope).expect("allowed workspace.context.show request");
        let admission = context
            .admit("renderer_built_node_terminal")
            .expect("terminal admission");
        let response = tauri::async_runtime::block_on(dispatch_terminal_request(
            descriptor_path,
            envelope.clone(),
            admission,
            Instant::now() + Duration::from_millis(MAX_DEADLINE_MS),
        ))
        .expect("built Node operation through the production Desktop adapter");
        assert_eq!(response["kind"], "response");
        assert_eq!(response["protocolVersion"], envelope["protocolVersion"]);
        assert_eq!(response["correlationId"], envelope["messageId"]);
        assert!(
            response["payload"]["ok"] == json!(true)
                || (response["payload"]["ok"] == json!(false)
                    && response["payload"]["error"]["code"] == json!("resource_not_found"))
        );
    }

    #[test]
    #[ignore = "requires an empty externally started disposable built Maia Node and MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR"]
    #[cfg(unix)]
    fn built_node_managed_reads_and_denials_use_production_adapter() {
        let descriptor_path = PathBuf::from(
            std::env::var_os("MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR")
                .expect("explicit disposable Node descriptor"),
        );
        assert!(descriptor_path.is_absolute());
        let context = DesktopNodeContext {
            descriptor_path: Some(descriptor_path.clone()),
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let base = json!({
            "expectedSessionRevision":"1", "projectId":"project_task220",
            "scopeId":"scope_task220", "sessionId":"session_task220",
            "systemPromptSha256":format!("sha256:{}", "a".repeat(64)),
            "toolCallId":"call_task220", "utterance":"qualification only"
        });
        let mut confirm = base.clone();
        confirm["confirmation"] = json!({"action":"turn.send", "commandId":"command_task220",
            "inputDigest":"a".repeat(64), "proof":"a".repeat(43), "sessionId":"session_task220"});
        // These are deliberately fabricated, syntactically valid inputs, never authority.
        // Missing context must deny both operations before any provider dispatch.
        let cases = [
            (
                "session.list",
                json!({"afterCursor":"0", "limit":10, "projectId":"project_task220"}),
                None,
            ),
            (
                "session.show",
                json!({"sessionId":"session_task220"}),
                Some("resource_not_found"),
            ),
            (
                "turn.show",
                json!({"turnId":"turn_task220"}),
                Some("resource_not_found"),
            ),
            ("voice.managed-turn.preview", base, Some("storage_conflict")),
            (
                "voice.managed-turn.confirm",
                confirm,
                Some("storage_conflict"),
            ),
            (
                "session.list",
                json!({"afterCursor":"0", "limit":10, "projectId":"project_task220"}),
                None,
            ),
        ];
        for (index, (method, parameters, error)) in cases.into_iter().enumerate() {
            let id = format!("task220_managed_{index}");
            let envelope = json!({"kind":"request", "messageId":id,
                "protocolVersion":"maia.protocol/v1alpha1",
                "payload":{"method":method, "parameters":parameters}});
            validate_envelope(&envelope).expect("strict native typed admission");
            let admission = context.admit(&id).expect("unique native admission");
            let response = tauri::async_runtime::block_on(dispatch_terminal_request(
                descriptor_path.clone(),
                envelope.clone(),
                admission,
                Instant::now() + Duration::from_millis(MAX_DEADLINE_MS),
            ))
            .expect("correlated Node wire response through production HTTP adapter");
            assert_eq!(response["kind"], "response");
            assert_eq!(response["protocolVersion"], envelope["protocolVersion"]);
            assert_eq!(response["correlationId"], envelope["messageId"]);
            if let Some(code) = error {
                assert_eq!(response["payload"]["ok"], false, "{method}: {response}");
                assert_eq!(
                    response["payload"]["error"]["code"], code,
                    "{method}: {response}"
                );
                assert!(response["payload"].get("result").is_none());
            } else {
                assert_eq!(response["payload"]["ok"], true, "{method}: {response}");
                assert_eq!(response["payload"]["result"]["method"], method);
                assert_eq!(response["payload"]["result"]["items"], json!([]));
                assert!(response["payload"]["result"].get("nextCursor").is_none());
            }
        }
    }

    #[cfg(unix)]
    fn read_http_request(stream: &mut std::net::TcpStream) -> (String, Vec<u8>) {
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .expect("request read timeout");
        let mut bytes = Vec::new();
        let header_end = loop {
            assert!(
                bytes.len() < 16 * 1024,
                "request headers exceeded fixture cap"
            );
            let mut chunk = [0_u8; 512];
            let read = stream.read(&mut chunk).expect("read request headers");
            assert!(read > 0, "request ended before headers");
            bytes.extend_from_slice(&chunk[..read]);
            if let Some(index) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                break index + 4;
            }
        };
        let headers = String::from_utf8(bytes[..header_end].to_vec()).expect("UTF-8 headers");
        let content_length = headers
            .lines()
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length: ")
                    .and_then(|value| value.parse::<usize>().ok())
            })
            .expect("content length");
        while bytes.len() - header_end < content_length {
            let mut chunk = [0_u8; 512];
            let read = stream.read(&mut chunk).expect("read request body");
            assert!(read > 0, "request ended before body");
            bytes.extend_from_slice(&chunk[..read]);
        }
        (
            headers,
            bytes[header_end..header_end + content_length].to_vec(),
        )
    }

    #[cfg(unix)]
    fn run_http_status_case<F>(
        status: u16,
        content_type: &str,
        declared_length: Option<usize>,
        body: Vec<u8>,
        inspect: F,
    ) -> Result<Value, BridgeError>
    where
        F: FnOnce(String, Vec<u8>, String) + Send + 'static,
    {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind HTTP fixture");
        let port = listener.local_addr().expect("fixture address").port();
        let fixture = node_api_fixture(port);
        let token = fixture.token.clone();
        let response_length = declared_length.unwrap_or(body.len());
        let content_type = content_type.to_owned();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept HTTP request");
            let (headers, request_body) = read_http_request(&mut stream);
            inspect(headers, request_body, token);
            write!(
                stream,
                "HTTP/1.1 {status} Test\r\nConnection: close\r\nContent-Type: {content_type}\r\nContent-Length: {response_length}\r\n\r\n"
            )
            .expect("write response headers");
            stream.write_all(&body).expect("write response body");
        });
        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let admission = context.admit("renderer_http_status").expect("admission");
        let result = tauri::async_runtime::block_on(exchange_node_status(
            &fixture.descriptor_path,
            &status_envelope(),
            &admission,
            Instant::now() + Duration::from_secs(2),
        ));
        server.join().expect("HTTP fixture join");
        remove_node_api_fixture(&fixture);
        result
    }

    #[cfg(unix)]
    fn write_http_response(
        stream: &mut std::net::TcpStream,
        status: u16,
        declared_length: usize,
        body: &[u8],
    ) {
        write!(
            stream,
            "HTTP/1.1 {status} Test\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {declared_length}\r\n\r\n"
        )
        .expect("write response headers");
        let _ = stream.write_all(body);
    }

    #[derive(Clone, Copy)]
    #[cfg(unix)]
    enum OperationReply {
        AuthenticationRejected,
        Drop,
        InvalidCorrelation,
        InvalidJson,
        Oversized,
        Stall,
        Truncated,
        ValidRejection,
        ValidSuccess,
    }

    #[cfg(unix)]
    fn run_terminal_http_case(
        reply: OperationReply,
        deadline: Duration,
    ) -> Result<Value, BridgeError> {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind terminal HTTP fixture");
        let port = listener.local_addr().expect("fixture address").port();
        let fixture = node_api_fixture(port);
        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let admission = context
            .admit("renderer_http_terminal")
            .expect("terminal admission");
        let active = admission.active().clone();
        let server_active = active.clone();
        let server = thread::spawn(move || {
            let (mut probe_stream, _) = listener.accept().expect("accept status preflight");
            let (headers, probe_body) = read_http_request(&mut probe_stream);
            assert_eq!(
                server_active.phase.load(Ordering::Acquire),
                REQUEST_PRE_DISPATCH
            );
            let probe: Value = serde_json::from_slice(&probe_body).expect("preflight JSON");
            assert_eq!(probe["payload"]["method"], "node.status");
            assert_ne!(probe["messageId"], terminal_envelope()["messageId"]);
            let lower = headers.to_ascii_lowercase();
            assert!(!lower.contains("origin:"));
            assert!(!lower.contains("cookie:"));
            assert!(!lower.contains("sec-fetch-"));
            let probe_id = probe["messageId"].as_str().expect("preflight message id");
            let probe_response =
                serde_json::to_vec(&status_success_for(probe_id, "instance_node_status_test"))
                    .expect("preflight response");
            write_http_response(
                &mut probe_stream,
                200,
                probe_response.len(),
                &probe_response,
            );

            let (mut operation_stream, _) = listener.accept().expect("accept operation");
            let (_, operation_body) = read_http_request(&mut operation_stream);
            assert_eq!(
                server_active.phase.load(Ordering::Acquire),
                REQUEST_DISPATCHED
            );
            assert_eq!(
                serde_json::from_slice::<Value>(&operation_body).expect("operation JSON"),
                terminal_envelope()
            );
            let success = serde_json::to_vec(&json!({
                "correlationId": "terminal_operation_http",
                "kind": "response",
                "messageId": "response_terminal_operation_http",
                "payload": { "ok": true, "result": { "bounded": true } },
                "protocolVersion": "maia.protocol/v1alpha1"
            }))
            .expect("operation success");
            let rejection = serde_json::to_vec(&json!({
                "correlationId": "terminal_operation_http",
                "kind": "response",
                "messageId": "response_terminal_rejection_http",
                "payload": {
                    "error": {
                        "code": "resource_not_found",
                        "message": "The resource was not found.",
                        "retryable": false
                    },
                    "ok": false
                },
                "protocolVersion": "maia.protocol/v1alpha1"
            }))
            .expect("operation rejection");
            match reply {
                OperationReply::AuthenticationRejected => {
                    let body = serde_json::to_vec(&json!({
                        "kind": "response",
                        "messageId": "response_terminal_auth_http",
                        "payload": {
                            "error": {
                                "code": "authentication_failed",
                                "message": "Authentication failed.",
                                "retryable": false
                            },
                            "ok": false
                        },
                        "protocolVersion": "maia.protocol/v1alpha1"
                    }))
                    .expect("authentication rejection");
                    write_http_response(&mut operation_stream, 401, body.len(), &body);
                }
                OperationReply::Drop => {}
                OperationReply::InvalidCorrelation => {
                    let mut value: Value = serde_json::from_slice(&success).expect("success JSON");
                    value["correlationId"] = json!("another_request");
                    let body = serde_json::to_vec(&value).expect("wrong correlation");
                    write_http_response(&mut operation_stream, 200, body.len(), &body);
                }
                OperationReply::InvalidJson => {
                    write_http_response(&mut operation_stream, 200, 1, b"{");
                }
                OperationReply::Oversized => {
                    write_http_response(&mut operation_stream, 200, MAX_FRAME_BYTES + 1, &[]);
                }
                OperationReply::Stall => {
                    thread::sleep(Duration::from_millis(250));
                }
                OperationReply::Truncated => {
                    write_http_response(&mut operation_stream, 200, 100, b"{}");
                }
                OperationReply::ValidRejection => {
                    write_http_response(&mut operation_stream, 404, rejection.len(), &rejection)
                }
                OperationReply::ValidSuccess => {
                    write_http_response(&mut operation_stream, 200, success.len(), &success);
                }
            }
        });
        let result = tauri::async_runtime::block_on(exchange_terminal_request(
            &fixture.descriptor_path,
            &terminal_envelope(),
            &admission,
            Instant::now() + deadline,
        ));
        server.join().expect("terminal HTTP fixture join");
        remove_node_api_fixture(&fixture);
        result
    }

    #[test]
    #[cfg(unix)]
    fn terminal_preflights_before_dispatch_and_accepts_only_correlated_protocol_outcomes() {
        for reply in [OperationReply::ValidSuccess, OperationReply::ValidRejection] {
            let response = run_terminal_http_case(reply, Duration::from_secs(2))
                .expect("valid correlated terminal outcome");
            assert_eq!(response["correlationId"], "terminal_operation_http");
        }
    }

    #[test]
    #[cfg(unix)]
    fn exact_uncorrelated_authentication_rejection_is_safe_and_typed() {
        assert_eq!(
            run_terminal_http_case(
                OperationReply::AuthenticationRejected,
                Duration::from_secs(2),
            )
            .expect_err("authentication rejection became a response")
            .reason,
            BridgeErrorReason::CredentialInvalid
        );
    }

    #[test]
    #[cfg(unix)]
    fn every_ambiguous_post_dispatch_terminal_failure_is_outcome_unknown() {
        for reply in [
            OperationReply::Drop,
            OperationReply::InvalidCorrelation,
            OperationReply::InvalidJson,
            OperationReply::Oversized,
            OperationReply::Stall,
            OperationReply::Truncated,
        ] {
            assert_eq!(
                run_terminal_http_case(reply, Duration::from_millis(150))
                    .expect_err("ambiguous outcome accepted")
                    .reason,
                BridgeErrorReason::OutcomeUnknown
            );
        }
    }

    #[test]
    #[cfg(unix)]
    fn descriptor_or_credential_rotation_after_preflight_prevents_dispatch() {
        use std::net::TcpListener;
        use std::os::unix::fs::PermissionsExt;

        for rotate_credential in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind rotation fixture");
            let port = listener.local_addr().expect("fixture address").port();
            let fixture = node_api_fixture(port);
            let descriptor_path = fixture.descriptor_path.clone();
            let root = fixture.root.clone();
            let server = thread::spawn(move || {
                let (mut stream, _) = listener.accept().expect("accept preflight");
                let (_, request_body) = read_http_request(&mut stream);
                let request: Value = serde_json::from_slice(&request_body).expect("preflight JSON");
                if rotate_credential {
                    fs::write(
                        root.join("auth.token"),
                        format!("{}\n", "b".repeat(TOKEN_BYTES)),
                    )
                    .expect("rotate credential");
                    fs::set_permissions(root.join("auth.token"), fs::Permissions::from_mode(0o600))
                        .expect("private rotated credential");
                } else {
                    let mut descriptor: Value = serde_json::from_slice(
                        &fs::read(&descriptor_path).expect("read descriptor"),
                    )
                    .expect("descriptor JSON");
                    descriptor["instanceId"] = json!("instance_restarted");
                    fs::write(
                        &descriptor_path,
                        serde_json::to_vec(&descriptor).expect("encode rotated descriptor"),
                    )
                    .expect("rotate descriptor");
                    fs::set_permissions(&descriptor_path, fs::Permissions::from_mode(0o600))
                        .expect("private rotated descriptor");
                }
                let response = serde_json::to_vec(&status_success_for(
                    request["messageId"].as_str().expect("preflight id"),
                    "instance_node_status_test",
                ))
                .expect("status response");
                write_http_response(&mut stream, 200, response.len(), &response);
            });
            let context = DesktopNodeContext {
                descriptor_path: None,
                requests: Arc::new(Mutex::new(RequestRegistry::default())),
            };
            let admission = context.admit("renderer_rotation").expect("admission");
            let error = tauri::async_runtime::block_on(exchange_terminal_request(
                &fixture.descriptor_path,
                &terminal_envelope(),
                &admission,
                Instant::now() + Duration::from_secs(2),
            ))
            .expect_err("rotation reached operation dispatch");
            assert_eq!(
                error.reason,
                if rotate_credential {
                    BridgeErrorReason::CredentialInvalid
                } else {
                    BridgeErrorReason::DiscoveryInvalid
                }
            );
            assert_eq!(
                admission.active().phase.load(Ordering::Acquire),
                REQUEST_PRE_DISPATCH
            );
            server.join().expect("rotation fixture join");
            remove_node_api_fixture(&fixture);
        }
    }

    #[test]
    #[cfg(unix)]
    fn node_api_descriptor_accepts_only_the_exact_default_loopback_contract() {
        let fixture = node_api_fixture(43_123);
        let descriptor = read_node_api_descriptor(&fixture.descriptor_path).expect("descriptor");
        assert_eq!(descriptor.endpoint.origin, "http://127.0.0.1:43123");
        fs::write(
            &fixture.descriptor_path,
            serde_json::to_vec(&json!({
                "controlEndpoint": { "address": "/tmp/control.sock", "transport": "unix" },
                "credentialPath": fixture.root.join("auth.token"),
                "descriptorVersion": 2,
                "endpoint": { "address": "/tmp/node.sock", "transport": "unix" },
                "instanceId": "instance_old_descriptor",
                "kind": "maia.node.connection",
                "lifecycle": "ready",
                "lifecycleOwner": "desktop",
                "pid": 123,
                "profile": "default",
                "protocolVersion": "maia.protocol/v1alpha1",
                "startedAt": "2026-09-04T00:00:00.000Z"
            }))
            .expect("encode old descriptor"),
        )
        .expect("write old descriptor");
        assert_eq!(
            read_node_api_descriptor(&fixture.descriptor_path)
                .expect_err("old descriptor accepted")
                .reason,
            BridgeErrorReason::DiscoveryInvalid
        );
        write_node_api_descriptor(&fixture.descriptor_path, &fixture.root, 43_123);
        for origin in [
            "http://localhost:43123",
            "http://0.0.0.0:43123",
            "http://[::1]:43123",
            "http://127.0.0.1:0",
            "http://127.0.0.1:65536",
            "http://127.0.0.1:43123/operations",
            "http://user@127.0.0.1:43123",
            "http://127.0.0.1:43123?profile=default",
            "http://127.0.0.1:43123#fragment",
            "https://127.0.0.1:43123",
        ] {
            let mut value: Value = serde_json::from_slice(
                &fs::read(&fixture.descriptor_path).expect("read descriptor fixture"),
            )
            .expect("parse descriptor fixture");
            value["endpoint"]["origin"] = Value::String(origin.to_owned());
            fs::write(
                &fixture.descriptor_path,
                serde_json::to_vec(&value).expect("encode invalid descriptor"),
            )
            .expect("replace descriptor fixture");
            assert_eq!(
                read_node_api_descriptor(&fixture.descriptor_path)
                    .expect_err("unsafe origin accepted")
                    .reason,
                BridgeErrorReason::DiscoveryInvalid,
                "accepted {origin}"
            );
            write_node_api_descriptor(&fixture.descriptor_path, &fixture.root, 43_123);
        }
        for (field, value) in [
            ("descriptorVersion", json!(2)),
            ("kind", json!("maia.node.connection")),
            ("lifecycle", json!("starting")),
            ("lifecycleOwner", json!("operator")),
            ("profile", json!("other")),
            ("protocolVersion", json!("maia.protocol/v2")),
            ("schemaVersion", json!("maia.node-api/v2")),
        ] {
            let mut descriptor: Value = serde_json::from_slice(
                &fs::read(&fixture.descriptor_path).expect("read descriptor fixture"),
            )
            .expect("parse descriptor fixture");
            descriptor[field] = value;
            fs::write(
                &fixture.descriptor_path,
                serde_json::to_vec(&descriptor).expect("encode invalid descriptor"),
            )
            .expect("replace descriptor fixture");
            assert_eq!(
                read_node_api_descriptor(&fixture.descriptor_path)
                    .expect_err("invalid descriptor accepted")
                    .reason,
                BridgeErrorReason::DiscoveryInvalid,
                "accepted {field}"
            );
            write_node_api_descriptor(&fixture.descriptor_path, &fixture.root, 43_123);
        }
        remove_node_api_fixture(&fixture);
    }

    #[test]
    fn node_status_errors_are_static_and_do_not_disclose_native_material() {
        let secret = "secret_bearer_material";
        let path = "/private/maia/connection.json";
        for error in [
            discovery_invalid(),
            status_transport_error(),
            status_response_invalid(),
            status_response_too_large(),
        ] {
            let serialized = serde_json::to_string(&error).expect("serialize bridge error");
            assert!(!serialized.contains(secret));
            assert!(!serialized.contains(path));
        }
    }

    #[test]
    #[cfg(unix)]
    fn node_status_posts_the_sdk_envelope_with_only_native_bearer_authority() {
        let records = Arc::new(Mutex::new(Vec::new()));
        SENSITIVE_WIPE_AUDIT.with(|audit| {
            *audit.borrow_mut() = Some(Arc::clone(&records));
        });
        let body = serde_json::to_vec(&status_success("instance_node_status_test"))
            .expect("encode status success");
        let response = run_http_status_case(
            200,
            "application/json",
            None,
            body,
            |headers, body, token| {
                assert!(headers.starts_with("POST /api/v1/operations HTTP/1.1\r\n"));
                let lower = headers.to_ascii_lowercase();
                assert!(lower.contains(&format!("authorization: bearer {}\r\n", token)));
                assert!(lower.contains("content-type: application/json\r\n"));
                assert!(!lower.contains("origin:"));
                assert!(!lower.contains("cookie:"));
                assert!(!lower.contains("sec-fetch-"));
                assert_eq!(
                    serde_json::from_slice::<Value>(&body).expect("request JSON"),
                    status_envelope()
                );
            },
        )
        .expect("node status HTTP response");
        SENSITIVE_WIPE_AUDIT.with(|audit| {
            *audit.borrow_mut() = None;
        });
        assert_eq!(response, status_success("instance_node_status_test"));
        let records = records.lock().expect("wipe audit");
        assert!(records.len() >= 3);
        assert!(records
            .iter()
            .all(|bytes| !bytes.is_empty() && bytes.iter().all(|byte| *byte == 0)));
    }

    #[test]
    #[cfg(unix)]
    fn node_status_rejects_identity_mismatch_and_negative_http_responses() {
        for (field, value) in [
            ("instanceId", json!("instance_other")),
            ("pid", json!(124)),
            ("profile", json!("other")),
            ("startedAt", json!("2026-09-04T00:00:01.000Z")),
            ("lifecycle", json!("draining")),
        ] {
            let mut mismatch = status_success("instance_node_status_test");
            mismatch["payload"]["result"][field] = value;
            assert_eq!(
                run_http_status_case(
                    200,
                    "application/json",
                    None,
                    serde_json::to_vec(&mismatch).expect("encode mismatched status"),
                    |_, _, _| {}
                )
                .expect_err("identity mismatch accepted")
                .reason,
                BridgeErrorReason::ResponseInvalid,
                "accepted {field}"
            );
        }
        let rejection = serde_json::to_vec(&json!({
            "kind": "response",
            "messageId": "response_node_status_rejected",
            "payload": {
                "error": {
                    "code": "authentication_failed",
                    "message": "Authentication failed.",
                    "retryable": false
                },
                "ok": false
            },
            "protocolVersion": "maia.protocol/v1alpha1"
        }))
        .expect("encode rejection");
        assert_eq!(
            run_http_status_case(401, "application/json", None, rejection, |_, _, _| {})
                .expect_err("authentication rejection became a status response")
                .reason,
            BridgeErrorReason::CredentialInvalid
        );
        for (status, content_type, length, body, reason) in [
            (
                401,
                "text/plain",
                None,
                b"denied".to_vec(),
                BridgeErrorReason::ResponseInvalid,
            ),
            (
                200,
                "application/json",
                None,
                b"{".to_vec(),
                BridgeErrorReason::ResponseInvalid,
            ),
            (
                200,
                "application/json",
                Some(MAX_STATUS_RESPONSE_BYTES + 1),
                b"x".to_vec(),
                BridgeErrorReason::BoundsExceeded,
            ),
            (
                200,
                "application/json",
                Some(128),
                b"{}".to_vec(),
                BridgeErrorReason::ResponseInvalid,
            ),
        ] {
            assert_eq!(
                run_http_status_case(status, content_type, length, body, |_, _, _| {})
                    .expect_err("invalid HTTP response accepted")
                    .reason,
                reason
            );
        }
    }

    #[test]
    #[cfg(unix)]
    fn node_status_cancellation_aborts_pre_dispatch_and_inflight_http() {
        use std::net::TcpListener;

        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let before = context.admit("renderer_status_before").expect("admission");
        before.active().cancel();
        assert_eq!(
            tauri::async_runtime::block_on(dispatch_node_status(
                PathBuf::from("/not/read"),
                status_envelope(),
                before,
                Instant::now() + Duration::from_secs(1),
            ))
            .expect_err("cancelled dispatch ran")
            .reason,
            BridgeErrorReason::CancelledBeforeDispatch
        );

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind cancellation fixture");
        let port = listener.local_addr().expect("fixture address").port();
        let fixture = node_api_fixture(port);
        let (accepted, accepted_rx) = mpsc::sync_channel(1);
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept cancelled HTTP request");
            let _ = read_http_request(&mut stream);
            accepted.send(()).expect("signal accepted request");
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .expect("peer close timeout");
            let mut closed = [0_u8; 1];
            assert_eq!(stream.read(&mut closed).expect("observe cancellation"), 0);
        });
        let admission = context
            .admit("renderer_status_inflight")
            .expect("admission");
        let active = admission.active().clone();
        let descriptor_path = fixture.descriptor_path.clone();
        let worker = thread::spawn(move || {
            tauri::async_runtime::block_on(dispatch_node_status(
                descriptor_path,
                status_envelope(),
                admission,
                Instant::now() + Duration::from_secs(2),
            ))
        });
        accepted_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("HTTP request accepted");
        active.cancel();
        assert_eq!(
            worker
                .join()
                .expect("cancelled worker join")
                .expect_err("cancelled request completed")
                .reason,
            BridgeErrorReason::TransportFailed
        );
        server.join().expect("cancel HTTP server join");
        remove_node_api_fixture(&fixture);
    }

    #[test]
    #[cfg(unix)]
    fn terminal_cancellation_after_operation_dispatch_is_outcome_unknown() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind cancellation fixture");
        let port = listener.local_addr().expect("fixture address").port();
        let fixture = node_api_fixture(port);
        let (dispatched, dispatched_rx) = mpsc::sync_channel(1);
        let server = thread::spawn(move || {
            let (mut probe_stream, _) = listener.accept().expect("accept preflight");
            let (_, probe_body) = read_http_request(&mut probe_stream);
            let probe: Value = serde_json::from_slice(&probe_body).expect("preflight JSON");
            let response = serde_json::to_vec(&status_success_for(
                probe["messageId"].as_str().expect("preflight id"),
                "instance_node_status_test",
            ))
            .expect("preflight response");
            write_http_response(&mut probe_stream, 200, response.len(), &response);

            let (mut operation_stream, _) = listener.accept().expect("accept operation");
            let _ = read_http_request(&mut operation_stream);
            dispatched.send(()).expect("signal operation dispatch");
            operation_stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .expect("peer close timeout");
            let mut closed = [0_u8; 1];
            assert_eq!(
                operation_stream
                    .read(&mut closed)
                    .expect("observe cancellation"),
                0
            );
        });
        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let admission = context
            .admit("renderer_terminal_cancel")
            .expect("terminal admission");
        let active = admission.active().clone();
        let descriptor_path = fixture.descriptor_path.clone();
        let worker = thread::spawn(move || {
            tauri::async_runtime::block_on(dispatch_terminal_request(
                descriptor_path,
                terminal_envelope(),
                admission,
                Instant::now() + Duration::from_secs(2),
            ))
        });
        dispatched_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("operation dispatched");
        active.cancel();
        assert_eq!(
            worker
                .join()
                .expect("cancelled worker join")
                .expect_err("cancelled terminal request completed")
                .reason,
            BridgeErrorReason::OutcomeUnknown
        );
        server.join().expect("terminal cancellation server join");
        remove_node_api_fixture(&fixture);
    }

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
            terminal_worker_failure(&after).reason,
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
            "voice.orchestrator.context.show",
            "voice.orchestrator.tool.call",
            "voice.pi.relay",
            "voice.pi.relay.preview",
            "voice.pi.relay.reconcile",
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
            "session.create",
            "session.start",
            "interaction.create",
            "interaction.cancel",
            "session.events.list",
            "turn.send",
            "turn.interrupt",
            "turn.list",
            "turn.create",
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
    fn presentation_surface_rejects_attached_authority_before_native_dispatch() {
        for (method, parameters) in [
            ("presentation.catalog.show", json!({})),
            (
                "presentation.workspace-directory.show",
                json!({
                    "catalogVersion":"maia.presentation.portfolio/v3",
                    "catalogDigest":"sha256:59860e3f18670e2692319fcc23b8c65cb38177aef85d8cfcdfd532d64d327824",
                    "viewId":"view_one","generation":0,"page":{"limit":20}
                }),
            ),
            (
                "presentation.project-list.show",
                json!({"catalogVersion":"maia.presentation.portfolio/v3", "catalogDigest":"sha256:59860e3f18670e2692319fcc23b8c65cb38177aef85d8cfcdfd532d64d327824", "viewId":"view_one","generation":0,"page":{"limit":20,"containerId":"container_one"}}),
            ),
            (
                "presentation.session-list.show",
                json!({"catalogVersion":"maia.presentation.portfolio/v3", "catalogDigest":"sha256:59860e3f18670e2692319fcc23b8c65cb38177aef85d8cfcdfd532d64d327824", "viewId":"view_one","generation":0,"page":{"limit":20,"projectId":"project_one","afterCursor":"0"},"target":{"containerId":"container_one","containerRevision":"1","projectId":"project_one","projectRevision":"1"}}),
            ),
        ] {
            let envelope = json!({"kind":"request","messageId":"request_presentation","payload":{"method":method,"parameters":parameters}});
            assert!(validate_envelope(&envelope).is_ok());
            let mut outer = envelope.clone();
            outer["invocation"] = json!({});
            assert!(validate_envelope(&outer).is_err());
            let mut payload = envelope.clone();
            payload["payload"]["invocation"] = json!({});
            assert!(validate_envelope(&payload).is_err());
            let mut authority = envelope.clone();
            authority["payload"]["parameters"]["actorId"] = json!("actor_fake");
            assert!(validate_envelope(&authority).is_err());
        }
    }

    #[test]
    fn interaction_surface_requires_exact_parameters_before_native_dispatch() {
        for (method, parameters) in [
            (
                "interaction.list",
                json!({"projectId":"project_01","sessionId":"session_01","limit":8}),
            ),
            (
                "interaction.show",
                json!({"interactionId":"interaction_01"}),
            ),
            (
                "interaction.respond",
                json!({"commandId":"command_01","interactionId":"interaction_01","expectedRevision":"1","answer":{"kind":"text","value":"Record only"}}),
            ),
        ] {
            let envelope = json!({"kind":"request","messageId":"request_interaction","payload":{"method":method,"parameters":parameters}});
            assert!(validate_envelope(&envelope).is_ok());
            for key in parameters.as_object().unwrap().keys() {
                let mut missing = envelope.clone();
                missing["payload"]["parameters"]
                    .as_object_mut()
                    .unwrap()
                    .remove(key);
                assert!(
                    validate_envelope(&missing).is_err(),
                    "missing {method} {key}"
                );
            }
            for key in [
                "actorId",
                "proof",
                "activationId",
                "wakeDisposition",
                "callback",
            ] {
                let mut extra = envelope.clone();
                extra["payload"]["parameters"][key] = json!("forbidden");
                assert!(validate_envelope(&extra).is_err(), "extra {method} {key}");
            }
            let mut attached = envelope.clone();
            attached["payload"]["invocation"] = json!({"credential":"forbidden"});
            assert!(validate_envelope(&attached).is_err());
        }
    }

    #[test]
    fn managed_turns_require_exact_typed_payloads() {
        let base = json!({
            "expectedSessionRevision":"1", "projectId":"project_1", "scopeId":"scope_1",
            "sessionId":"session_1", "systemPromptSha256":format!("sha256:{}", "a".repeat(64)),
            "toolCallId":"call_1", "utterance":"hello"
        });
        for method in ["voice.managed-turn.preview", "voice.managed-turn.confirm"] {
            let mut parameters = base.clone();
            if method.ends_with("confirm") {
                parameters["confirmation"] = json!({"action":"turn.send", "commandId":"command_1",
                    "inputDigest":"a".repeat(64), "proof":"a".repeat(43), "sessionId":"session_1"});
            }
            let envelope = json!({"kind":"request", "messageId":"message_1",
                "payload":{"method":method, "parameters":parameters}});
            assert!(validate_envelope(&envelope).is_ok());
            for key in parameters.as_object().unwrap().keys() {
                let mut missing = envelope.clone();
                missing["payload"]["parameters"]
                    .as_object_mut()
                    .unwrap()
                    .remove(key);
                assert!(validate_envelope(&missing).is_err(), "missing {key}");
            }
            for key in ["actor", "actorId", "credential", "workspaceId", "unknown"] {
                let mut extra = envelope.clone();
                extra["payload"]["parameters"][key] = json!("forbidden");
                assert!(validate_envelope(&extra).is_err(), "extra {key}");
            }
            for (key, value) in [
                ("expectedSessionRevision", "0"),
                ("expectedSessionRevision", "01"),
                ("expectedSessionRevision", "9223372036854775808"),
                ("utterance", "\0"),
                ("utterance", " "),
                ("systemPromptSha256", "wrong"),
                ("sessionId", "../secret"),
            ] {
                let mut invalid = envelope.clone();
                invalid["payload"]["parameters"][key] = json!(value);
                assert!(validate_envelope(&invalid).is_err(), "invalid {key}");
            }
            if method.ends_with("confirm") {
                let confirmation = parameters["confirmation"].as_object().unwrap();
                for key in confirmation.keys() {
                    let mut missing = envelope.clone();
                    missing["payload"]["parameters"]["confirmation"]
                        .as_object_mut()
                        .unwrap()
                        .remove(key);
                    assert!(validate_envelope(&missing).is_err());
                }
                let mut extra = envelope.clone();
                extra["payload"]["parameters"]["confirmation"]["actor"] = json!("forbidden");
                assert!(validate_envelope(&extra).is_err());
            }
        }
    }

    #[test]
    fn portfolio_reads_admit_only_exact_bounded_parameters() {
        for (method, parameters, accepted) in [
            ("container.list", json!({"limit":20}), true),
            (
                "container.list",
                json!({"limit":100,"afterCursor":"cursor_1"}),
                true,
            ),
            (
                "container.show",
                json!({"containerId":"container_1","limit":20}),
                true,
            ),
            (
                "container.show",
                json!({"containerId":"workspace_1","limit":20}),
                false,
            ),
            (
                "container.show",
                json!({"containerId":"container_","limit":20}),
                false,
            ),
            ("container.list", json!({"limit":0}), false),
            ("container.list", json!({"limit":101}), false),
            (
                "container.list",
                json!({"limit":20,"afterCursor":null}),
                false,
            ),
            (
                "container.list",
                json!({"limit":20,"afterCursor":"../secret"}),
                false,
            ),
            (
                "container.list",
                json!({"limit":20,"credential":"secret"}),
                false,
            ),
            (
                "container.show",
                json!({"containerId":"container_1","limit":20,"projectId":"project_1"}),
                false,
            ),
            ("container.create.confirm", json!({"limit":20}), false),
        ] {
            assert_eq!(
                valid_portfolio_read(&json!({"method":method,"parameters":parameters})),
                accepted,
                "{method}"
            );
        }
    }

    #[test]
    fn session_reads_admit_only_exact_bounded_parameters() {
        for (method, parameters, accepted) in [
            (
                "session.list",
                json!({"projectId":"project_1","afterCursor":"0","limit":100}),
                true,
            ),
            ("session.show", json!({"sessionId":"session_1"}), true),
            ("receipt.get", json!({"commandId":"command_1"}), true),
            ("receipt.get", json!({}), false),
            ("receipt.get", json!({"commandId":null}), false),
            ("receipt.get", json!({"commandId":"../secret"}), false),
            (
                "receipt.get",
                json!({"commandId":"command_1", "extra":true}),
                false,
            ),
            ("turn.show", json!({"turnId":"turn_1"}), true),
            ("turn.show", json!({}), false),
            ("turn.show", json!({"turnId":null}), false),
            ("turn.show", json!({"turnId":12}), false),
            ("turn.show", json!({"turnId":""}), false),
            ("turn.show", json!({"turnId":"../secret"}), false),
            (
                "turn.show",
                json!({"turnId":"x".repeat(MAX_REQUEST_ID_BYTES + 1)}),
                false,
            ),
            (
                "turn.show",
                json!({"turnId":"turn_1","sessionId":"session_1"}),
                false,
            ),
            (
                "turn.show",
                json!({"turnId":"turn_1","confirmation":{}}),
                false,
            ),
            (
                "turn.show",
                json!({"turnId":"turn_1","credential":"secret"}),
                false,
            ),
            (
                "session.show",
                json!({"sessionId":"session_1","workspaceId":"workspace_1"}),
                false,
            ),
            ("session.show", json!({"sessionId":"../secret"}), false),
            (
                "session.list",
                json!({"projectId":"project_1","afterCursor":"01","limit":1}),
                false,
            ),
            (
                "session.list",
                json!({"projectId":"project_1","afterCursor":"9223372036854775808","limit":1}),
                false,
            ),
            (
                "session.list",
                json!({"projectId":"project_1","afterCursor":"0","limit":101}),
                false,
            ),
            (
                "session.list",
                json!({"projectId":"project_1","afterCursor":"0","limit":0}),
                false,
            ),
            (
                "session.list",
                json!({"projectId":"project_1","afterCursor":"0","limit":1,"credential":"forbidden"}),
                false,
            ),
        ] {
            let envelope = json!({
                "kind":"request", "messageId":"session_read_1",
                "protocolVersion":"maia.protocol/v1alpha1",
                "payload":{"method":method,"parameters":parameters}
            });
            assert_eq!(validate_envelope(&envelope).is_ok(), accepted);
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
}
