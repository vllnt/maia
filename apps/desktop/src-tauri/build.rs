use std::env;
use std::path::PathBuf;
use std::process::Command;

/// Compiles one reviewed Objective-C helper and links its frameworks.
fn compile_macos_helper(name: &str, frameworks: &[&str]) {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("manifest dir"));
    let source = manifest.join(format!("native/{name}.m"));
    let out = PathBuf::from(env::var("OUT_DIR").expect("out dir")).join(format!("{name}.o"));
    let status = Command::new("clang")
        .args(["-c", "-fobjc-arc", "-o"])
        .arg(&out)
        .arg(&source)
        .status()
        .unwrap_or_else(|_| panic!("compile macOS helper {name}"));
    assert!(status.success(), "clang failed to compile {name}.m");
    println!("cargo:rustc-link-arg={}", out.display());
    for framework in frameworks {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
    println!("cargo:rerun-if-changed=native/{name}.m");
    println!("cargo:rerun-if-changed=native/{name}.h");
}

fn compile_macos_helpers() {
    if env::var("CARGO_CFG_TARGET_OS").ok().as_deref() != Some("macos") {
        return;
    }
    compile_macos_helper("macos_microphone", &["AVFoundation", "Foundation"]);
    compile_macos_helper("macos_confirmation", &["AppKit", "Foundation"]);
    compile_macos_helper("macos_dictation", &["AVFoundation", "Foundation", "Speech"]);
    compile_macos_helper("macos_folder_picker", &["AppKit", "Foundation"]);
    compile_macos_helper("macos_docs", &["AppKit", "Foundation"]);
}

/// Passes a self-update build identity through to `option_env!`. An absent
/// variable means a development build; a present one must be a short hex digest.
fn pass_build_identity(name: &str) {
    println!("cargo:rerun-if-env-changed={name}");
    let Ok(value) = env::var(name) else {
        return;
    };
    let hex = value.bytes().all(|byte| byte.is_ascii_hexdigit());
    assert!(
        hex && !value.is_empty() && value.len() <= 64,
        "{name} must be a hex digest of at most 64 characters"
    );
    println!("cargo:rustc-env={name}={value}");
}

fn main() {
    println!("cargo:rerun-if-changed=Info.plist");
    println!("cargo:rerun-if-changed=Entitlements.plist");
    pass_build_identity("MAIA_DESKTOP_BUILD_COMMIT");
    pass_build_identity("MAIA_DESKTOP_BUILD_TREE");
    compile_macos_helpers();
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "node_request",
            "node_cancel",
            "node_status",
            "node_lifecycle_status",
            "node_lifecycle_start",
            "shell_capabilities",
            "observation_subscribe",
            "observation_cancel",
            "session_attach",
            "session_detach",
            "voice_realtime_token",
            "microphone_permission",
            "dictation_start",
            "dictation_finish",
            "dictation_cancel",
            "folder_pick",
            "shell_update_status",
            "page_busy_set",
            "shell_update_apply",
            "shell_menu_bind",
            "shell_badge_set",
            "shell_ready",
        ]),
    ))
    .expect("failed to build the Maia Desktop Tauri context");
}
