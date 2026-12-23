//! Agent Flow in a window of its own. While another window is in front of it, the
//! agents stay on the right edge of the screen as mascots.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod notice;
#[cfg(windows)]
mod place;
mod server;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use server::Server;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, LogicalSize, Manager, Wry, PhysicalPosition, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const MAIN: &str = "main";
const MASCOTS: &str = "mascots";
/// Room for a face, its button and its whole name
const MASCOTS_WIDTH: f64 = 400.0;

#[derive(Default)]
struct Viewer(Mutex<Option<Server>>);

/// Whether the mascots lie behind the other windows rather than over them
#[derive(Default)]
struct Behind(AtomicBool);

fn behind_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("maskotlar-arkada"))
}

fn layer_text(behind: bool) -> &'static str {
    if behind { "Maskotları öne al" } else { "Maskotları arkaya al" }
}

/// Remembered for the next start by a file that is there or not
fn put_mascots(app: &AppHandle, behind: bool) {
    app.state::<Behind>().0.store(behind, Ordering::Relaxed);
    if let Some(file) = behind_file(app) {
        let _ = if behind {
            file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|_| std::fs::write(&file, ""))
        } else { std::fs::remove_file(&file) };
    }
    if let Some(item) = app.try_state::<MenuItem<Wry>>() { let _ = item.set_text(layer_text(behind)); }
    let Some(mascots) = app.get_webview_window(MASCOTS) else { return };
    let _ = mascots.set_always_on_bottom(behind);
    let _ = mascots.set_always_on_top(!behind);
    let _ = mascots.eval(format!("window.__MASKOT_ARKADA__ = {behind}; dispatchEvent(new Event('mascots-layer'))"));
}

