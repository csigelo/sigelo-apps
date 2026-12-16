// SPDX-License-Identifier: AGPL-3.0-only
//! Sigelo on a computer (design/platforms.md §2): a window showing the page `sigelo-agent ui --app` serves, the
//! agent started beside it as a sidecar (the GTK app's contract: the URL with its token on its first stdout line,
//! stdin held open; closing stdin stops it, exit 0), a tray, notifications with their tap, start at login, one
//! instance. The rules themselves live in ../core (tested with `cargo test` there); this file wires them to Tauri.
//!
//! The page talks to its own agent over HTTP, as in a browser tab. What a tab lacks comes through one command,
//! `bridge` (apps/web/platform-tauri.mjs, injected into the window), allowed only from the page's origin
//! (capabilities/page.json) and checked again here. The splash (../splash) starts the agent (`start`) and says why
//! it stopped (`why`).

use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use serde_json::{json, Value};
use sigelo_desktop_core as rules;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::{NewWindowResponse, PermissionKind, PermissionResponse},
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent, Wry,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

const MAIN: &str = "main";
/// The page's side of the bridge, injected before the page's scripts (rules::init_script).
const PLATFORM: &str = include_str!("../../../web/platform-tauri.mjs");
/// Started at login (the autostart entry passes it): into the tray, no window.
const HIDDEN: &str = "--hidden";
/// How long the agent may take to print its page before the splash says it did not.
const START_WAIT: Duration = Duration::from_secs(60);
const FILE_MAX: usize = 64 << 20;

struct Sidecar {
    child: Child,
    stdin: Option<ChildStdin>,
    page: rules::Page,
    generation: u64,
}

struct Tray {
    status: MenuItem<Wry>,
    browser: MenuItem<Wry>,
    login: CheckMenuItem<Wry>,
}

#[derive(Default)]
struct Shell {
    sidecar: Mutex<Option<Sidecar>>,
    /// The page while it runs (apart from the sidecar's lock, held through a start): the navigation rule, the
    /// permissions, the bridge and the tray read it.
    page: Mutex<Option<rules::Page>>,
    /// The splash's own URL (tauri://localhost/… or http://tauri.localhost/…), to come back to.
    splash: Mutex<Option<Url>>,
    /// The agent's last words on stderr (its last 1,500 characters), shown by the splash.
    why: Arc<Mutex<String>>,
    /// A notification's id → its tag, for the tap.
    notes: Mutex<HashMap<i32, String>>,
    /// online, unread, webrtc (as the page last said).
    status: Mutex<(bool, u32, bool)>,
    generation: AtomicU64,
    quitting: AtomicBool,
    tray: Mutex<Option<Tray>>,
}

impl Shell {
    fn origin(&self) -> Option<String> {
        self.page.lock().unwrap().as_ref().map(rules::Page::origin)
    }
}

fn no(check: &str, message: &str) -> Value {
    json!({ "ok": false, "check": check, "message": message })
}

/// The agent's argv: SIGELO_AGENT, else the bundled Node and agent, else `sigelo-agent` on PATH.
fn agent(app: &AppHandle) -> Result<Vec<String>, String> {
    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from));
    let node = exe_dir.map(|d| d.join(if cfg!(windows) { "node.exe" } else { "node" }));
    let cli = app.path().resource_dir().ok().map(|d| d.join("agent").join("node_modules").join("sigelo-agent").join("dist").join("cli.js"));
    let bundled = match (node, cli) {
        (Some(n), Some(c)) if n.is_file() && c.is_file() => Some((n.to_string_lossy().into_owned(), c.to_string_lossy().into_owned())),
        _ => None,
    };
    rules::agent_argv(std::env::var("SIGELO_AGENT").ok().as_deref(), bundled)
}

