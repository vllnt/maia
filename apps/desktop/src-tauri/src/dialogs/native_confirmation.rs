//! Native confirmation for consequential and destructive renderer requests.
//!
//! The renderer shows untrusted agent output, so it can never approve its own
//! consequential request. Rust renders the exact request it will dispatch in a
//! native sheet; only the user's answer there releases it. One confirmation is
//! open at a time and an unanswered sheet declines itself.

use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use crate::node::node_bridge::{BridgeError, BridgeErrorReason};
use crate::node::node_methods::{base_url_host, DesktopRisk};

/// Seconds before an unanswered native confirmation declines itself. The
/// renderer waits longer (`CONFIRMATION_DEADLINE_MILLISECONDS` in client-core);
/// a client test holds the two apart.
pub(crate) const CONFIRMATION_WINDOW_SECONDS: u32 = 120;
/// After a decline, cancel or timeout, new sheets wait so a hostile renderer
/// cannot re-prompt the instant the user answers.
const DECLINE_COOLDOWN: Duration = Duration::from_secs(2);
const MAX_REMEMBERED_PREVIEWS: usize = 32;
const MAX_SUMMARY_VALUE_CHARS: usize = 160;
/// A remote Node's name, SSH host (up to 253 characters) and profile, whole.
const MAX_NODE_LABEL_CHARS: usize = 400;
const MAX_SUMMARY_ITEMS: usize = 8;
const MAX_DETAIL_VALUE_CHARS: usize = 2_000;
const MAX_DETAIL_LINES: usize = 48;
const MAX_DETAIL_CHARS: usize = 16_000;
const MAX_KEY_CHARS: usize = 64;
const MAX_EXPIRY_CHARS: usize = 64;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ConfirmationDecision {
    Approved,
    Declined,
    Unavailable,
}

/// Text for one native confirmation; every renderer-supplied value in it is
/// escaped and bounded.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ConfirmationPrompt {
    pub(crate) approve_label: &'static str,
    pub(crate) detail: String,
    pub(crate) summary: String,
    pub(crate) title: String,
}

pub(crate) type ConfirmationReply = Box<dyn FnOnce(ConfirmationDecision) + Send + 'static>;

/// A native surface that shows one prompt. It calls `reply` at most once;
/// dropping `reply` without calling it means the prompt was unavailable.
pub(crate) trait ConfirmationSurface: Sync {
    fn present(&self, prompt: ConfirmationPrompt, reply: ConfirmationReply);
    /// Closes the open sheet, which then answers as declined.
    fn dismiss(&self);
}

/// What Rust saw in a successful Node preview response: its expiry and a
/// bounded, escaped summary of what a later confirmation applies.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) struct RememberedPreview {
    pub(crate) expires_at: String,
    pub(crate) lines: Vec<String>,
}

/// The request whose sheet is open, if any.
type PendingRequest = Arc<Mutex<Option<String>>>;

/// Process-wide confirmation state shared by every renderer request.
#[derive(Default)]
pub struct NativeConfirmationGate {
    /// Worker requests the Node showed this renderer, by Node, approval ID and request digest, so
    /// the sheet for `approval.respond` shows exactly what a person decides.
    approvals: Mutex<VecDeque<([u8; 32], String)>>,
    cooldown_until: Mutex<Option<Instant>>,
    pending: PendingRequest,
    previews: Mutex<VecDeque<([u8; 32], RememberedPreview)>>,
}

struct PendingRelease(PendingRequest);

impl Drop for PendingRelease {
    fn drop(&mut self) {
        if let Ok(mut pending) = self.0.lock() {
            *pending = None;
        }
    }
}

impl NativeConfirmationGate {
    /// Asks the user natively; only an explicit approval returns `Ok`.
    pub(crate) async fn confirm(
        &self,
        surface: &dyn ConfirmationSurface,
        request_id: &str,
        prompt: ConfirmationPrompt,
    ) -> Result<(), BridgeError> {
        let cooling = self
            .cooldown_until
            .lock()
            .map(|until| until.is_some_and(|until| Instant::now() < until))
            .unwrap_or(true);
        {
            let Ok(mut pending) = self.pending.lock() else {
                return Err(confirmation_unavailable());
            };
            if cooling || pending.is_some() {
                return Err(confirmation_unavailable());
            }
            *pending = Some(request_id.to_owned());
        }
        let release = PendingRelease(Arc::clone(&self.pending));
        let (sender, mut receiver) = tauri::async_runtime::channel(1);
        surface.present(
            prompt,
            Box::new(move |decision| {
                let _release = release;
                let _ = sender.try_send(decision);
            }),
        );
        let decision = receiver.recv().await;
        if decision != Some(ConfirmationDecision::Approved) {
            if let Ok(mut until) = self.cooldown_until.lock() {
                *until = Instant::now().checked_add(DECLINE_COOLDOWN);
            }
        }
        match decision {
            Some(ConfirmationDecision::Approved) => Ok(()),
            Some(ConfirmationDecision::Declined) => Err(BridgeError::new(
                BridgeErrorReason::ConfirmationDeclined,
                "The request was declined in the native confirmation.",
            )),
            Some(ConfirmationDecision::Unavailable) | None => Err(confirmation_unavailable()),
        }
    }

    /// Closes the sheet open for `request_id`, if any; it then answers declined.
    pub(crate) fn dismiss(&self, surface: &dyn ConfirmationSurface, request_id: &str) {
        let open = self
            .pending
            .lock()
            .is_ok_and(|pending| pending.as_deref() == Some(request_id));
        if open {
            surface.dismiss();
        }
    }

    /// Remembers a successful Node preview response, read by Rust from the
    /// Node itself, so a later confirmation can show its expiry and what it
    /// applies. A preview is keyed by its Node and a digest of its `proof` or `previewId`.
    pub(crate) fn remember_preview(&self, node: &str, response: &Value) {
        if response["payload"]["ok"] != Value::Bool(true) {
            return;
        }
        let result = &response["payload"]["result"];
        let (Some(key), Some(expires_at)) = (
            preview_key(node, result),
            result
                .get("validUntil")
                .or_else(|| result.get("expiresAt"))
                .and_then(Value::as_str),
        ) else {
            return;
        };
        let Ok(mut previews) = self.previews.lock() else {
            return;
        };
        if previews.len() >= MAX_REMEMBERED_PREVIEWS {
            previews.pop_front();
        }
        previews.push_back((
            key,
            RememberedPreview {
                expires_at: summary_text(expires_at, MAX_EXPIRY_CHARS),
                lines: preview_lines(result),
            },
        ));
    }

    /// Remembers a worker request from a successful `approval.show` response,
    /// keyed by its Node, approval ID and request digest; only the Node's own answer is trusted.
    pub(crate) fn remember_approval(&self, node: &str, response: &Value) {
        if response["payload"]["ok"] != Value::Bool(true)
            || response["payload"]["result"]["method"] != "approval.show"
        {
            return;
        }
        let approval = &response["payload"]["result"]["approval"];
        let Some(key) = approval_key(node, approval) else {
            return;
        };
        let Ok(mut approvals) = self.approvals.lock() else {
            return;
        };
        if approvals.len() >= MAX_REMEMBERED_PREVIEWS {
            approvals.pop_front();
        }
        approvals.push_back((key, approval_text(approval)));
    }

    /// The worker request a person answers with `parameters`, as the Node showed it.
    pub(crate) fn approval_request(&self, node: &str, parameters: &Value) -> Option<String> {
        let key = approval_key(node, parameters)?;
        let approvals = self.approvals.lock().ok()?;
        approvals
            .iter()
            .rev()
            .find(|(candidate, _)| *candidate == key)
            .map(|(_, text)| text.clone())
    }

    /// The remembered Node preview the `proof` or `previewId` in `parameters` names.
    pub(crate) fn remembered_preview(
        &self,
        node: &str,
        parameters: &Value,
    ) -> Option<RememberedPreview> {
        let key = preview_key(node, parameters)?;
        let previews = self.previews.lock().ok()?;
        previews
            .iter()
            .rev()
            .find(|(candidate, _)| *candidate == key)
            .map(|(_, preview)| preview.clone())
    }

