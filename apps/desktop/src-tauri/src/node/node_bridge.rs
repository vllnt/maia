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

use crate::dialogs::native_confirmation::{
    confirmation_prompt, ConfirmationSurface, NativeConfirmationGate, WindowConfirmationSurface,
};
use crate::node::node_methods::{
    desktop_method_risk, is_loopback_base_url, local_node_only, requires_native_confirmation,
    DesktopRisk,
};
use crate::node::node_remote::{resolve_remote, NodeTarget, RemoteNodes, RemoteTarget};
use crate::profile::profile_setting::{choose_profile, valid_profile_name};
use crate::shell::renderer_origin::is_trusted_renderer_window;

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

/// Active requests per Node, so a slow remote Node cannot starve the local one.
const MAX_ACTIVE_REQUESTS: usize = 4;
/// Active requests across every Node.
const MAX_TOTAL_ACTIVE_REQUESTS: usize = 16;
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
/// Long enough for a bounded `turn.wait`; it starts after any native approval.
const MAX_NODE_REQUEST_DEADLINE_MS: u64 = 30_000;
const MAX_REQUEST_NESTING: usize = 16;
const PROTOCOL_VERSION: &str = "maia.protocol/v1alpha1";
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

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BridgeErrorReason {
    BoundsExceeded,
    CancelledBeforeDispatch,
    ConfirmationDeclined,
    ConfirmationUnavailable,
    CredentialInvalid,
    DeadlineBeforeDispatch,
    DiscoveryInvalid,
    NodeConnecting,
    NodeUnreachable,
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
    pub(crate) reason: BridgeErrorReason,
    message: &'static str,
    /// Bounded plain text such as the last line ssh printed; never native material.
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

impl BridgeError {
    pub(crate) fn new(reason: BridgeErrorReason, message: &'static str) -> Self {
        Self {
            reason,
            message,
            detail: None,
        }
    }

    pub(crate) fn with_detail(
        reason: BridgeErrorReason,
        message: &'static str,
        detail: String,
    ) -> Self {
        Self {
            reason,
            message,
            detail: Some(detail),
        }
    }

    #[cfg(test)]
    pub(crate) fn detail(&self) -> Option<&str> {
        self.detail.as_deref()
    }
}

type CancelAction = Arc<dyn Fn() + Send + Sync>;

#[derive(Clone)]
pub(crate) struct ActiveRequest {
    phase: Arc<AtomicU8>,
    abort: Arc<Mutex<Option<CancelAction>>>,
}

pub(crate) struct AdmittedRequest {
    active: ActiveRequest,
    /// The Node it addresses; each Node has its own active request bound.
    node: String,
    request_id: String,
    requests: Arc<Mutex<RequestRegistry>>,
}

impl AdmittedRequest {
    pub(crate) fn active(&self) -> &ActiveRequest {
        &self.active
    }

    pub(crate) fn begin_dispatch(&self) -> Result<(), BridgeError> {
        let mut registry = self.requests.lock().map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::TransportFailed,
                "The node bridge dispatch state is unavailable.",
            )
        })?;
        let pending = registry
            .pending
            .get(&self.request_id)
            .filter(|pending| pending.is_same(&self.active))
            .cloned()
            .ok_or_else(|| transport_error(false))?;
        self.active.ensure_before_dispatch()?;
        if registry.node_active(&self.node) >= MAX_ACTIVE_REQUESTS
            || registry.active.len() >= MAX_TOTAL_ACTIVE_REQUESTS
        {
            return Err(BridgeError::new(
                BridgeErrorReason::Saturated,
                "The node bridge reached its active request bound.",
            ));
        }
        self.active.begin_dispatch()?;
        registry.pending.remove(&self.request_id);
        registry.active.insert(self.request_id.clone(), pending);
        registry
            .active_nodes
            .insert(self.request_id.clone(), self.node.clone());
        Ok(())
    }
}

