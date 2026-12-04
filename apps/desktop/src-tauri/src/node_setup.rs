//! Bundled Node setup: Maia.app carries one `@maiaos/node` release, the
//! Node.js that runs it and the `maia-node` that installs it. When the
//! profile's Maia home has no usable Node, the shell installs that release and
//! selects it with the Node's own `release install --from` and `release use`,
//! and installs the per-user service with the Node's own
//! `service install --yes`. The shell only decides whether to run them; the
//! Node writes every file, with the same checks a person's command gets.

use serde_json::Value;
use std::{
    ffi::OsString,
    io::Write,
    path::{Component, Path, PathBuf},
};

const BUNDLE_SCHEMA: &str = "maia.desktop-node-bundle/v1";
const MAX_MANIFEST_BYTES: u64 = 4_096;
/// Where the installed Node's program sits inside a version directory.
const INSTALLED_PROGRAM: &str = "node_modules/@maiaos/node/dist/bin/maia-node.mjs";

/// Runs one program with arguments to its end and returns its stdout, or why not.
pub type Runner<'a> = &'a dyn Fn(&Path, &[OsString]) -> Result<Vec<u8>, String>;

/// The bundle as its manifest names it, every path checked to stay inside it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NodeBundle {
    version: String,
    archive: PathBuf,
    installer: PathBuf,
    runtime: PathBuf,
    /// The interpreter inside the installed version directory.
    interpreter: PathBuf,
}

/// A relative path with plain parts only, so it cannot leave its base.
fn plain_relative(text: &str) -> Option<PathBuf> {
    let path = PathBuf::from(text);
    (!text.is_empty()
        && path
            .components()
            .all(|component| matches!(component, Component::Normal(_))))
    .then_some(path)
}

/// A version the Node installs: letters, digits, dots and hyphens, not leading with a dot.
fn plain_version(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 64
        && !text.starts_with('.')
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'))
}

impl NodeBundle {
    /// Reads `manifest.json` in `directory`; none when it is missing, malformed or names a missing file.
    pub fn load(directory: &Path) -> Option<Self> {
        use std::io::Read;

        let mut text = Vec::new();
        std::fs::File::open(directory.join("manifest.json"))
            .ok()?
            .take(MAX_MANIFEST_BYTES + 1)
            .read_to_end(&mut text)
            .ok()?;
        if text.len() as u64 > MAX_MANIFEST_BYTES {
            return None;
        }
        let manifest: Value = serde_json::from_slice(&text).ok()?;
        if manifest["schema"] != BUNDLE_SCHEMA {
            return None;
        }
        let version = manifest["version"].as_str().filter(|v| plain_version(v))?;
        let inside = |key: &str| {
            manifest[key]
                .as_str()
                .and_then(plain_relative)
                .map(|path| directory.join(path))
                .filter(|path| path.is_file())
        };
        Some(Self {
            version: version.to_owned(),
            archive: inside("archive")?,
            installer: inside("installer")?,
            runtime: inside("runtime")?,
            interpreter: manifest["interpreter"].as_str().and_then(plain_relative)?,
        })
    }

    pub fn version(&self) -> &str {
        &self.version
    }
}

/// What setup did to the Maia home.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Prepared {
    /// The home already selects this version or a newer one for the profile.
    Kept,
    /// Setup installed the bundled version and selected it for the profile.
    Installed,
}

fn os(parts: &[&str]) -> Vec<OsString> {
    parts.iter().map(OsString::from).collect()
}

/// The `result` of a `--json` answer that says `ok`, else the Node's message.
fn result_of(stdout: &[u8]) -> Result<Value, String> {
    let answer: Value =
        serde_json::from_slice(stdout).map_err(|_| "the answer was not JSON".to_owned())?;
    if answer["ok"] == Value::Bool(true) {
        return Ok(answer["result"].clone());
    }
    let message = answer["error"]["message"]
        .as_str()
        .unwrap_or("the command failed");
    Err(message.chars().take(512).collect())
}

