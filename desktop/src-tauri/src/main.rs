//! Agent Flow in a window of its own. While that window is minimized or closed, the
//! agents stay on the right edge of the screen as mascots.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod server;

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use server::Server;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const MAIN: &str = "main";
const MASCOTS: &str = "mascots";

#[derive(Default)]
struct Viewer(Mutex<Option<Server>>);

/// The viewer inside the installed app, or the one just built in the repository
fn script(app: &AppHandle) -> PathBuf {
    let bundled = app.path().resource_dir().map(|d| d.join("server/dist/app.js")).unwrap_or_default();
    if !cfg!(debug_assertions) && bundled.exists() { return bundled }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../app/dist/app.js")
}

fn show_main(app: &AppHandle, path: Option<&str>) {
    let Some(main) = app.get_webview_window(MAIN) else { return };
    let _ = main.show();
    let _ = main.unminimize();
    let _ = main.set_focus();
    if let Some(path) = path {
        let _ = main.eval(format!(
            "history.pushState(null, '', {}); dispatchEvent(new PopStateEvent('popstate'))", serde_json::json!(path)));
    }
}

/// An address on the page itself, as agent-address.ts makes them
fn is_page(path: &str) -> bool {
    path.len() < 80 && path.strip_prefix('/')
        .is_some_and(|p| p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
}

/// Mascots keep to the middle of the right edge of the screen the app is on
fn place_mascots(app: &AppHandle, width: f64, height: f64) {
    let Some(mascots) = app.get_webview_window(MASCOTS) else { return };
    let monitor = app.get_webview_window(MAIN).and_then(|m| m.current_monitor().ok().flatten())
        .or_else(|| mascots.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else { return };
    let (scale, area) = (monitor.scale_factor(), monitor.work_area());
    let room = area.size.height as f64 / scale;
    let (w, h) = (width.clamp(1.0, 480.0), height.clamp(1.0, room));
    let _ = mascots.set_size(LogicalSize::new(w, h));
    let _ = mascots.set_position(PhysicalPosition::new(
        area.position.x + area.size.width as i32 - (w * scale) as i32,
        area.position.y + ((room - h) / 2.0 * scale) as i32));
}

/// What the mascot page asks for, as addresses that are never loaded
fn asked(app: &AppHandle, url: &Url) {
    let value = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    match url.path() {
        "/__app/open" => if let Some(path) = value("path").filter(|p| is_page(p)) { show_main(app, Some(&path)) },
        "/__app/size" => {
            let number = |name| value(name).and_then(|v| v.parse::<f64>().ok()).filter(|n| n.is_finite());
            if let (Some(w), Some(h)) = (number("w"), number("h")) { place_mascots(app, w, h) }
        }
        // The keyboard is taken only while a card is open
        "/__app/focus" => if let Some(mascots) = app.get_webview_window(MASCOTS) {
            let on = value("on").as_deref() == Some("1");
            let _ = mascots.set_focusable(on);
            if on { let _ = mascots.set_focus(); }
        },
        _ => {}
    }
}

fn open_windows(app: &AppHandle, port: u16) -> tauri::Result<()> {
    let base = Url::parse(&format!("http://127.0.0.1:{port}/")).expect("a valid address");
    let origin = base.origin();

    let here = origin.clone();
    WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(base.clone()))
        .title("Ajan Ekranı").inner_size(1360.0, 880.0).min_inner_size(420.0, 480.0).center()
        .on_navigation(move |url| url.origin() == here)
        .build()?;

    let handle = app.clone();
    let mascots = WebviewWindowBuilder::new(app, MASCOTS, WebviewUrl::External(base.join("maskot").expect("a valid address")))
        .title("Maskotlar").inner_size(104.0, 104.0)
        .initialization_script("window.__AJAN_EKRANI__ = true")
        .transparent(true).decorations(false).shadow(false).resizable(false)
        .always_on_top(true).visible_on_all_workspaces(true).skip_taskbar(true)
        .focused(false).focusable(false).accept_first_mouse(true).visible(false)
        .on_navigation(move |url| {
            if url.origin() != origin { return false }
            if !url.path().starts_with("/__app/") { return url.path() == "/maskot" }
            asked(&handle, url);
            false
        })
        .build()?;
    place_mascots(app, 104.0, 104.0);

    // Not every system tells when a window is minimized, so it is looked at
    let handle = app.clone();
    std::thread::spawn(move || {
        let mut away = false;
        loop {
            std::thread::sleep(Duration::from_millis(300));
            let Some(main) = handle.get_webview_window(MAIN) else { return };
            let now = main.is_minimized().unwrap_or(false) || !main.is_visible().unwrap_or(true);
            if now == away { continue }
            away = now;
            if away {
                let _ = mascots.eval("dispatchEvent(new Event('mascots-shown'))");
                let _ = mascots.show();
            } else {
                let _ = mascots.hide();
            }
        }
    });
    Ok(())
}

fn quit(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let ours = app.state::<Viewer>().0.lock().unwrap().as_ref().filter(|s| s.is_ours()).map(|s| s.port);
        let running = ours.map_or(0, server::running_agents);
        let sure = running == 0 || app.dialog()
            .message(format!("Ekrandan açtığın {running} ajan hâlâ açık. Çıkarsan onlar da kapanır."))
            .title("Ajan Ekranı").kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("Kapat ve çık".into(), "Vazgeç".into()))
            .blocking_show();
        if sure { app.exit(0) }
    });
}

