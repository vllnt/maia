fn main() {
    println!("cargo:rerun-if-changed=Info.plist");
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "terminal_request",
            "terminal_cancel",
            "node_status",
            "voice_realtime_token",
        ]),
    ))
    .expect("failed to build the Maia Desktop Tauri context");
}