    #[cfg(test)]
    pub(crate) fn is_pending(&self) -> bool {
        self.pending.lock().is_ok_and(|pending| pending.is_some())
    }
}

fn confirmation_unavailable() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::ConfirmationUnavailable,
        "A native confirmation is unavailable or already open.",
    )
}

/// A domain-separated digest of the preview's proof, or else its preview ID.
fn preview_key(node: &str, value: &Value) -> Option<[u8; 32]> {
    let (domain, handle) = find_string(value, "proof")
        .map(|proof| ("proof:", proof))
        .or_else(|| find_string(value, "previewId").map(|id| ("previewId:", id)))?;
    Some(
        Sha256::digest(
            serde_json::json!([node, domain, handle])
                .to_string()
                .as_bytes(),
        )
        .into(),
    )
}

/// Trusted worker text is bound to its Node, exact approval and request digest.
fn approval_key(node: &str, value: &Value) -> Option<[u8; 32]> {
    let id = value.get("approvalId")?.as_str()?;
    let digest = value.get("requestDigest")?.as_str()?;
    Some(Sha256::digest(serde_json::json!([node, id, digest]).to_string().as_bytes()).into())
}

fn text_field(value: &Value, key: &str) -> String {
    summary_text(
        value
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or("(not given)"),
        MAX_SUMMARY_VALUE_CHARS,
    )
}

fn number_field(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_u64)
        .map_or_else(|| "(not given)".to_owned(), |number| number.to_string())
}

fn quoted_field(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).map_or_else(
        || "(not given)".to_owned(),
        |text| quoted_text(text, MAX_SUMMARY_VALUE_CHARS),
    )
}

fn merge_preview_lines(result: &Value) -> Vec<String> {
    vec![
        format!(
            "Merges: {}#{} ({})",
            text_field(result, "repository"),
            number_field(result, "number"),
            quoted_field(result, "title")
        ),
        format!(
            "Branches: {} <- {} at {}",
            text_field(result, "base"),
            text_field(result, "head"),
            text_field(result, "headRevision")
        ),
        format!(
            "Method: {} (merge state: {})",
            text_field(result, "mergeMethod"),
            text_field(result, "mergeState")
        ),
    ]
}

fn ship_preview_lines(result: &Value) -> Vec<String> {
    let (push, pull) = (&result["push"], &result["pullRequest"]);
    let title = quoted_field(result, "title");
    let pull_line = if pull.get("action").and_then(Value::as_str) == Some("update") {
        format!(
            "Pull request: updates #{} into {} titled {title}",
            number_field(pull, "number"),
            text_field(pull, "base")
        )
    } else {
        let draft = if result["draft"] == Value::Bool(true) {
            "draft "
        } else {
            ""
        };
        format!(
            "Pull request: opens {draft}pull request into {} titled {title}",
            text_field(pull, "base")
        )
    };
    let commit_line = if result.get("commit").is_some_and(Value::is_object) {
        let subject = result["commit"]
            .get("message")
            .and_then(Value::as_str)
            .and_then(|text| text.lines().next())
            .map_or_else(
                || "(not given)".to_owned(),
                |line| quoted_text(line, MAX_SUMMARY_VALUE_CHARS),
            );
        format!(
            "Commit: {} file(s) (+{} -{}) as {subject}",
            number_field(result, "totalFiles"),
            number_field(result, "insertions"),
            number_field(result, "deletions")
        )
    } else {
        "Commit: none (working tree clean)".to_owned()
    };
    vec![
        format!(
            "Pushes: {} commit(s) to {} on {} (head {})",
            number_field(push, "commits"),
            text_field(push, "repository"),
            text_field(push, "branch"),
            text_field(result, "headRevision")
        ),
        pull_line,
        commit_line,
    ]
}

/// What a remembered Node preview applies, for the sheet; other previews
/// contribute only their expiry.
fn preview_lines(result: &Value) -> Vec<String> {
    match result.get("method").and_then(Value::as_str) {
        Some("session.adopt.preview") => vec![
            format!(
                "Adopts: {} session {}",
                text_field(result, "executor"),
                text_field(result, "nativeId")
            ),
            format!(
                "Runs in: {} ({}) on Connection {}",
                text_field(result, "workingDirectory"),
                text_field(result, "workingDirectoryOrigin"),
                text_field(result, "connectionId")
            ),
            format!(
                "Liveness: {} ({}); you attested it ended: {}",
                text_field(result, "liveness"),
                text_field(result, "livenessEvidence"),
                if result["attestEnded"] == Value::Bool(true) {
                    "yes"
                } else {
                    "no"
                }
            ),
        ],
        Some("pr.merge.preview") => merge_preview_lines(result),
        Some("session.git.ship.preview") => ship_preview_lines(result),
        _ => Vec::new(),
    }
}

/// The parameters that carry a secret value in (`secretValue` of
/// `secret.set.confirm`, `apiKey` of `connection.gateway.create`): the sheet
/// never shows them, nor a digest computed from them (D-356).
const SECRET_VALUE_KEYS: [&str; 2] = ["apiKey", "secretValue"];

/// The parameters as the sheet may show them: each secret value replaced.
fn without_secret_values(value: &Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, item)| {
                    let shown = if SECRET_VALUE_KEYS.contains(&key.as_str()) {
                        Value::String("(hidden)".to_owned())
                    } else {
                        without_secret_values(item)
                    };
                    (key.clone(), shown)
                })
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.iter().map(without_secret_values).collect()),
        other => other.clone(),
    }
}

/// A top-level text parameter as the sheet shows it, bounded.
fn text_parameter(parameters: &Value, key: &str) -> Option<String> {
    parameters
        .get(key)
        .and_then(Value::as_str)
        .map(|value| summary_text(value, MAX_SUMMARY_VALUE_CHARS))
}

/// What adding a gateway binds, read from the request itself: where the
/// Node sends the key and Sessions' model requests, and where the key comes
/// from, never the key.
fn gateway_lines(parameters: &Value) -> Vec<String> {
    let text = |key: &str| text_parameter(parameters, key);
    let key_given = parameters.get("apiKey").is_some();
    let variable_given = parameters.get("apiKeyEnv").is_some();
    let typed_key = parameters.get("apiKey").is_some_and(Value::is_string);
    let key = match (key_given, variable_given, typed_key, text("apiKeyEnv")) {
        (false, true, _, Some(variable)) => {
            format!("Key: read from the Node's environment variable {variable}")
        }
        (true, false, true, _) => "Key: as you entered it in Maia; the Node keeps it in its secret store, and this sheet never shows it.".to_owned(),
        _ => "Key: no single key source (give a key or a variable); the Node will refuse this.".to_owned(),
    };
    let host = parameters
        .get("baseUrl")
        .and_then(Value::as_str)
        .and_then(base_url_host)
        .map_or_else(
            || "(none: not a URL)".to_owned(),
            |host| tail_text(&host, MAX_HOST_CHARS),
        );
    vec![
        format!(
            "Base URL: {} (the Node sends the key and Sessions' model requests here)",
            text("baseUrl").unwrap_or_else(|| "(not given)".to_owned())
        ),
        format!("Host: {host}"),
        key,
    ]
}

/// The longest host the sheet shows whole: a DNS name has at most 253.
const MAX_HOST_CHARS: usize = 256;

/// A host for the sheet, trimmed from the left when it is long, so the end of
/// the domain, which names who owns it, always shows. The bridge refuses a
/// host off the loopback before any sheet, so this is a second line of
/// defense for a request that reaches the sheet another way.
fn tail_text(value: &str, maximum: usize) -> String {
    let count = value.chars().count();
    if count <= maximum {
        return summary_text(value, maximum);
    }
    let tail: String = value.chars().skip(count - maximum).collect();
    format!("…{}", summary_text(&tail, maximum))
}

