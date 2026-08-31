mod terminal_bridge;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(terminal_bridge::DesktopNodeContext::discover())
        .invoke_handler(tauri::generate_handler![
            terminal_bridge::terminal_request,
            terminal_bridge::terminal_cancel
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Maia Desktop");
}