/// `ui --app` started (or the one running) → its page. Blocking: run off the main thread.
fn start_sidecar(app: &AppHandle) -> Result<rules::Page, String> {
    let shell = app.state::<Shell>();
    let mut slot = shell.sidecar.lock().unwrap();
    if let Some(s) = slot.as_mut() {
        if matches!(s.child.try_wait(), Ok(None)) {
            return Ok(s.page.clone());
        }
        *slot = None;
    }
    let argv = agent(app)?;
    let mut cmd = Command::new(&argv[0]);
    cmd.args(&argv[1..]).args(["ui", "--app"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console beside the app
    }
    let mut child = cmd.spawn().map_err(|e| format!("Cannot start {}: {e}. Install sigelo-agent (npm i -g sigelo-agent), or use a build of this app that carries it.", argv[0]))?;
    let (stdout, stderr) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
    // stderr kept (its tail) for the splash; read to its end so the agent never blocks on a full pipe.
    let why = Arc::clone(&shell.why);
    why.lock().unwrap().clear();
    thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let mut err = stderr;
        while let Ok(n) = err.read(&mut buf) {
            if n == 0 {
                break;
            }
            let mut w = why.lock().unwrap();
            w.push_str(&String::from_utf8_lossy(&buf[..n]));
            let len = w.chars().count();
            if len > 1500 {
                *w = w.chars().skip(len - 1500).collect();
            }
        }
    });
    // The first stdout line is the page; the rest is read and dropped (a full pipe would stop the agent).
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut lines = BufReader::new(stdout).lines();
        let _ = tx.send(lines.next().and_then(Result::ok));
        for _ in lines {}
    });
    let first = rx.recv_timeout(START_WAIT).ok().flatten();
    let Some(page) = first.as_deref().and_then(rules::page_line) else {
        let _ = child.kill();
        let _ = child.wait();
        thread::sleep(Duration::from_millis(200));
        let w = shell.why.lock().unwrap().trim().to_string();
        return Err(if w.is_empty() { "sigelo-agent ui ended without its page.".into() } else { w });
    };
    let generation = shell.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let stdin = child.stdin.take();
    *slot = Some(Sidecar { child, stdin, page: page.clone(), generation });
    *shell.page.lock().unwrap() = Some(page.clone());
    drop(slot);
    watch(app.clone(), generation);
    tray_status(app);
    Ok(page)
}

/// The agent ending by itself (not by Quit): the splash, saying why, and the tray offline.
fn watch(app: AppHandle, generation: u64) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(500));
        let shell = app.state::<Shell>();
        let mut slot = shell.sidecar.lock().unwrap();
        let Some(s) = slot.as_mut().filter(|s| s.generation == generation) else { return };
        if matches!(s.child.try_wait(), Ok(None)) {
            continue;
        }
        *slot = None;
        drop(slot);
        *shell.page.lock().unwrap() = None;
        tray_status(&app);
        if shell.quitting.load(Ordering::SeqCst) {
            return;
        }
        let splash = shell.splash.lock().unwrap().clone();
        if let (Some(mut url), Some(w)) = (splash, app.get_webview_window(MAIN)) {
            url.set_fragment(Some("stopped"));
            let _ = w.navigate(url);
        }
        return;
    });
}

