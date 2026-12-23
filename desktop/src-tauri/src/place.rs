//! Where an agent really runs: the window its process belongs to, and in it the wmux
//! pane or the Claude conversation. Windows only so far.
use std::collections::HashMap;
use std::ffi::c_void;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;

use serde_json::Value;

pub enum Place {
    /// This app holds its terminal
    Here,
    Shown,
    Unknown,
}

const MAX_PARENTS: usize = 12;
/// Parents that own windows but have nothing to do with the agent
const SYSTEM: [&str; 5] = ["explorer.exe", "svchost.exe", "services.exe", "sihost.exe", "wininit.exe"];

type Hwnd = *mut c_void;

#[repr(C)]
struct ProcessEntry {
    size: u32, usage: u32, pid: u32, heap: usize, module: u32, threads: u32, parent: u32, priority: i32, flags: u32,
    exe: [u16; 260],
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> *mut c_void;
    fn Process32FirstW(snapshot: *mut c_void, entry: *mut ProcessEntry) -> i32;
    fn Process32NextW(snapshot: *mut c_void, entry: *mut ProcessEntry) -> i32;
    fn CloseHandle(handle: *mut c_void) -> i32;
}

#[link(name = "user32")]
extern "system" {
    fn EnumWindows(each: extern "system" fn(Hwnd, isize) -> i32, data: isize) -> i32;
    fn GetWindowThreadProcessId(window: Hwnd, pid: *mut u32) -> u32;
    fn GetWindowTextLengthW(window: Hwnd) -> i32;
    fn GetWindow(window: Hwnd, which: u32) -> Hwnd;
    fn IsWindowVisible(window: Hwnd) -> i32;
    fn IsIconic(window: Hwnd) -> i32;
    fn ShowWindow(window: Hwnd, how: i32) -> i32;
    fn SetForegroundWindow(window: Hwnd) -> i32;
    fn SetWindowRgn(window: Hwnd, region: *mut c_void, redraw: i32) -> i32;
}

#[link(name = "gdi32")]
extern "system" {
    fn CreateRectRgn(left: i32, top: i32, right: i32, bottom: i32) -> *mut c_void;
}

/// Leaves only the right part of a window there: the rest neither shows nor takes clicks
pub fn open_right_part(window: Hwnd, width: i32, height: i32, part: i32) {
    // SAFETY: the system owns the region once it is set; a closed window only makes this fail
    unsafe { SetWindowRgn(window, CreateRectRgn((width - part).max(0), 0, width, height), 1) };
}

#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(owner: Hwnd, verb: *const u16, file: *const u16, args: *const u16, dir: *const u16, show: i32) -> isize;
}

/// Every process with its parent and its program
fn processes() -> HashMap<u32, (u32, String)> {
    let mut found = HashMap::new();
    // SAFETY: plain data passed to documented calls; the snapshot is closed below
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(2, 0);
        if snapshot as isize == -1 { return found }
        let mut entry: ProcessEntry = std::mem::zeroed();
        entry.size = std::mem::size_of::<ProcessEntry>() as u32;
        let mut more = Process32FirstW(snapshot, &mut entry);
        while more != 0 {
            let end = entry.exe.iter().position(|c| *c == 0).unwrap_or(entry.exe.len());
            found.insert(entry.pid, (entry.parent, String::from_utf16_lossy(&entry.exe[..end]).to_lowercase()));
            more = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
    }
    found
}

/// The process, then whatever started it, up to the system
fn chain(all: &HashMap<u32, (u32, String)>, pid: u32) -> Vec<u32> {
    let mut found = vec![];
    let mut next = pid;
    while let Some((parent, name)) = all.get(&next) {
        if found.len() == MAX_PARENTS || found.contains(&next) || SYSTEM.contains(&name.as_str()) { break }
        found.push(next);
        next = *parent;
    }
    found
}

fn window_of(pid: u32) -> Option<Hwnd> {
    struct Search { pid: u32, window: Option<Hwnd> }
    extern "system" fn each(window: Hwnd, data: isize) -> i32 {
        // SAFETY: `data` is the Search below, alive for as long as EnumWindows runs
        unsafe {
            let search = &mut *(data as *mut Search);
            let mut pid = 0;
            GetWindowThreadProcessId(window, &mut pid);
            let main = pid == search.pid && IsWindowVisible(window) != 0
                && GetWindow(window, 4).is_null() && GetWindowTextLengthW(window) > 0;
            if main { search.window = Some(window) }
            i32::from(!main)
        }
    }
    let mut search = Search { pid, window: None };
    // SAFETY: see above
    unsafe { EnumWindows(each, &mut search as *mut Search as isize) };
    search.window
}

