// SPDX-License-Identifier: AGPL-3.0-only
//! The desktop shell's rules, without Tauri, so `cargo test` runs them on any machine: the sidecar's
//! handshake (`sigelo-agent ui --app`), the bridge's checks (the same as apps/web/platform-tauri.mjs and the
//! GTK app's), where a link may go, the tray's line, file names, base64, and the script the window injects.

/// The page `ui --app` prints as its first stdout line: `http://127.0.0.1:<port>/#t=<32 hex>` (the URL
/// with its token; apps/agent/test-remote.ts checks the agent's side of it).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    pub port: u16,
    pub token: String,
}

impl Page {
    /// The page's origin, `http://127.0.0.1:<port>`: what the window may show and the bridge answers.
    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
    /// The URL with its token, as printed.
    pub fn url(&self) -> String {
        format!("{}/#t={}", self.origin(), self.token)
    }
}

/// The first stdout line of `ui --app`, else None (anything else: an error the shell shows from stderr).
pub fn page_line(line: &str) -> Option<Page> {
    let rest = line.trim_end_matches(['\r', '\n']).strip_prefix("http://127.0.0.1:")?;
    let (port, rest) = rest.split_once('/')?;
    let token = rest.strip_prefix("#t=")?;
    if port.is_empty() || port.len() > 5 || !port.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let port: u16 = port.parse().ok().filter(|p| *p > 0)?;
    if token.len() != 32 || !token.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return None;
    }
    Some(Page { port, token: token.to_string() })
}

/// A notification's tag: `chat:` | `group:` | `pay:` and 1 to 200 of `[A-Za-z0-9:._-]`, then a topic's `#` and 6 of `[a-z2-7]`
/// or nothing (design/topics.md §2: `chat:<did>#<id>`).
pub fn note_tag(tag: &str) -> bool {
    let rest = ["chat:", "group:", "pay:"].iter().find_map(|p| tag.strip_prefix(p));
    let Some(r) = rest else { return false };
    let r = match r.split_once('#') {
        Some((base, id)) if id.len() == 6 && id.bytes().all(|b| matches!(b, b'a'..=b'z' | b'2'..=b'7')) => base,
        Some(_) => return false,
        None => r,
    };
    (1..=200).contains(&r.len()) && r.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'.' | b'_' | b'-'))
}

/// Unicode's format characters (General Category Cf), refused in a notification's lines as the page refuses them.
fn format_char(c: char) -> bool {
    matches!(c as u32,
        0x00AD | 0x0600..=0x0605 | 0x061C | 0x06DD | 0x070F | 0x0890..=0x0891 | 0x08E2 | 0x180E
        | 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x2064 | 0x2066..=0x206F | 0xFEFF | 0xFFF9..=0xFFFB
        | 0x110BD | 0x110CD | 0x13430..=0x1343F | 0x1BCA0..=0x1BCA3 | 0x1D173..=0x1D17A | 0xE0001 | 0xE0020..=0xE007F)
}

/// A notification's title (min 1) or text (min 0): at most 100 UTF-16 units, as the page counts them, no control,
/// format or line/paragraph separator character.
pub fn note_line(s: &str, min: usize) -> bool {
    let n = s.encode_utf16().count();
    n >= min && n <= 100 && !s.chars().any(|c| c.is_control() || format_char(c) || c == '\u{2028}' || c == '\u{2029}')
}

/// The notification's id for the system, stable per tag (FNV-1a over its bytes, kept positive): a new one for the same
/// chat replaces the last where the system replaces by id, and a tap names its tag back through the shell's map.
pub fn note_id(tag: &str) -> i32 {
    let mut h: u32 = 0x811c_9dc5;
    for b in tag.bytes() {
        h ^= u32::from(b);
        h = h.wrapping_mul(0x0100_0193);
    }
    (h & 0x7fff_ffff) as i32
}

/// Where a navigation goes: the page itself, the app's own splash, the system (a web or mail link), or nowhere.
#[derive(Debug, PartialEq, Eq)]
pub enum Go {
    Page,
    Local,
    Outside,
    Refuse,
}

