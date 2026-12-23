use reqwest::{redirect::Policy, Client, Url};
use serde::Serialize;
use std::time::Duration;

pub const DEFAULT_MAX_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_FETCH_BYTES: usize = 16 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const FETCH_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchedDocument {
    pub text: String,
    pub final_url: String,
    pub bytes: usize,
    pub content_type: Option<String>,
}

/// Validates a user supplied remote document URL before any network request.
pub fn validate_fetch_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Enter a document URL.".into());
    }
    if trimmed.len() > 4096 {
        return Err("The document URL is too long.".into());
    }
    let url = Url::parse(trimmed).map_err(|_| "Enter a valid http(s) document URL.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Only http and https document URLs are allowed.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Document URLs must not contain credentials.".into());
    }
    if url.host_str().is_none() {
        return Err("The document URL is missing a host.".into());
    }
    Ok(url)
}

fn clamp_max_bytes(max_bytes: Option<usize>) -> Result<usize, String> {
    match max_bytes {
        Some(0) => Err("The remote document size limit must be positive.".into()),
        Some(limit) if limit > MAX_FETCH_BYTES => Err(format!(
            "Remote document size limit exceeds {} MiB.",
            MAX_FETCH_BYTES / (1024 * 1024)
        )),
        Some(limit) => Ok(limit),
        None => Ok(DEFAULT_MAX_BYTES),
    }
}

/// Downloads a remote text document with strict scheme, redirect, timeout and size limits.
#[tauri::command]
pub async fn fetch_remote_document(
    url: String,
    max_bytes: Option<usize>,
) -> Result<FetchedDocument, String> {
    let url = validate_fetch_url(&url)?;
    let max_bytes = clamp_max_bytes(max_bytes)?;
    let client = Client::builder()
        .redirect(Policy::limited(MAX_REDIRECTS))
        .connect_timeout(Duration::from_secs(10))
        .timeout(FETCH_TIMEOUT)
        .build()
        .map_err(|_| "Could not create the network client.".to_string())?;
    let mut response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json, text/plain, */*")
        .send()
        .await
        .map_err(|err| {
            if err.is_timeout() {
                "The remote document request timed out.".to_string()
            } else if err.is_redirect() {
                "The remote document redirected too many times.".to_string()
            } else {
                "Could not download the remote document.".to_string()
            }
        })?;

    let mut final_url = validate_fetch_url(response.url().as_str())
        .map_err(|_| "The remote document redirected to an unsupported URL.".to_string())?;
    final_url.set_fragment(None);
    let final_url = final_url.to_string();
    let status = response.status();
    if !status.is_success() {
        return Err(format!(
            "The remote document request failed with HTTP {}.",
            status.as_u16()
        ));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.split(';').next().unwrap_or(value).trim().to_ascii_lowercase());
    if let Some(kind) = content_type.as_deref() {
        if kind.starts_with("image/")
            || kind.starts_with("audio/")
            || kind.starts_with("video/")
            || kind == "application/pdf"
            || kind == "application/octet-stream"
            || kind == "application/zip"
        {
            return Err("The URL does not point to a text document.".into());
        }
    }
    if let Some(length) = response.content_length() {
        if length > max_bytes as u64 {
            return Err(format!(
                "The remote document exceeds the {} KiB limit.",
                max_bytes / 1024
            ));
        }
    }

    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Could not read the remote document.".to_string())?
    {
        if bytes.len().saturating_add(chunk.len()) > max_bytes {
            return Err(format!(
                "The remote document exceeds the {} KiB limit.",
                max_bytes / 1024
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    let text = String::from_utf8(bytes.clone())
        .map_err(|_| "The remote document is not valid UTF-8 text.".to_string())?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text).to_string();

    Ok(FetchedDocument {
        bytes: bytes.len(),
        text,
        final_url,
        content_type,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_http_and_https_urls() {
        assert_eq!(
            validate_fetch_url(" https://example.com/data.json ").unwrap().as_str(),
            "https://example.com/data.json"
        );
        assert!(validate_fetch_url("http://localhost:8080/doc.yaml").is_ok());
    }

    #[test]
    fn rejects_unsafe_urls_and_credentials() {
        for raw in [
            "",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/plain,hello",
            "ftp://example.com/a.json",
            "https://user:pass@example.com/a.json",
            "not a url",
        ] {
            assert!(validate_fetch_url(raw).is_err(), "{raw} should be rejected");
        }
    }

    #[test]
    fn clamps_download_limits() {
        assert_eq!(clamp_max_bytes(None).unwrap(), DEFAULT_MAX_BYTES);
        assert_eq!(clamp_max_bytes(Some(1024)).unwrap(), 1024);
        assert!(clamp_max_bytes(Some(0)).is_err());
        assert!(clamp_max_bytes(Some(MAX_FETCH_BYTES + 1)).is_err());
    }
}