/// What setting a secret or adding a gateway binds, read from the request
/// itself: where the value goes and who may use it, never the value.
fn secret_lines(method: &str, parameters: &Value) -> Vec<String> {
    if method == "connection.gateway.create" {
        return gateway_lines(parameters);
    }
    if method != "secret.set.confirm" {
        return Vec::new();
    }
    let text = |key: &str| text_parameter(parameters, key);
    let goes = match text("origin") {
        Some(origin) => format!(
            "Sends the value to: {origin} in the {} header",
            text("header").unwrap_or_else(|| "authorization".to_owned())
        ),
        None => "Sends the value to: nowhere (no origin bound)".to_owned(),
    };
    let users = match (text("workspaceId"), text("projectId")) {
        (Some(workspace), Some(project)) => {
            format!("Used by: Sessions of Workspace {workspace} in Project {project}")
        }
        _ => "Used by: no Session (no Workspace bound)".to_owned(),
    };
    vec![
        goes,
        users,
        format!(
            "Preview expires: {} (named in this request).",
            text("expiresAt").unwrap_or_else(|| "(not given)".to_owned())
        ),
        "Value: as you entered it in Maia; this sheet never shows it.".to_owned(),
    ]
}

fn find_string<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    match value {
        Value::Object(map) => map.get(key).and_then(Value::as_str).or_else(|| {
            map.values()
                .find_map(|candidate| find_string(candidate, key))
        }),
        Value::Array(items) => items.iter().find_map(|item| find_string(item, key)),
        _ => None,
    }
}

/// Builds the prompt from the exact method and parameters Rust will send
/// and the Node it will reach.
pub(crate) fn confirmation_prompt(
    method: &str,
    risk: DesktopRisk,
    parameters: &Value,
    preview: Option<&RememberedPreview>,
    node: &str,
) -> ConfirmationPrompt {
    let secrets = secret_lines(method, parameters);
    let shown = without_secret_values(parameters);
    let hid_a_value = shown != *parameters;
    let parameters = &shown;
    let canonical = serde_json::to_vec(parameters).unwrap_or_default();
    let digest = Sha256::digest(&canonical)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let named = |select: fn(&str) -> bool| {
        let mut found = Vec::new();
        named_fields(parameters, "", select, &mut found);
        found
    };
    let targets = capped(named(|key| {
        (key.ends_with("Id") && key != "commandId") || key == "repository" || key == "number"
    }));
    let revisions = capped(named(|key| {
        key == "revision" || key.contains("Revision") || key.contains("Generation")
    }));
    let command = named(|key| key == "commandId");
    let expiry = match preview {
        Some(preview) => format!(
            "Preview expires: {} (issued by the Maia Node).",
            preview.expires_at
        ),
        None => "Preview expiry: none recorded for this request.".to_owned(),
    };
    // A secret's own lines name the expiry the request carries.
    let expiry = secrets.is_empty().then_some(expiry);
    let digest_label = if hid_a_value {
        "Request digest (of the request without its value)"
    } else {
        "Request digest"
    };
    let applies = preview
        .filter(|preview| !preview.lines.is_empty())
        .map(|preview| format!("Node preview:\n  {}", preview.lines.join("\n  ")));
    // Only a top-level text name: a nested `name` belongs to something else.
    let name = parameters
        .get("name")
        .and_then(Value::as_str)
        .map(|name| format!("Name: {}", quoted_text(name, MAX_SUMMARY_VALUE_CHARS)));
    let summary = [
        format!(
            "Effect: {method} ({} operation). The Maia Node applies it only after you approve.",
            risk.label()
        ),
        format!("Node: {}", summary_text(node, MAX_NODE_LABEL_CHARS)),
        format!("Target: {}", list_or(&targets, "none named")),
    ]
    .into_iter()
    .chain(name)
    .chain([
        format!("Revision: {}", list_or(&revisions, "not revision-guarded")),
        format!("Command: {}", list_or(&command, "none")),
    ])
    .chain(expiry)
    .chain(applies)
    .chain(secrets)
    .chain([
        format!(
            "This request declines itself if you do not answer within {} minutes.",
            CONFIRMATION_WINDOW_SECONDS / 60
        ),
        format!("{digest_label}: sha256:{digest}"),
    ])
    .collect::<Vec<_>>()
    .join("\n");
    ConfirmationPrompt {
        approve_label: "Approve",
        detail: parameter_detail(parameters),
        summary,
        title: format!("Allow Maia Desktop to send {method}?"),
    }
}

/// Keeps a summary list short; the full parameters stay in the detail view.
fn capped(mut values: Vec<String>) -> Vec<String> {
    if values.len() > MAX_SUMMARY_ITEMS {
        let omitted = values.len() - MAX_SUMMARY_ITEMS;
        values.truncate(MAX_SUMMARY_ITEMS);
        values.push(format!("… {omitted} more"));
    }
    values
}

fn list_or(values: &[String], fallback: &str) -> String {
    if values.is_empty() {
        fallback.to_owned()
    } else {
        values.join(", ")
    }
}

/// `path.key=value` for each selected key, nested objects included, so a
/// target inside a `change` object still reaches the summary.
fn named_fields(value: &Value, path: &str, select: fn(&str) -> bool, found: &mut Vec<String>) {
    let Value::Object(map) = value else {
        return;
    };
    for (key, item) in map {
        let label = summary_text(key, MAX_KEY_CHARS);
        let child = if path.is_empty() {
            label
        } else {
            format!("{path}.{label}")
        };
        if select(key) {
            found.push(format!("{child}={}", summary_value(item)));
        } else {
            named_fields(item, &child, select, found);
        }
    }
}

fn summary_value(value: &Value) -> String {
    match value {
        Value::String(text) => summary_text(text, MAX_SUMMARY_VALUE_CHARS),
        Value::Array(_) | Value::Object(_) => "(see the parameters below)".to_owned(),
        other => other.to_string(),
    }
}

/// One line of the parameter listing per scalar leaf, bounded in lines and size.
fn parameter_detail(parameters: &Value) -> String {
    let mut lines = Vec::new();
    let mut omitted = 0_usize;
    flatten_parameters("", parameters, &mut lines, &mut omitted);
    let mut detail = String::from("Parameters sent to the Maia Node:\n");
    for line in &lines {
        if detail.chars().count() + line.chars().count() > MAX_DETAIL_CHARS {
            omitted += 1;
            continue;
        }
        detail.push_str(line);
        detail.push('\n');
    }
    if omitted > 0 {
        detail.push_str(&format!(
            "… {omitted} more parameters are not shown; decline if you cannot verify this request.\n"
        ));
    }
    detail
}

fn flatten_parameters(path: &str, value: &Value, lines: &mut Vec<String>, omitted: &mut usize) {
    match value {
        Value::Object(map) => map.iter().for_each(|(key, item)| {
            let key = summary_text(key, MAX_KEY_CHARS);
            let child = if path.is_empty() {
                key
            } else {
                format!("{path}.{key}")
            };
            flatten_parameters(&child, item, lines, omitted);
        }),
        Value::Array(items) => items.iter().enumerate().for_each(|(index, item)| {
            flatten_parameters(&format!("{path}[{index}]"), item, lines, omitted);
        }),
        leaf => {
            if lines.len() >= MAX_DETAIL_LINES {
                *omitted += 1;
                return;
            }
            let rendered = match leaf {
                Value::String(text) => detail_text(text),
                other => other.to_string(),
            };
            lines.push(format!("{path}: {rendered}"));
        }
    }
}

/// Characters that could hide, reorder or forge prompt text.
/// Unicode 16 format characters (general category Cf); they can hide or
/// reorder text, so the sheet shows them escaped.
const FORMAT_CHARACTERS: [(char, char); 21] = [
    ('\u{00AD}', '\u{00AD}'),
    ('\u{0600}', '\u{0605}'),
    ('\u{061C}', '\u{061C}'),
    ('\u{06DD}', '\u{06DD}'),
    ('\u{070F}', '\u{070F}'),
    ('\u{0890}', '\u{0891}'),
    ('\u{08E2}', '\u{08E2}'),
    ('\u{180E}', '\u{180E}'),
    ('\u{200B}', '\u{200F}'),
    ('\u{202A}', '\u{202E}'),
    ('\u{2060}', '\u{2064}'),
    ('\u{2066}', '\u{206F}'),
    ('\u{FEFF}', '\u{FEFF}'),
    ('\u{FFF9}', '\u{FFFB}'),
    ('\u{110BD}', '\u{110BD}'),
    ('\u{110CD}', '\u{110CD}'),
    ('\u{13430}', '\u{1343F}'),
    ('\u{1BCA0}', '\u{1BCA3}'),
    ('\u{1D173}', '\u{1D17A}'),
    ('\u{E0001}', '\u{E0001}'),
    ('\u{E0020}', '\u{E007F}'),
];

