//! Application-data drafts and exported-file writing for the desktop workspace.

use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

const MAX_DRAFT_BYTES: usize = 8 * 1024 * 1024;
const MAX_EXPORT_BYTES: usize = 64 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftDirectory {
    pub path: String,
    pub persistent: bool,
}

fn drafts_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Could not resolve the application data directory. {err}"))?;
    let dir = base.join("drafts");
    fs::create_dir_all(&dir).map_err(|err| format!("Could not create the drafts directory. {err}"))?;
    Ok(dir)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn draft_path(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("Invalid draft identifier.".into());
    }
    Ok(drafts_dir(app)?.join(format!("{id}.draft")))
}

#[tauri::command]
pub fn draft_directory(app: AppHandle) -> Result<DraftDirectory, String> {
    let dir = drafts_dir(&app)?;
    let path = dir.to_string_lossy().into_owned();
    Ok(DraftDirectory {
        path,
        persistent: true,
    })
}

#[tauri::command]
pub fn list_drafts(app: AppHandle) -> Result<Vec<String>, String> {
    let dir = drafts_dir(&app)?;
    let mut ids = Vec::new();
    let entries = fs::read_dir(&dir).map_err(|err| format!("Could not read drafts. {err}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) == Some("draft") {
            if let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) {
                if valid_id(stem) {
                    ids.push(stem.to_owned());
                }
            }
        }
    }
    ids.sort();
    Ok(ids)
}

#[tauri::command]
pub fn read_draft(app: AppHandle, id: String) -> Result<Option<String>, String> {
    let path = draft_path(&app, &id)?;
    match fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!("Could not read the draft. {err}")),
    }
}

#[tauri::command]
pub fn write_draft(app: AppHandle, id: String, text: String) -> Result<(), String> {
    if text.len() > MAX_DRAFT_BYTES {
        return Err("The draft exceeds the 8 MiB local draft limit.".into());
    }
    let path = draft_path(&app, &id)?;
    let staging = path.with_extension("draft.tmp");
    fs::write(&staging, text.as_bytes()).map_err(|err| format!("Could not write the draft. {err}"))?;
    fs::rename(&staging, &path).map_err(|err| {
        let _ = fs::remove_file(&staging);
        format!("Could not commit the draft. {err}")
    })
}

#[tauri::command]
pub fn delete_draft(app: AppHandle, id: String) -> Result<(), String> {
    let path = draft_path(&app, &id)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(format!("Could not remove the draft. {err}")),
    }
}

/// Reads a bounded local text snapshot so draft recovery can warn about disk conflicts.
#[tauri::command]
pub fn probe_document_base(path: String) -> Result<Option<String>, String> {
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return Err("Document path must be absolute.".into());
    }
    let metadata = match fs::metadata(&path) {
        Ok(metadata) => metadata,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("Could not inspect the document. {err}")),
    };
    if metadata.len() > (MAX_DRAFT_BYTES as u64) + 1024 * 1024 {
        return Ok(None);
    }
    let bytes = fs::read(&path).map_err(|err| format!("Could not read the document. {err}"))?;
    match String::from_utf8(bytes) {
        Ok(text) => Ok(Some(text.trim_start_matches('\u{feff}').to_owned())),
        Err(_) => Ok(None),
    }
}

fn export_filter(format: &str) -> (&'static str, Vec<&'static str>) {
    match format {
        "csv" => ("CSV", vec!["csv"]),
        "yaml" | "yml" => ("YAML", vec!["yaml", "yml"]),
        "toml" => ("TOML", vec!["toml"]),
        "ts" | "typescript" => ("TypeScript", vec!["ts"]),
        "go" => ("Go", vec!["go"]),
        "rs" | "rust" => ("Rust", vec!["rs"]),
        "py" | "python" => ("Python", vec!["py"]),
        "java" => ("Java", vec!["java"]),
        "kt" | "kotlin" => ("Kotlin", vec!["kt"]),
        "cs" | "csharp" => ("C#", vec!["cs"]),
        "swift" => ("Swift", vec!["swift"]),
        "dart" => ("Dart", vec!["dart"]),
        "rb" | "ruby" => ("Ruby", vec!["rb"]),
        "php" => ("PHP", vec!["php"]),
        "jsonl" | "ndjson" => ("JSON Lines", vec!["jsonl", "ndjson"]),
        "svg" => ("SVG", vec!["svg"]),
        "txt" | "log" => ("Text", vec!["txt", "log"]),
        "png" => ("PNG", vec!["png"]),
        _ => ("JSON", vec!["json"]),
    }
}

