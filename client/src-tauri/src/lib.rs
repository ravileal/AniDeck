#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod url_config;

use std::path::{Path, PathBuf};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

fn config_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(dir) = app.path().app_config_dir() {
        return Some(dir.join("desktop.json"));
    }
    if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(xdg).join("anideck").join("desktop.json"));
    }
    std::env::var_os("HOME").filter(|v| !v.is_empty()).map(|home| {
        PathBuf::from(home)
            .join(".config")
            .join("anideck")
            .join("desktop.json")
    })
}

fn read_config(path: Option<&Path>) -> Option<String> {
    let path = path?;
    match std::fs::read_to_string(path) {
        Ok(text) => Some(text),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => {
            eprintln!("anideck: não foi possível ler {}: {error}", path.display());
            None
        }
    }
}

fn write_config(path: Option<&Path>, url: &str) -> Result<(), String> {
    let path = path.ok_or_else(|| "config path indisponível".to_string())?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::json!({ "url": url }).to_string();
    std::fs::write(path, body).map_err(|e| e.to_string())
}

fn remove_config(path: Option<&Path>) -> Result<(), String> {
    let Some(path) = path else { return Ok(()); };
    match std::fs::remove_file(path) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

fn saved_server_url(app: &tauri::AppHandle) -> Option<String> {
    let path = config_path(app);
    let text = read_config(path.as_deref())?;
    url_config::url_from_config(&text).ok()
}

#[tauri::command]
fn get_saved_server(app: tauri::AppHandle) -> Option<String> {
    saved_server_url(&app)
}

#[tauri::command]
fn save_server(app: tauri::AppHandle, url: String) -> Result<String, String> {
    let normalized = url_config::validate_url(&url)
        .map(|u| u.to_string())
        .map_err(|r| format!("URL inválida: {r}"))?;
    write_config(config_path(&app).as_deref(), &normalized)?;
    Ok(normalized)
}

#[tauri::command]
fn clear_server(app: tauri::AppHandle) -> Result<(), String> {
    remove_config(config_path(&app).as_deref())
}

fn looks_like_anideck(body: &str) -> bool {
    let lower = body.to_lowercase();
    lower.contains("\"anideck\"")
        || (lower.contains("\"status\"") && lower.contains("\"ok\""))
        || lower.contains("\"db\"")
}

fn probe_one(url: &str) -> Option<String> {
    let health = format!("{}/health", url.trim_end_matches('/'));
    let resp = ureq::get(&health).timeout(std::time::Duration::from_millis(2500)).call().ok()?;
    let body = resp.into_string().ok()?;
    if looks_like_anideck(&body) {
        Some(url.trim_end_matches('/').to_string())
    } else {
        None
    }
}

fn mdns_candidates() -> Vec<String> {
    let mut out = Vec::new();
    let Ok(mdns) = mdns_sd::ServiceDaemon::new() else { return out; };
    for service_type in ["_anideck._tcp.local.", "_http._tcp.local."] {
        let Ok(receiver) = mdns.browse(service_type) else { continue; };
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(1200);
        while std::time::Instant::now() < deadline {
            let Ok(event) = receiver.recv_timeout(std::time::Duration::from_millis(200)) else { continue; };
            if let mdns_sd::ServiceEvent::ServiceResolved(info) = event {
                let port = info.get_port();
                for addr in info.get_addresses() {
                    let host = addr.to_string();
                    let url = if port == 80 { format!("http://{host}") } else { format!("http://{host}:{port}") };
                    if !out.contains(&url) { out.push(url); }
                }
                let host = info.get_hostname().trim_end_matches('.').to_string();
                if !host.is_empty() {
                    let url = if port == 80 { format!("http://{host}") } else { format!("http://{host}:{port}") };
                    if !out.contains(&url) { out.push(url); }
                }
            }
        }
        let _ = mdns.stop_browse(service_type);
    }
    let _ = mdns.shutdown();
    out
}

#[tauri::command]
fn probe_servers() -> Vec<String> {
    let hosts = [
        "anideck.ravipc-cachy.local",
        "anideck.local",
        "ravipc-cachy.local",
        "192.168.1.12",
        "localhost",
        "127.0.0.1",
    ];
    let ports = ["80", "8481", "8482", "3000"];
    let mut found: Vec<String> = Vec::new();
    for candidate in mdns_candidates() {
        if let Some(ok) = probe_one(&candidate) {
            if !found.contains(&ok) { found.push(ok); }
        }
    }
    for host in hosts {
        for port in ports {
            let url = if port == "80" {
                format!("http://{host}")
            } else {
                format!("http://{host}:{port}")
            };
            if let Some(ok) = probe_one(&url) {
                if !found.contains(&ok) {
                    found.push(ok);
                }
            }
        }
    }
    // also probe build/default hint
    if let Some(build) = option_env!("ANIDECK_URL") {
        if let Ok(u) = url_config::validate_url(build) {
            let base = u.to_string().trim_end_matches('/').to_string();
            if !found.contains(&base) {
                if let Some(ok) = probe_one(&base) {
                    found.push(ok);
                }
            }
        }
    }
    found
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_saved_server,
            save_server,
            clear_server,
            probe_servers
        ])
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("AniDeck")
                .inner_size(1280.0, 800.0)
                .min_inner_size(960.0, 600.0)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running AniDeck");
}