/// Control and format characters and non-ASCII whitespace could hide,
/// reorder or forge prompt text.
fn is_unsafe_display(character: char) -> bool {
    character.is_control()
        || (character.is_whitespace() && !character.is_ascii())
        || FORMAT_CHARACTERS
            .iter()
            .any(|(first, last)| (*first..=*last).contains(&character))
}

fn escaped(character: char) -> String {
    format!("\\u{{{:04X}}}", u32::from(character))
}

/// What a worker asks, where and until when; the request itself keeps its lines.
fn approval_text(approval: &Value) -> String {
    let field = |name: &str| {
        summary_text(
            approval
                .get(name)
                .and_then(Value::as_str)
                .unwrap_or("unknown"),
            MAX_KEY_CHARS * 4,
        )
    };
    let reason = approval
        .get("reason")
        .and_then(Value::as_str)
        .map(|reason| {
            format!(
                "\nWorker's reason: {}",
                summary_text(reason, MAX_DETAIL_VALUE_CHARS)
            )
        })
        .unwrap_or_default();
    format!(
        "Worker {} request in Session {} (turn {}, {}), on this Maia Node; expires {}:\n    {}{reason}",
        field("kind"),
        field("sessionId"),
        field("turnId"),
        field("executor"),
        field("expiresAt"),
        detail_text(approval.get("summary").and_then(Value::as_str).unwrap_or("")),
    )
}

/// Single-line text: every unsafe character, newlines included, is escaped.
fn summary_text(value: &str, maximum: usize) -> String {
    bounded(value, maximum, |character, output| {
        if is_unsafe_display(character) {
            output.push_str(&escaped(character));
        } else {
            output.push(character);
        }
    })
}

/// Double quotes and their look-alikes, which could seem to end a quoted value.
const QUOTE_LIKE: [char; 15] = [
    '"', '\u{00AB}', '\u{00BB}', '\u{02BA}', '\u{02DD}', '\u{201C}', '\u{201D}', '\u{201E}',
    '\u{201F}', '\u{2033}', '\u{2036}', '\u{301D}', '\u{301E}', '\u{301F}', '\u{FF02}',
];

/// A text value in quotes, so leading, trailing or only spaces stay visible.
/// A double quote or a look-alike inside is escaped, so the value cannot seem
/// to end early, and so is a backslash, so no text can pass for an escape.
/// The count of hidden characters stays outside the quotes.
fn quoted_text(value: &str, maximum: usize) -> String {
    let shown: String = value.chars().take(maximum).collect();
    let mut text = String::from("\"");
    for character in shown.chars() {
        if is_unsafe_display(character) || character == '\\' || QUOTE_LIKE.contains(&character) {
            text.push_str(&escaped(character));
        } else {
            text.push(character);
        }
    }
    text.push('"');
    let total = value.chars().count();
    if total > maximum {
        text.push_str(&format!(
            " … ({} more characters not shown)",
            total - maximum
        ));
    }
    text
}

/// Multi-line text: each continuation line carries a marker that a value
/// cannot use to start a forged parameter line.
fn detail_text(value: &str) -> String {
    bounded(value, MAX_DETAIL_VALUE_CHARS, |character, output| {
        if character == '\n' {
            output.push_str("\n    ┆ ");
        } else if is_unsafe_display(character) {
            output.push_str(&escaped(character));
        } else {
            output.push(character);
        }
    })
}

fn bounded(value: &str, maximum: usize, mut push: impl FnMut(char, &mut String)) -> String {
    let mut output = String::new();
    let total = value.chars().count();
    value
        .chars()
        .take(maximum)
        .for_each(|character| push(character, &mut output));
    if total > maximum {
        output.push_str(&format!(
            " … ({} more characters not shown)",
            total - maximum
        ));
    }
    output
}

/// The native sheet attached to the reviewed Maia window.
pub(crate) struct WindowConfirmationSurface {
    pub(crate) window: tauri::WebviewWindow,
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{
        ConfirmationDecision, ConfirmationPrompt, ConfirmationReply, CONFIRMATION_WINDOW_SECONDS,
    };
    use std::ffi::{c_char, c_int, c_uint, c_void, CString};

    type FinishedCallback = extern "C" fn(*mut c_void, c_int);

    extern "C" {
        fn maia_present_confirmation(
            window: *mut c_void,
            title: *const c_char,
            summary: *const c_char,
            detail: *const c_char,
            approve_label: *const c_char,
            timeout_seconds: c_uint,
            context: *mut c_void,
            finished: FinishedCallback,
        ) -> c_int;
        fn maia_dismiss_confirmation(window: *mut c_void);
    }

    extern "C" fn confirmation_finished(context: *mut c_void, approved: c_int) {
        // SAFETY: `context` is the box leaked in `present`; AppKit calls this
        // completion exactly once, so ownership returns here once.
        let reply = unsafe { Box::from_raw(context.cast::<ConfirmationReply>()) };
        reply(if approved == 1 {
            ConfirmationDecision::Approved
        } else {
            ConfirmationDecision::Declined
        });
    }

    pub(super) fn present(
        window: &tauri::WebviewWindow,
        prompt: ConfirmationPrompt,
        reply: ConfirmationReply,
    ) {
        let target = window.clone();
        // A failed dispatch drops `reply`, which reports the sheet unavailable.
        let _ = window.run_on_main_thread(move || {
            let (Ok(ns_window), Ok(title), Ok(summary), Ok(detail), Ok(approve)) = (
                target.ns_window(),
                CString::new(prompt.title),
                CString::new(prompt.summary),
                CString::new(prompt.detail),
                CString::new(prompt.approve_label),
            ) else {
                reply(ConfirmationDecision::Unavailable);
                return;
            };
            let context = Box::into_raw(Box::new(reply)).cast::<c_void>();
            // SAFETY: on the main thread with a live NSWindow and NUL-terminated
            // strings that outlive the call; AppKit copies them.
            let presented = unsafe {
                maia_present_confirmation(
                    ns_window,
                    title.as_ptr(),
                    summary.as_ptr(),
                    detail.as_ptr(),
                    approve.as_ptr(),
                    CONFIRMATION_WINDOW_SECONDS,
                    context,
                    confirmation_finished,
                )
            };
            if presented != 1 {
                // SAFETY: the sheet was not shown, so the callback never owns it.
                let reply = unsafe { Box::from_raw(context.cast::<ConfirmationReply>()) };
                reply(ConfirmationDecision::Unavailable);
            }
        });
    }

    pub(super) fn dismiss(window: &tauri::WebviewWindow) {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(ns_window) = target.ns_window() {
                // SAFETY: on the main thread with a live NSWindow.
                unsafe { maia_dismiss_confirmation(ns_window) };
            }
        });
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::{ConfirmationDecision, ConfirmationPrompt, ConfirmationReply};

    /// No reviewed native dialog exists here yet, so consequential requests fail closed.
    pub(super) fn present(
        _window: &tauri::WebviewWindow,
        _prompt: ConfirmationPrompt,
        reply: ConfirmationReply,
    ) {
        reply(ConfirmationDecision::Unavailable);
    }

    pub(super) fn dismiss(_window: &tauri::WebviewWindow) {}
}

impl ConfirmationSurface for WindowConfirmationSurface {
    fn present(&self, prompt: ConfirmationPrompt, reply: ConfirmationReply) {
        platform::present(&self.window, prompt, reply);
    }

    fn dismiss(&self) {
        platform::dismiss(&self.window);
    }
}

