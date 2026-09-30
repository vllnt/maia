use std::env;
use std::path::PathBuf;
use std::process::Command;

fn compile_macos_microphone() {
    if env::var("CARGO_CFG_TARGET_OS").ok().as_deref() != Some("macos") {
        return;
    }
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("manifest dir"));
    let source = manifest.join("native/macos_microphone.m");
    let out = PathBuf::from(env::var("OUT_DIR").expect("out dir")).join("macos_microphone.o");
    let status = Command::new("clang")
        .args(["-c", "-fobjc-arc", "-o"])
        .arg(&out)
        .arg(&source)
        .status()
        .expect("compile macOS microphone permission helper");
    assert!(
        status.success(),
        "clang failed to compile macos_microphone.m"
    );
    println!("cargo:rustc-link-arg={}", out.display());
    println!("cargo:rustc-link-lib=framework=AVFoundation");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rerun-if-changed=native/macos_microphone.m");
    println!("cargo:rerun-if-changed=native/macos_microphone.h");
}

fn main() {
    println!("cargo:rerun-if-changed=Info.plist");
    println!("cargo:rerun-if-changed=Entitlements.plist");
    compile_macos_microphone();
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "terminal_request",
            "terminal_cancel",
            "node_status",
            "observation_subscribe",
            "observation_cancel",
            "voice_realtime_token",
            "microphone_permission",
        ]),
    ))
    .expect("failed to build the Maia Desktop Tauri context");
}