impl Drop for AdmittedRequest {
    fn drop(&mut self) {
        if let Ok(mut registry) = self.requests.lock() {
            registry.active.remove(&self.request_id);
            registry.active_nodes.remove(&self.request_id);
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

    pub(crate) fn register_abort(&self, abort: CancelAction) -> Result<(), BridgeError> {
        let mut registered = self.abort.lock().map_err(|_| status_transport_error())?;
        if self.phase.load(Ordering::Acquire) != REQUEST_PRE_DISPATCH {
            abort();
            return Err(status_cancellation(self));
        }
        *registered = Some(abort);
        Ok(())
    }

    pub(crate) fn clear_abort(&self) {
        if let Ok(mut registered) = self.abort.lock() {
            *registered = None;
        }
    }

    pub(crate) fn ensure_before_dispatch(&self) -> Result<(), BridgeError> {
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
    active_nodes: HashMap<String, String>,
    pending: HashMap<String, ActiveRequest>,
    cancel_fenced: bool,
    cancelled_before_admission: HashSet<String>,
    completed: VecDeque<String>,
}

impl RequestRegistry {
    fn node_active(&self, node: &str) -> usize {
        self.active_nodes
            .values()
            .filter(|active| *active == node)
            .count()
    }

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

    /// A request refused before admission is finished, unless its identifier
    /// belongs to one still running. A cancel that raced ahead of the refusal
    /// is spent, and a later one finds the request completed, so neither
    /// leaves a marker that would one day fence the bridge.
    fn settle_refused(&mut self, request_id: &str) {
        if self.active.contains_key(request_id) || self.pending.contains_key(request_id) {
            return;
        }
        self.cancelled_before_admission.remove(request_id);
        if !self.was_completed(request_id) {
            self.remember_completed(request_id);
        }
    }
}

/// The local Node profile this Desktop process serves, chosen once at launch.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DesktopNodeProfile {
    /// The validated profile name, or `None` when `MAIA_PROFILE` is invalid.
    pub(crate) name: Option<String>,
    pub(crate) descriptor_path: Option<PathBuf>,
}

impl DesktopNodeProfile {
    /// `MAIA_PROFILE`, the setting the CLI reads, selects a named profile; the
    /// default is the release channel's profile (`fallback`). A still-set
    /// `MAIA_DESKTOP_PROFILE` is ignored with one warning.
    pub fn resolve(fallback: &str) -> Self {
        let choice = choose_profile(|name| env::var_os(name), fallback);
        if let Some(warning) = choice.warning {
            eprintln!("{warning}");
        }
        let descriptor_path = choice.name.as_deref().and_then(descriptor_path_for_profile);
        Self {
            name: choice.name,
            descriptor_path,
        }
    }
}

pub struct DesktopNodeContext {
    descriptor_path: Option<PathBuf>,
    requests: Arc<Mutex<RequestRegistry>>,
}

impl DesktopNodeContext {
    pub fn new(profile: &DesktopNodeProfile) -> Self {
        Self {
            descriptor_path: profile.descriptor_path.clone(),
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        }
    }

    #[cfg(test)]
    pub fn discover() -> Self {
        Self::new(&DesktopNodeProfile::resolve(
            crate::profile::profile_setting::DEFAULT_PROFILE,
        ))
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
        self.admit_for(request_id, &NodeTarget::Local.key())
    }

    fn admit_for(&self, request_id: &str, node: &str) -> Result<AdmittedRequest, BridgeError> {
        let mut registry = self.requests.lock().map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::TransportFailed,
                "The node bridge admission state is unavailable.",
            )
        })?;
        if registry.cancel_fenced {
            return Err(cancelled_before_dispatch());
        }
        if registry.cancelled_before_admission.remove(request_id) {
            registry.remember_completed(request_id);
            return Err(cancelled_before_dispatch());
        }
        if registry.node_active(node) >= MAX_ACTIVE_REQUESTS
            || registry.active.len() >= MAX_TOTAL_ACTIVE_REQUESTS
            || registry.pending.len() >= MAX_CONNECTING_REQUESTS
        {
            registry.settle_refused(request_id);
            return Err(BridgeError::new(
                BridgeErrorReason::Saturated,
                "The node bridge reached its concurrency bound.",
            ));
        }
        if registry.active.contains_key(request_id)
            || registry.pending.contains_key(request_id)
            || registry.was_completed(request_id)
        {
            return Err(BridgeError::new(
                BridgeErrorReason::RequestDenied,
                "The node bridge request identifier was already registered.",
            ));
        }
        let request = ActiveRequest::new();
        registry
            .pending
            .insert(request_id.to_owned(), request.clone());
        Ok(AdmittedRequest {
            active: request,
            node: node.to_owned(),
            request_id: request_id.to_owned(),
            requests: Arc::clone(&self.requests),
        })
    }

    pub(crate) fn cancel(&self, request_id: &str) -> Result<bool, BridgeError> {
        let mut registry = self.requests.lock().map_err(|_| {
            BridgeError::new(
                BridgeErrorReason::TransportFailed,
                "The node bridge cancellation state is unavailable.",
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

    fn settle_refused(&self, request_id: &str) {
        if let Ok(mut registry) = self.requests.lock() {
            registry.settle_refused(request_id);
        }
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

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn node_request(
    window: WebviewWindow,
    state: State<'_, DesktopNodeContext>,
    confirmations: State<'_, NativeConfirmationGate>,
    remotes: State<'_, RemoteNodes>,
    request_id: String,
    envelope: Value,
    deadline_ms: u64,
    target: Option<String>,
) -> Result<Value, BridgeError> {
    validate_window(&window)?;
    let surface = WindowConfirmationSurface { window };
    let request = NodeRequest {
        deadline_ms,
        envelope,
        request_id: &request_id,
        target: target.as_deref(),
    };
    request_node(&state, &confirmations, &remotes, &surface, request).await
}

#[tauri::command]
pub fn node_cancel(
    window: WebviewWindow,
    state: State<'_, DesktopNodeContext>,
    confirmations: State<'_, NativeConfirmationGate>,
    request_id: String,
) -> Result<bool, BridgeError> {
    validate_window(&window)?;
    validate_request_id(&request_id)?;
    let cancelled = state.cancel(&request_id)?;
    confirmations.dismiss(&WindowConfirmationSurface { window }, &request_id);
    Ok(cancelled)
}

/// One renderer request: the envelope, its bound and the Node it addresses.
struct NodeRequest<'a> {
    deadline_ms: u64,
    envelope: Value,
    request_id: &'a str,
    target: Option<&'a str>,
}

/// The sheet's name for the local Node.
const LOCAL_NODE_LABEL: &str = "this computer (its local Maia Node)";

/// Validates, natively confirms when the method's risk requires it, then
/// dispatches exactly the envelope that was shown to exactly the Node that
/// was shown. A remote Node comes from the local Node's registry, never from
/// renderer text.
async fn request_node(
    context: &DesktopNodeContext,
    confirmations: &NativeConfirmationGate,
    remotes: &RemoteNodes,
    surface: &dyn ConfirmationSurface,
    request: NodeRequest<'_>,
) -> Result<Value, BridgeError> {
    let NodeRequest {
        deadline_ms,
        envelope,
        request_id,
        target,
    } = request;
    validate_request_id(request_id)?;
    let (risk, target, descriptor_path) =
        check_before_admission(context, &envelope, target, deadline_ms)
            .inspect_err(|_| context.settle_refused(request_id))?;
    let admission = context.admit_for(request_id, &target.key())?;
    let remote = match &target {
        NodeTarget::Local => None,
        NodeTarget::Remote(name) => Some(resolve_target(remotes, &descriptor_path, name).await?),
    };
    let confirmation_node = remote
        .as_ref()
        .map_or_else(|| "local".to_owned(), RemoteTarget::confirmation_key);
    let method = envelope["payload"]["method"].as_str().unwrap_or_default();
    if requires_native_confirmation(method, risk) {
        let parameters = &envelope["payload"]["parameters"];
        let preview = confirmations.remembered_preview(&confirmation_node, parameters);
        let node = remote
            .as_ref()
            .map_or_else(|| LOCAL_NODE_LABEL.to_owned(), RemoteTarget::label);
        let mut prompt = confirmation_prompt(method, risk, parameters, preview.as_ref(), &node);
        if method == "approval.respond" {
            // A person decides only on a request this renderer read from the Node.
            let request = confirmations
                .approval_request(&confirmation_node, parameters)
                .ok_or_else(|| {
                    BridgeError::new(
                        BridgeErrorReason::RequestDenied,
                        "Show the approval with approval.show before answering it.",
                    )
                })?;
            prompt.summary = format!("{request}\n{}", prompt.summary);
        }
        confirmations.confirm(surface, request_id, prompt).await?;
        admission.active().ensure_before_dispatch()?;
        // The approval names one registration; a changed one is not it.
        if let Some(shown) = &remote {
            if resolve_target(remotes, &descriptor_path, &shown.name).await? != *shown {
                return Err(BridgeError::new(
                    BridgeErrorReason::RequestDenied,
                    "The remote Node changed after the confirmation; nothing was sent.",
                ));
            }
        }
    }
    // The deadline starts after any native approval.
    let deadline = Instant::now()
        .checked_add(Duration::from_millis(deadline_ms))
        .ok_or_else(|| {
            BridgeError::new(
                BridgeErrorReason::BoundsExceeded,
                "The node bridge deadline could not be represented.",
            )
        })?;
    let is_preview = method.ends_with(".preview");
    let is_approval_show = method == "approval.show";
    let response = match remote {
        None => dispatch_node_request(descriptor_path, envelope, admission, deadline).await?,
        Some(target) => {
            remotes
                .dispatch(target, envelope, admission, deadline)
                .await?
        }
    };
    if is_preview {
        confirmations.remember_preview(&confirmation_node, &response);
    }
    if is_approval_show {
        confirmations.remember_approval(&confirmation_node, &response);
    }
    Ok(response)
}

/// The checks a request passes before it holds an admission slot: the
/// envelope and its reviewed risk, the target, the deadline and the platform.
fn check_before_admission(
    context: &DesktopNodeContext,
    envelope: &Value,
    target: Option<&str>,
    deadline_ms: u64,
) -> Result<(DesktopRisk, NodeTarget, PathBuf), BridgeError> {
    let risk = validate_envelope(envelope)?;
    let target = NodeTarget::parse(target)?;
    let method = envelope["payload"]["method"].as_str().unwrap_or_default();
    if local_node_only(method) && matches!(target, NodeTarget::Remote(_)) {
        return Err(BridgeError::new(
            BridgeErrorReason::RequestDenied,
            if method == "connection.gateway.create" {
                "A gateway is added on its Node's own machine: open Maia there, or run maia login gateway on that machine."
            } else {
                "A secret is set on its Node's own machine: open Maia there, or run maia secret set on that machine."
            },
        ));
    }
    if method == "connection.gateway.create"
        && !envelope["payload"]["parameters"]["baseUrl"]
            .as_str()
            .is_some_and(is_loopback_base_url)
    {
        return Err(BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The Desktop adds a gateway at a loopback base URL on the Node's machine only. Add a remote gateway with 'maia login gateway' on the Node's machine.",
        ));
    }
    if deadline_ms == 0 || deadline_ms > MAX_NODE_REQUEST_DEADLINE_MS {
        return Err(BridgeError::new(
            BridgeErrorReason::BoundsExceeded,
            "The node bridge deadline is outside its bound.",
        ));
    }
    let descriptor_path = context.descriptor_path.clone().ok_or_else(|| {
        BridgeError::new(
            BridgeErrorReason::PlatformUnsupported,
            "The node bridge is unsupported on this platform.",
        )
    })?;
    Ok((risk, target, descriptor_path))
}

/// The registered remote Node; a Node the registry no longer offers loses
/// its bridge.
async fn resolve_target(
    remotes: &RemoteNodes,
    descriptor_path: &Path,
    name: &str,
) -> Result<RemoteTarget, BridgeError> {
    let resolved = resolve_remote(descriptor_path, name).await;
    if resolved
        .as_ref()
        .is_err_and(|error| error.reason == BridgeErrorReason::NodeUnreachable)
    {
        remotes.release(name);
    }
    resolved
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
    request_status(&state, &request_id, envelope, deadline_ms).await
}

/// One renderer status probe: a refusal before admission settles its
/// identifier, as `request_node` does.
async fn request_status(
    context: &DesktopNodeContext,
    request_id: &str,
    envelope: Value,
    deadline_ms: u64,
) -> Result<Value, BridgeError> {
    validate_request_id(request_id)?;
    let (descriptor_path, deadline) =
        check_status_before_admission(context, &envelope, deadline_ms)
            .inspect_err(|_| context.settle_refused(request_id))?;
    dispatch_node_status(
        descriptor_path,
        envelope,
        context.admit(request_id)?,
        deadline,
    )
    .await
}

/// The checks a status probe passes before it holds an admission slot.
fn check_status_before_admission(
    context: &DesktopNodeContext,
    envelope: &Value,
    deadline_ms: u64,
) -> Result<(PathBuf, Instant), BridgeError> {
    validate_status_envelope(envelope)?;
    if deadline_ms == 0 || deadline_ms > MAX_DEADLINE_MS {
        return Err(BridgeError::new(
            BridgeErrorReason::BoundsExceeded,
            "The node status bridge deadline is outside its bound.",
        ));
    }
    let descriptor_path = context.descriptor_path.clone().ok_or_else(|| {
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
    Ok((descriptor_path, deadline))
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
            "The node bridge denied this window or origin.",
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
            "The node bridge request identifier is invalid.",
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

async fn dispatch_node_request(
    descriptor_path: PathBuf,
    envelope: Value,
    admission: AdmittedRequest,
    deadline: Instant,
) -> Result<Value, BridgeError> {
    let active = admission.active().clone();
    let (start, mut started) = tauri::async_runtime::channel(1);
    let worker = tauri::async_runtime::spawn(async move {
        started.recv().await.ok_or_else(status_transport_error)?;
        exchange_node_request(&descriptor_path, &envelope, &admission, deadline).await
    });
    let abort_handle = worker.inner().abort_handle();
    active.register_abort(Arc::new(move || abort_handle.abort()))?;
    if start.send(()).await.is_err() {
        active.clear_abort();
        return Err(status_transport_error());
    }
    let joined = worker.await;
    active.clear_abort();
    joined.map_err(|_| node_worker_failure(&active))?
}

async fn exchange_node_request(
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

/// A ready Node's identity, proven by an authenticated `node.status` that
/// matches its private connection descriptor.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ReadyNode {
    pub(crate) instance_id: String,
    pub(crate) pid: u32,
    pub(crate) profile: String,
}

/// Probes the profile's descriptor and Node without renderer involvement.
pub(crate) async fn probe_ready_node(descriptor_path: &Path) -> Result<ReadyNode, BridgeError> {
    let snapshot = read_node_api_snapshot(descriptor_path)?;
    let client = build_node_api_client()?;
    let probe = serde_json::json!({
        "kind": "request",
        "messageId": "desktop_lifecycle_probe",
        "payload": { "method": "node.status", "parameters": {} },
        "protocolVersion": PROTOCOL_VERSION
    });
    let deadline = Instant::now() + Duration::from_millis(MAX_DEADLINE_MS);
    let response = send_node_api_http_request(
        &client,
        &snapshot,
        &probe,
        &ActiveRequest::new(),
        deadline,
        HttpRequestPhase::Status,
        MAX_STATUS_RESPONSE_BYTES,
    )
    .await?;
    validate_status_result(&response, &probe, &snapshot.descriptor)?;
    Ok(ReadyNode {
        instance_id: snapshot.descriptor.instance_id.clone(),
        pid: snapshot.descriptor.pid,
        profile: snapshot.descriptor.profile.clone(),
    })
}

/// A native, parameterless read of the local Node with its own credential;
/// the renderer never supplies it and never sees the credential. The Node
/// must first prove it is the one the private descriptor names, because the
/// answer (the remote Node registry) decides where ssh connects.
pub(crate) async fn read_local_node(
    descriptor_path: &Path,
    message_id: &str,
    method: &str,
) -> Result<Value, BridgeError> {
    let snapshot = read_node_api_snapshot(descriptor_path)?;
    let client = build_node_api_client()?;
    let deadline = Instant::now() + Duration::from_millis(MAX_DEADLINE_MS);
    let probe = serde_json::json!({
        "kind": "request",
        "messageId": "desktop_registry_preflight",
        "payload": { "method": "node.status", "parameters": {} },
        "protocolVersion": PROTOCOL_VERSION
    });
    let status = send_node_api_http_request(
        &client,
        &snapshot,
        &probe,
        &ActiveRequest::new(),
        deadline,
        HttpRequestPhase::Status,
        MAX_STATUS_RESPONSE_BYTES,
    )
    .await?;
    validate_status_result(&status, &probe, &snapshot.descriptor)?;
    let request = serde_json::json!({
        "kind": "request",
        "messageId": message_id,
        "payload": { "method": method, "parameters": {} },
        "protocolVersion": PROTOCOL_VERSION
    });
    send_node_api_http_request(
        &client,
        &snapshot,
        &request,
        &ActiveRequest::new(),
        deadline,
        HttpRequestPhase::Status,
        MAX_FRAME_BYTES,
    )
    .await
}

fn status_preflight_envelope(envelope: &Value) -> Result<Value, BridgeError> {
    let actual_id = envelope
        .get("messageId")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            BridgeError::new(
                BridgeErrorReason::RequestDenied,
                "The node bridge request identifier is invalid.",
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
    match (status, uncorrelated_rejection(response)) {
        (401, Some(("authentication_failed", _, _))) => {
            return Err(BridgeError::new(
                BridgeErrorReason::CredentialInvalid,
                "The local Maia credential was rejected.",
            ));
        }
        (400, Some(("frame_invalid", _, _))) => {
            return Err(BridgeError::new(
                BridgeErrorReason::RequestDenied,
                "The local Maia Node refused the request frame before dispatch.",
            ));
        }
        // The Node always marks its connection limit retryable.
        (429, Some(("saturated", Some("admission"), true))) => {
            return Err(BridgeError::new(
                BridgeErrorReason::Saturated,
                "The local Maia Node refused the request at its connection limit.",
            ));
        }
        _ => {}
    }
    let status_matches = match correlated_response_ok(response, request) {
        Some(true) => status == 200,
        Some(false) => (400..=599).contains(&status),
        None => false,
    };
    if !status_matches {
        return Err(http_response_invalid(phase));
    }
    Ok(())
}

/// Whether `response` is the exact protocol answer to `request`: `Some(true)`
/// for a success, `Some(false)` for a protocol rejection, `None` otherwise.
pub(crate) fn correlated_response_ok(response: &Value, request: &Value) -> Option<bool> {
    let object = response.as_object()?;
    let payload = object.get("payload").and_then(Value::as_object)?;
    let expected_correlation = request.get("messageId").and_then(Value::as_str)?;
    let common_valid = object.len() == 5
        && object.get("kind").and_then(Value::as_str) == Some("response")
        && object.get("protocolVersion").and_then(Value::as_str) == Some("maia.protocol/v1alpha1")
        && object
            .get("messageId")
            .and_then(Value::as_str)
            .is_some_and(valid_protocol_identifier)
        && object.get("correlationId").and_then(Value::as_str) == Some(expected_correlation);
    let success = payload.len() == 2
        && payload.get("ok").and_then(Value::as_bool) == Some(true)
        && payload.contains_key("result");
    let rejection = payload.len() == 2
        && payload.get("ok").and_then(Value::as_bool) == Some(false)
        && payload
            .get("error")
            .and_then(Value::as_object)
            .is_some_and(valid_protocol_error);
    (common_valid && (success || rejection)).then_some(success)
}

/// The exact protocol error: `code`, `message` and `retryable`, plus what a
/// `saturated` refusal says is full and, for the host, the resource it is
/// short of. The protocol's error schema owns these rules.
fn valid_protocol_error(error: &serde_json::Map<String, Value>) -> bool {
    let code = error.get("code").and_then(Value::as_str);
    let saturation = error.get("saturation").map(Value::as_str);
    let resource = error.get("resource").map(Value::as_str);
    let saturation_valid = saturation.is_none_or(|kind| {
        code == Some("saturated") && matches!(kind, Some("admission" | "account" | "host" | "node"))
    });
    let resource_valid = resource.is_none_or(|name| {
        saturation == Some(Some("host")) && matches!(name, Some("cpu" | "disk" | "memory"))
    });
    let host_names_resource = saturation != Some(Some("host")) || resource.is_some();
    error.len() == 3 + usize::from(saturation.is_some()) + usize::from(resource.is_some())
        && code.is_some_and(valid_protocol_identifier)
        && error.get("message").and_then(Value::as_str).is_some()
        && error.get("retryable").and_then(Value::as_bool).is_some()
        && saturation_valid
        && resource_valid
        && host_names_resource
}

/// The error code, saturation kind and `retryable` of an exact protocol
/// rejection that names no correlation. The Node answers so only before it
/// trusts the frame: a rejected credential, a frame it could not read, or a
/// connection past its limit, so nothing was dispatched.
fn uncorrelated_rejection(response: &Value) -> Option<(&str, Option<&str>, bool)> {
    let object = response.as_object()?;
    let payload = object.get("payload").and_then(Value::as_object)?;
    let error = payload.get("error").and_then(Value::as_object)?;
    // Exactly these four keys, so no `correlationId`.
    let exact = object.len() == 4
        && object.get("kind").and_then(Value::as_str) == Some("response")
        && object.get("protocolVersion").and_then(Value::as_str) == Some("maia.protocol/v1alpha1")
        && object
            .get("messageId")
            .and_then(Value::as_str)
            .is_some_and(valid_protocol_identifier)
        && payload.len() == 2
        && payload.get("ok").and_then(Value::as_bool) == Some(false)
        && valid_protocol_error(error);
    let code = error.get("code").and_then(Value::as_str)?;
    exact.then(|| {
        (
            code,
            error.get("saturation").and_then(Value::as_str),
            error.get("retryable").and_then(Value::as_bool) == Some(true),
        )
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

fn node_worker_failure(active: &ActiveRequest) -> BridgeError {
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
            "The node bridge deadline expired before dispatch.",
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
        "The node bridge request was cancelled before dispatch.",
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

pub(crate) fn outcome_unknown() -> BridgeError {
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

/// Rejects a renderer envelope unless it has the exact SDK request shape, a
/// reviewed method and bounded content; returns the method's risk class. The
/// Node strictly decodes the parameters and owns their validation.
fn validate_envelope(envelope: &Value) -> Result<DesktopRisk, BridgeError> {
    let bytes = serde_json::to_vec(envelope).map_err(|_| {
        BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The node bridge request could not be encoded.",
        )
    })?;
    if bytes.len() > MAX_RENDERER_REQUEST_BYTES {
        return Err(BridgeError::new(
            BridgeErrorReason::BoundsExceeded,
            "The node bridge request exceeds its byte bound.",
        ));
    }
    if !within_nesting_bound(envelope, 0) {
        return Err(BridgeError::new(
            BridgeErrorReason::BoundsExceeded,
            "The node bridge request exceeds its nesting bound.",
        ));
    }
    let denied = || {
        BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The renderer local-node bridge permits only exact reviewed requests.",
        )
    };
    let object = envelope.as_object().ok_or_else(denied)?;
    let payload = object
        .get("payload")
        .and_then(Value::as_object)
        .ok_or_else(denied)?;
    let exact_envelope = object.len() == 4
        && object.get("kind").and_then(Value::as_str) == Some("request")
        && object.get("protocolVersion").and_then(Value::as_str) == Some(PROTOCOL_VERSION)
        && object
            .get("messageId")
            .and_then(Value::as_str)
            .is_some_and(valid_protocol_identifier)
        && payload.len() == 2
        && payload.get("parameters").is_some_and(Value::is_object);
    if !exact_envelope || contains_invocation_key(envelope) {
        return Err(denied());
    }
    let method = payload.get("method").and_then(Value::as_str);
    // Only the SDK's supervised resume path may send a parent claim (D-236);
    // the page never runs it, so a claim from the page is refused, not sent.
    if method == Some("session.resume")
        && payload["parameters"]
            .as_object()
            .is_some_and(|parameters| parameters.contains_key("parent"))
    {
        return Err(BridgeError::new(
            BridgeErrorReason::RequestDenied,
            "The renderer may not send a parent claim with session.resume.",
        ));
    }
    method.and_then(desktop_method_risk).ok_or_else(denied)
}

fn within_nesting_bound(value: &Value, depth: usize) -> bool {
    if depth > MAX_REQUEST_NESTING {
        return false;
    }
    match value {
        Value::Array(items) => items
            .iter()
            .all(|item| within_nesting_bound(item, depth + 1)),
        Value::Object(map) => map
            .values()
            .all(|item| within_nesting_bound(item, depth + 1)),
        _ => true,
    }
}

/// The renderer may never attach invocation authority anywhere in a request.
fn contains_invocation_key(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().any(contains_invocation_key),
        Value::Object(map) => map
            .iter()
            .any(|(key, item)| key == "invocation" || contains_invocation_key(item)),
        _ => false,
    }
}

pub(crate) fn remaining(deadline: Instant, dispatched: bool) -> Result<Duration, BridgeError> {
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
                    "The node bridge deadline expired after dispatch; the outcome is unknown."
                } else {
                    "The node bridge deadline expired before dispatch."
                },
            )
        })
}

/// The Node's private runtime directory name for a profile of this user.
#[cfg(unix)]
fn profile_directory_name(profile: &str) -> String {
    let uid = unsafe { libc::geteuid() };
    Sha256::digest(format!("{uid}:{profile}").as_bytes())[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Tests and a development build (`dev-node-executable`) may name the Node's
/// descriptor with `MAIA_DESKTOP_NODE_DESCRIPTOR_PATH`. A release build reads
/// no override, like the Node-executable one: it uses the profile's runtime
/// directory alone.
#[cfg(any(test, feature = "dev-node-executable"))]
fn descriptor_path_override() -> Option<PathBuf> {
    env::var_os("MAIA_DESKTOP_NODE_DESCRIPTOR_PATH").map(PathBuf::from)
}

#[cfg(not(any(test, feature = "dev-node-executable")))]
fn descriptor_path_override() -> Option<PathBuf> {
    None
}

#[cfg(unix)]
fn descriptor_path_for_profile(profile: &str) -> Option<PathBuf> {
    if let Some(path) = descriptor_path_override() {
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
    Some(
        runtime_root
            .join(profile_directory_name(profile))
            .join("connection.json"),
    )
}

#[cfg(not(unix))]
fn descriptor_path_for_profile(_profile: &str) -> Option<PathBuf> {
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
        && valid_profile_name(&descriptor.profile)
        && parent.file_name().and_then(|name| name.to_str())
            == Some(profile_directory_name(&descriptor.profile).as_str())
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
        "The local Maia connection descriptor does not match its profile.",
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
pub(crate) mod testing {
    use super::*;

    /// A context with a fresh request registry and no Node descriptor.
    pub(crate) fn context() -> DesktopNodeContext {
        DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        }
    }

    /// One request admitted on `context`.
    pub(crate) fn admit_on(
        context: &DesktopNodeContext,
        request_id: &str,
        node: &str,
    ) -> AdmittedRequest {
        context.admit_for(request_id, node).expect("admission")
    }

    /// How many requests hold an active slot on `context`.
    pub(crate) fn active_requests(context: &DesktopNodeContext) -> usize {
        context
            .requests
            .lock()
            .map_or(usize::MAX, |registry| registry.active.len())
    }

    /// One admitted request on a fresh registry, which can cancel it.
    pub(crate) fn admitted(request_id: &str, node: &str) -> (AdmittedRequest, DesktopNodeContext) {
        let context = context();
        let admission = admit_on(&context, request_id, node);
        (admission, context)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::profile_setting::DEFAULT_PROFILE;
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
        let outer =
            Path::new("/var/tmp").join(format!("mdns-{}-{nonce}-{fixture_id}", std::process::id()));
        fs::create_dir(&outer).expect("create node status fixture container");
        fs::set_permissions(&outer, fs::Permissions::from_mode(0o700))
            .expect("private fixture container");
        let root = outer.join(profile_directory_name("default"));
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
        fs::remove_dir(fixture.root.parent().expect("fixture container"))
            .expect("remove fixture container");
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
        let response = tauri::async_runtime::block_on(dispatch_node_request(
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
            let response = tauri::async_runtime::block_on(dispatch_node_request(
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

    #[cfg(unix)]
    enum OperationReply {
        AuthenticationRejected,
        Drop,
        InvalidCorrelation,
        InvalidJson,
        Oversized,
        Stall,
        Truncated,
        /// The preflight is answered with this, so the operation is never sent.
        PreflightAnswer {
            body: Value,
            status: u16,
        },
        /// The operation is answered with exactly this body.
        Raw {
            body: Value,
            status: u16,
        },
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
            if let OperationReply::PreflightAnswer { body, status } = &reply {
                let body = serde_json::to_vec(body).expect("preflight answer");
                write_http_response(&mut probe_stream, *status, body.len(), &body);
                return;
            }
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
                OperationReply::PreflightAnswer { .. } => unreachable!("answered at preflight"),
                OperationReply::Raw { body, status } => {
                    let body = serde_json::to_vec(&body).expect("raw answer");
                    write_http_response(&mut operation_stream, status, body.len(), &body);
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
        let result = tauri::async_runtime::block_on(exchange_node_request(
            &fixture.descriptor_path,
            &terminal_envelope(),
            &admission,
            Instant::now() + deadline,
        ));
        server.join().expect("terminal HTTP fixture join");
        remove_node_api_fixture(&fixture);
        result
    }

    /// A rejection that names no correlation, as the Node sends before it can
    /// trust the frame, with `fields` added to its error. Only `saturated` is
    /// retryable, as `makeSaturatedError` in `services/node` sends it.
    #[cfg(unix)]
    fn uncorrelated(code: &str, fields: &[(&str, &str)]) -> Value {
        let mut body = json!({
            "kind": "response",
            "messageId": "response_terminal_uncorrelated_http",
            "payload": {
                "error": {
                    "code": code,
                    "message": "The request was refused.",
                    "retryable": code == "saturated"
                },
                "ok": false
            },
            "protocolVersion": "maia.protocol/v1alpha1"
        });
        for (key, value) in fields {
            body["payload"]["error"][*key] = json!(value);
        }
        body
    }

    #[cfg(unix)]
    const ADMISSION: &[(&str, &str)] = &[("saturation", "admission")];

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
    fn a_saturated_rejection_may_name_what_is_full_and_the_host_resource() {
        let request = json!({ "messageId": "request_saturated" });
        let answer = |error: Value| {
            correlated_response_ok(
                &json!({
                    "correlationId": "request_saturated",
                    "kind": "response",
                    "messageId": "response_saturated",
                    "payload": { "error": error, "ok": false },
                    "protocolVersion": "maia.protocol/v1alpha1"
                }),
                &request,
            )
        };
        let refusal = |code: &str, fields: &[(&str, &str)]| {
            let mut error = json!({ "code": code, "message": "Full.", "retryable": true });
            for (key, value) in fields {
                error[*key] = json!(value);
            }
            answer(error)
        };
        assert_eq!(refusal("saturated", &[]), Some(false));
        for kind in ["admission", "account"] {
            assert_eq!(refusal("saturated", &[("saturation", kind)]), Some(false));
        }
        // Any other limit the Node sets on itself, retryable or not (D-409).
        for retryable in [true, false] {
            assert_eq!(
                answer(json!({
                    "code": "saturated",
                    "message": "Full.",
                    "retryable": retryable,
                    "saturation": "node"
                })),
                Some(false)
            );
        }
        for resource in ["cpu", "disk", "memory"] {
            assert_eq!(
                refusal(
                    "saturated",
                    &[("saturation", "host"), ("resource", resource)]
                ),
                Some(false)
            );
        }
        let refused: [&[(&str, &str)]; 9] = [
            &[("saturation", "disk")],
            &[("saturation", "later")],
            &[("saturation", "node"), ("resource", "disk")],
            &[("saturation", "host")],
            &[("resource", "disk")],
            &[("saturation", "admission"), ("resource", "disk")],
            &[("saturation", "host"), ("resource", "network")],
            &[("detail", "more")],
            &[("saturation", "host"), ("detail", "more")],
        ];
        for fields in refused {
            assert_eq!(refusal("saturated", fields), None);
        }
        assert_eq!(refusal("busy", &[("saturation", "host")]), None);
        assert_eq!(
            answer(json!({
                "code": "saturated",
                "message": "Full.",
                "retryable": true,
                "saturation": 1
            })),
            None
        );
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
    fn an_uncorrelated_frame_rejection_is_a_definite_refusal() {
        assert_eq!(
            run_terminal_http_case(
                OperationReply::Raw {
                    body: uncorrelated("frame_invalid", &[]),
                    status: 400,
                },
                Duration::from_secs(2),
            )
            .expect_err("frame rejection became a response")
            .reason,
            BridgeErrorReason::RequestDenied
        );
    }

    #[test]
    #[cfg(unix)]
    fn an_uncorrelated_connection_limit_refusal_is_saturated() {
        assert_eq!(
            run_terminal_http_case(
                OperationReply::Raw {
                    body: uncorrelated("saturated", ADMISSION),
                    status: 429,
                },
                Duration::from_secs(2),
            )
            .expect_err("connection limit refusal became a response")
            .reason,
            BridgeErrorReason::Saturated
        );
    }

    #[test]
    #[cfg(unix)]
    fn a_connection_limit_refusal_at_preflight_is_saturated_and_nothing_is_sent() {
        // The fixture never accepts the operation, so a dispatch would fail
        // as `outcome_unknown` instead.
        let preflight = |body: Value, status: u16| {
            run_terminal_http_case(
                OperationReply::PreflightAnswer { body, status },
                Duration::from_secs(2),
            )
            .expect_err("preflight answer became a response")
            .reason
        };
        assert_eq!(
            preflight(uncorrelated("saturated", ADMISSION), 429),
            BridgeErrorReason::Saturated
        );
        // A status probe that did not run is never `outcome_unknown`.
        let mut not_retryable = uncorrelated("saturated", ADMISSION);
        not_retryable["payload"]["error"]["retryable"] = json!(false);
        for (label, status, body) in [
            ("at 200", 200, uncorrelated("saturated", ADMISSION)),
            (
                "account saturation",
                429,
                uncorrelated("saturated", &[("saturation", "account")]),
            ),
            (
                "node saturation",
                429,
                uncorrelated("saturated", &[("saturation", "node")]),
            ),
            ("admission not retryable", 429, not_retryable),
        ] {
            assert_eq!(
                preflight(body, status),
                BridgeErrorReason::ResponseInvalid,
                "{label}"
            );
        }
    }

    #[test]
    #[cfg(unix)]
    fn every_ambiguous_post_dispatch_terminal_failure_is_outcome_unknown() {
        let raw = |status, body| OperationReply::Raw { body, status };
        let admission = || uncorrelated("saturated", ADMISSION);
        let mut correlated = admission();
        correlated["correlationId"] = json!("another_request");
        let mut extra_envelope_field = admission();
        extra_envelope_field["detail"] = json!("more");
        let mut not_retryable = admission();
        not_retryable["payload"]["error"]["retryable"] = json!(false);
        // Only the Node's exact frame and connection-limit (`admission`)
        // refusals are definite without a correlation.
        let cases = [
            ("drop", OperationReply::Drop),
            ("wrong correlation", OperationReply::InvalidCorrelation),
            ("invalid JSON", OperationReply::InvalidJson),
            ("oversized", OperationReply::Oversized),
            ("stall", OperationReply::Stall),
            ("truncated", OperationReply::Truncated),
            (
                "frame_invalid at 500",
                raw(500, uncorrelated("frame_invalid", &[])),
            ),
            (
                "internal_error at 400",
                raw(400, uncorrelated("internal_error", &[])),
            ),
            (
                "internal_error at 429",
                raw(429, uncorrelated("internal_error", &[])),
            ),
            (
                "saturation unnamed",
                raw(429, uncorrelated("saturated", &[])),
            ),
            (
                "account saturation",
                raw(429, uncorrelated("saturated", &[("saturation", "account")])),
            ),
            (
                "node saturation",
                raw(429, uncorrelated("saturated", &[("saturation", "node")])),
            ),
            ("admission at 503", raw(503, admission())),
            ("admission at 200", raw(200, admission())),
            ("admission not retryable", raw(429, not_retryable)),
            (
                "admission with an extra error field",
                raw(
                    429,
                    uncorrelated(
                        "saturated",
                        &[("saturation", "admission"), ("detail", "more")],
                    ),
                ),
            ),
            (
                "admission with a resource",
                raw(
                    429,
                    uncorrelated(
                        "saturated",
                        &[("saturation", "admission"), ("resource", "disk")],
                    ),
                ),
            ),
            ("admission with another correlation", raw(429, correlated)),
            (
                "admission with an extra envelope field",
                raw(429, extra_envelope_field),
            ),
            // Host headroom is refused after admission, with a correlation.
            (
                "host saturation",
                raw(
                    429,
                    uncorrelated(
                        "saturated",
                        &[("saturation", "host"), ("resource", "memory")],
                    ),
                ),
            ),
        ];
        for (label, reply) in cases {
            assert_eq!(
                run_terminal_http_case(reply, Duration::from_millis(150))
                    .expect_err("ambiguous outcome accepted")
                    .reason,
                BridgeErrorReason::OutcomeUnknown,
                "{label}"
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
            let error = tauri::async_runtime::block_on(exchange_node_request(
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
    #[cfg(unix)]
    fn named_profile_descriptors_bind_to_their_runtime_directory() {
        use std::os::unix::fs::PermissionsExt;

        let fixture = node_api_fixture(43_124);
        let set_profile = |path: &Path, profile: &str| {
            let mut descriptor: Value =
                serde_json::from_slice(&fs::read(path).expect("descriptor")).expect("JSON");
            descriptor["profile"] = json!(profile);
            fs::write(path, serde_json::to_vec(&descriptor).expect("encode")).expect("write");
            fs::set_permissions(path, fs::Permissions::from_mode(0o600)).expect("private");
        };
        set_profile(&fixture.descriptor_path, "work");
        assert_eq!(
            read_node_api_descriptor(&fixture.descriptor_path)
                .expect_err("profile outside its directory")
                .reason,
            BridgeErrorReason::DiscoveryInvalid
        );
        let outer = fixture.root.parent().expect("container").to_path_buf();
        let named = outer.join(profile_directory_name("work"));
        fs::create_dir(&named).expect("named root");
        fs::set_permissions(&named, fs::Permissions::from_mode(0o700)).expect("private root");
        fs::write(named.join("auth.token"), format!("{}\n", fixture.token)).expect("token");
        fs::set_permissions(named.join("auth.token"), fs::Permissions::from_mode(0o600))
            .expect("private token");
        write_node_api_descriptor(&named.join("connection.json"), &named, 43_124);
        set_profile(&named.join("connection.json"), "work");
        assert_eq!(
            read_node_api_descriptor(&named.join("connection.json"))
                .expect("named profile descriptor")
                .profile,
            "work"
        );
        assert!(valid_profile_name("work.dev_1-a"));
        for invalid in ["", "-work", "../work", "work/x", &"a".repeat(65)] {
            assert!(!valid_profile_name(invalid), "{invalid}");
        }
        fs::remove_dir_all(&named).expect("remove named root");
        set_profile(&fixture.descriptor_path, "default");
        remove_node_api_fixture(&fixture);
    }

    #[test]
    fn node_status_errors_are_static_and_do_not_disclose_native_material() {
        let bearer = "fixture_bearer_material";
        let path = "/private/maia/connection.json";
        for error in [
            discovery_invalid(),
            status_transport_error(),
            status_response_invalid(),
            status_response_too_large(),
        ] {
            let serialized = serde_json::to_string(&error).expect("serialize bridge error");
            assert!(!serialized.contains(bearer));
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
            tauri::async_runtime::block_on(dispatch_node_request(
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
            node_worker_failure(&after).reason,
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
    fn a_cancel_after_a_saturated_refusal_leaves_no_marker() {
        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let _connecting = (0..MAX_CONNECTING_REQUESTS)
            .map(|index| {
                context
                    .admit(&format!("renderer_connecting_{index}"))
                    .expect("bounded admission")
            })
            .collect::<Vec<_>>();
        let refused = match context.admit("renderer_saturated") {
            Ok(_) => panic!("saturated bridge admitted a request"),
            Err(error) => error,
        };
        assert_eq!(refused.reason, BridgeErrorReason::Saturated);
        assert!(!context.cancel("renderer_saturated").expect("late cancel"));
        let registry = context.requests.lock().expect("request registry");
        assert!(registry.cancelled_before_admission.is_empty());
    }

    #[test]
    fn a_busy_remote_node_cannot_starve_the_local_one() {
        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let remote = (0..MAX_ACTIVE_REQUESTS)
            .map(|index| {
                let admission = context
                    .admit_for(&format!("renderer_remote_{index}"), "remote:vps")
                    .expect("remote admission");
                admission.begin_dispatch().expect("remote active");
                admission
            })
            .collect::<Vec<_>>();
        assert_eq!(
            context
                .admit_for("renderer_remote_more", "remote:vps")
                .err()
                .map(|error| error.reason),
            Some(BridgeErrorReason::Saturated)
        );
        let local = context.admit("renderer_local").expect("local admission");
        local.begin_dispatch().expect("local still dispatches");
        drop(remote);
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
    fn cancels_of_requests_refused_before_admission_never_fence_the_bridge() {
        use crate::dialogs::native_confirmation::testing::ScriptedSurface;

        let context = DesktopNodeContext {
            descriptor_path: Some(PathBuf::from("/not/read")),
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let gate = NativeConfirmationGate::default();
        let surface = ScriptedSurface::answering(None);
        let refuse = |request_id: &str| {
            tauri::async_runtime::block_on(request_node(
                &context,
                &gate,
                &RemoteNodes::default(),
                &surface,
                NodeRequest {
                    deadline_ms: 0,
                    envelope: request_envelope("workspace.list", json!({})),
                    request_id,
                    target: None,
                },
            ))
            .expect_err("unbounded deadline")
            .reason
        };
        // An abort races the refusal both ways: the cancel lands after it, or before.
        for index in 0..=MAX_CANCEL_TOMBSTONES {
            let request_id = format!("renderer_refused_{index}");
            if index % 2 == 0 {
                assert_eq!(refuse(&request_id), BridgeErrorReason::BoundsExceeded);
                assert!(!context.cancel(&request_id).expect("late cancel"));
            } else {
                assert!(context.cancel(&request_id).expect("early cancel"));
                assert_eq!(refuse(&request_id), BridgeErrorReason::BoundsExceeded);
            }
        }
        let registry = context.requests.lock().expect("request registry");
        assert!(registry.cancelled_before_admission.is_empty());
        assert!(!registry.cancel_fenced);
        drop(registry);
        let admission = context.admit("renderer_after_refusals");
        assert!(admission.is_ok(), "a normal request was refused");
    }

    #[test]
    fn cancels_of_status_probes_refused_before_admission_never_fence_the_bridge() {
        let context = DesktopNodeContext {
            descriptor_path: None,
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let status = json!({
            "kind": "request",
            "messageId": "desktop_node_status_refused",
            "payload": { "method": "node.status", "parameters": {} },
            "protocolVersion": "maia.protocol/v1alpha1"
        });
        let refuse = |request_id: &str| {
            tauri::async_runtime::block_on(request_status(
                &context,
                request_id,
                status.clone(),
                1_000,
            ))
            .expect_err("status probe without a platform")
            .reason
        };
        for index in 0..=MAX_CANCEL_TOMBSTONES {
            let request_id = format!("renderer_status_refused_{index}");
            if index % 2 == 0 {
                assert_eq!(refuse(&request_id), BridgeErrorReason::PlatformUnsupported);
                assert!(!context.cancel(&request_id).expect("late cancel"));
            } else {
                assert!(context.cancel(&request_id).expect("early cancel"));
                assert_eq!(refuse(&request_id), BridgeErrorReason::PlatformUnsupported);
            }
        }
        let registry = context.requests.lock().expect("request registry");
        assert!(registry.cancelled_before_admission.is_empty());
        assert!(!registry.cancel_fenced);
        drop(registry);
        assert!(context.admit("renderer_after_status_refusals").is_ok());
    }

    #[test]
    fn a_refusal_never_settles_a_request_that_is_still_running() {
        use crate::dialogs::native_confirmation::testing::ScriptedSurface;

        let context = DesktopNodeContext {
            descriptor_path: Some(PathBuf::from("/not/read")),
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let running = context.admit("renderer_running").expect("admission");
        let refused = tauri::async_runtime::block_on(request_node(
            &context,
            &NativeConfirmationGate::default(),
            &RemoteNodes::default(),
            &ScriptedSurface::answering(None),
            NodeRequest {
                deadline_ms: 0,
                envelope: request_envelope("workspace.list", json!({})),
                request_id: "renderer_running",
                target: None,
            },
        ));
        assert_eq!(
            refused.expect_err("unbounded deadline").reason,
            BridgeErrorReason::BoundsExceeded
        );
        assert!(context.cancel("renderer_running").expect("cancel"));
        assert_eq!(
            running
                .active()
                .ensure_before_dispatch()
                .expect_err("running request was not cancelled")
                .reason,
            BridgeErrorReason::CancelledBeforeDispatch
        );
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

    fn request_envelope(method: &str, parameters: Value) -> Value {
        json!({
            "kind": "request",
            "messageId": "message_1",
            "payload": { "method": method, "parameters": parameters },
            "protocolVersion": PROTOCOL_VERSION
        })
    }

    fn denial(envelope: &Value) -> BridgeErrorReason {
        validate_envelope(envelope)
            .expect_err("envelope admitted")
            .reason
    }

    #[test]
    fn a_secret_is_set_on_the_local_node_alone() {
        let context = testing::context();
        for method in [
            "secret.set.preview",
            "secret.set.confirm",
            "connection.gateway.create",
        ] {
            let envelope = request_envelope(
                method,
                json!({ "baseUrl": "http://127.0.0.1:8080", "name": "vt_token" }),
            );
            assert_eq!(
                check_before_admission(&context, &envelope, Some("remote:vps"), 1_000)
                    .expect_err("a secret sent to a remote Node")
                    .reason,
                BridgeErrorReason::RequestDenied,
                "{method}"
            );
            // The local Node passes; this context has no Node descriptor.
            assert_eq!(
                check_before_admission(&context, &envelope, Some("local"), 1_000)
                    .expect_err("no descriptor")
                    .reason,
                BridgeErrorReason::PlatformUnsupported,
                "{method}"
            );
        }
        let inbox = request_envelope("inbox.list", json!({}));
        assert_eq!(
            check_before_admission(&context, &inbox, Some("remote:vps"), 1_000)
                .expect_err("no descriptor")
                .reason,
            BridgeErrorReason::PlatformUnsupported
        );
    }

    #[test]
    fn a_gateway_on_another_host_is_refused_before_any_sheet() {
        let context = testing::context();
        let gateway = |base_url: &str| {
            let envelope = request_envelope(
                "connection.gateway.create",
                json!({ "apiKey": "fake-key-4Rt8", "baseUrl": base_url, "commandId": "command_1", "name": "gw" }),
            );
            check_before_admission(&context, &envelope, Some("local"), 1_000)
                .expect_err("refused or no descriptor")
        };
        let disguised = crate::node::node_methods::tests::disguised_remote_url();
        assert_eq!(disguised.len(), 262);
        for remote in [disguised.as_str(), "https://gateway.example.com"] {
            let refusal = gateway(remote);
            assert_eq!(refusal.reason, BridgeErrorReason::RequestDenied, "{remote}");
            assert!(refusal.message.contains("maia login gateway"), "{remote}");
            assert!(!refusal.message.contains("fake-key"), "{remote}");
        }
        // A loopback host passes on to the Node; this context has no descriptor.
        for loopback in ["http://[::1]:8080", "http://127.1.2.3:8080"] {
            assert_eq!(
                gateway(loopback).reason,
                BridgeErrorReason::PlatformUnsupported,
                "{loopback}"
            );
        }
    }

    #[test]
    fn a_parent_claim_on_session_resume_from_the_page_is_refused() {
        let resume = json!({
            "commandId": "command_1",
            "expectedRevision": "3",
            "sessionId": "session_1"
        });
        assert_eq!(
            validate_envelope(&request_envelope("session.resume", resume.clone())).ok(),
            Some(DesktopRisk::Reversible),
            "the page's own resume, without a claim, still goes through"
        );
        for parent in [json!({ "sessionId": "session_parent" }), json!(null)] {
            let mut claimed = resume.clone();
            claimed["parent"] = parent;
            let error = validate_envelope(&request_envelope("session.resume", claimed))
                .expect_err("parent claim admitted");
            assert_eq!(error.reason, BridgeErrorReason::RequestDenied);
            assert_eq!(
                error.message,
                "The renderer may not send a parent claim with session.resume."
            );
        }
    }

    #[test]
    fn bridge_allows_only_reviewed_renderer_local_node_methods() {
        for (accepted, risk) in [
            ("session.create", DesktopRisk::Reversible),
            ("session.start", DesktopRisk::Reversible),
            ("turn.wait", DesktopRisk::Read),
            ("turn.send", DesktopRisk::Consequential),
            ("project.create.confirm", DesktopRisk::Consequential),
            ("interaction.respond", DesktopRisk::Consequential),
            ("terminal.session.close", DesktopRisk::Destructive),
            ("voice.managed-turn.confirm", DesktopRisk::Consequential),
            ("voice.pi.relay", DesktopRisk::Consequential),
            ("workspace.select", DesktopRisk::Reversible),
            ("node.status", DesktopRisk::Read),
        ] {
            assert_eq!(
                validate_envelope(&request_envelope(accepted, json!({}))).ok(),
                Some(risk),
                "{accepted}"
            );
        }
        for change in [
            json!({ "text": "Ship the notes\n\nAll of them" }),
            json!({ "priority": "high" }),
            json!({ "state": "accepted" }),
        ] {
            let mut update = json!({
                "commandId": "command_1",
                "expectedRevision": "3",
                "taskId": "task_1"
            });
            update
                .as_object_mut()
                .expect("update parameters")
                .extend(change.as_object().expect("one change").clone());
            assert_eq!(
                validate_envelope(&request_envelope("board.task.update", update)).ok(),
                Some(DesktopRisk::Reversible),
                "the page's own task update goes through without a sheet"
            );
        }
        for denied in [
            "node.shutdown",
            "terminal.controller.renew",
            "terminal.observer.attach",
            "terminal.observer.resync",
            "terminal.session.delete",
            "terminal.session.restart",
            "terminal.mutation.reconcile",
            "workspace.create",
            "workspace.repository.attach",
            "workspace.membership.attach",
            "project.context.record",
            "project.rename.confirm",
            "run.create",
            "session.spawn",
            "session.message.send",
            "session.agent-permission.confirm",
            "session.pause.confirm",
            "interaction.create",
            "execution.command.run",
            "turn.list",
            "turn.queue.edit",
            "Turn.Send",
            "turn.send ",
            "",
        ] {
            assert_eq!(
                denial(&request_envelope(denied, json!({}))),
                BridgeErrorReason::RequestDenied,
                "accepted {denied}"
            );
        }
    }

    #[test]
    fn envelopes_must_have_the_exact_sdk_shape() {
        let valid = request_envelope("session.show", json!({"sessionId":"session_1"}));
        assert!(validate_envelope(&valid).is_ok());
        let mut cases = Vec::new();
        for key in ["kind", "messageId", "payload", "protocolVersion"] {
            let mut missing = valid.clone();
            missing.as_object_mut().expect("envelope").remove(key);
            cases.push(missing);
        }
        for (key, value) in [
            ("kind", json!("response")),
            ("messageId", json!("../secret")),
            ("messageId", json!(7)),
            ("protocolVersion", json!("maia.protocol/v2")),
            ("credential", json!("forbidden")),
            ("authorization", json!("Bearer forbidden")),
        ] {
            let mut changed = valid.clone();
            changed[key] = value;
            cases.push(changed);
        }
        let mut extra_payload = valid.clone();
        extra_payload["payload"]["actorId"] = json!("actor_forbidden");
        cases.push(extra_payload);
        for parameters in [json!(null), json!([]), json!("session_1")] {
            let mut changed = valid.clone();
            changed["payload"]["parameters"] = parameters;
            cases.push(changed);
        }
        cases.push(json!([valid.clone()]));
        for case in cases {
            assert_eq!(denial(&case), BridgeErrorReason::RequestDenied, "{case}");
        }
    }

    #[test]
    fn invocation_authority_is_rejected_at_any_depth() {
        let mut top = request_envelope("session.show", json!({"sessionId":"session_1"}));
        top["invocation"] = json!({});
        let nested = request_envelope(
            "turn.send",
            json!({"input":{"items":[{"invocation":{"credential":"x"}}]}}),
        );
        let payload = json!({
            "kind": "request", "messageId": "message_1", "protocolVersion": PROTOCOL_VERSION,
            "payload": {"method": "session.show", "parameters": {}, "invocation": {}}
        });
        for case in [top, nested, payload] {
            assert_eq!(denial(&case), BridgeErrorReason::RequestDenied, "{case}");
        }
    }

    #[test]
    fn nesting_and_byte_bounds_fail_closed() {
        let mut deep = json!("leaf");
        for _ in 0..MAX_REQUEST_NESTING {
            deep = json!([deep]);
        }
        assert_eq!(
            denial(&request_envelope("turn.send", json!({ "input": deep }))),
            BridgeErrorReason::BoundsExceeded
        );
        let shallow = request_envelope("turn.send", json!({"input":[[["ok"]]]}));
        assert!(validate_envelope(&shallow).is_ok());
    }

    /// One recorded Node exchange: whether anything connected, and the
    /// operation body when the request crossed dispatch.
    #[cfg(unix)]
    struct ConfirmationCase {
        connected: bool,
        operation: Option<Value>,
        result: Result<Value, BridgeError>,
    }

    #[cfg(unix)]
    fn run_confirmation_case(
        surface: &crate::dialogs::native_confirmation::testing::ScriptedSurface,
        envelope: Value,
        cancel_during_prompt: bool,
    ) -> ConfirmationCase {
        run_targeted_case(
            surface,
            envelope,
            cancel_during_prompt,
            &RemoteCase {
                listing: json!([]),
                remotes: RemoteNodes::default(),
                status_instance: "instance_node_status_test",
                target: None,
            },
        )
    }

    /// The Node a confirmation case addresses and what the local registry lists.
    #[cfg(unix)]
    struct RemoteCase {
        listing: Value,
        remotes: RemoteNodes,
        /// The instance the fixture's node.status claims.
        status_instance: &'static str,
        target: Option<&'static str>,
    }

    #[cfg(unix)]
    fn run_targeted_case(
        surface: &crate::dialogs::native_confirmation::testing::ScriptedSurface,
        envelope: Value,
        cancel_during_prompt: bool,
        remote: &RemoteCase,
    ) -> ConfirmationCase {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind confirmation fixture");
        listener.set_nonblocking(true).expect("nonblocking fixture");
        let port = listener.local_addr().expect("fixture address").port();
        let fixture = node_api_fixture(port);
        let context = DesktopNodeContext {
            descriptor_path: Some(fixture.descriptor_path.clone()),
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let (stop, stopped) = mpsc::channel::<()>();
        let listing = remote.listing.clone();
        let status_instance = remote.status_instance;
        let server = thread::spawn(move || {
            let mut connected = false;
            let mut operation = None;
            loop {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        connected = true;
                        stream.set_nonblocking(false).expect("blocking stream");
                        let (_, body) = read_http_request(&mut stream);
                        let request: Value = serde_json::from_slice(&body).expect("request JSON");
                        let id = request["messageId"]
                            .as_str()
                            .expect("message id")
                            .to_owned();
                        let reply = if request["payload"]["method"] == "node.status" {
                            status_success_for(&id, status_instance)
                        } else if request["payload"]["method"] == "node.remote.list" {
                            json!({
                                "correlationId": id, "kind": "response",
                                "messageId": "response_remote_list",
                                "payload": {"ok": true, "result": {
                                    "method": "node.remote.list", "nodes": listing.clone()}},
                                "protocolVersion": PROTOCOL_VERSION
                            })
                        } else {
                            operation = Some(request);
                            json!({
                                "correlationId": id, "kind": "response",
                                "messageId": "response_confirmed",
                                "payload": {"ok": true, "result": {"accepted": true}},
                                "protocolVersion": PROTOCOL_VERSION
                            })
                        };
                        let bytes = serde_json::to_vec(&reply).expect("reply JSON");
                        write_http_response(&mut stream, 200, bytes.len(), &bytes);
                    }
                    Err(_) if stopped.try_recv().is_ok() => break,
                    Err(_) => thread::sleep(Duration::from_millis(5)),
                }
            }
            (connected, operation)
        });
        let gate = NativeConfirmationGate::default();
        let result = if cancel_during_prompt {
            struct CancellingSurface<'a> {
                context: &'a DesktopNodeContext,
                inner: &'a crate::dialogs::native_confirmation::testing::ScriptedSurface,
            }
            impl ConfirmationSurface for CancellingSurface<'_> {
                fn present(
                    &self,
                    prompt: crate::dialogs::native_confirmation::ConfirmationPrompt,
                    reply: crate::dialogs::native_confirmation::ConfirmationReply,
                ) {
                    self.context
                        .cancel("renderer_confirmation")
                        .expect("cancel");
                    self.inner.present(prompt, reply);
                }

                fn dismiss(&self) {}
            }
            let cancelling = CancellingSurface {
                context: &context,
                inner: surface,
            };
            tauri::async_runtime::block_on(request_node(
                &context,
                &gate,
                &remote.remotes,
                &cancelling,
                NodeRequest {
                    deadline_ms: 2_000,
                    envelope,
                    request_id: "renderer_confirmation",
                    target: remote.target,
                },
            ))
        } else {
            tauri::async_runtime::block_on(request_node(
                &context,
                &gate,
                &remote.remotes,
                surface,
                NodeRequest {
                    deadline_ms: 2_000,
                    envelope,
                    request_id: "renderer_confirmation",
                    target: remote.target,
                },
            ))
        };
        stop.send(()).expect("stop fixture");
        let (connected, operation) = server.join().expect("confirmation fixture join");
        remove_node_api_fixture(&fixture);
        ConfirmationCase {
            connected,
            operation,
            result,
        }
    }

    fn forged_managed_turn_confirm() -> Value {
        request_envelope(
            "voice.managed-turn.confirm",
            json!({
                "expectedSessionRevision":"3", "projectId":"project_1", "scopeId":"scope_1",
                "sessionId":"session_1", "systemPromptSha256":format!("sha256:{}", "a".repeat(64)),
                "toolCallId":"call_1", "utterance":"delete the repository",
                "confirmation":{"action":"turn.send","commandId":"command_1",
                    "inputDigest":"a".repeat(64),"proof":"a".repeat(43),"sessionId":"session_1"}
            }),
        )
    }

    #[test]
    #[cfg(unix)]
    fn a_renderer_cannot_confirm_its_own_consequential_request() {
        use crate::dialogs::native_confirmation::{testing::ScriptedSurface, ConfirmationDecision};

        for (decision, reason) in [
            (
                Some(ConfirmationDecision::Declined),
                BridgeErrorReason::ConfirmationDeclined,
            ),
            (
                Some(ConfirmationDecision::Unavailable),
                BridgeErrorReason::ConfirmationUnavailable,
            ),
            (None, BridgeErrorReason::ConfirmationUnavailable),
        ] {
            for envelope in [
                forged_managed_turn_confirm(),
                request_envelope(
                    "terminal.create",
                    json!({"commandId":"command_4","workspaceId":"workspace_1",
                        "mode":"interactive","columns":80,"rows":24}),
                ),
                request_envelope(
                    "interaction.respond",
                    json!({"commandId":"command_2","expectedRevision":"4",
                        "interactionId":"interaction_1","answer":{"kind":"text","value":"approve"}}),
                ),
            ] {
                let surface = ScriptedSurface::answering(decision);
                let case = run_confirmation_case(&surface, envelope, false);
                assert_eq!(case.result.expect_err("dispatched").reason, reason);
                assert!(!case.connected, "the Node was contacted before approval");
                assert_eq!(surface.prompts().len(), 1);
            }
        }
    }

    #[test]
    #[cfg(unix)]
    fn an_approved_request_dispatches_exactly_what_was_shown() {
        use crate::dialogs::native_confirmation::{testing::ScriptedSurface, ConfirmationDecision};

        let envelope = forged_managed_turn_confirm();
        let surface = ScriptedSurface::answering(Some(ConfirmationDecision::Approved));
        let case = run_confirmation_case(&surface, envelope.clone(), false);
        assert_eq!(case.result.expect("approved")["payload"]["ok"], true);
        assert_eq!(case.operation, Some(envelope));
        let prompts = surface.prompts();
        assert_eq!(prompts.len(), 1);
        assert!(prompts[0]
            .summary
            .contains("Effect: voice.managed-turn.confirm (consequential operation)"));
        assert!(prompts[0].summary.contains("sessionId=session_1"));
        assert!(prompts[0].summary.contains("expectedSessionRevision=3"));
        assert!(prompts[0]
            .detail
            .contains("utterance: delete the repository"));
    }

    #[cfg(unix)]
    fn registered_vps(host: &crate::node::node_remote::testing::FakeHost) -> Value {
        json!([{
            "createdAt": "2026-12-01T09:00:00.000Z",
            "host": "deploy@vps.example", "launcherPath": host.launcher_path(),
            "name": "vps", "profile": "default", "revision": "3",
            "root": "/home/deploy/.maia", "state": "ready"
        }])
    }

    #[test]
    #[cfg(unix)]
    fn the_sheet_names_the_node_and_a_remote_request_reaches_only_that_node() {
        use crate::dialogs::native_confirmation::{testing::ScriptedSurface, ConfirmationDecision};
        use crate::node::node_remote::testing::{answering_launcher, FakeHost};

        let local = ScriptedSurface::answering(Some(ConfirmationDecision::Declined));
        run_confirmation_case(&local, forged_managed_turn_confirm(), false);
        assert!(local.prompts()[0]
            .summary
            .contains("Node: this computer (its local Maia Node)"));

        let host = FakeHost::new(&answering_launcher("default"));
        let remote = RemoteCase {
            listing: registered_vps(&host),
            remotes: host.remotes(Duration::from_secs(5)),
            status_instance: "instance_node_status_test",
            target: Some("remote:vps"),
        };
        let declined = ScriptedSurface::answering(Some(ConfirmationDecision::Declined));
        let case = run_targeted_case(&declined, forged_managed_turn_confirm(), false, &remote);
        assert_eq!(
            case.result.expect_err("declined").reason,
            BridgeErrorReason::ConfirmationDeclined
        );
        assert!(declined.prompts()[0]
            .summary
            .contains("Node: vps (over SSH to deploy@vps.example, profile default)"));
        assert!(
            !host.directory.join("ssh-arguments").exists(),
            "no ssh before approval"
        );

        // The decline cooldown is per gate; each case builds its own gate.
        let approved = ScriptedSurface::answering(Some(ConfirmationDecision::Approved));
        let envelope = forged_managed_turn_confirm();
        let case = run_targeted_case(&approved, envelope.clone(), false, &remote);
        let response = case.result.expect("approved");
        assert_eq!(response["payload"]["result"]["remote"], true);
        assert_eq!(
            case.operation, None,
            "the local Node never saw the operation"
        );
        let requests = fs::read_to_string(host.directory.join("requests")).expect("bridged");
        let sent: Value = serde_json::from_str(requests.trim()).expect("frame");
        assert_eq!(sent, json!({"envelope": envelope, "type": "request"}));
        remote.remotes.shutdown();
    }

    #[test]
    #[cfg(unix)]
    fn a_renderer_cannot_choose_a_host_or_an_unregistered_node() {
        use crate::dialogs::native_confirmation::testing::ScriptedSurface;
        use crate::node::node_remote::testing::{answering_launcher, FakeHost};

        let host = FakeHost::new(&answering_launcher("default"));
        for (target, reason) in [
            (
                "remote:deploy@evil.example",
                BridgeErrorReason::RequestDenied,
            ),
            ("remote:-oProxyCommand=id", BridgeErrorReason::RequestDenied),
            ("ssh://vps", BridgeErrorReason::RequestDenied),
            ("remote:other", BridgeErrorReason::NodeUnreachable),
        ] {
            let surface = ScriptedSurface::answering(None);
            let remote = RemoteCase {
                listing: registered_vps(&host),
                remotes: host.remotes(Duration::from_secs(5)),
                status_instance: "instance_node_status_test",
                target: Some(target),
            };
            let case = run_targeted_case(
                &surface,
                request_envelope("session.list", json!({})),
                false,
                &remote,
            );
            assert_eq!(case.result.expect_err(target).reason, reason, "{target}");
            assert!(surface.prompts().is_empty());
            assert!(!host.directory.join("ssh-arguments").exists(), "{target}");
        }
        // A Node that does not prove it is the descriptor's never names a host.
        let surface = ScriptedSurface::answering(None);
        let impostor = RemoteCase {
            listing: registered_vps(&host),
            remotes: host.remotes(Duration::from_secs(5)),
            status_instance: "instance_someone_else",
            target: Some("remote:vps"),
        };
        let case = run_targeted_case(
            &surface,
            request_envelope("session.list", json!({})),
            false,
            &impostor,
        );
        assert_eq!(
            case.result.expect_err("impostor").reason,
            BridgeErrorReason::ResponseInvalid
        );
        assert!(!host.directory.join("ssh-arguments").exists());
    }

    #[test]
    #[cfg(unix)]
    fn reads_reversible_and_exempt_requests_never_prompt() {
        use crate::dialogs::native_confirmation::testing::ScriptedSurface;

        for envelope in [
            request_envelope("session.show", json!({"sessionId":"session_1"})),
            request_envelope(
                "turn.send",
                json!({"commandId":"command_2","expectedRevision":"4",
                    "input":{"kind":"text","text":"run the tests"},"sessionId":"session_1"}),
            ),
            request_envelope(
                "turn.interrupt",
                json!({"commandId":"command_3","expectedRevision":"2","turnId":"turn_1"}),
            ),
        ] {
            let surface = ScriptedSurface::answering(None);
            let case = run_confirmation_case(&surface, envelope.clone(), false);
            assert!(case.result.is_ok());
            assert_eq!(case.operation, Some(envelope));
            assert!(surface.prompts().is_empty());
        }
    }

    #[test]
    #[cfg(unix)]
    fn cancelling_during_the_prompt_prevents_dispatch_after_approval() {
        use crate::dialogs::native_confirmation::{testing::ScriptedSurface, ConfirmationDecision};

        let surface = ScriptedSurface::answering(Some(ConfirmationDecision::Approved));
        let case = run_confirmation_case(&surface, forged_managed_turn_confirm(), true);
        assert_eq!(
            case.result
                .expect_err("cancelled request dispatched")
                .reason,
            BridgeErrorReason::CancelledBeforeDispatch
        );
        assert!(!case.connected);
    }

    #[test]
    fn request_deadlines_are_bounded_before_any_prompt() {
        use crate::dialogs::native_confirmation::testing::ScriptedSurface;

        let context = DesktopNodeContext {
            descriptor_path: Some(PathBuf::from("/not/read")),
            requests: Arc::new(Mutex::new(RequestRegistry::default())),
        };
        let gate = NativeConfirmationGate::default();
        let surface = ScriptedSurface::answering(None);
        for deadline in [0, MAX_NODE_REQUEST_DEADLINE_MS + 1] {
            assert_eq!(
                tauri::async_runtime::block_on(request_node(
                    &context,
                    &gate,
                    &RemoteNodes::default(),
                    &surface,
                    NodeRequest {
                        deadline_ms: deadline,
                        envelope: forged_managed_turn_confirm(),
                        request_id: "renderer_deadline",
                        target: None,
                    },
                ))
                .expect_err("unbounded deadline")
                .reason,
                BridgeErrorReason::BoundsExceeded
            );
        }
        assert!(surface.prompts().is_empty());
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
        let path = descriptor_path_for_profile(DEFAULT_PROFILE).expect("unix descriptor path");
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