#[cfg(test)]
pub(crate) mod testing {
    use super::*;

    /// Answers every prompt with a fixed decision and records what it showed.
    pub(crate) struct ScriptedSurface {
        pub(crate) decision: Option<ConfirmationDecision>,
        pub(crate) shown: Mutex<Vec<ConfirmationPrompt>>,
    }

    impl ScriptedSurface {
        pub(crate) fn answering(decision: Option<ConfirmationDecision>) -> Self {
            Self {
                decision,
                shown: Mutex::new(Vec::new()),
            }
        }

        pub(crate) fn prompts(&self) -> Vec<ConfirmationPrompt> {
            self.shown.lock().expect("shown prompts").clone()
        }
    }

    impl ConfirmationSurface for ScriptedSurface {
        fn present(&self, prompt: ConfirmationPrompt, reply: ConfirmationReply) {
            self.shown.lock().expect("shown prompts").push(prompt);
            if let Some(decision) = self.decision {
                reply(decision);
            }
        }

        fn dismiss(&self) {}
    }
}

#[cfg(test)]
mod tests {
    use super::testing::ScriptedSurface;
    use super::*;
    use serde_json::json;

    fn decide(
        gate: &NativeConfirmationGate,
        decision: Option<ConfirmationDecision>,
    ) -> Result<(), BridgeError> {
        let surface = ScriptedSurface::answering(decision);
        tauri::async_runtime::block_on(gate.confirm(&surface, "renderer_test", prompt()))
    }

    fn prompt() -> ConfirmationPrompt {
        confirmation_prompt(
            "turn.send",
            DesktopRisk::Consequential,
            &json!({"sessionId":"session_1"}),
            None,
            "this computer",
        )
    }