/// Quit, or the app's end: stdin closed (the agent's exit protocol: it stops, exit 0, its lock freed), up to 5 s, then killed.
fn stop_sidecar(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let taken = shell.sidecar.lock().unwrap().take();
    *shell.page.lock().unwrap() = None;
    let Some(mut s) = taken else { return };
    drop(s.stdin.take());
    let until = Instant::now() + Duration::from_secs(5);
    while Instant::now() < until {
        if !matches!(s.child.try_wait(), Ok(None)) {
            return;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let _ = s.child.kill();
    let _ = s.child.wait();
}

/// The splash asks: the agent started (or running) → {ok, url}; else {ok: false, message}.
#[tauri::command]
async fn start(app: AppHandle, webview: tauri::Webview) -> Value {
    if let Ok(u) = webview.url() {
        if rules::navigation(u.as_str(), None) == rules::Go::Local {
            *app.state::<Shell>().splash.lock().unwrap() = Some(u);
        }
    }
    let h = app.clone();
    match tauri::async_runtime::spawn_blocking(move || start_sidecar(&h)).await {
        Ok(Ok(page)) => json!({ "ok": true, "url": page.url() }),
        Ok(Err(message)) => json!({ "ok": false, "message": message }),
        Err(e) => json!({ "ok": false, "message": e.to_string() }),
    }
}

/// The splash after a stop: the agent's last words.
#[tauri::command]
fn why(app: AppHandle) -> Value {
    let message = app.state::<Shell>().why.lock().unwrap().trim().to_string();
    json!({ "ok": true, "message": message })
}

/// The page's ops (apps/web/platform-tauri.mjs): {op, …} → {ok, …} | {ok: false, check, message}.
#[tauri::command]
async fn bridge(app: AppHandle, webview: tauri::Webview, msg: Value) -> Value {
    let origin = app.state::<Shell>().origin();
    let here = webview.url().ok().is_some_and(|u| rules::navigation(u.as_str(), origin.as_deref()) == rules::Go::Page);
    if !here {
        return no("refused", "Only the page of this computer asks the app.");
    }
    let h = app.clone();
    tauri::async_runtime::spawn_blocking(move || op(&h, &msg)).await.unwrap_or_else(|e| no("shell", &e.to_string()))
}

fn op(app: &AppHandle, m: &Value) -> Value {
    let s = |k: &str| m.get(k).and_then(Value::as_str);
    match s("op").unwrap_or("") {
        "notify" => notify(app, m),
        "copy" => match s("text").filter(|t| !t.is_empty() && t.len() <= 400_000) {
            Some(t) => app.clipboard().write_text(t.to_string()).map(|_| json!({ "ok": true })).unwrap_or_else(|e| no("copy", &e.to_string())),
            None => no("copy", "Nothing to copy."),
        },
        "save" => match file(m) {
            Ok((name, bytes)) => save(app, &name, &bytes).unwrap_or_else(|e| no("save", &e)),
            Err(e) => no("save", &e),
        },
        "open-file" => match file(m) {
            // A program or script (rules::runs): never handed to the system's opener from the cache, where no download mark makes it ask.
            Ok((name, _)) if rules::runs(&name) => no("open", "This file is a program or script: it is not opened from here. Save it, and run it yourself only if you trust who sent it."),
            Ok((name, bytes)) => open_file(app, &name, &bytes).unwrap_or_else(|e| no("open", &e)),
            Err(e) => no("open", &e),
        },
        "open" => match s("url").filter(|u| rules::external(u)) {
            Some(u) => app.opener().open_url(u, None::<&str>).map(|_| json!({ "ok": true })).unwrap_or_else(|e| no("open", &e.to_string())),
            None => no("open", "Only a web or mail link opens outside the app."),
        },
        "status" => {
            let online = m.get("online").and_then(Value::as_bool).unwrap_or(false);
            let unread = m.get("unread").and_then(Value::as_u64).unwrap_or(0).min(9999) as u32;
            let webrtc = m.get("webrtc").and_then(Value::as_bool).unwrap_or(false);
            *app.state::<Shell>().status.lock().unwrap() = (online, unread, webrtc);
            tray_status(app);
            json!({ "ok": true })
        }
        "locale" => json!({ "ok": true, "locale": sys_locale::get_locale().unwrap_or_else(|| "en".into()) }),
        _ => no("op", "Not an operation of this app."),
    }
}

/// {tag, title, text} or {tag, cancel: true}, nothing else (the page's and the GTK app's rule).
fn notify(app: &AppHandle, m: &Value) -> Value {
    let bad = no("notify", "Not a notification.");
    let Some(o) = m.as_object() else { return bad };
    if o.keys().any(|k| !matches!(k.as_str(), "op" | "tag" | "title" | "text" | "cancel")) {
        return bad;
    }
    let Some(tag) = o.get("tag").and_then(Value::as_str).filter(|t| rules::note_tag(t)) else { return bad };
    let id = rules::note_id(tag);
    let shell = app.state::<Shell>();
    if let Some(c) = o.get("cancel") {
        if c != &Value::Bool(true) || o.contains_key("title") || o.contains_key("text") {
            return bad;
        }
        // Linux closes it; macOS and Windows keep a shown one (the plugin cannot remove it there).
        let _ = app.notification().remove_active(vec![id]);
        shell.notes.lock().unwrap().remove(&id);
        return json!({ "ok": true });
    }
    let title = o.get("title").and_then(Value::as_str).unwrap_or("");
    let text = match o.get("text") {
        None => "",
        Some(Value::String(t)) => t,
        Some(_) => return bad,
    };
    if !rules::note_line(title, 1) || !rules::note_line(text, 0) {
        return bad;
    }
    shell.notes.lock().unwrap().insert(id, tag.to_string());
    let mut n = app.notification().builder().id(id).title(title);
    if !text.is_empty() {
        n = n.body(text);
    }
    match n.show() {
        Ok(()) => json!({ "ok": true }),
        Err(e) => no("notify", &e.to_string()),
    }
}

/// {name, data} → a safe name and the bytes (base64, at most FILE_MAX).
fn file(m: &Value) -> Result<(String, Vec<u8>), String> {
    let name = m.get("name").and_then(Value::as_str).filter(|n| !n.is_empty() && n.chars().count() <= 255).ok_or("No file name.")?;
    let data = m.get("data").and_then(Value::as_str).filter(|d| d.len() <= FILE_MAX / 3 * 4 + 4).ok_or("No file, or too large.")?;
    let bytes = rules::unbase64(data).ok_or("Not a file.")?;
    Ok((rules::safe_name(name), bytes))
}

/// Into Downloads under a free name, never over another file.
fn save(app: &AppHandle, name: &str, bytes: &[u8]) -> Result<Value, String> {
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let free = rules::free_name(name, |n| dir.join(n).exists()).ok_or("No free name in Downloads.")?;
    let mut f = fs::OpenOptions::new().write(true).create_new(true).open(dir.join(&free)).map_err(|e| e.to_string())?;
    f.write_all(bytes).map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true, "name": free, "where": "Downloads" }))
}

