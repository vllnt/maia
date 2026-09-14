use reqwest::{
    header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_TYPE},
    redirect::Policy,
    Client,
};
use serde::{Deserialize, Serialize};
use std::{
    env, ptr,
    sync::{atomic::compiler_fence, Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{State, WebviewWindow};

#[cfg(unix)]
use std::os::unix::ffi::OsStringExt;

use crate::renderer_origin::is_trusted_renderer_window;

const GATEWAY_CREDENTIAL_ENV: &str = "AI_GATEWAY_API_KEY";
const GATEWAY_ENDPOINT: &str = "https://ai-gateway.vercel.sh/v1/realtime/client-secrets";
const GATEWAY_MODEL: &str = "openai/gpt-realtime-2";
const GATEWAY_REALTIME_URL: &str =
    "wss://ai-gateway.vercel.sh/v4/ai/realtime-model?ai-model-id=openai%2Fgpt-realtime-2";
const MAX_CREDENTIAL_BYTES: usize = 512;
const MAX_RESPONSE_BYTES: usize = 8 * 1_024;
// Live Gateway client tokens exceed 512 bytes; retain a bounded 2 KiB envelope.
const MAX_TOKEN_BYTES: usize = 2 * 1_024;
const MINT_TIMEOUT: Duration = Duration::from_secs(5);
const MINT_COOLDOWN: Duration = Duration::from_secs(1);
const TOKEN_TTL_SECONDS: u64 = 60;
const MAX_TOKEN_TTL_SECONDS: u64 = 5 * 60;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceBridgeErrorReason {
    BoundsExceeded,
    CredentialUnavailable,
    GatewayRejected,
    GatewayUnavailable,
    RequestDenied,
    ResponseInvalid,
    Saturated,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceBridgeError {
    reason: VoiceBridgeErrorReason,
    message: &'static str,
}

impl VoiceBridgeError {
    fn new(reason: VoiceBridgeErrorReason, message: &'static str) -> Self {
        Self { reason, message }
    }
}

struct SecretBytes(Vec<u8>);

impl SecretBytes {
    fn as_slice(&self) -> &[u8] {
        &self.0
    }
}

impl Drop for SecretBytes {
    fn drop(&mut self) {
        for byte in &mut self.0 {
            unsafe { ptr::write_volatile(byte, 0) };
        }
        compiler_fence(std::sync::atomic::Ordering::SeqCst);
    }
}

#[derive(Default)]
struct MintAdmissionState {
    active: bool,
    next_allowed_at: Option<Instant>,
}

struct MintAdmission {
    state: Arc<Mutex<MintAdmissionState>>,
}

impl Drop for MintAdmission {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.lock() {
            state.active = false;
            state.next_allowed_at = Some(Instant::now() + MINT_COOLDOWN);
        }
    }
}

pub struct DesktopVoiceContext {
    client: Option<Client>,
    admission: Arc<Mutex<MintAdmissionState>>,
}

impl DesktopVoiceContext {
    pub fn discover() -> Self {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .timeout(MINT_TIMEOUT)
            .user_agent("maia-desktop/0.0.0")
            .build()
            .ok();
        Self {
            client,
            admission: Arc::new(Mutex::new(MintAdmissionState::default())),
        }
    }

    fn admit(&self) -> Result<MintAdmission, VoiceBridgeError> {
        let now = Instant::now();
        let mut state = self.admission.lock().map_err(|_| {
            VoiceBridgeError::new(
                VoiceBridgeErrorReason::GatewayUnavailable,
                "Realtime voice admission is unavailable.",
            )
        })?;
        if state.active || state.next_allowed_at.is_some_and(|next| next > now) {
            return Err(VoiceBridgeError::new(
                VoiceBridgeErrorReason::Saturated,
                "Realtime voice token minting is temporarily unavailable.",
            ));
        }
        state.active = true;
        Ok(MintAdmission {
            state: Arc::clone(&self.admission),
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GatewayMintRequest<'a> {
    model: &'a str,
    expires_in: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GatewayMintResponse {
    token: String,
    expires_at: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RealtimeSetup {
    token: String,
    url: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_at: Option<u64>,
    tools: Vec<serde_json::Value>,
}

#[tauri::command]
pub async fn voice_realtime_token(
    window: WebviewWindow,
    state: State<'_, DesktopVoiceContext>,
) -> Result<RealtimeSetup, VoiceBridgeError> {
    if !is_trusted_renderer_window(&window) {
        return Err(VoiceBridgeError::new(
            VoiceBridgeErrorReason::RequestDenied,
            "Realtime voice denied this window or origin.",
        ));
    }
    let _admission = state.admit()?;
    let credential = read_gateway_credential()?;
    let client = state.client.as_ref().ok_or_else(|| {
        VoiceBridgeError::new(
            VoiceBridgeErrorReason::GatewayUnavailable,
            "Realtime voice networking is unavailable.",
        )
    })?;
    mint_realtime_token(client, credential).await
}

async fn mint_realtime_token(
    client: &Client,
    credential: SecretBytes,
) -> Result<RealtimeSetup, VoiceBridgeError> {
    let mut authorization = SecretBytes(Vec::with_capacity(7 + credential.as_slice().len()));
    authorization.0.extend_from_slice(b"Bearer ");
    authorization.0.extend_from_slice(credential.as_slice());
    let mut authorization_header =
        HeaderValue::from_bytes(authorization.as_slice()).map_err(|_| {
            VoiceBridgeError::new(
                VoiceBridgeErrorReason::CredentialUnavailable,
                "The AI Gateway credential is invalid.",
            )
        })?;
    authorization_header.set_sensitive(true);
    let mut headers = HeaderMap::new();
    headers.insert(AUTHORIZATION, authorization_header);
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(
        "ai-gateway-protocol-version",
        HeaderValue::from_static("0.0.1"),
    );
    headers.insert(
        "ai-gateway-auth-method",
        HeaderValue::from_static("api-key"),
    );

    let mut response = client
        .post(GATEWAY_ENDPOINT)
        .headers(headers)
        .json(&GatewayMintRequest {
            model: GATEWAY_MODEL,
            expires_in: TOKEN_TTL_SECONDS,
        })
        .send()
        .await
        .map_err(|_| {
            VoiceBridgeError::new(
                VoiceBridgeErrorReason::GatewayUnavailable,
                "AI Gateway token minting is unavailable.",
            )
        })?;
    if !response.status().is_success() {
        return Err(VoiceBridgeError::new(
            VoiceBridgeErrorReason::GatewayRejected,
            "AI Gateway rejected realtime token minting.",
        ));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_RESPONSE_BYTES as u64)
    {
        return Err(response_too_large());
    }
    let mut bytes = Vec::with_capacity(512);
    while let Some(chunk) = response.chunk().await.map_err(|_| {
        VoiceBridgeError::new(
            VoiceBridgeErrorReason::GatewayUnavailable,
            "AI Gateway token minting was interrupted.",
        )
    })? {
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(response_too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    parse_gateway_response(&bytes, unix_time_seconds())
}

fn read_gateway_credential_from_auth_file() -> Result<Vec<u8>, VoiceBridgeError> {
    let mut path = env::var_os("MAIA_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| {
            let mut home = std::path::PathBuf::from(env::var_os("HOME")?);
            home.push(".maia");
            Some(home)
        })
        .ok_or_else(credential_unavailable)?;
    path.push("auth.json");
    let parsed: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).map_err(|_| credential_unavailable())?)
            .map_err(|_| credential_unavailable())?;
    parsed
        .get("vercel-ai-gateway")
        .and_then(|value| value.get("key"))
        .and_then(|value| value.as_str())
        .map(|key| key.as_bytes().to_vec())
        .ok_or_else(credential_unavailable)
}

fn read_gateway_credential() -> Result<SecretBytes, VoiceBridgeError> {
    #[cfg(unix)]
    {
        let bytes = env::var_os(GATEWAY_CREDENTIAL_ENV)
            .map(|value| value.into_vec())
            .or_else(|| read_gateway_credential_from_auth_file().ok())
            .ok_or_else(credential_unavailable)?;
        validate_gateway_credential(&bytes)?;
        Ok(SecretBytes(bytes))
    }
    #[cfg(not(unix))]
    {
        Err(VoiceBridgeError::new(
            VoiceBridgeErrorReason::CredentialUnavailable,
            "Realtime voice credential discovery is unavailable on this platform.",
        ))
    }
}

fn validate_gateway_credential(bytes: &[u8]) -> Result<(), VoiceBridgeError> {
    if bytes.len() < 16
        || bytes.len() > MAX_CREDENTIAL_BYTES
        || !bytes.iter().all(u8::is_ascii_graphic)
    {
        return Err(credential_unavailable());
    }
    Ok(())
}

fn parse_gateway_response(
    bytes: &[u8],
    now_seconds: u64,
) -> Result<RealtimeSetup, VoiceBridgeError> {
    let response: GatewayMintResponse = serde_json::from_slice(bytes).map_err(|_| {
        VoiceBridgeError::new(
            VoiceBridgeErrorReason::ResponseInvalid,
            "AI Gateway returned an invalid realtime token response.",
        )
    })?;
    let valid_token = response.token.len() >= 16
        && response.token.len() <= MAX_TOKEN_BYTES
        && response.token.starts_with("vcst_")
        && response
            .token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
    let valid_expiry = response.expires_at.is_none_or(|expires_at| {
        expires_at > now_seconds && expires_at <= now_seconds.saturating_add(MAX_TOKEN_TTL_SECONDS)
    });
    if !valid_token || !valid_expiry {
        return Err(VoiceBridgeError::new(
            VoiceBridgeErrorReason::ResponseInvalid,
            "AI Gateway returned an invalid realtime token response.",
        ));
    }
    Ok(RealtimeSetup {
        token: response.token,
        url: GATEWAY_REALTIME_URL,
        expires_at: response.expires_at,
        tools: Vec::new(),
    })
}

fn unix_time_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn credential_unavailable() -> VoiceBridgeError {
    VoiceBridgeError::new(
        VoiceBridgeErrorReason::CredentialUnavailable,
        "AI_GATEWAY_API_KEY is unavailable or invalid in the Desktop process.",
    )
}

fn response_too_large() -> VoiceBridgeError {
    VoiceBridgeError::new(
        VoiceBridgeErrorReason::BoundsExceeded,
        "AI Gateway returned an oversized realtime token response.",
    )
}

#[cfg(test)]
pub(crate) async fn mint_live_test_token() -> RealtimeSetup {
    let context = DesktopVoiceContext::discover();
    let _admission = context.admit().expect("single live mint admission");
    mint_realtime_token(
        context.client.as_ref().expect("HTTPS client"),
        read_gateway_credential().expect("authorized native credential"),
    )
    .await
    .expect("live Gateway token mint")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires explicitly authorized live Gateway credentials and network access"]
    fn live_gateway_mints_bounded_ephemeral_token() {
        let context = DesktopVoiceContext::discover();
        let credential = read_gateway_credential().expect("authorized native credential");
        let setup = tauri::async_runtime::block_on(mint_realtime_token(
            context.client.as_ref().expect("HTTPS client"),
            credential,
        ))
        .expect("live Gateway token mint");
        assert!(setup.token.starts_with("vcst_"));
        assert_eq!(setup.url, GATEWAY_REALTIME_URL);
        assert!(setup.tools.is_empty());
    }

    #[test]
    fn gateway_credentials_are_bounded_and_header_safe() {
        assert!(validate_gateway_credential(b"vck_test_0123456789abcdef").is_ok());
        assert_eq!(
            validate_gateway_credential(b"short")
                .expect_err("short credential")
                .reason,
            VoiceBridgeErrorReason::CredentialUnavailable
        );
        assert_eq!(
            validate_gateway_credential(b"vck_test credential with space")
                .expect_err("credential whitespace")
                .reason,
            VoiceBridgeErrorReason::CredentialUnavailable
        );
        assert_eq!(
            validate_gateway_credential(&vec![b'a'; MAX_CREDENTIAL_BYTES + 1])
                .expect_err("oversized credential")
                .reason,
            VoiceBridgeErrorReason::CredentialUnavailable
        );
    }

    #[test]
    fn gateway_response_exposes_only_a_bounded_ephemeral_token() {
        let setup = parse_gateway_response(
            br#"{"token":"vcst_0123456789abcdefghijklmnop","expiresAt":1060}"#,
            1_000,
        )
        .expect("valid setup");
        assert!(setup.token.starts_with("vcst_"));
        assert_eq!(setup.url, GATEWAY_REALTIME_URL);
        assert_eq!(setup.expires_at, Some(1_060));
        assert!(setup.tools.is_empty());
    }

    #[test]
    fn gateway_token_length_accepts_live_shape_and_enforces_bound() {
        for length in [732, MAX_TOKEN_BYTES, MAX_TOKEN_BYTES + 1] {
            let response = serde_json::json!({
                "token": format!("vcst_{}", "a".repeat(length - 5)),
                "expiresAt": 1060
            });
            assert_eq!(
                parse_gateway_response(&serde_json::to_vec(&response).unwrap(), 1000).is_ok(),
                length <= MAX_TOKEN_BYTES
            );
        }
    }

    #[test]
    fn gateway_response_rejects_long_lived_or_unexpected_material() {
        for response in [
            br#"{"token":"long_lived_0123456789abcdef","expiresAt":1060}"#.as_slice(),
            br#"{"token":"vcst_0123456789abcdefghijklmnop","expiresAt":2000}"#.as_slice(),
            br#"{"token":"vcst_0123456789abcdefghijklmnop","expiresAt":1060,"apiKey":"secret"}"#
                .as_slice(),
        ] {
            assert_eq!(
                parse_gateway_response(response, 1_000)
                    .expect_err("invalid response")
                    .reason,
                VoiceBridgeErrorReason::ResponseInvalid
            );
        }
    }

    #[test]
    fn mint_admission_allows_only_one_request_and_cools_down() {
        let context = DesktopVoiceContext {
            client: None,
            admission: Arc::new(Mutex::new(MintAdmissionState::default())),
        };
        let admission = context.admit().expect("first admission");
        assert_eq!(
            context.admit().err().expect("parallel denial").reason,
            VoiceBridgeErrorReason::Saturated
        );
        drop(admission);
        assert_eq!(
            context.admit().err().expect("cooldown denial").reason,
            VoiceBridgeErrorReason::Saturated
        );
    }
}
