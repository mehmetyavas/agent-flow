//! The viewer itself: a Node program on this computer. An already open one is used as it is.
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const FIRST_PORT: u16 = 3001;
const PORTS: u16 = 10;
const START_TIMEOUT: Duration = Duration::from_secs(20);

pub struct Server {
    pub port: u16,
    /// Only when this app started it; one opened elsewhere is left alone
    child: Option<Child>,
}

fn get(port: u16, path: &str, header: &str) -> Option<String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(400)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    write!(stream, "GET {path} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n{header}\r\n").ok()?;
    let mut answer = String::new();
    stream.take(1 << 20).read_to_string(&mut answer).ok()?;
    Some(answer)
}

fn page_key(port: u16) -> Option<String> {
    let page = get(port, "/", "")?;
    let rest = page.split_once("name=\"agent-flow-key\" content=\"")?.1;
    Some(rest.split_once('"')?.0.to_string())
}

/// Agents started from the page that still run: they end with the server
pub fn running_agents(port: u16) -> usize {
    let Some(key) = page_key(port) else { return 0 };
    let Some(answer) = get(port, "/api/agents", &format!("x-agent-flow-key: {key}\r\n")) else { return 0 };
    let body = answer.split_once("\r\n\r\n").map_or("", |(_, b)| b);
    serde_json::from_str::<Vec<serde_json::Value>>(body)
        .map_or(0, |list| list.iter().filter(|a| a["activity"] != "exited").count())
}

/// An app opened from the Dock does not get the terminal's PATH, where node and claude are
#[cfg(unix)]
fn shell_path() -> Option<String> {
    const MARK: &str = "__AJAN_PATH__";
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let mut child = Command::new(shell)
        .args(["-lic", &format!("printf '{MARK}%s{MARK}' \"$PATH\"")])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null())
        .spawn().ok()?;
    let mut out = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = out.read_to_end(&mut bytes);
        let _ = tx.send(String::from_utf8_lossy(&bytes).into_owned());
    });
    let text = rx.recv_timeout(Duration::from_secs(6)).ok();
    let _ = child.kill();
    let _ = child.wait();
    text?.split(MARK).nth(1).filter(|p| !p.is_empty()).map(str::to_string)
}

#[cfg(windows)]
fn shell_path() -> Option<String> { None }

impl Server {
    pub fn open(script: &Path, home: &Path) -> Result<Server, String> {
        let mut free = None;
        for port in FIRST_PORT..FIRST_PORT + PORTS {
            if page_key(port).is_some() { return Ok(Server { port, child: None }) }
            if free.is_none() && std::net::TcpListener::bind(("127.0.0.1", port)).is_ok() { free = Some(port) }
        }
        let port = free.ok_or("3001-3010 arasında boş kapı yok.")?;
        let mut command = Command::new("node");
        command.arg(script)
            .args(["--no-hooks", "--no-open", "--port", &port.to_string(), "--workspace"]).arg(home)
            .current_dir(home)
            .env("AGENT_FLOW_TELEMETRY", "false").env("DO_NOT_TRACK", "1")
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        if let Some(path) = shell_path() {
            // Where to look for `node` is decided by this process's own PATH
            std::env::set_var("PATH", &path);
            command.env("PATH", path);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // no console window
        }
        let mut child = command.spawn().map_err(|e| format!("Node.js başlatılamadı ({e}). Node.js kurulu mu?"))?;
        let started = Instant::now();
        while started.elapsed() < START_TIMEOUT {
            if page_key(port).is_some() { return Ok(Server { port, child: Some(child) }) }
            if let Ok(Some(status)) = child.try_wait() { return Err(format!("İzleyici açılırken kapandı ({status}).")) }
            std::thread::sleep(Duration::from_millis(150));
        }
        let _ = child.kill();
        Err("İzleyici 20 saniyede açılmadı.".into())
    }

    pub fn is_ours(&self) -> bool { self.child.is_some() }

    pub fn close(&mut self) {
        let Some(mut child) = self.child.take() else { return };
        #[cfg(unix)]
        {
            // Asked politely first, so that it closes its agents itself
            unsafe { libc::kill(child.id() as i32, libc::SIGTERM); }
            for _ in 0..30 {
                if matches!(child.try_wait(), Ok(Some(_))) { return }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}