/// Into the app's cache (emptied at each start), then the system's viewer.
fn open_file(app: &AppHandle, name: &str, bytes: &[u8]) -> Result<Value, String> {
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("open");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(name);
    fs::write(&path, bytes).map_err(|e| e.to_string())?;
    app.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

/// The window, shown and in front.
fn present(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// A notification tapped: the window, then the page opens its chat, group or request.
fn tapped(app: &AppHandle, id: i32) {
    let tag = app.state::<Shell>().notes.lock().unwrap().get(&id).cloned();
    present(app);
    if let (Some(script), Some(w)) = (tag.as_deref().and_then(rules::open_script), app.get_webview_window(MAIN)) {
        let origin = app.state::<Shell>().origin();
        if w.url().ok().is_some_and(|u| rules::navigation(u.as_str(), origin.as_deref()) == rules::Go::Page) {
            let _ = w.eval(script);
        }
    }
}

/// The tray's line, its tooltip, the badge (macOS, and Linux desktops that show one), "Open in browser"'s label.
fn tray_status(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let started = shell.origin().is_some();
    let (online, unread, webrtc) = *shell.status.lock().unwrap();
    let (online, unread) = if started { (online, unread) } else { (false, 0) };
    let line = rules::status_line(started, online, unread);
    if let Some(t) = shell.tray.lock().unwrap().as_ref() {
        let _ = t.status.set_text(&line);
        let _ = t.browser.set_enabled(started);
        // Where this window has no WebRTC (some WebKitGTK builds), calls are in the browser: said where the way is.
        let _ = t.browser.set_text(if webrtc { "Open in browser" } else { "Open in browser (calls)" });
    }
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(format!("Sigelo · {line}")));
    }
    // Windows has no badge count (an overlay icon instead): the tray's line says it there.
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.set_badge_count(if unread > 0 { Some(i64::from(unread)) } else { None });
    }
}

fn quit(app: &AppHandle) {
    app.state::<Shell>().quitting.store(true, Ordering::SeqCst);
    stop_sidecar(app);
    app.exit(0);
}

