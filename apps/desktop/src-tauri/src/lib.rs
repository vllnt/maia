mod desktop_ready;
mod dictation_bridge;
mod native_confirmation;
mod node_bridge;
mod node_lifecycle;
mod node_methods;
mod node_remote;
mod observation_bridge;
mod os_microphone;
mod profile_setting;
mod renderer_origin;
mod session_attach;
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
        .setup(|app| {
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                handle
                    .state::<node_lifecycle::NodeLifecycle>()
                    .start()
                    .await;
            });
            Ok(())
        })
        .on_page_load(|_, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                dictation_bridge::renderer_gone();
            }
        })
        .on_window_event(|_, event| {
            if let tauri::WindowEvent::Destroyed = event {
                dictation_bridge::renderer_gone();
            }
        })
        .invoke_handler(tauri::generate_handler![
            node_bridge::node_request,
            node_bridge::node_cancel,
            node_bridge::node_status,
            node_lifecycle::node_lifecycle_status,
            node_lifecycle::node_lifecycle_start,
            observation_bridge::observation_subscribe,
            observation_bridge::observation_cancel,
            session_attach::session_attach,
            session_attach::session_detach,
            voice_bridge::voice_realtime_token,
            os_microphone::microphone_permission,
            dictation_bridge::dictation_start,
            dictation_bridge::dictation_finish,
            dictation_bridge::dictation_cancel,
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