/// `X.Y.Z-<channel>.<numbers>` as its channel and the numbers that order its builds.
fn build_key(version: &str) -> Option<(&str, Vec<u64>)> {
    let (base, prerelease) = version.split_once('-')?;
    let mut parts = prerelease.split('.');
    let channel = parts.next()?;
    let numbers = base
        .split('.')
        .chain(parts)
        .map(|part| part.parse().ok())
        .collect::<Option<Vec<u64>>>()?;
    Some((channel, numbers))
}

/// True only when both are builds of one channel and `installed` is the older
/// one. Another channel or a version this shell cannot read is kept: setup
/// never replaces a choice it cannot order.
pub fn older(installed: &str, bundled: &str) -> bool {
    match (build_key(installed), build_key(bundled)) {
        (Some((a, left)), Some((b, right))) => a == b && left < right,
        _ => false,
    }
}

/// Makes the profile's Maia home select a usable Node: keeps a selection of
/// this version or a newer one, else installs the bundled version and selects
/// it, through the installed Node's own `release use` and interpreter, so the
/// selection never points into the app. A home bound to another profile is
/// left as it is.
pub fn prepare(
    bundle: &NodeBundle,
    home: &Path,
    profile: &str,
    run: Runner<'_>,
) -> Result<Prepared, String> {
    let installer = bundle.installer.as_os_str().to_owned();
    let mut status = vec![installer.clone()];
    status.extend(os(&["release", "status", "--json"]));
    let result = result_of(&run(&bundle.runtime, &status)?)
        .map_err(|message| format!("release status: {message}"))?;
    let selected = &result["selected"];
    if let (Some(version), Some(served)) =
        (selected["version"].as_str(), selected["profile"].as_str())
    {
        if served != profile {
            return Err(format!(
                "this Maia home serves profile '{served}', not '{profile}'"
            ));
        }
        if !older(version, &bundle.version) {
            return Ok(Prepared::Kept);
        }
    }
    let mut install = vec![installer];
    install.extend(os(&["release", "install", &bundle.version, "--from"]));
    install.push(bundle.archive.as_os_str().to_owned());
    install.push("--json".into());
    result_of(&run(&bundle.runtime, &install)?)
        .map_err(|message| format!("release install: {message}"))?;
    let tree = home.join("versions").join(&bundle.version);
    let mut select = vec![tree.join(INSTALLED_PROGRAM).into_os_string()];
    select.extend(os(&[
        "release",
        "use",
        &bundle.version,
        "--profile",
        profile,
        "--yes",
        "--json",
    ]));
    result_of(&run(&tree.join(&bundle.interpreter), &select)?)
        .map_err(|message| format!("release use: {message}"))?;
    Ok(Prepared::Installed)
}

/// `maia-node service install|remove --profile <p> --yes --json` through the home's launcher.
pub fn service(launcher: &Path, step: &str, profile: &str, run: Runner<'_>) -> Result<(), String> {
    let arguments = os(&["service", step, "--profile", profile, "--yes", "--json"]);
    result_of(&run(launcher, &arguments)?)
        .map(drop)
        .map_err(|message| format!("service {step}: {message}"))
}

/// The setup log: `~/Library/Logs/Maia/desktop-<profile>.log`, beside the service's log.
pub fn log_path(home: Option<OsString>, profile: &str) -> Option<PathBuf> {
    home.map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .map(|path| {
            path.join("Library/Logs/Maia")
                .join(format!("desktop-{profile}.log"))
        })
}