/// The viewer inside the installed app, or the one just built in the repository
fn script(app: &AppHandle) -> PathBuf {
    let bundled = app.path().resource_dir().map(|d| d.join("server/dist/app.js")).unwrap_or_default();
    // Windows gives this folder as \\?\C:\..., which Node cannot open as a script
    let bundled = bundled.to_str().and_then(|p| p.strip_prefix(r"\\?\")).map(PathBuf::from).unwrap_or(bundled);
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
    let (seen, h) = (width.clamp(1.0, MASCOTS_WIDTH), height.clamp(1.0, room));
    // Resizing makes the faces jump, so on Windows the window stays wide and only its open part changes
    let w = if cfg!(windows) { MASCOTS_WIDTH } else { seen };
    let size = LogicalSize::new(w, h).to_physical::<u32>(scale);
    let place = PhysicalPosition::new(
        area.position.x + area.size.width as i32 - size.width as i32,
        area.position.y + ((room - h) / 2.0 * scale) as i32);
    if mascots.outer_size().ok() != Some(size) { let _ = mascots.set_size(size); }
    if mascots.outer_position().ok() != Some(place) { let _ = mascots.set_position(place); }
    #[cfg(windows)]
    if let Ok(window) = mascots.hwnd() {
        place::open_right_part(window.0, size.width as i32, size.height as i32, (seen * scale).ceil() as i32);
    }
}

/// Brings up the window an agent runs in; wmux takes a moment to answer, so not on the window's own thread
#[cfg(windows)]
fn go_to(app: &AppHandle, session: String, path: Option<String>) {
    let app = app.clone();
    std::thread::spawn(move || {
        match place::show(&app.path().home_dir().unwrap_or_default(), &session) {
            place::Place::Shown => {}
            place::Place::Here => show_main(&app, path.as_deref()),
            place::Place::Unknown => app.dialog()
                .message("Bu ajanın açık bir penceresi yok: arka planda çalışıyor ya da kapanmış.")
                .title("Ajan Ekranı").kind(MessageDialogKind::Info).show(|_| {}),
        }
    });
}

#[cfg(not(windows))]
fn go_to(app: &AppHandle, _: String, path: Option<String>) { show_main(app, path.as_deref()) }

/// Tells that an agent has finished; a click opens its page
#[cfg(windows)]
fn notify(app: &AppHandle, title: String, text: String, path: Option<String>) {
    let app = app.clone();
    std::thread::spawn(move || notice::show(&app, &title, &text, move |app| show_main(app, path.as_deref())));
}

#[cfg(not(windows))]
fn notify(_: &AppHandle, _: String, _: String, _: Option<String>) {}

/// What a page asks for, as addresses that are never loaded
fn asked(app: &AppHandle, url: &Url) {
    let value = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    match url.path() {
        "/__app/open" => if let Some(path) = value("path").filter(|p| is_page(p)) { show_main(app, Some(&path)) },
        "/__app/place" => if let Some(session) = value("session") { go_to(app, session, value("path").filter(|p| is_page(p))) },
        "/__app/notify" => if let (Some(title), Some(text)) = (value("title"), value("text")) {
            notify(app, title, text, value("path").filter(|p| is_page(p)))
        },
        "/__app/layer" => put_mascots(app, value("to").as_deref() == Some("back")),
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
    let handle = app.clone();
    WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(base.clone()))
        .title("Ajan Ekranı").inner_size(1360.0, 880.0).min_inner_size(420.0, 480.0).center()
        // Dropped files go to the page, not to the window
        .disable_drag_drop_handler()
        .initialization_script("window.__AJAN_EKRANI__ = true")
        .on_navigation(move |url| {
            if url.origin() != here { return false }
            if !url.path().starts_with("/__app/") { return true }
            asked(&handle, url);
            false
        })
        .build()?;

    let handle = app.clone();
    let behind = app.state::<Behind>().0.load(Ordering::Relaxed);
    let mascots = WebviewWindowBuilder::new(app, MASCOTS, WebviewUrl::External(base.join("maskot").expect("a valid address")))
        .title("Maskotlar").inner_size(48.0, 48.0)
        .initialization_script(format!("window.__AJAN_EKRANI__ = true; window.__MASKOT_ARKADA__ = {behind}"))
        .transparent(true).decorations(false).shadow(false).resizable(false)
        .visible_on_all_workspaces(true).skip_taskbar(true)
        .focused(false).focusable(false).accept_first_mouse(true).visible(false)
        .on_navigation(move |url| {
            if url.origin() != origin { return false }
            if !url.path().starts_with("/__app/") { return url.path() == "/maskot" }
            asked(&handle, url);
            false
        });
    // Setting either one here takes back the other
    let mascots = if behind { mascots.always_on_bottom(true) } else { mascots.always_on_top(true) }.build()?;
    place_mascots(app, 48.0, 48.0);

    // Not every system tells when a window is minimized or covered, so it is looked at
    let handle = app.clone();
    std::thread::spawn(move || {
        let mut away = false;
        loop {
            std::thread::sleep(Duration::from_millis(300));
            let Some(main) = handle.get_webview_window(MAIN) else { return };
            let now = main.is_minimized().unwrap_or(false) || !main.is_visible().unwrap_or(true)
                || !main.is_focused().unwrap_or(true);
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
    let behind = app.state::<Behind>().0.load(Ordering::Relaxed);
    let layer = MenuItem::with_id(app, "layer", layer_text(behind), true, None::<&str>)?;
    app.manage(layer.clone());
    let leave = MenuItem::with_id(app, "quit", "Ajan Ekranı'ndan çık", true, Some("CmdOrCtrl+Q"))?;
    TrayIconBuilder::new().icon(app.default_window_icon().expect("the bundle has an icon").clone())
        .tooltip("Ajan Ekranı").menu(&Menu::with_items(app, &[&show, &layer, &leave])?).build(app)?;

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
        .manage(Behind::default())
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main(app, None),
            "layer" => put_mascots(app, !app.state::<Behind>().0.load(Ordering::Relaxed)),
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
            app.state::<Behind>().0.store(behind_file(&app).is_some_and(|f| f.exists()), Ordering::Relaxed);
            build_menus(&app)?;
            #[cfg(windows)]
            notice::register(&app);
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
