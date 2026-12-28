//! Runtime URL resolution for the thin desktop shell.
//!
//! Precedence: `ANIDECK_URL` > `~/.config/anideck/desktop.json` (`{"url": "..."}`) > build-time
//! `ANIDECK_URL` (Android) > default.
//! Only `http`/`https` URLs with a host and no userinfo are accepted; anything else warns and
//! falls back to the default.

use url::Url;

pub const DEFAULT_URL: &str = "http://192.168.1.12:8482/";

/// Validate and normalize a configured URL. Never echoes the raw value in errors, so a stray
/// credential in the input does not end up in logs.
pub fn validate_url(raw: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw.trim()).map_err(|_| "URL inválida".to_string())?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err("esquema não suportado (use http ou https)".to_string()),
    }
    if parsed.host_str().map(str::is_empty).unwrap_or(true) {
        return Err("URL sem host".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URL com credenciais embutidas não é aceita".to_string());
    }
    Ok(parsed)
}

pub fn url_from_config(config_text: &str) -> Result<String, String> {
    #[derive(serde::Deserialize)]
    struct Config {
        url: String,
    }
    let config: Config = serde_json::from_str(config_text).map_err(|_| "config inválida".to_string())?;
    validate_url(&config.url).map(|u| u.to_string())
}

/// Pure resolver used by the binary and by unit tests.
/// Precedence: runtime `ANIDECK_URL` env > `~/.config/anideck/desktop.json` >
/// build-time `ANIDECK_URL` (`option_env!`, used on Android where runtime env/config are absent)
/// > default. `env_url`/`build_url` are `Some` when the variable exists (even if empty);
/// `config_text` is the file body and `config_label` is the resolved config path shown in
/// warnings.
pub fn resolve_sources(
    env_url: Option<&str>,
    build_url: Option<&str>,
    config_text: Option<&str>,
    config_label: &str,
) -> (String, Vec<String>) {
    let mut warnings = Vec::new();
    let default = || validate_url(DEFAULT_URL).expect("default URL is valid").to_string();

    if let Some(raw) = env_url.filter(|v| !v.trim().is_empty()) {
        return match validate_url(raw) {
            Ok(url) => (url.to_string(), warnings),
            Err(reason) => {
                warnings.push(format!("ANIDECK_URL rejeitada ({reason}); usando default"));
                (default(), warnings)
            }
        };
    }

    if let Some(text) = config_text {
        return match url_from_config(text) {
            Ok(url) => (url, warnings),
            Err(reason) => {
                warnings.push(format!(
                    "{config_label} rejeitado ({reason}); usando default"
                ));
                (default(), warnings)
            }
        };
    }

    if let Some(raw) = build_url.filter(|v| !v.trim().is_empty()) {
        return match validate_url(raw) {
            Ok(url) => (url.to_string(), warnings),
            Err(reason) => {
                warnings.push(format!(
                    "ANIDECK_URL de build rejeitada ({reason}); usando default"
                ));
                (default(), warnings)
            }
        };
    }

    (default(), warnings)
}

/// Resolver without a build-time URL (Linux desktop path and legacy tests).
pub fn resolve(
    env_url: Option<&str>,
    config_text: Option<&str>,
    config_label: &str,
) -> (String, Vec<String>) {
    resolve_sources(env_url, None, config_text, config_label)
}

/// Value of `ANIDECK_URL` captured when the Rust crate was compiled, if any.
pub const BUILD_URL: Option<&str> = option_env!("ANIDECK_URL");

#[cfg(test)]
mod tests {
    use super::*;

    const DEFAULT_LABEL: &str = "~/.config/anideck/desktop.json";

    #[test]
    fn default_is_anideck_host_root_route() {
        let (url, warnings) = resolve(None, None, DEFAULT_LABEL);
        assert_eq!(url, "http://192.168.1.12:8482/");
        assert!(warnings.is_empty());
    }

