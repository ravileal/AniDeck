#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod url_config;

use std::path::{Path, PathBuf};

use tauri::{WebviewUrl, WebviewWindowBuilder};

fn config_path() -> Option<PathBuf> {
    if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(xdg).join("anideck").join("desktop.json"));
    }
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(|home| {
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let env_url = std::env::var("ANIDECK_URL").ok();
    let path = config_path();
    let config_text = read_config(path.as_deref());
    let config_label = path
        .as_deref()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| "~/.config/anideck/desktop.json".to_string());
    let (raw_url, warnings) = url_config::resolve_sources(
        env_url.as_deref(),
        url_config::BUILD_URL,
        config_text.as_deref(),
        &config_label,
    );
    for warning in warnings {
        eprintln!("anideck: {warning}");
    }
    let url = url_config::validate_url(&raw_url)
        .unwrap_or_else(|_| url_config::validate_url(url_config::DEFAULT_URL).expect("default URL"));

    tauri::Builder::default()
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.clone()))
                .title("AniDeck")
                .inner_size(1280.0, 800.0)
                .min_inner_size(960.0, 600.0)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running AniDeck");
}
