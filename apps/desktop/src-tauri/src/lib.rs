mod desktop_ready;
mod dictation_bridge;
mod folder_picker;
mod native_confirmation;
mod node_bridge;
mod node_lifecycle;
mod node_methods;
mod node_remote;
mod node_setup;
mod observation_bridge;
mod os_microphone;
mod profile_setting;
mod renderer_origin;
mod session_attach;
mod shell_update;
mod voice_bridge;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let profile = node_bridge::DesktopNodeProfile::resolve();
    tauri::Builder::default()
        .manage(node_bridge::DesktopNodeContext::new(&profile))
        .manage(node_lifecycle::NodeLifecycle::new(&profile))
        .manage(node_remote::RemoteNodes::default())
        .manage(voice_bridge::DesktopVoiceContext::discover())
        .manage(observation_bridge::ObservationRegistry::default())
        .manage(session_attach::AttachRegistry::default())
        .manage(native_confirmation::NativeConfirmationGate::default())
        .manage(dictation_bridge::DictationGate::default())
        .manage(folder_picker::FolderPickerGate::default())
        .manage(shell_update::ShellUpdates::default())
        .setup(|app| {
            let handle = app.handle().clone();
            if let Ok(resources) = handle.path().resource_dir() {
                handle
                    .state::<node_lifecycle::NodeLifecycle>()
                    .use_bundle(&resources.join("node-bundle"));
            }
            tauri::async_runtime::spawn(async move {
                handle
                    .state::<node_lifecycle::NodeLifecycle>()
                    .start()
                    .await;
            });
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                renderer_gone(webview);
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                renderer_gone(window);
            }
        })
        .invoke_handler(tauri::generate_handler![
            node_bridge::node_request,
            node_bridge::node_cancel,
            node_bridge::node_status,
            node_lifecycle::node_lifecycle_status,
            node_lifecycle::node_lifecycle_start,
            node_lifecycle::shell_capabilities,
            observation_bridge::observation_subscribe,
            observation_bridge::observation_cancel,
            session_attach::session_attach,
            session_attach::session_detach,
            voice_bridge::voice_realtime_token,
            os_microphone::microphone_permission,
            dictation_bridge::dictation_start,
            dictation_bridge::dictation_finish,
            dictation_bridge::dictation_cancel,
            folder_picker::folder_pick,
            shell_update::shell_update_status,
            shell_update::page_busy_set,
            shell_update::shell_update_apply,
            desktop_ready::desktop_ready
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Maia Desktop")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<node_remote::RemoteNodes>().shutdown();
                app.state::<node_lifecycle::NodeLifecycle>().shutdown();
            }
        });
}

/// A page that starts loading, or a window that closes, cannot use or cancel
/// what the page before it opened: end its dictation, observations and
/// attachments, so their slots free up.
fn renderer_gone<R: tauri::Runtime>(manager: &impl Manager<R>) {
    dictation_bridge::renderer_gone();
    manager
        .state::<observation_bridge::ObservationRegistry>()
        .cancel_all();
    manager
        .state::<session_attach::AttachRegistry>()
        .cancel_all();
}