    #[test]
    fn env_overrides_config_and_default() {
        let (url, warnings) = resolve(
            Some("http://127.0.0.1:8481"),
            Some(r#"{"url":"http://other:9000"}"#),
            DEFAULT_LABEL,
        );
        assert_eq!(url, "http://127.0.0.1:8481/");
        assert!(warnings.is_empty());
    }

    #[test]
    fn config_overrides_default_when_env_absent_or_empty() {
        for env in [None, Some(""), Some("   ")] {
            let (url, warnings) = resolve(
                env,
                Some(r#"{"url":"https://anideck.local/tv"}"#),
                DEFAULT_LABEL,
            );
            assert_eq!(url, "https://anideck.local/tv");
            assert!(warnings.is_empty());
        }
    }

    #[test]
    fn env_with_path_query_is_kept() {
        let (url, _) = resolve(Some("http://host:8482/play?id=3"), None, DEFAULT_LABEL);
        assert_eq!(url, "http://host:8482/play?id=3");
    }

    #[test]
    fn invalid_env_falls_back_to_default_not_config() {
        let (url, warnings) = resolve(
            Some("ftp://host"),
            Some(r#"{"url":"http://other:9000"}"#),
            DEFAULT_LABEL,
        );
        assert_eq!(url, DEFAULT_URL);
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("ANIDECK_URL"));
        assert!(!warnings[0].contains("ftp://"));
    }

    #[test]
    fn invalid_config_falls_back_to_default() {
        for text in [
            "not json",
            r#"{"url":"file:///etc/passwd"}"#,
            r#"{"url":"http://u:p@host"}"#,
            r#"{}"#,
        ] {
            let (url, warnings) = resolve(None, Some(text), DEFAULT_LABEL);
            assert_eq!(url, DEFAULT_URL, "input: {text}");
            assert_eq!(warnings.len(), 1, "input: {text}");
            assert!(warnings[0].contains(DEFAULT_LABEL), "input: {text}");
        }
    }

    #[test]
    fn config_warning_uses_resolved_path_label() {
        let label = "/tmp/xdg/anideck/desktop.json";
        let (url, warnings) = resolve(None, Some("not json"), label);
        assert_eq!(url, DEFAULT_URL);
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains(label));
        assert!(!warnings[0].contains("~/.config"));
    }

    #[test]
    fn rejects_credentials_and_missing_host() {
        assert!(validate_url("http://user:pass@host:8482/").is_err());
        assert!(validate_url("http://host:8482/").is_ok());
        assert!(validate_url("javascript:alert(1)").is_err());
        assert!(validate_url("http://").is_err());
    }

    #[test]
    fn build_url_is_used_on_android_when_runtime_sources_absent() {
        let (url, warnings) = resolve_sources(
            None,
            Some("http://10.0.2.2/"),
            None,
            DEFAULT_LABEL,
        );
        assert_eq!(url, "http://10.0.2.2/");
        assert!(warnings.is_empty());
    }

    #[test]
    fn runtime_env_and_config_take_precedence_over_build_url() {
        let (url, _) = resolve_sources(
            Some("http://127.0.0.1:8481"),
            Some("http://10.0.2.2/"),
            Some(r#"{"url":"http://other:9000"}"#),
            DEFAULT_LABEL,
        );
        assert_eq!(url, "http://127.0.0.1:8481/");
        let (url, _) = resolve_sources(
            None,
            Some("http://10.0.2.2/"),
            Some(r#"{"url":"http://other:9000"}"#),
            DEFAULT_LABEL,
        );
        assert_eq!(url, "http://other:9000/");
    }

    #[test]
    fn accepts_lan_dns_hostname_with_hyphens() {
        let raw = "http://anideck.ravipc-cachy.local/";
        let (url, warnings) = resolve_sources(None, Some(raw), None, DEFAULT_LABEL);
        assert_eq!(url, raw);
        assert!(warnings.is_empty());
        assert!(validate_url(raw).is_ok());
    }

    #[test]
    fn invalid_build_url_warns_and_falls_back_to_default() {
        let (url, warnings) = resolve_sources(
            None,
            Some("ftp://host"),
            None,
            DEFAULT_LABEL,
        );
        assert_eq!(url, DEFAULT_URL);
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("ANIDECK_URL"));
        assert!(!warnings[0].contains("ftp://"));
        let (url, warnings) = resolve_sources(None, Some("   "), None, DEFAULT_LABEL);
        assert_eq!(url, DEFAULT_URL);
        assert!(warnings.is_empty());
    }
}