fn raise(pids: &[u32]) -> bool {
    let Some(window) = pids.iter().find_map(|p| window_of(*p)) else { return false };
    // SAFETY: a window that has closed meanwhile only makes these fail
    unsafe {
        if IsIconic(window) != 0 { ShowWindow(window, 9); }
        SetForegroundWindow(window);
    }
    true
}

fn is_id(text: &str) -> bool {
    !text.is_empty() && text.len() <= 80 && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// What Claude Code notes about a running session
fn session(home: &Path, id: &str) -> Option<Value> {
    std::fs::read_dir(home.join(".claude/sessions")).ok()?.flatten()
        .filter_map(|f| serde_json::from_str::<Value>(&std::fs::read_to_string(f.path()).ok()?).ok())
        .find(|s| s["sessionId"] == id)
}

fn wmux(args: &[&str]) -> Option<Value> {
    let tool = Path::new(&std::env::var_os("LOCALAPPDATA")?).join("wmux/bin/wmux.cmd");
    let out = Command::new(tool).args(args).arg("--json").creation_flags(0x0800_0000).output().ok()?;
    serde_json::from_slice(&out.stdout).ok()
}

/// The workspace first: panes are listed for the one on screen only
fn show_pane(pty: &str) -> Option<()> {
    let spaces = wmux(&["list-workspaces"])?;
    let space = spaces.as_array()?.iter()
        .find(|w| w["ptyIds"].as_array().is_some_and(|p| p.iter().any(|p| p == pty)))?["id"].as_str()?;
    if !is_id(space) { return None }
    wmux(&["focus-workspace", space]);
    let surfaces = wmux(&["list-surfaces"])?;
    let surface = surfaces.as_array()?.iter().find(|s| s["ptyId"] == pty)?;
    for (command, key) in [("focus-pane", "paneId"), ("focus-surface", "id")] {
        if let Some(id) = surface[key].as_str().filter(|id| is_id(id)) { wmux(&[command, id]); }
    }
    Some(())
}

fn open_link(link: &str) {
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (verb, link) = (wide("open"), wide(link));
    // SAFETY: both strings end in a zero and outlive the call
    unsafe { ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), link.as_ptr(), std::ptr::null(), std::ptr::null(), 1) };
}

pub fn show(home: &Path, id: &str) -> Place {
    let Some(session) = session(home, id) else { return Place::Unknown };
    let all = processes();
    let pid = session["pid"].as_u64().unwrap_or(0) as u32;
    // A note left behind by a session that has ended may name someone else's process
    if !all.get(&pid).is_some_and(|(_, name)| name.starts_with("claude") || name.starts_with("node")) { return Place::Unknown }
    let pids = chain(&all, pid);
    if pids.contains(&std::process::id()) { return Place::Here }
    if !raise(&pids) { return Place::Unknown }
    let pty = pids.iter().find_map(|p| std::fs::read_to_string(home.join(".wmux/pid-map").join(p.to_string())).ok());
    if let Some(pty) = pty {
        show_pane(pty.trim());
    } else if let Some(host) = session["hostSessionId"].as_str().filter(|h| h.starts_with("local_") && is_id(h)) {
        open_link(&format!("claude://code/continue?session={host}"));
    }
    Place::Shown
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parents_end_at_the_system_and_never_go_round() {
        let all = HashMap::from([
            (5, (4, "claude.exe".to_string())), (4, (3, "wmux.exe".into())), (3, (1, "explorer.exe".into())),
            (8, (9, "a.exe".into())), (9, (8, "b.exe".into())),
        ]);
        assert_eq!(chain(&all, 5), [5, 4]);
        assert_eq!(chain(&all, 8), [8, 9]);
        assert!(chain(&all, 77).is_empty());
    }

    #[test]
    fn only_plain_ids_reach_a_command_or_a_link() {
        assert!(is_id("local_f073919a-a6d6"));
        for bad in ["", "a b", "a&calc", "a\"", "../x", "a%20"] { assert!(!is_id(bad), "{bad}") }
    }

    #[test]
    fn this_process_is_among_the_running_ones() {
        assert!(processes().contains_key(&std::process::id()));
    }
}