/// The window's rule for a URL, the page being `origin` (None: not started yet).
pub fn navigation(url: &str, origin: Option<&str>) -> Go {
    if let Some(o) = origin {
        if url == o || url.strip_prefix(o).is_some_and(|r| r.starts_with('/')) {
            return Go::Page;
        }
    }
    if url.starts_with("tauri://localhost/") || url.starts_with("http://tauri.localhost/") || url.starts_with("https://tauri.localhost/") {
        return Go::Local;
    }
    if external(url) {
        Go::Outside
    } else {
        Go::Refuse
    }
}

/// A link the system may open: https, http or mailto; no credentials in it; no space or control character.
pub fn external(url: &str) -> bool {
    if url.len() > 4096 || url.chars().any(|c| c.is_control() || c == ' ') {
        return false;
    }
    if let Some(rest) = url.strip_prefix("mailto:") {
        return !rest.is_empty();
    }
    let Some(rest) = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://")) else { return false };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    !authority.is_empty() && !authority.contains('@')
}

/// The tray's status line.
pub fn status_line(started: bool, online: bool, unread: u32) -> String {
    match (started, online, unread) {
        (false, _, _) => "Starting…".into(),
        (true, false, 0) => "Offline".into(),
        (true, false, n) => format!("Offline · {n} unread"),
        (true, true, 0) => "Online".into(),
        (true, true, n) => format!("Online · {n} unread"),
    }
}

/// A file's name as the page gives it, made safe for any of the three systems: no path, no control character, none of
/// Windows' reserved characters or names, no trailing dot or space, at most 200 characters; "file" if nothing is left.
pub fn safe_name(name: &str) -> String {
    let mut s: String = name
        .chars()
        .map(|c| if c.is_control() || format_char(c) || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c })
        .take(200)
        .collect();
    while s.ends_with('.') || s.ends_with(' ') {
        s.pop();
    }
    let s = s.trim_start_matches([' ', '.']).to_string();
    let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.as_bytes()[3].is_ascii_digit());
    if s.is_empty() {
        "file".into()
    } else if reserved {
        format!("_{s}")
    } else {
        s
    }
}

/// The extensions the system's opener would run, not show (Windows, macOS, Linux): apps/web/platform-tauri.mjs RUNS, the same list.
pub const RUNS: &[&str] = &[
    "exe", "com", "bat", "cmd", "scr", "pif", "cpl", "msi", "msp", "msc", "lnk", "url", "hta", "jar", "js", "jse",
    "vbs", "vbe", "wsf", "wsh", "ws", "ps1", "psm1", "psd1", "ps1xml", "reg", "inf", "scf", "chm", "appx",
    "appxbundle", "msix", "appref-ms", "settingcontent-ms", "library-ms", "searchconnector-ms", "application",
    "gadget", "diagcab", "xll", "website", "command", "tool", "terminal", "app", "pkg", "mpkg", "workflow", "scpt",
    "scptd", "applescript", "fileloc", "webloc", "inetloc", "desktop", "sh", "bash", "zsh", "csh", "ksh", "fish",
    "run", "bin", "appimage", "py", "pyw", "pl", "rb", "php", "deb", "rpm", "flatpakref", "snap",
    // Opened by a program that runs what they hold: a disk image, a remote desktop, a macro document, a page or SVG from a path.
    "rdp", "iso", "img", "vhd", "vhdx", "docm", "xlsm", "pptm", "html", "htm", "xhtml", "svg", "mht", "mhtml", "dmg", "jnlp", "one", "appinstaller", "search-ms",
];

/// A name the system's opener would run (its last extension in RUNS, any case; trailing dots and spaces dropped first, as
/// Windows drops them): such a file is never opened from the cache, only saved.
pub fn runs(name: &str) -> bool {
    let n = name.trim_end_matches(|c: char| c == '.' || c.is_whitespace()).to_ascii_lowercase();
    match n.rsplit_once('.') {
        Some((_, ext)) => RUNS.iter().any(|e| *e == ext),
        None => false,
    }
}

