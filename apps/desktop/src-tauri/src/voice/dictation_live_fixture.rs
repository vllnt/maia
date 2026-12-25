//! Opt-in live proof of the on-device dictation shim, ignored by default.
//!
//! macOS privacy controls read the launching app's Info.plist, so the test
//! wraps the real shim (built with its test-only file input) in a small
//! ad hoc signed `.app` that carries Maia's usage strings, launches it
//! through LaunchServices and feeds it two `say` clips at real-time pace.
//! The first run asks for Speech Recognition permission for the fixture
//! app. Reset it afterwards with
//! `tccutil reset SpeechRecognition dev.maia.desktop.dictation-fixture`.
//!
//! Baseline from the October 2026 spike on a macOS host: first partial
//! about 550 ms after the audio starts, final about 50-60 ms after the
//! audio ends, English and French exact.
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

const FIXTURE_ID: &str = "dev.maia.desktop.dictation-fixture";
const MAX_FIRST_PARTIAL_MS: f64 = 1500.0;
const MAX_FINAL_AFTER_END_MS: f64 = 500.0;

fn run(command: &mut Command) {
    let status = command.status().expect("fixture tool");
    assert!(status.success(), "{command:?} failed");
}

fn manifest() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

/// Builds the fixture app around the real shim and Maia's usage strings.
fn build_app(root: &Path) -> PathBuf {
    let app = root.join("MaiaDictationFixture.app");
    let contents = app.join("Contents");
    fs::create_dir_all(contents.join("MacOS")).expect("app bundle");
    let native = manifest().join("native");
    run(Command::new("clang")
        .args(["-fobjc-arc", "-DMAIA_DICTATION_FIXTURE", "-o"])
        .arg(contents.join("MacOS/maia-dictation-fixture"))
        .arg(native.join("macos_dictation.m"))
        .arg(native.join("testing/macos_dictation_fixture.m"))
        .args([
            "-framework",
            "AVFoundation",
            "-framework",
            "Foundation",
            "-framework",
            "Speech",
        ]));
    let usage = fs::read_to_string(manifest().join("Info.plist")).expect("Maia Info.plist");
    let keys = usage
        .split_once("<dict>")
        .and_then(|(_, rest)| rest.split_once("</dict>"))
        .map(|(keys, _)| keys)
        .expect("usage strings");
    fs::write(
        contents.join("Info.plist"),
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\"><dict>\
             <key>CFBundleIdentifier</key><string>{FIXTURE_ID}</string>\
             <key>CFBundleExecutable</key><string>maia-dictation-fixture</string>\
             <key>CFBundlePackageType</key><string>APPL</string>{keys}</dict></plist>\n"
        ),
    )
    .expect("fixture Info.plist");
    run(Command::new("codesign")
        .args(["--force", "--sign", "-"])
        .arg(&app));
    app
}

fn words(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .map(|character| {
            if character.is_alphanumeric() {
                character
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn field(output: &str, name: &str) -> String {
    output
        .lines()
        .find_map(|line| line.strip_prefix(&format!("{name}=")))
        .unwrap_or_else(|| panic!("fixture output lacks {name}: {output}"))
        .to_owned()
}

#[test]
#[ignore = "requires MAIA_LIVE_DICTATION=1, macOS on-device speech models and Speech Recognition permission for the fixture app"]
fn on_device_dictation_transcribes_english_and_french_clips_within_the_spike_baseline() {
    assert_eq!(env::var("MAIA_LIVE_DICTATION").as_deref(), Ok("1"));
    let root = manifest().join("target/dictation-live");
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).expect("fixture directory");
    let app = build_app(&root);
    for (locale, voice, spoken) in [
        (
            "en-US",
            "Samantha",
            "Please open the release checklist and summarize the three failing tests",
        ),
        (
            "fr-FR",
            "Thomas",
            "Ouvre la liste de contrôle de la version et résume les trois tests en échec",
        ),
    ] {
        let clip = root.join(format!("{locale}.aiff"));
        run(Command::new("say")
            .args(["-v", voice, "-o"])
            .arg(&clip)
            .arg(spoken));
        let output_path = root.join(format!("{locale}.log"));
        run(Command::new("open")
            .args(["-W", "-n", "--stdout"])
            .arg(&output_path)
            .arg(&app)
            .arg("--args")
            .arg(locale)
            .arg(&clip));
        let output = fs::read_to_string(&output_path).expect("fixture output");
        println!("{locale}: {}", output.replace('\n', " "));
        let first_partial: f64 = field(&output, "first_partial_ms").parse().unwrap();
        let after_end: f64 = field(&output, "final_after_end_ms").parse().unwrap();
        assert_eq!(words(&field(&output, "final")), words(spoken), "{locale}");
        assert!(
            (0.0..=MAX_FIRST_PARTIAL_MS).contains(&first_partial),
            "{locale} first partial {first_partial} ms"
        );
        assert!(
            (0.0..=MAX_FINAL_AFTER_END_MS).contains(&after_end),
            "{locale} final {after_end} ms after the audio"
        );
    }
}