/// Appends one line to the setup log and stderr; a log that cannot be written loses only the line.
pub fn log(profile: &str, line: &str) {
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    let entry = format!("{seconds} {line}\n");
    eprint!("maia-desktop: {entry}");
    let Some(path) = log_path(std::env::var_os("HOME"), profile) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = file.write_all(entry.as_bytes());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn bundle_in(manifest: &str) -> (PathBuf, Option<NodeBundle>) {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let directory = std::env::temp_dir().join(format!(
            "maia-bundle-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        for file in ["release.tar.gz", "installer/maia-node.mjs", "runtime/node"] {
            let path = directory.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "").unwrap();
        }
        std::fs::write(directory.join("manifest.json"), manifest).unwrap();
        let bundle = NodeBundle::load(&directory);
        (directory, bundle)
    }

    const MANIFEST: &str = r#"{"schema":"maia.desktop-node-bundle/v1","version":"0.1.0-canary.90","archive":"release.tar.gz","installer":"installer/maia-node.mjs","runtime":"runtime/node","interpreter":"runtime/bin/node"}"#;

    #[test]
    fn a_bundle_loads_only_from_its_own_files() {
        let (directory, bundle) = bundle_in(MANIFEST);
        let bundle = bundle.expect("bundle");
        assert_eq!(bundle.version(), "0.1.0-canary.90");
        assert_eq!(bundle.archive, directory.join("release.tar.gz"));
        for (from, to) in [
            ("\"release.tar.gz\"", "\"../release.tar.gz\""),
            ("\"release.tar.gz\"", "\"/etc/hosts\""),
            ("\"release.tar.gz\"", "\"missing.tar.gz\""),
            ("\"runtime/bin/node\"", "\"../bin/node\""),
            ("0.1.0-canary.90", "../canary"),
            ("desktop-node-bundle/v1", "desktop-node-bundle/v2"),
        ] {
            let (_, refused) = bundle_in(&MANIFEST.replace(from, to));
            assert_eq!(refused, None, "{to}");
        }
        let (_, refused) = bundle_in("not json");
        assert_eq!(refused, None);
        assert_eq!(NodeBundle::load(Path::new("/missing")), None);
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn only_an_older_build_of_the_same_channel_is_replaced() {
        assert!(older("0.1.0-canary.89", "0.1.0-canary.90"));
        assert!(older("0.1.0-canary.90", "0.2.0-canary.1"));
        assert!(!older("0.1.0-canary.90", "0.1.0-canary.90"));
        assert!(!older("0.1.0-canary.91", "0.1.0-canary.90"));
        assert!(older("0.1.0-canary.9", "0.1.0-canary.10"));
        assert!(older(
            "0.1.0-nightly.20261023.1",
            "0.1.0-nightly.20261024.1"
        ));
        assert!(!older("0.1.0-nightly.20261023.1", "0.1.0-canary.90"));
        assert!(!older("custom", "0.1.0-canary.90"));
    }

    fn run_prepare(
        selected: &str,
        answers: Vec<Result<&'static str, String>>,
    ) -> (Result<Prepared, String>, Vec<Vec<String>>) {
        let (_directory, bundle) = bundle_in(MANIFEST);
        let bundle = bundle.unwrap();
        let status = format!(r#"{{"ok":true,"result":{{"installed":[]{selected}}}}}"#);
        let (calls, queue) = (RefCell::new(Vec::new()), RefCell::new(answers));
        let status = RefCell::new(Some(status));
        let run = |program: &Path, arguments: &[OsString]| {
            let mut call = vec![program.to_string_lossy().into_owned()];
            call.extend(arguments.iter().map(|a| a.to_string_lossy().into_owned()));
            calls.borrow_mut().push(call);
            if let Some(status) = status.borrow_mut().take() {
                return Ok(status.into_bytes());
            }
            queue
                .borrow_mut()
                .remove(0)
                .map(|text| text.as_bytes().to_vec())
        };
        let result = prepare(&bundle, Path::new("/home/maia"), "work", &run);
        (result, calls.into_inner())
    }

    const OK: &str = r#"{"ok":true,"result":{}}"#;

    #[test]
    fn an_empty_home_gets_the_bundled_version_installed_and_selected() {
        let (result, calls) = run_prepare("", vec![Ok(OK), Ok(OK)]);
        assert_eq!(result, Ok(Prepared::Installed));
        assert_eq!(calls.len(), 3);
        assert_eq!(&calls[0][2..], ["release", "status", "--json"]);
        assert_eq!(&calls[1][2..5], ["release", "install", "0.1.0-canary.90"]);
        assert_eq!(calls[1][5], "--from");
        assert!(calls[1][6].ends_with("/release.tar.gz"));
        assert_eq!(
            calls[2][0],
            "/home/maia/versions/0.1.0-canary.90/runtime/bin/node"
        );
        assert_eq!(
            calls[2][1],
            "/home/maia/versions/0.1.0-canary.90/node_modules/@maiaos/node/dist/bin/maia-node.mjs"
        );
        assert_eq!(
            &calls[2][2..],
            [
                "release",
                "use",
                "0.1.0-canary.90",
                "--profile",
                "work",
                "--yes",
                "--json"
            ]
        );
    }

    #[test]
    fn a_newer_or_equal_selection_is_kept_and_an_older_one_upgraded() {
        for kept in [
            "0.1.0-canary.90",
            "0.1.0-canary.95",
            "0.1.0-nightly.20261201.1",
        ] {
            let selected = format!(r#","selected":{{"version":"{kept}","profile":"work"}}"#);
            let (result, calls) = run_prepare(&selected, vec![]);
            assert_eq!(result, Ok(Prepared::Kept), "{kept}");
            assert_eq!(calls.len(), 1);
        }
        let older = r#","selected":{"version":"0.1.0-canary.80","profile":"work"}"#;
        let (result, calls) = run_prepare(older, vec![Ok(OK), Ok(OK)]);
        assert_eq!(result, Ok(Prepared::Installed));
        assert_eq!(calls.len(), 3);
    }

    #[test]
    fn a_home_of_another_profile_or_a_refusal_is_a_named_failure() {
        let other = r#","selected":{"version":"0.1.0-canary.80","profile":"default"}"#;
        let (result, calls) = run_prepare(other, vec![]);
        assert!(result.unwrap_err().contains("serves profile 'default'"));
        assert_eq!(calls.len(), 1);
        let refused = r#"{"ok":false,"error":{"code":"release_refused","message":"disk full"}}"#;
        let (result, calls) = run_prepare("", vec![Ok(refused)]);
        assert_eq!(result, Err("release install: disk full".into()));
        assert_eq!(calls.len(), 2);
        let (result, _) = run_prepare("", vec![Ok(OK), Err("timed out".into())]);
        assert_eq!(result, Err("timed out".into()));
    }

    #[test]
    fn the_service_step_runs_the_launcher_with_yes() {
        let calls = RefCell::new(Vec::new());
        let run = |program: &Path, arguments: &[OsString]| {
            calls
                .borrow_mut()
                .push((program.to_path_buf(), arguments.to_vec()));
            Ok(OK.as_bytes().to_vec())
        };
        assert_eq!(
            service(Path::new("/h/bin/maia-node"), "install", "work", &run),
            Ok(())
        );
        assert_eq!(
            calls.borrow()[0].1,
            os(&["service", "install", "--profile", "work", "--yes", "--json"])
        );
        let refuse = |_: &Path, _: &[OsString]| {
            Ok(br#"{"ok":false,"error":{"message":"path_unsafe"}}"#.to_vec())
        };
        assert_eq!(
            service(Path::new("/h/bin/maia-node"), "install", "work", &refuse),
            Err("service install: path_unsafe".into())
        );
    }

    #[test]
    fn the_log_sits_beside_the_service_log() {
        assert_eq!(
            log_path(Some("/Users/a".into()), "work"),
            Some(PathBuf::from("/Users/a/Library/Logs/Maia/desktop-work.log"))
        );
        assert_eq!(log_path(Some("relative".into()), "work"), None);
        assert_eq!(log_path(None, "work"), None);
    }
}