fn safe_file_name(name: &str, format: &str) -> String {
    let trimmed = name.trim();
    let base = Path::new(trimmed)
        .file_name()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty() && !value.starts_with('.'))
        .unwrap_or("export");
    let base = base
        .chars()
        .map(|ch| if ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { ch })
        .collect::<String>();
    let extension = match format {
        "yml" => "yaml",
        other => other,
    };
    if base.to_ascii_lowercase().ends_with(&format!(".{extension}")) {
        base
    } else if Path::new(&base).extension().is_some() {
        base
    } else {
        format!("{base}.{extension}")
    }
}

fn write_export(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or("The export destination has no parent directory.")?;
    let parent = parent
        .canonicalize()
        .map_err(|err| format!("Could not resolve the export destination. {err}"))?;
    let file_name = path.file_name().ok_or("The export destination is invalid.")?;
    let target = parent.join(file_name);
    let staging = parent.join(format!(
        ".{}.json4u-export.tmp",
        file_name.to_string_lossy()
    ));
    fs::write(&staging, bytes).map_err(|err| {
        let _ = fs::remove_file(&staging);
        format!("Could not write the export. {err}")
    })?;
    if let Err(err) = fs::rename(&staging, &target) {
        let _ = fs::remove_file(&staging);
        return Err(format!("Could not save the export. {err}"));
    }
    Ok(())
}

/// Saves an exported preview into a user-selected file. The source document is
/// never modified by this command; the caller only receives the chosen path.
#[tauri::command]
pub async fn save_export_file(
    window: WebviewWindow,
    suggested_name: String,
    text: String,
    format: String,
) -> Result<Option<String>, String> {
    if text.len() > MAX_EXPORT_BYTES {
        return Err("The export exceeds the 64 MiB export limit.".into());
    }
    let (label, extensions) = export_filter(&format);
    let file_name = safe_file_name(&suggested_name, &format);
    let Some(selected) = window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter(label, &extensions)
        .set_file_name(&file_name)
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = selected.into_path().map_err(|err| err.to_string())?;
    let bytes = text.into_bytes();
    let display = path.to_string_lossy().into_owned();
    tauri::async_runtime::spawn_blocking(move || write_export(&path, &bytes))
        .await
        .map_err(|err| err.to_string())??;
    Ok(Some(display))
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let mut output = Vec::with_capacity(input.len() * 3 / 4);
    let mut buffer = 0_u32;
    let mut bits = 0_u32;
    for byte in input.bytes() {
        if byte == b'=' || byte.is_ascii_whitespace() {
            continue;
        }
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return Err("The image data is not valid base64.".into()),
        };
        buffer = (buffer << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            output.push((buffer >> bits) as u8);
            buffer &= (1 << bits) - 1;
        }
    }
    Ok(output)
}

/// Saves a PNG data URL produced by the graph viewport exporter.
#[tauri::command]
pub async fn save_export_data_url(
    window: WebviewWindow,
    suggested_name: String,
    data_url: String,
    format: String,
) -> Result<Option<String>, String> {
    let (label, extensions) = export_filter(&format);
    let image_type = if format == "jpeg" { "jpeg" } else { format.as_str() };
    let prefix = format!("data:image/{};base64,", image_type);
    let encoded = data_url
        .strip_prefix(&prefix)
        .ok_or("The image data is not a supported PNG data URL.")?;
    let bytes = decode_base64(encoded)?;
    if bytes.is_empty() || bytes.len() > MAX_EXPORT_BYTES {
        return Err("The image export is empty or exceeds the 64 MiB export limit.".into());
    }
    let file_name = safe_file_name(&suggested_name, &format);
    let Some(selected) = window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter(label, &extensions)
        .set_file_name(&file_name)
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = selected.into_path().map_err(|err| err.to_string())?;
    let display = path.to_string_lossy().into_owned();
    tauri::async_runtime::spawn_blocking(move || write_export(&path, &bytes))
        .await
        .map_err(|err| err.to_string())??;
    Ok(Some(display))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_decoding_handles_padding() {
        assert_eq!(decode_base64("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(decode_base64("AAEC").unwrap(), vec![0, 1, 2]);
        assert!(decode_base64("***").is_err());
    }

    #[test]
    fn file_names_are_sanitized_and_extended() {
        assert_eq!(safe_file_name("users", "csv"), "users.csv");
        assert_eq!(safe_file_name("users.csv", "csv"), "users.csv");
        assert_eq!(safe_file_name("../secret.json", "json"), "secret.json");
        assert_eq!(safe_file_name("bad/name:here", "yaml"), "name_here.yaml");
        assert_eq!(safe_file_name("", "toml"), "export.toml");
    }

    #[test]
    fn draft_ids_cannot_escape_the_drafts_folder() {
        assert!(valid_id("tab-1_draft.json"));
        assert!(!valid_id("../escape"));
        assert!(!valid_id("a/b"));
        assert!(!valid_id(""));
    }
}
