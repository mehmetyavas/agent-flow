//! Windows notifications, under this app's own name even when it is not installed
use std::os::windows::process::CommandExt;
use std::process::Command;

use tauri::AppHandle;
use tauri_winrt_notification::Toast;

const NAME: &str = "Ajan Ekranı";

/// Windows shows a notification only for an app it knows by name
pub fn register(app: &AppHandle) {
    let key = format!(r"HKCU\Software\Classes\AppUserModelId\{}", app.config().identifier);
    let _ = Command::new("reg").args(["add", &key, "/v", "DisplayName", "/d", NAME, "/f"])
        .creation_flags(0x0800_0000).status();
}

pub fn show(app: &AppHandle, title: &str, text: &str, clicked: impl Fn(&AppHandle) + Send + 'static) {
    let handle = app.clone();
    let _ = Toast::new(&app.config().identifier).title(title).text1(text)
        .on_activated(move |_| { clicked(&handle); Ok(()) })
        .show();
}
