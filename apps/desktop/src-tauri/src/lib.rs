mod dialogs;
mod node;
mod observation;
mod profile;
mod shell;
mod voice;

use tauri::Manager;

/// Gives a listed channel's own named profile its `config.toml` before any
/// Node command runs (`profile_config`). A failure is logged, never fatal:
/// the Node then reports the missing file itself.
fn provision_profile(
    channel: &profile::release_channel::Channel,
    profile: &node::node_bridge::DesktopNodeProfile,
    instance_profile: &str,
) {
    // The home Node setup uses, so a relative or empty `MAIA_HOME` names none.
    let Some(home) =
        node::node_lifecycle::maia_home(std::env::var_os("MAIA_HOME"), std::env::var_os("HOME"))
    else {
        node::node_setup::log(
            instance_profile,
            "no absolute Maia home: the profile's config.toml was not checked",
        );
        return;
    };
    match profile::profile_config::ensure_channel_profile(
        &home,
        &channel.profile,
        profile.name.as_deref(),
        !channel.home.is_empty(),
    ) {
        Ok(profile::profile_config::ProfileFile::Created { path, copied }) => {
            node::node_setup::log(
                instance_profile,
                &format!(
                    "created {} ({})",
                    path.display(),
                    if copied {
                        "a copy of the home's config.toml"
                    } else {
                        "empty"
                    }
                ),
            )
        }
        Ok(_) => {}
        Err(error) => node::node_setup::log(
            instance_profile,
            &format!("could not create the profile's config.toml: {error}"),
        ),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    let identifier = context.config().identifier.clone();
    // An identifier channels.json does not list runs only on the profile and
    // Maia home it is given, never the Stable defaults: it refuses here,
    // before it touches any profile, lock or Node.
    let channel = match profile::release_channel::Channel::resolve(
        &identifier,
        std::env::var_os("MAIA_PROFILE").filter(|value| !value.is_empty()),
        std::env::var_os("MAIA_HOME"),
        &std::env::var_os("HOME")
            .map(std::path::PathBuf::from)
            .into_iter()
            .chain(profile::release_channel::account_home())
            .collect::<Vec<_>>(),
    ) {
        Ok(channel) => channel,
        Err(refusal) => {
            eprintln!("maia-desktop: refusing to start: {refusal}");
            std::process::exit(78);
        }
    };
    // Before any thread starts: the channel's Maia home becomes this process's
    // `MAIA_HOME`, so every Node command it runs and every Node it starts
    // uses that home. A set `MAIA_HOME` wins.
    if let Some(home) =
        channel.default_home(std::env::var_os("MAIA_HOME"), std::env::var_os("HOME"))
    {
        std::env::set_var("MAIA_HOME", home);
    }
    let profile = node::node_bridge::DesktopNodeProfile::resolve(&channel.profile);
    let instance_profile = profile.name.clone().unwrap_or_default();
    let Some(instance) = claim_instance(&identifier, &instance_profile) else {
        return;
    };
    provision_profile(&channel, &profile, &instance_profile);
    let builder = tauri::Builder::default();
    // macOS: the native menu bar replaces the default one; the page adds its
    // commands when it binds (`shell_menu`). Other platforms keep none.
    #[cfg(target_os = "macos")]
    let builder = builder.menu(shell::shell_menu::startup_menu);
    #[cfg_attr(
        not(all(feature = "dev-sync-probe", target_os = "macos")),
        allow(unused_mut)
    )]
    let mut app = builder
        .manage(node::node_bridge::DesktopNodeContext::new(&profile))
        .manage(node::node_lifecycle::NodeLifecycle::new(
            &profile,
            channel.channel,
        ))
        .manage(node::node_remote::RemoteNodes::default())
        .manage(voice::voice_bridge::DesktopVoiceContext::discover())
        .manage(observation::observation_bridge::ObservationRegistry::default())
        .manage(observation::session_attach::AttachRegistry::default())
        .manage(dialogs::native_confirmation::NativeConfirmationGate::default())
        .manage(voice::dictation_bridge::DictationGate::default())
        .manage(dialogs::folder_picker::FolderPickerGate::default())
        .manage(shell::shell_update::ShellUpdates::default())
        .manage(shell::shell_menu::ShellMenu::default())
        .on_menu_event(|app, event| {
            shell::shell_menu::clicked(
                &app.state::<shell::shell_menu::ShellMenu>(),
                event.id().as_ref(),
            );
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            if let Some(instance) = instance {
                let focus = handle.clone();
                let woken = instance_profile.clone();
                if !instance.wakeable() {
                    node::node_setup::log(
                        &woken,
                        "no wake socket: a later launch exits without bringing this window forward",
                    );
                }
                instance.keep(move || {
                    node::node_setup::log(&woken, "a later launch asked this window forward");
                    bring_forward(&focus);
                });
            }
            if let Ok(resources) = handle.path().resource_dir() {
                handle
                    .state::<node::node_lifecycle::NodeLifecycle>()
                    .use_bundle(&resources.join("node-bundle"));
            }
            tauri::async_runtime::spawn(async move {
                handle
                    .state::<node::node_lifecycle::NodeLifecycle>()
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
            node::node_bridge::node_request,
            node::node_bridge::node_cancel,
            node::node_bridge::node_status,
            node::node_lifecycle::node_lifecycle_status,
            node::node_lifecycle::node_lifecycle_start,
            node::node_lifecycle::shell_capabilities,
            observation::observation_bridge::observation_subscribe,
            observation::observation_bridge::observation_cancel,
            observation::session_attach::session_attach,
            observation::session_attach::session_detach,
            voice::voice_bridge::voice_realtime_token,
            voice::os_microphone::microphone_permission,
            voice::dictation_bridge::dictation_start,
            voice::dictation_bridge::dictation_finish,
            voice::dictation_bridge::dictation_cancel,
            dialogs::folder_picker::folder_pick,
            shell::shell_update::shell_update_status,
            shell::shell_update::page_busy_set,
            shell::shell_update::shell_update_apply,
            shell::shell_menu::shell_menu_bind,
            shell::app_badge::shell_badge_set,
            shell::desktop_ready::shell_ready
        ])
        .build(context)
        .expect("failed to build Maia Desktop");
    #[cfg(all(feature = "dev-sync-probe", target_os = "macos"))]
    let probe = shell::sync_probe::Probe::from_env().inspect(|probe| probe.before_launch(&mut app));
    app.run(move |app, event| {
        #[cfg(all(feature = "dev-sync-probe", target_os = "macos"))]
        if let Some(probe) = &probe {
            probe.on_event(app, &event);
        }
        if let tauri::RunEvent::Exit = event {
            app.state::<node::node_remote::RemoteNodes>().shutdown();
            app.state::<node::node_lifecycle::NodeLifecycle>()
                .shutdown();
        }
    });
}

/// Takes this channel's single-instance lock for `profile`. `None` means
/// another process of this channel and profile runs: it was asked to come
/// forward and this launch ends. A lock that cannot be taken (no data folder)
/// lets the app run, as it did before the lock existed.
fn claim_instance(
    identifier: &str,
    profile: &str,
) -> Option<Option<shell::single_instance::Instance>> {
    let directory = shell::single_instance::data_directory(
        identifier,
        std::env::var_os("HOME"),
        std::env::var_os("XDG_DATA_HOME"),
    )?;
    match shell::single_instance::claim(&directory, profile) {
        Ok(shell::single_instance::Claim::First(instance)) => Some(Some(instance)),
        Ok(shell::single_instance::Claim::Running) => {
            if shell::single_instance::wake(&directory, profile) {
                eprintln!("maia-desktop: this app already runs; it was brought forward.");
            } else {
                eprintln!("maia-desktop: this app already runs and could not be woken.");
            }
            None
        }
        Err(error) => {
            eprintln!("maia-desktop: no single-instance lock ({error}); starting anyway.");
            Some(None)
        }
    }
}

/// Shows, restores and focuses the main window for a later launch.
fn bring_forward(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// A page that starts loading, or a window that closes, cannot use or cancel
/// what the page before it opened: end its dictation, observations and
/// attachments, so their slots free up.
fn renderer_gone<R: tauri::Runtime>(manager: &impl Manager<R>) {
    voice::dictation_bridge::renderer_gone();
    manager
        .state::<observation::observation_bridge::ObservationRegistry>()
        .cancel_all();
    manager
        .state::<observation::session_attach::AttachRegistry>()
        .cancel_all();
}