fn build_menus(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Ekranı göster", true, None::<&str>)?;
    let leave = MenuItem::with_id(app, "quit", "Ajan Ekranı'ndan çık", true, Some("CmdOrCtrl+Q"))?;
    TrayIconBuilder::new().icon(app.default_window_icon().expect("the bundle has an icon").clone())
        .tooltip("Ajan Ekranı").menu(&Menu::with_items(app, &[&show, &leave])?).build(app)?;

    // On a Mac, copy and paste in the page need this menu. Its own Quit would not ask first
    #[cfg(target_os = "macos")]
    app.set_menu(Menu::with_items(app, &[
        &Submenu::with_items(app, "Ajan Ekranı", true, &[&PredefinedMenuItem::hide(app, Some("Gizle"))?, &leave])?,
        &Submenu::with_items(app, "Düzen", true, &[
            &PredefinedMenuItem::undo(app, Some("Geri al"))?, &PredefinedMenuItem::redo(app, Some("Yinele"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("Kes"))?, &PredefinedMenuItem::copy(app, Some("Kopyala"))?,
            &PredefinedMenuItem::paste(app, Some("Yapıştır"))?, &PredefinedMenuItem::select_all(app, Some("Tümünü seç"))?,
        ])?,
        &Submenu::with_items(app, "Pencere", true, &[&show, &PredefinedMenuItem::minimize(app, Some("Küçült"))?])?,
    ])?)?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_main(app, None)))
        .plugin(tauri_plugin_dialog::init())
        .manage(Viewer::default())
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main(app, None),
            "quit" => quit(app),
            _ => {}
        })
        .on_window_event(|window, event| {
            // Closing leaves the agents at work and the mascots on screen
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if window.label() == MAIN { let _ = window.hide(); }
            }
        })
        .setup(|app| {
            let app = app.handle().clone();
            build_menus(&app)?;
            std::thread::spawn(move || {
                let home = app.path().home_dir().unwrap_or_default();
                let opened = Server::open(&script(&app), &home).and_then(|server| {
                    let port = server.port;
                    *app.state::<Viewer>().0.lock().unwrap() = Some(server);
                    open_windows(&app, port).map_err(|e| e.to_string())
                });
                if let Err(why) = opened {
                    app.dialog().message(why).title("Ajan Ekranı açılamadı").kind(MessageDialogKind::Error).blocking_show();
                    app.exit(1);
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the app could not be built")
        .run(|app, event| match event {
            RunEvent::Exit => if let Some(server) = app.state::<Viewer>().0.lock().unwrap().as_mut() { server.close() },
            // The windows open a moment later than the app itself
            RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => show_main(app, None),
            _ => {}
        });
}