fn tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Sigelo", true, None::<&str>)?;
    let browser = MenuItem::with_id(app, "browser", "Open in browser", false, None::<&str>)?;
    let status = MenuItem::with_id(app, "status", rules::status_line(false, false, 0), false, None::<&str>)?;
    let login = CheckMenuItem::with_id(app, "login", "Start at login", true, app.autolaunch().is_enabled().unwrap_or(false), None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Sigelo", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &browser, &PredefinedMenuItem::separator(app)?, &status, &PredefinedMenuItem::separator(app)?, &login, &quit_item])?;
    let mut b = TrayIconBuilder::with_id("main")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("Sigelo")
        .on_menu_event(|app, e| match e.id().as_ref() {
            "open" => present(app),
            "browser" => {
                // The page in the system's browser (its key in the link, this machine only): calls where this window has none.
                let url = app.state::<Shell>().page.lock().unwrap().as_ref().map(rules::Page::url);
                if let Some(u) = url {
                    let _ = app.opener().open_url(u, None::<&str>);
                }
            }
            "login" => {
                let a = app.autolaunch();
                let on = a.is_enabled().unwrap_or(false);
                let _ = if on { a.disable() } else { a.enable() };
                if let Some(t) = app.state::<Shell>().tray.lock().unwrap().as_ref() {
                    let _ = t.login.set_checked(a.is_enabled().unwrap_or(!on));
                }
            }
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                present(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    b.build(app)?;
    *app.state::<Shell>().tray.lock().unwrap() = Some(Tray { status, browser, login });
    Ok(())
}

fn window(app: &AppHandle, hidden: bool) -> tauri::Result<()> {
    let (nav, newin, perm) = (app.clone(), app.clone(), app.clone());
    let w = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("Sigelo")
        .inner_size(1100.0, 780.0)
        .min_inner_size(380.0, 560.0)
        .visible(!hidden)
        // In the tray the page keeps polling (its notifications): macOS 14+ honours this; Windows and Linux may slow a
        // hidden page's timers (README.md).
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .initialization_script(rules::init_script(PLATFORM))
        // The page and the splash only; a web or mail link opens in the system's browser, anything else nowhere.
        .on_navigation(move |url| match rules::navigation(url.as_str(), nav.state::<Shell>().origin().as_deref()) {
            rules::Go::Page | rules::Go::Local => true,
            rules::Go::Outside => {
                let _ = nav.opener().open_url(url.as_str(), None::<&str>);
                false
            }
            rules::Go::Refuse => false,
        })
        // No second window: a link with target=_blank or window.open goes to the browser, as above.
        .on_new_window(move |url, _| {
            if rules::external(url.as_str()) && rules::navigation(url.as_str(), newin.state::<Shell>().origin().as_deref()) == rules::Go::Outside {
                let _ = newin.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        })
        // The microphone (a voice message, a call) and the camera (a QR code) for the page only; nothing else.
        .on_permission_request(move |webview, kind| {
            let origin = perm.state::<Shell>().origin();
            let page = webview.url().ok().is_some_and(|u| rules::navigation(u.as_str(), origin.as_deref()) == rules::Go::Page);
            match kind {
                PermissionKind::Microphone | PermissionKind::Camera if page => PermissionResponse::Allow,
                _ => PermissionResponse::Deny,
            }
        })
        .build()?;
    // WebKitGTK: WebRTC and the media stream are off by default; on where this build has them (the page offers
    // Call only where RTCPeerConnection exists, and the tray then says "Open in browser (calls)").
    #[cfg(target_os = "linux")]
    let _ = w.with_webview(|pv| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(s) = pv.inner().settings() {
            s.set_enable_webrtc(true);
            s.set_enable_media_stream(true);
        }
    });
    #[cfg(not(target_os = "linux"))]
    let _ = &w;
    Ok(())
}

pub fn run() {
    let hidden = std::env::args().any(|a| a == HIDDEN);
    let app = tauri::Builder::default()
        // First: a second start shows this one's window instead (and a notification's tap finds the app).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| present(app)))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![HIDDEN])))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Shell::default())
        .invoke_handler(tauri::generate_handler![start, why, bridge])
        .on_window_event(|w, e| {
            // Close keeps the app in the tray (the agent runs on: messages, notifications); Quit ends both.
            if let WindowEvent::CloseRequested { api, .. } = e {
                if !w.app_handle().state::<Shell>().quitting.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = w.hide();
                }
            }
        })
        .setup(move |app| {
            let h = app.handle().clone();
            if let Ok(dir) = h.path().app_cache_dir() {
                let _ = fs::remove_dir_all(dir.join("open"));
            }
            let tap = h.clone();
            let _ = h.notification().on_action(move |p| {
                if p.action_id() == "tap" {
                    if let Some(n) = p.notification() {
                        let (t, id) = (tap.clone(), n.id());
                        let _ = tap.run_on_main_thread(move || tapped(&t, id));
                    }
                }
            });
            tray(&h)?;
            window(&h, hidden)?;
            // The agent at once, not when the splash first runs (a window hidden at login may not run its page yet).
            let first = h.clone();
            thread::spawn(move || {
                let _ = start_sidecar(&first);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the app could not be built");
    app.run(|app, e| match e {
        RunEvent::Exit => {
            app.state::<Shell>().quitting.store(true, Ordering::SeqCst);
            stop_sidecar(app);
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => present(app),
        _ => {}
    });
}