/// The first of `name`, `stem (1).ext`, `stem (2).ext`, … that `taken` says is free (at most 9999 tries).
pub fn free_name(name: &str, taken: impl Fn(&str) -> bool) -> Option<String> {
    if !taken(name) {
        return Some(name.to_string());
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (1..10000).map(|i| format!("{stem} ({i}){ext}")).find(|n| !taken(n))
}

/// Standard base64 (with padding) to bytes; None on anything else.
pub fn unbase64(s: &str) -> Option<Vec<u8>> {
    let s = s.as_bytes();
    if s.len() % 4 != 0 {
        return None;
    }
    let val = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32)
    };
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    for (i, q) in s.chunks(4).enumerate() {
        let last = i == s.len() / 4 - 1;
        let pad = q.iter().rev().take_while(|&&c| c == b'=').count();
        if pad > 2 || (pad > 0 && !last) || q[..4 - pad].contains(&b'=') {
            return None;
        }
        let mut n: u32 = 0;
        for &c in &q[..4 - pad] {
            n = (n << 6) | val(c)?;
        }
        n <<= 6 * pad as u32;
        let b = n.to_be_bytes();
        out.extend_from_slice(&b[1..4 - pad]);
    }
    Some(out)
}

/// How the shell starts the agent: SIGELO_AGENT (a JSON array of argv, or one program) first, then the app's own Node
/// and agent (bundled beside it), then `sigelo-agent` on PATH. → the argv before `ui --app`.
pub fn agent_argv(env: Option<&str>, bundled: Option<(String, String)>) -> Result<Vec<String>, String> {
    if let Some(e) = env.map(str::trim).filter(|e| !e.is_empty()) {
        if e.starts_with('[') {
            return json_strings(e).filter(|v| !v.is_empty()).ok_or_else(|| "SIGELO_AGENT: a JSON array of strings, e.g. [\"node\", \"apps/agent/cli.ts\"]".to_string());
        }
        return Ok(vec![e.to_string()]);
    }
    Ok(match bundled {
        Some((node, cli)) => vec![node, cli],
        None => vec!["sigelo-agent".into()],
    })
}

/// A flat JSON array of strings (no nesting; the escapes \" \\ \/ \n \t \uXXXX), else None. Enough for SIGELO_AGENT.
fn json_strings(s: &str) -> Option<Vec<String>> {
    let mut it = s.trim().strip_prefix('[')?.strip_suffix(']')?.trim().chars().peekable();
    let mut out = Vec::new();
    loop {
        match it.next() {
            None if out.is_empty() => return Some(out),
            Some('"') => {}
            _ => return None,
        }
        let mut v = String::new();
        loop {
            match it.next()? {
                '"' => break,
                '\\' => match it.next()? {
                    '"' => v.push('"'),
                    '\\' => v.push('\\'),
                    '/' => v.push('/'),
                    'n' => v.push('\n'),
                    't' => v.push('\t'),
                    'u' => {
                        let h: String = (0..4).map(|_| it.next()).collect::<Option<_>>()?;
                        v.push(char::from_u32(u32::from_str_radix(&h, 16).ok()?)?);
                    }
                    _ => return None,
                },
                c => v.push(c),
            }
        }
        out.push(v);
        while it.peek().is_some_and(|c| c.is_whitespace()) {
            it.next();
        }
        match it.next() {
            None => return Some(out),
            Some(',') => while it.peek().is_some_and(|c| c.is_whitespace()) {
                it.next();
            },
            _ => return None,
        }
    }
}

/// The script the window runs before the page's own: apps/web/platform-tauri.mjs with each line's leading `export `
/// dropped (it has no import), in a function of its own, then install(globalThis). test-shell.mjs runs the same form.
pub fn init_script(module: &str) -> String {
    let body: Vec<&str> = module.lines().map(|l| l.strip_prefix("export ").unwrap_or(l)).collect();
    format!("(function () {{\n'use strict';\n{}\ninstall(globalThis);\n}})();\n", body.join("\n"))
}