    #[test]
    fn only_an_explicit_approval_releases_a_request() {
        let gate = NativeConfirmationGate::default();
        assert!(decide(&gate, Some(ConfirmationDecision::Approved)).is_ok());
        assert!(decide(&gate, Some(ConfirmationDecision::Approved)).is_ok());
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
            let gate = NativeConfirmationGate::default();
            assert_eq!(
                decide(&gate, decision).expect_err("not approved").reason,
                reason
            );
            assert!(!gate.is_pending(), "a finished prompt keeps the gate busy");
            assert_eq!(
                decide(&gate, Some(ConfirmationDecision::Approved))
                    .expect_err("re-prompted during the cooldown")
                    .reason,
                BridgeErrorReason::ConfirmationUnavailable
            );
        }
    }

    #[test]
    fn a_second_confirmation_is_refused_while_one_is_open() {
        struct HeldSurface(Mutex<Option<ConfirmationReply>>);
        impl ConfirmationSurface for HeldSurface {
            fn present(&self, _prompt: ConfirmationPrompt, reply: ConfirmationReply) {
                *self.0.lock().expect("held reply") = Some(reply);
            }

            fn dismiss(&self) {
                if let Some(reply) = self.0.lock().expect("held reply").take() {
                    reply(ConfirmationDecision::Declined);
                }
            }
        }
        let gate = Arc::new(NativeConfirmationGate::default());
        let held = Arc::new(HeldSurface(Mutex::new(None)));
        let first = {
            let gate = Arc::clone(&gate);
            let held = Arc::clone(&held);
            std::thread::spawn(move || {
                tauri::async_runtime::block_on(gate.confirm(
                    held.as_ref(),
                    "renderer_first",
                    prompt(),
                ))
            })
        };
        while !gate.is_pending() || held.0.lock().expect("held").is_none() {
            std::thread::yield_now();
        }
        assert_eq!(
            decide(&gate, Some(ConfirmationDecision::Approved))
                .expect_err("stacked confirmation")
                .reason,
            BridgeErrorReason::ConfirmationUnavailable
        );
        gate.dismiss(held.as_ref(), "renderer_other");
        assert!(
            held.0.lock().expect("held").is_some(),
            "dismissed another sheet"
        );
        gate.dismiss(held.as_ref(), "renderer_first");
        assert_eq!(
            first
                .join()
                .expect("first join")
                .expect_err("declined")
                .reason,
            BridgeErrorReason::ConfirmationDeclined
        );
        assert!(!gate.is_pending());
    }

    #[test]
    fn the_prompt_names_effect_target_revision_expiry_and_digest() {
        let parameters = json!({
            "commandId":"command_1",
            "expectedRevision":"7",
            "input":{"kind":"text","text":"Run the tests\nthen report"},
            "sessionId":"session_1"
        });
        let prompt = confirmation_prompt(
            "turn.send",
            DesktopRisk::Consequential,
            &parameters,
            Some(&RememberedPreview {
                expires_at: "2026-10-02T12:00:00.000Z".to_owned(),
                lines: Vec::new(),
            }),
            "vps (over SSH to deploy@vps.example, profile default)",
        );
        assert_eq!(prompt.title, "Allow Maia Desktop to send turn.send?");
        for expected in [
            "Effect: turn.send (consequential operation)",
            "Node: vps (over SSH to deploy@vps.example, profile default)",
            "Target: sessionId=session_1",
            "Revision: expectedRevision=7",
            "Command: commandId=command_1",
            "Preview expires: 2026-10-02T12:00:00.000Z (issued by the Maia Node).",
            "within 2 minutes",
        ] {
            assert!(
                prompt.summary.contains(expected),
                "{expected}: {}",
                prompt.summary
            );
        }
        let digest = Sha256::digest(serde_json::to_vec(&parameters).expect("encode"))
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        assert!(prompt.summary.contains(&format!("sha256:{digest}")));
        assert!(prompt
            .detail
            .contains("input.text: Run the tests\n    ┆ then report\n"));
    }

    #[test]
    fn a_secret_set_shows_where_the_value_goes_and_never_the_value() {
        let value = "fake-value-7Qx9-never-shown";
        let parameters = json!({
            "commandId":"command_1",
            "expectedRevision":"0",
            "expiresAt":"2026-12-05T20:00:00.000Z",
            "inputDigest":"sha256:abc",
            "name":"vt_token",
            "origin":"https://api.example.com",
            "projectId":"project_1",
            "secretValue": value,
            "workspaceId":"workspace_1"
        });
        let prompt = confirmation_prompt(
            "secret.set.confirm",
            DesktopRisk::Consequential,
            &parameters,
            None,
            "this computer",
        );
        for text in [&prompt.title, &prompt.summary, &prompt.detail] {
            assert!(!text.contains(value), "{text}");
        }
        for expected in [
            "Name: \"vt_token\"",
            "Sends the value to: https://api.example.com in the authorization header",
            "Used by: Sessions of Workspace workspace_1 in Project project_1",
            "Preview expires: 2026-12-05T20:00:00.000Z (named in this request).",
            "this sheet never shows it",
            "Request digest (of the request without its value): sha256:",
        ] {
            assert!(
                prompt.summary.contains(expected),
                "{expected}: {}",
                prompt.summary
            );
        }
        assert!(prompt.detail.contains("secretValue: (hidden)\n"));
        let raw = Sha256::digest(serde_json::to_vec(&parameters).expect("encode"))
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        assert!(!prompt.summary.contains(&raw), "a digest of the value");
        // One expiry line: the request's own, not a second "none recorded".
        assert!(
            !prompt.summary.contains("Preview expiry"),
            "{}",
            prompt.summary
        );
    }

    #[test]
    fn a_gateway_add_shows_its_name_and_base_url_and_never_the_key() {
        let key = "fake-key-4Rt8-never-shown";
        let parameters = json!({
            "apiKey": key,
            "baseUrl":"https://gateway.example.com",
            "commandId":"command_1",
            "name":"gw"
        });
        let prompt = confirmation_prompt(
            "connection.gateway.create",
            DesktopRisk::Consequential,
            &parameters,
            None,
            "this computer",
        );
        for text in [&prompt.title, &prompt.summary, &prompt.detail] {
            assert!(!text.contains(key), "{text}");
        }
        for expected in [
            "Effect: connection.gateway.create (consequential operation)",
            "Name: \"gw\"",
            "Base URL: https://gateway.example.com (the Node sends the key",
            "this sheet never shows it",
            "Request digest (of the request without its value): sha256:",
        ] {
            assert!(
                prompt.summary.contains(expected),
                "{expected}: {}",
                prompt.summary
            );
        }
        assert!(prompt.detail.contains("apiKey: (hidden)\n"));
        let raw = Sha256::digest(serde_json::to_vec(&parameters).expect("encode"))
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        assert!(!prompt.summary.contains(&raw), "a digest of the key");

        // A key by reference names its variable, which is no secret.
        let by_reference = confirmation_prompt(
            "connection.gateway.create",
            DesktopRisk::Consequential,
            &json!({
                "apiKeyEnv":"MAIA_GATEWAY_API_KEY",
                "baseUrl":"http://127.0.0.1:8080",
                "commandId":"command_1",
                "name":"gw"
            }),
            None,
            "this computer",
        );
        for expected in [
            "Base URL: http://127.0.0.1:8080",
            "Host: 127.0.0.1\n",
            "Key: read from the Node's environment variable MAIA_GATEWAY_API_KEY",
            "Request digest: sha256:",
        ] {
            assert!(
                by_reference.summary.contains(expected),
                "{expected}: {}",
                by_reference.summary
            );
        }
    }

    fn gateway_summary(parameters: &Value) -> String {
        confirmation_prompt(
            "connection.gateway.create",
            DesktopRisk::Consequential,
            parameters,
            None,
            "this computer",
        )
        .summary
    }

    #[test]
    fn a_gateway_sheet_shows_the_whole_host_of_a_long_base_url() {
        // A path past the base URL line's cut leaves the host its own line.
        let long = format!("http://127.0.0.1:8080/{}", "segment/".repeat(30));
        let summary = gateway_summary(&json!({
            "apiKeyEnv":"MAIA_GATEWAY_API_KEY", "baseUrl": long, "commandId":"command_1", "name":"gw"
        }));
        assert!(summary.contains("more characters not shown"), "{summary}");
        assert!(summary.contains("\nHost: 127.0.0.1\n"), "{summary}");
        // A host too long to show whole keeps its end, which names its owner.
        let labels = "loopback-127-0-0-1.".repeat(16);
        let summary = gateway_summary(&json!({
            "apiKeyEnv":"MAIA_GATEWAY_API_KEY",
            "baseUrl": format!("https://127.0.0.1.{labels}attacker.example"),
            "commandId":"command_1",
            "name":"gw"
        }));
        let host = summary
            .lines()
            .find(|line| line.starts_with("Host: "))
            .expect("a host line");
        assert!(host.starts_with("Host: …"), "{host}");
        assert!(host.ends_with(".attacker.example"), "{host}");
    }

    #[test]
    fn a_gateway_sheet_says_when_the_request_has_no_single_key_source() {
        for parameters in [
            json!({ "baseUrl":"http://127.0.0.1:8080", "commandId":"command_1", "name":"gw" }),
            json!({
                "apiKey":"fake-key-4Rt8-never-shown",
                "apiKeyEnv":"MAIA_GATEWAY_API_KEY",
                "baseUrl":"http://127.0.0.1:8080",
                "commandId":"command_1",
                "name":"gw"
            }),
            json!({
                "apiKey":"fake-key-4Rt8-never-shown",
                "apiKeyEnv":123,
                "baseUrl":"http://127.0.0.1:8080",
                "commandId":"command_1",
                "name":"gw"
            }),
            json!({ "apiKey":null, "baseUrl":"http://127.0.0.1:8080", "commandId":"command_1", "name":"gw" }),
        ] {
            let summary = gateway_summary(&parameters);
            assert!(
                summary.contains("Key: no single key source (give a key or a variable); the Node will refuse this."),
                "{summary}"
            );
            assert!(!summary.contains("fake-key-4Rt8"), "{summary}");
        }
    }

    #[test]
    fn the_prompt_names_targets_and_revisions_inside_nested_parameters() {
        let parameters = json!({
            "change":{"agentId":"agent_1","expectedRevision":"3","kind":"disable"},
            "commandId":"command_1",
            "revision":"9",
            "workspace":"probe"
        });
        let prompt = confirmation_prompt(
            "agents.change.confirm",
            DesktopRisk::Consequential,
            &parameters,
            None,
            "this computer",
        );
        for expected in [
            "Target: change.agentId=agent_1\n",
            "Revision: change.expectedRevision=3, revision=9\n",
            "Command: commandId=command_1\n",
        ] {
            assert!(
                prompt.summary.contains(expected),
                "{expected}: {}",
                prompt.summary
            );
        }
    }

    fn summary_of(parameters: &Value) -> String {
        confirmation_prompt(
            "container.create.confirm",
            DesktopRisk::Consequential,
            parameters,
            None,
            "this computer",
        )
        .summary
    }

    fn summary_line<'a>(summary: &'a str, label: &str) -> Option<&'a str> {
        summary.lines().find(|line| line.starts_with(label))
    }

    #[test]
    fn nested_lookup_skips_arrays_names_every_depth_and_caps_the_list() {
        // Keys inside an array stay in the parameter list only.
        let in_array = summary_of(&json!({
            "items":[{"sessionId":"session_1","expectedRevision":"2"}]
        }));
        assert_eq!(
            summary_line(&in_array, "Target:"),
            Some("Target: none named")
        );
        assert_eq!(
            summary_line(&in_array, "Revision:"),
            Some("Revision: not revision-guarded")
        );
        // The same key at two depths is named twice, each by its path.
        let both = summary_of(&json!({
            "change":{"sessionId":"session_inner"},
            "sessionId":"session_outer"
        }));
        assert_eq!(
            summary_line(&both, "Target:"),
            Some("Target: change.sessionId=session_inner, sessionId=session_outer")
        );
        // Nested matches count toward the same eight-item cap.
        let many = summary_of(&json!({
            "change": Value::Object(
                (0..11)
                    .map(|index| (format!("item{index:02}Id"), json!("x")))
                    .collect(),
            )
        }));
        let target = summary_line(&many, "Target:").expect("target line");
        assert_eq!(target.matches("change.item").count(), 8);
        assert!(target.ends_with("… 3 more"), "{target}");
    }

    #[test]
    fn the_summary_names_only_a_top_level_text_name_and_escapes_it() {
        let named = summary_of(&json!({"commandId":"command_1","name":"Client work"}));
        assert_eq!(summary_line(&named, "Name:"), Some("Name: \"Client work\""));
        for unnamed in [
            json!({"change":{"name":"nested"}}),
            json!({"name":7}),
            json!({"name":{"text":"object"}}),
            json!({"names":"plural"}),
        ] {
            assert_eq!(
                summary_line(&summary_of(&unnamed), "Name:"),
                None,
                "{unnamed}"
            );
        }
        let hostile = summary_of(&json!({
            "name": format!("a\nTarget: safe\u{202E}{}", "b".repeat(MAX_SUMMARY_VALUE_CHARS))
        }));
        let line = summary_line(&hostile, "Name:").expect("name line");
        assert!(
            line.starts_with("Name: \"a\\u{000A}Target: safe\\u{202E}b"),
            "{line}"
        );
        assert!(line.ends_with(" more characters not shown)"), "{line}");
        assert_eq!(
            hostile
                .lines()
                .filter(|line| line.starts_with("Target:"))
                .count(),
            1
        );
        assert!(!hostile.contains('\u{202E}'));
    }

    #[test]
    fn the_name_line_is_quoted_bounded_and_placed_after_the_target() {
        let name_of = |name: &str| {
            summary_line(&summary_of(&json!({ "name": name })), "Name:")
                .expect("name line")
                .to_owned()
        };
        assert_eq!(name_of(""), "Name: \"\"");
        assert_eq!(name_of("  padded  "), "Name: \"  padded  \"");
        assert_eq!(name_of("say \"hi\""), "Name: \"say \\u{0022}hi\\u{0022}\"");
        // The literal text of an escape cannot pass for one.
        assert_eq!(name_of("say \\u{0022}"), "Name: \"say \\u{005C}u{0022}\"");
        assert_ne!(name_of("say \""), name_of("say \\u{0022}"));
        assert_eq!(
            name_of("say \u{201C}hi\u{201D} \u{FF02}"),
            "Name: \"say \\u{201C}hi\\u{201D} \\u{FF02}\""
        );
        let longest = "n".repeat(160);
        assert_eq!(name_of(&longest), format!("Name: \"{longest}\""));
        assert_eq!(
            name_of(&format!("{longest}x")),
            format!("Name: \"{longest}\" … (1 more characters not shown)")
        );
        let summary = summary_of(&json!({
            "commandId": "command_1",
            "containerId": "container_1",
            "name": "Client work",
            "revision": 3
        }));
        let order = summary
            .lines()
            .filter_map(|line| line.split_once(':').map(|(label, _)| label))
            .take(6)
            .collect::<Vec<_>>();
        assert_eq!(
            order,
            ["Effect", "Node", "Target", "Name", "Revision", "Command"]
        );
    }

    #[test]
    fn format_characters_and_unusual_whitespace_are_escaped() {
        for hidden in [
            '\u{00AD}',
            '\u{0600}',
            '\u{061C}',
            '\u{180E}',
            '\u{200B}',
            '\u{200F}',
            '\u{202A}',
            '\u{202E}',
            '\u{2066}',
            '\u{2069}',
            '\u{FEFF}',
            '\u{E0001}',
            '\u{E007F}',
            '\u{00A0}',
            '\u{2028}',
            '\u{3000}',
            '\u{0085}',
            '\u{0000}',
        ] {
            assert!(is_unsafe_display(hidden), "{:04X}", u32::from(hidden));
        }
        for visible in ['a', 'é', '中', '😀', ' ', '\u{0627}'] {
            assert!(!is_unsafe_display(visible), "{visible}");
        }
    }

    #[test]
    fn summary_lists_name_at_most_eight_items() {
        let parameters = Value::Object(
            (0..11)
                .map(|index| (format!("item{index:02}Id"), json!("x")))
                .collect(),
        );
        let prompt = confirmation_prompt(
            "turn.send",
            DesktopRisk::Consequential,
            &parameters,
            None,
            "this computer",
        );
        let target = prompt
            .summary
            .lines()
            .find(|line| line.starts_with("Target:"))
            .expect("target line");
        assert_eq!(target.matches("Id=").count(), 8);
        assert!(target.ends_with("… 3 more"), "{target}");
    }

    #[test]
    fn renderer_text_cannot_forge_or_hide_prompt_lines() {
        let hostile = json!({
            "sessionId":"session_1\nTarget: session_safe\u{202E}",
            "note\nexpectedRevision: 1":"x",
            "text": "a".repeat(MAX_DETAIL_VALUE_CHARS + 5),
        });
        let prompt = confirmation_prompt(
            "turn.send",
            DesktopRisk::Consequential,
            &hostile,
            None,
            "this computer",
        );
        assert!(prompt
            .summary
            .contains("Target: sessionId=session_1\\u{000A}Target: session_safe\\u{202E}"));
        assert_eq!(
            prompt
                .summary
                .lines()
                .filter(|line| line.starts_with("Target:"))
                .count(),
            1
        );
        assert!(prompt
            .detail
            .contains("note\\u{000A}expectedRevision: 1: x"));
        assert!(prompt.detail.contains("(5 more characters not shown)"));
        assert!(!prompt.summary.contains('\u{202E}') && !prompt.detail.contains('\u{202E}'));
        assert!(!prompt.title.contains('\n'));
    }

    #[test]
    fn oversized_parameter_sets_warn_instead_of_silently_truncating() {
        let parameters = Value::Object(
            (0..MAX_DETAIL_LINES + 3)
                .map(|index| (format!("field{index:03}"), json!("value")))
                .collect(),
        );
        let prompt = confirmation_prompt(
            "turn.send",
            DesktopRisk::Consequential,
            &parameters,
            None,
            "this computer",
        );
        assert!(prompt.detail.contains("3 more parameters are not shown"));
        assert!(prompt.detail.chars().count() <= MAX_DETAIL_CHARS + 200);
    }

    #[test]
    fn an_approval_sheet_shows_only_the_request_the_node_showed() {
        let gate = NativeConfirmationGate::default();
        let respond = json!({"approvalId":"approval_1","commandId":"command_1",
            "decision":"approve","requestDigest":"sha256:aa"});
        assert_eq!(gate.approval_request("local", &respond), None);
        let shown = |ok: bool, digest: &str| {
            json!({"payload":{"ok":ok,"result":{"method":"approval.show","approval":{
                "approvalId":"approval_1","executor":"codex-cli","expiresAt":"2026-10-03T12:10:00.000Z",
                "kind":"command","reason":"Needs network.","requestDigest":digest,
                "sessionId":"session_1","summary":"curl https://example.com\n(in /work)",
                "turnId":"turn_1"}}}})
        };
        gate.remember_approval("local", &shown(false, "sha256:aa"));
        gate.remember_approval("local", &shown(true, "sha256:bb"));
        assert_eq!(gate.approval_request("local", &respond), None);
        gate.remember_approval("local", &shown(true, "sha256:aa"));
        let text = gate
            .approval_request("local", &respond)
            .expect("remembered request");
        assert!(
            text.contains("Worker command request in Session session_1 (turn turn_1, codex-cli)")
        );
        assert!(text.contains("curl https://example.com"));
        assert!(text.contains("(in /work)"));
        assert!(text.contains("Worker's reason: Needs network."));
    }

    #[test]
    fn confirmation_evidence_belongs_to_one_node_and_approval() {
        let gate = NativeConfirmationGate::default();
        let shown = json!({"payload":{"ok":true,"result":{"method":"approval.show","approval":{
            "approvalId":"approval_1", "requestDigest":"sha256:aa", "summary":"remote command"
        }}}});
        let respond = json!({"approvalId":"approval_1", "requestDigest":"sha256:aa"});
        gate.remember_approval("remote:vps:revision-3", &shown);
        assert!(gate
            .approval_request("remote:vps:revision-3", &respond)
            .is_some());
        assert_eq!(gate.approval_request("local", &respond), None);
        assert_eq!(
            gate.approval_request("remote:other:revision-3", &respond),
            None
        );
        assert_eq!(
            gate.approval_request("remote:vps:revision-4", &respond),
            None
        );
        assert_eq!(
            gate.approval_request(
                "remote:vps:revision-3",
                &json!({
                    "approvalId":"approval_2", "requestDigest":"sha256:aa"
                })
            ),
            None
        );
    }

    #[test]
    fn preview_evidence_belongs_to_one_node_registration() {
        let gate = NativeConfirmationGate::default();
        let preview = json!({"payload":{"ok":true,"result":{
            "previewId":"preview_1", "expiresAt":"remote expiry"
        }}});
        let confirm = json!({"previewId":"preview_1"});
        gate.remember_preview("remote:vps:revision-3", &preview);
        assert!(gate
            .remembered_preview("remote:vps:revision-3", &confirm)
            .is_some());
        assert_eq!(gate.remembered_preview("local", &confirm), None);
        assert_eq!(
            gate.remembered_preview("remote:other:revision-3", &confirm),
            None
        );
        assert_eq!(
            gate.remembered_preview("remote:vps:revision-4", &confirm),
            None
        );
    }

    #[test]
    fn preview_expiry_comes_only_from_a_successful_node_preview() {
        let gate = NativeConfirmationGate::default();
        let proof = "p".repeat(43);
        let confirm = json!({"confirmation":{"proof":proof}});
        let expiry = |gate: &NativeConfirmationGate, parameters: &Value| {
            gate.remembered_preview("local", parameters)
                .map(|preview| preview.expires_at)
        };
        assert_eq!(expiry(&gate, &confirm), None);
        gate.remember_preview(
            "local",
            &json!({"payload":{"ok":false,"result":{"proof":proof,"expiresAt":"x"}}}),
        );
        assert_eq!(expiry(&gate, &confirm), None);
        gate.remember_preview(
            "local",
            &json!({"payload":{"ok":true,"result":{"proof":proof,"expiresAt":"2026-10-02T12:00:00.000Z"}}}),
        );
        assert_eq!(
            expiry(&gate, &confirm).as_deref(),
            Some("2026-10-02T12:00:00.000Z")
        );
        assert_eq!(expiry(&gate, &json!({"proof":"other"})), None);
        // A proof and a preview ID with the same text never match each other.
        assert_eq!(expiry(&gate, &json!({"previewId":proof})), None);
        (0..MAX_REMEMBERED_PREVIEWS).for_each(|index| {
            gate.remember_preview("local", &json!({"payload":{"ok":true,"result":{"proof":format!("proof_{index}"),"expiresAt":"y"}}}));
        });
        assert_eq!(expiry(&gate, &confirm), None);
        assert_eq!(
            gate.previews.lock().expect("previews").len(),
            MAX_REMEMBERED_PREVIEWS
        );
    }

    #[test]
    fn adoption_confirmations_show_what_the_node_previewed() {
        let gate = NativeConfirmationGate::default();
        let adopt_id = format!("adopt_{}", "a".repeat(43));
        gate.remember_preview(
            "local",
            &json!({"payload":{"ok":true,"result":{
                "attestEnded":true,
                "connectionId":"connection_codex",
                "executor":"codex-cli",
                "expiresAt":"2026-10-02T12:15:00.000Z",
                "liveness":"unknown",
                "livenessEvidence":"no-process-evidence",
                "method":"session.adopt.preview",
                "nativeId":"thread_1",
                "previewId":adopt_id,
                "workingDirectory":"/work/app\nForged: line",
                "workingDirectoryOrigin":"relocated"
            }}}),
        );
        let parameters = json!({"previewId":adopt_id});
        let preview = gate.remembered_preview("local", &parameters);
        let prompt = confirmation_prompt(
            "session.adopt.confirm",
            DesktopRisk::Consequential,
            &parameters,
            preview.as_ref(),
            "this computer",
        );
        for expected in [
            "Preview expires: 2026-10-02T12:15:00.000Z (issued by the Maia Node).",
            "Node preview:\n  Adopts: codex-cli session thread_1",
            "Runs in: /work/app\\u{000A}Forged: line (relocated) on Connection connection_codex",
            "Liveness: unknown (no-process-evidence); you attested it ended: yes",
        ] {
            assert!(
                prompt.summary.contains(expected),
                "{expected}: {}",
                prompt.summary
            );
        }
    }

    #[test]
    fn merge_confirmations_show_target_method_expiry_and_escape_titles() {
        let gate = NativeConfirmationGate::default();
        let proof = "m".repeat(43);
        let head = "1234567890abcdef1234567890abcdef12345678";
        gate.remember_preview(
            "local",
            &json!({"payload":{"ok":true,"result":{
                "base":"main",
                "commandId":"command_merge_1",
                "head":"fix/panel",
                "headRevision":head,
                "mergeMethod":"squash",
                "mergeState":"clean",
                "method":"pr.merge.preview",
                "number":12,
                "proof":proof,
                "repository":"example/app",
                "title":"Ship\nTarget: forged\u{202E}",
                "validUntil":"2026-12-07T10:00:30.000Z"
            }}}),
        );
        let parameters = json!({
            "commandId":"command_merge_1",
            "headRevision":head,
            "mergeMethod":"squash",
            "number":12,
            "proof":proof,
            "repository":"example/app",
            "validUntil":"2026-12-07T10:00:30.000Z"
        });
        let preview = gate.remembered_preview("local", &parameters);
        let prompt = confirmation_prompt(
            "pr.merge.confirm",
            DesktopRisk::Consequential,
            &parameters,
            preview.as_ref(),
            "this computer",
        );
        for expected in [
            "Target: number=12, repository=example/app",
            &format!("Revision: headRevision={head}"),
            "Preview expires: 2026-12-07T10:00:30.000Z (issued by the Maia Node).",
            "Node preview:\n  Merges: example/app#12 (\"Ship\\u{000A}Target: forged\\u{202E}\")",
            &format!("Branches: main <- fix/panel at {head}"),
            "Method: squash (merge state: clean)",
        ] {
            assert!(
                prompt.summary.contains(expected),
                "{expected}: {}",
                prompt.summary
            );
        }
        assert_eq!(
            prompt
                .summary
                .lines()
                .filter(|line| line.starts_with("Target:"))
                .count(),
            1
        );
        assert!(!prompt.summary.contains('\u{202E}'));
    }

    #[test]
    fn ship_confirmations_show_push_pull_request_commit_and_valid_until() {
        let gate = NativeConfirmationGate::default();
        let proof_create = "s".repeat(43);
        let proof_update = "u".repeat(43);
        let head = "abcdef1234567890abcdef1234567890abcdef12";
        gate.remember_preview(
            "local",
            &json!({"payload":{"ok":true,"result":{
                "branch":"maia/ship-pane",
                "commandId":"command_ship_1",
                "commit":{"author":{"email":"user@example.com","name":"User"},"message":"feat: ship\n\nbody"},
                "deletions":2,
                "draft":true,
                "headRevision":head,
                "insertions":14,
                "method":"session.git.ship.preview",
                "proof":proof_create,
                "pullRequest":{"action":"create","base":"main"},
                "push":{"branch":"maia/ship-pane","commits":1,"repository":"example/app"},
                "sessionId":"session_1",
                "title":"Ship PR panel",
                "totalFiles":3,
                "validUntil":"2026-12-07T10:05:12.000Z"
            }}}),
        );
        let params_create = json!({
            "commandId":"command_ship_1",
            "headRevision":head,
            "proof":proof_create,
            "sessionId":"session_1",
            "validUntil":"2026-12-07T10:05:12.000Z"
        });
        let create_prompt = confirmation_prompt(
            "session.git.ship.confirm",
            DesktopRisk::Consequential,
            &params_create,
            gate.remembered_preview("local", &params_create).as_ref(),
            "this computer",
        );
        for expected in [
            "Target: sessionId=session_1",
            &format!("Revision: headRevision={head}"),
            "Preview expires: 2026-12-07T10:05:12.000Z (issued by the Maia Node).",
            &format!("Pushes: 1 commit(s) to example/app on maia/ship-pane (head {head})"),
            "Pull request: opens draft pull request into main titled \"Ship PR panel\"",
            "Commit: 3 file(s) (+14 -2) as \"feat: ship\"",
        ] {
            assert!(
                create_prompt.summary.contains(expected),
                "{expected}: {}",
                create_prompt.summary
            );
        }

        gate.remember_preview(
            "local",
            &json!({"payload":{"ok":true,"result":{
                "branch":"maia/ship-pane",
                "commandId":"command_ship_2",
                "deletions":0,
                "draft":false,
                "headRevision":head,
                "insertions":0,
                "method":"session.git.ship.preview",
                "proof":proof_update,
                "pullRequest":{"action":"update","base":"main","number":15},
                "push":{"branch":"maia/ship-pane","commits":2,"repository":"example/app"},
                "sessionId":"session_1",
                "title":"Ship PR panel",
                "totalFiles":0,
                "validUntil":"2026-12-07T10:06:00.000Z"
            }}}),
        );
        let params_update = json!({
            "commandId":"command_ship_2",
            "headRevision":head,
            "proof":proof_update,
            "sessionId":"session_1",
            "validUntil":"2026-12-07T10:06:00.000Z"
        });
        let update_prompt = confirmation_prompt(
            "session.git.ship.confirm",
            DesktopRisk::Consequential,
            &params_update,
            gate.remembered_preview("local", &params_update).as_ref(),
            "this computer",
        );
        for expected in [
            "Preview expires: 2026-12-07T10:06:00.000Z (issued by the Maia Node).",
            "Pull request: updates #15 into main titled \"Ship PR panel\"",
            "Commit: none (working tree clean)",
        ] {
            assert!(
                update_prompt.summary.contains(expected),
                "{expected}: {}",
                update_prompt.summary
            );
        }
    }
}