/// A tag as a JSON string literal for the page's script (the tag already passed note_tag: no quote, no backslash).
pub fn open_script(tag: &str) -> Option<String> {
    note_tag(tag).then(|| format!("globalThis.sigeloDesktop?.open(\"{tag}\")"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_handshake_line() {
        let p = page_line("http://127.0.0.1:43123/#t=0123456789abcdef0123456789abcdef\n").unwrap();
        assert_eq!(p, Page { port: 43123, token: "0123456789abcdef0123456789abcdef".into() });
        assert_eq!(p.url(), "http://127.0.0.1:43123/#t=0123456789abcdef0123456789abcdef");
        assert_eq!(p.origin(), "http://127.0.0.1:43123");
        for bad in [
            "",
            "sigelo-agent: ui: no identity",
            "http://127.0.0.1:0/#t=0123456789abcdef0123456789abcdef",
            "http://127.0.0.1:70000/#t=0123456789abcdef0123456789abcdef",
            "http://127.0.0.1:443/#t=0123456789ABCDEF0123456789abcdef",
            "http://127.0.0.1:443/#t=0123456789abcdef0123456789abcde",
            "http://localhost:443/#t=0123456789abcdef0123456789abcdef",
            "https://127.0.0.1:443/#t=0123456789abcdef0123456789abcdef",
            "http://127.0.0.1:443/x#t=0123456789abcdef0123456789abcdef",
        ] {
            assert_eq!(page_line(bad), None, "{bad}");
        }
    }

    #[test]
    fn notifications_as_the_page_and_the_gtk_app_check_them() {
        assert!(note_tag("chat:did:key:z6Mk.abc_-1") && note_tag("group:g1") && note_tag("pay:k:n"));
        assert!(!note_tag("chat:") && !note_tag("call:x") && !note_tag("chat:a b") && !note_tag("chat:\"x") && !note_tag(&format!("chat:{}", "a".repeat(201))));
        assert!(note_tag(&format!("chat:{}", "a".repeat(200))));
        assert!(note_tag("chat:did:sigelo:zAbc#k7f3q2") && !note_tag("chat:x#toolong7") && !note_tag("chat:x#ABC234") && !note_tag("chat:#k7f3q2") && !note_tag("chat:a#b#k7f3q2"));
        assert!(note_line("Ada", 1) && note_line("", 0) && !note_line("", 1));
        assert!(note_line(&"é".repeat(100), 1) && !note_line(&"a".repeat(101), 1));
        assert!(!note_line("😀".repeat(51).as_str(), 1), "an emoji counts two, as in the page");
        assert!(!note_line("a\nb", 0) && !note_line("a\u{200B}b", 0) && !note_line("a\u{2028}", 0) && !note_line("\u{202E}x", 0));
        assert_eq!(note_id("chat:a"), note_id("chat:a"));
        assert_ne!(note_id("chat:a"), note_id("chat:b"));
        assert!(note_id("group:zzzzzzzz") >= 0);
        assert_eq!(open_script("chat:abc").unwrap(), "globalThis.sigeloDesktop?.open(\"chat:abc\")");
        assert_eq!(open_script("chat:\");alert(1);//"), None);
    }

    #[test]
    fn where_a_navigation_goes() {
        let o = Some("http://127.0.0.1:5001");
        assert_eq!(navigation("http://127.0.0.1:5001/#t=x", o), Go::Page);
        assert_eq!(navigation("http://127.0.0.1:5001", o), Go::Page);
        assert_eq!(navigation("http://127.0.0.1:50011/", o), Go::Outside, "another port is another site");
        assert_eq!(navigation("http://127.0.0.1:5001@evil.example/", o), Go::Refuse, "credentials: never opened");
        assert_eq!(navigation("tauri://localhost/index.html", o), Go::Local);
        assert_eq!(navigation("http://tauri.localhost/index.html", None), Go::Local);
        assert_eq!(navigation("https://sigelo.io/pair", o), Go::Outside);
        assert_eq!(navigation("mailto:a@b.example", o), Go::Outside);
        for bad in ["file:///etc/passwd", "javascript:alert(1)", "blob:http://127.0.0.1:5001/x", "data:text/html,x", "https://user:pw@x.example/", "https://", "ftp://x.example/"] {
            assert_eq!(navigation(bad, o), Go::Refuse, "{bad}");
        }
    }

    #[test]
    fn the_tray_line() {
        assert_eq!(status_line(false, true, 3), "Starting…");
        assert_eq!(status_line(true, true, 0), "Online");
        assert_eq!(status_line(true, true, 3), "Online · 3 unread");
        assert_eq!(status_line(true, false, 0), "Offline");
        assert_eq!(status_line(true, false, 2), "Offline · 2 unread");
    }

    #[test]
    fn file_names() {
        assert_eq!(safe_name("photo.jpg"), "photo.jpg");
        assert_eq!(safe_name("../../etc/passwd"), "_.._etc_passwd");
        assert_eq!(safe_name("a\\b:c*?.txt"), "a_b_c__.txt");
        assert_eq!(safe_name("CON.txt"), "_CON.txt");
        assert_eq!(safe_name("com1"), "_com1");
        assert_eq!(safe_name("report. "), "report");
        assert_eq!(safe_name("..."), "file");
        assert_eq!(safe_name("a\u{202E}gpj.exe"), "a_gpj.exe");
        assert_eq!(safe_name(&"x".repeat(300)).len(), 200);
        let taken = ["a.txt", "a (1).txt", "noext"];
        assert_eq!(free_name("a.txt", |n| taken.contains(&n)).unwrap(), "a (2).txt");
        assert_eq!(free_name("b.txt", |n| taken.contains(&n)).unwrap(), "b.txt");
        assert_eq!(free_name("noext", |n| taken.contains(&n)).unwrap(), "noext (1)");
        assert_eq!(free_name(".hidden", |_| false).unwrap(), ".hidden");
    }

    #[test]
    fn programs_and_scripts() {
        for n in ["a.rdp", "b.ISO", "c.docm", "d.xlsm", "e.pptm", "f.html", "g.svg", "h.mht", "i.dmg", "j.jnlp", "k.one", "l.appinstaller", "m.search-ms"] {
            assert!(runs(n), "{n}");
        }
        for n in ["invoice.pdf.bat", "x.EXE", "run.command", "a.lnk", "b.hta", "c.js", "d.vbs", "e.ps1", "f.desktop", "g.sh", "h.jar", "i.msi", "j.scr", "k.cmd. ", "l.url", "m.fileloc", "n.appimage", "o.reg"] {
            assert!(runs(n), "{n}");
        }
        for n in ["notes.txt", "photo.jpg", "a.exe.txt", "exe", "report.pdf", "", "..."] {
            assert!(!runs(n), "{n}");
        }
        assert_eq!(RUNS.len(), 92);
    }

    #[test]
    fn base64() {
        assert_eq!(unbase64("").unwrap(), b"");
        assert_eq!(unbase64("Zg==").unwrap(), b"f");
        assert_eq!(unbase64("Zm8=").unwrap(), b"fo");
        assert_eq!(unbase64("Zm9v").unwrap(), b"foo");
        assert_eq!(unbase64("AP8A/w==").unwrap(), [0, 255, 0, 255]);
        for bad in ["Zg", "Z===", "Zg==Zg==", "Zm9v!", "Zm=v"] {
            assert_eq!(unbase64(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_agent() {
        let bundled = Some(("/app/node".to_string(), "/app/agent/cli.js".to_string()));
        assert_eq!(agent_argv(None, bundled.clone()).unwrap(), ["/app/node", "/app/agent/cli.js"]);
        assert_eq!(agent_argv(None, None).unwrap(), ["sigelo-agent"]);
        assert_eq!(agent_argv(Some(" "), None).unwrap(), ["sigelo-agent"]);
        assert_eq!(agent_argv(Some("/opt/sigelo-agent"), bundled.clone()).unwrap(), ["/opt/sigelo-agent"]);
        assert_eq!(agent_argv(Some(r#"["node", "C:\\sigelo\\cli.ts", "a\"b\u0041"]"#), None).unwrap(), ["node", "C:\\sigelo\\cli.ts", "a\"bA"]);
        assert!(agent_argv(Some("[]"), None).is_err());
        assert!(agent_argv(Some("[\"node\","), None).is_err());
        assert!(agent_argv(Some("[1]"), None).is_err());
    }

    #[test]
    fn the_injected_script() {
        let s = init_script("// x\nexport const A = 1;\nexport function install(g) { g.x = A; }\nconst exportish = 2;\n");
        assert!(s.contains("\nconst A = 1;\nfunction install(g)") && s.contains("const exportish = 2;"));
        assert!(s.ends_with("install(globalThis);\n})();\n"));
        assert!(!s.lines().any(|l| l.starts_with("export ")));
    }
}
