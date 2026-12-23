use crate::preview::PreviewFile;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, Metadata},
    io::{self, Read, Write},
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use tempfile::NamedTempFile;

const MAX_BYTES: u64 = 32 * 1024 * 1024;
const STRUCTURED_MAX_BYTES: u64 = 10 * 1024 * 1024;
const MAX_LINE_BYTES: usize = 256 * 1024;
const MAX_STRUCTURAL_MARKERS: usize = 100_000;
const MAX_DEPTH: usize = 128;
const READ_CHUNK: usize = 64 * 1024;
const UTF8_BOM: &[u8] = b"\xef\xbb\xbf";

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SaveError {
    Conflict {
        message: &'static str,
    },
    InvalidJson {
        message: String,
        line: usize,
        column: usize,
    },
    Other {
        message: String,
    },
}

impl From<String> for SaveError {
    fn from(message: String) -> Self {
        Self::Other { message }
    }
}

impl std::fmt::Display for SaveError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Conflict { message } => formatter.write_str(message),
            Self::InvalidJson { message, .. } | Self::Other { message } => {
                formatter.write_str(message)
            }
        }
    }
}

fn save_conflict() -> SaveError {
    SaveError::Conflict {
        message: "The file changed on disk. Reload it or save to a different location.",
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    name: String,
    path: String,
    crlf: bool,
    mixed_newlines: bool,
    bom: bool,
}

pub enum OpenFile {
    Editable {
        document: Document,
        info: FileInfo,
        text: String,
        text_only: bool,
    },
    Preview(PreviewFile),
}

pub struct Document {
    path: PathBuf,
    snapshot: Snapshot,
    has_bom: bool,
}

struct Snapshot {
    digest: [u8; 32],
    metadata: Metadata,
}

impl Snapshot {
    fn read(path: &Path) -> io::Result<Self> {
        let (mut file, metadata) = open_regular_file(path)?;
        if metadata.len() > MAX_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "File exceeds the 32 MiB editing limit.",
            ));
        }
        let mut reader = (&mut file).take(MAX_BYTES + 1);
        let mut digest = Sha256::new();
        let mut buffer = [0; READ_CHUNK];
        let mut read_bytes = 0_u64;
        loop {
            let read = reader.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            read_bytes += read as u64;
            digest.update(&buffer[..read]);
        }
        if read_bytes != metadata.len()
            || !same_file_version(&metadata, &fs::symlink_metadata(path)?)
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "The file changed on disk.",
            ));
        }
        Ok(Self {
            digest: digest.finalize().into(),
            metadata,
        })
    }

    fn matches(&self, other: &Self) -> bool {
        same_file_version(&self.metadata, &other.metadata) && self.digest == other.digest
    }
}

pub fn same_file_version(previous: &Metadata, current: &Metadata) -> bool {
    previous.dev() == current.dev()
        && previous.ino() == current.ino()
        && previous.len() == current.len()
        && previous.mode() == current.mode()
        && previous.uid() == current.uid()
        && previous.gid() == current.gid()
        && previous.mtime() == current.mtime()
        && previous.mtime_nsec() == current.mtime_nsec()
        && previous.ctime() == current.ctime()
        && previous.ctime_nsec() == current.ctime_nsec()
}

fn open_regular_file(path: &Path) -> io::Result<(File, Metadata)> {
    let entry = fs::symlink_metadata(path)?;
    if !entry.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Choose a regular file.",
        ));
    }
    let file = File::open(path)?;
    let metadata = file.metadata()?;
    if !same_file_version(&entry, &metadata) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "The file changed on disk.",
        ));
    }
    Ok((file, metadata))
}

#[derive(Default)]
struct Scan {
    line_bytes: usize,
    depth: usize,
    markers: usize,
    in_string: bool,
    escaped: bool,
    text_only: bool,
}

impl Scan {
    // Count only structural delimiters outside quoted string content. This is a resource
    // estimate, so malformed JSON can still be opened for repair.
    fn update(&mut self, bytes: &[u8]) -> bool {
        for &byte in bytes {
            match byte {
                b'\n' | b'\r' => self.line_bytes = 0,
                _ => self.line_bytes += 1,
            }
            if self.line_bytes > MAX_LINE_BYTES {
                return false;
            }
            if self.text_only {
                continue;
            }
            if self.in_string {
                if self.escaped {
                    self.escaped = false;
                } else if byte == b'\\' {
                    self.escaped = true;
                } else if byte == b'"' {
                    self.in_string = false;
                }
            } else {
                match byte {
                    b'"' => self.in_string = true,
                    b'{' | b'[' => {
                        self.depth += 1;
                        self.markers += 1;
                    }
                    b'}' | b']' => self.depth = self.depth.saturating_sub(1),
                    b',' => self.markers += 1,
                    _ => {}
                }
                self.text_only = self.depth > MAX_DEPTH || self.markers > MAX_STRUCTURAL_MARKERS;
            }
        }
        true
    }
}

pub fn inspect_document(
    path: PathBuf,
    cancelled: &AtomicBool,
    editable_limit: Option<u64>,
) -> Result<OpenFile, String> {
    if cancelled.load(Ordering::Relaxed) {
        return Err("Opening the file was cancelled.".into());
    }
    let path = normalize_parent(path).map_err(|err| err.to_string())?;
    let (mut file, metadata) =
        open_regular_file(&path).map_err(|err| format!("Could not open the file. {err}"))?;
    if metadata.len() > editable_limit.unwrap_or(MAX_BYTES).min(MAX_BYTES) {
        return Ok(OpenFile::Preview(PreviewFile::new(path, file, metadata)));
    }

    let mut scan = Scan {
        text_only: metadata.len() > STRUCTURED_MAX_BYTES,
        ..Scan::default()
    };
    let mut buffer = [0; READ_CHUNK];
    let mut bytes = Vec::new();
    let mut digest = Sha256::new();
    let mut remaining = metadata.len();
    while remaining > 0 {
        if cancelled.load(Ordering::Relaxed) {
            return Err("Opening the file was cancelled.".into());
        }
        let read = remaining.min(READ_CHUNK as u64) as usize;
        file.read_exact(&mut buffer[..read])
            .map_err(|err| format!("Could not open the file. {err}"))?;
        if !scan.update(&buffer[..read]) {
            return Ok(OpenFile::Preview(PreviewFile::new(path, file, metadata)));
        }
        bytes.extend_from_slice(&buffer[..read]);
        digest.update(&buffer[..read]);
        remaining -= read as u64;
    }

    if !fs::symlink_metadata(&path).is_ok_and(|current| same_file_version(&current, &metadata)) {
        return Err("The file changed on disk. Reopen it to continue.".into());
    }
    let has_bom = bytes.starts_with(UTF8_BOM);
    if has_bom {
        bytes.drain(..UTF8_BOM.len());
    }
    let text = String::from_utf8(bytes).map_err(|_| "The file is not valid UTF-8.")?;
    let info = file_info(&path, &text, has_bom);
    let snapshot = Snapshot {
        digest: digest.finalize().into(),
        metadata,
    };
    let document = Document {
        path,
        snapshot,
        has_bom,
    };
    Ok(OpenFile::Editable {
        document,
        info,
        text,
        text_only: scan.text_only,
    })
}

impl Document {
    pub(crate) fn binds_path(&self, path: &Path) -> bool {
        self.path == path
            || fs::symlink_metadata(path).is_ok_and(|metadata| {
                metadata.dev() == self.snapshot.metadata.dev()
                    && metadata.ino() == self.snapshot.metadata.ino()
            })
    }

    pub(crate) fn same_document(&self, other: &Self) -> bool {
        self.path == other.path
            || (self.snapshot.metadata.dev() == other.snapshot.metadata.dev()
                && self.snapshot.metadata.ino() == other.snapshot.metadata.ino())
    }

    pub fn name(&self) -> String {
        file_name(&self.path)
    }

    pub fn has_bom(&self) -> bool {
        self.has_bom
    }

    pub(crate) fn reload(&self, editable_limit: u64) -> Result<OpenFile, String> {
        inspect_document(
            self.path.clone(),
            &AtomicBool::new(false),
            Some(editable_limit),
        )
    }

    pub fn save(&mut self, text: &str) -> Result<FileInfo, SaveError> {
        let bytes = encode_document(&self.path, text, self.has_bom)?;
        verify_target(&self.path, Some(&self.snapshot))?;
        let digest: [u8; 32] = Sha256::digest(&bytes).into();
        if self.snapshot.digest != digest {
            self.snapshot = replace_file(&self.path, &bytes, digest, Some(&self.snapshot))?;
        }
        Ok(file_info(&self.path, text, self.has_bom))
    }

    pub fn save_as(
        path: PathBuf,
        text: &str,
        has_bom: bool,
    ) -> Result<(Self, FileInfo), SaveError> {
        let path = normalize_parent(path).map_err(|err| err.to_string())?;
        let bytes = encode_document(&path, text, has_bom)?;
        let previous = match Snapshot::read(&path) {
            Ok(snapshot) => Some(snapshot),
            Err(err) if err.kind() == io::ErrorKind::NotFound => None,
            Err(err) => return Err(format!("Could not open the destination. {err}").into()),
        };
        let digest = Sha256::digest(&bytes).into();
        let snapshot = replace_file(&path, &bytes, digest, previous.as_ref())?;
        let info = file_info(&path, text, has_bom);
        Ok((
            Self {
                path,
                snapshot,
                has_bom,
            },
            info,
        ))
    }
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .unwrap_or(path.as_os_str())
        .to_string_lossy()
        .into_owned()
}

pub(crate) fn normalize_parent(path: PathBuf) -> io::Result<PathBuf> {
    let name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    let parent = path
        .parent()
        .ok_or(io::ErrorKind::InvalidInput)?
        .canonicalize()?;
    Ok(parent.join(name))
}

fn file_info(path: &Path, text: &str, bom: bool) -> FileInfo {
    let lf = text.bytes().filter(|byte| *byte == b'\n').count();
    let cr = text.bytes().filter(|byte| *byte == b'\r').count();
    let crlf = text.matches("\r\n").count();
    FileInfo {
        name: file_name(path),
        path: path.to_string_lossy().into_owned(),
        crlf: lf > 0 && lf == crlf && cr == crlf,
        mixed_newlines: cr > crlf || (crlf > 0 && lf > crlf),
        bom,
    }
}

pub(crate) fn validate_json(text: &str) -> Result<(), SaveError> {
    if text.len() > MAX_BYTES as usize {
        return Err("File exceeds the 32 MiB limit.".to_owned().into());
    }
    // A raw JSON value validates syntax without converting numeric or string values.
    serde_json::from_str::<&serde_json::value::RawValue>(text).map_err(|error| {
        let line = error.line().max(1);
        let byte_offset = if error.is_eof() {
            error.column()
        } else {
            error.column().saturating_sub(1)
        };
        let line_text = text.split('\n').nth(line - 1).unwrap_or_default();
        let column = 1 + line_text
            .char_indices()
            .take_while(|(offset, ch)| offset + ch.len_utf8() <= byte_offset)
            .map(|(_, ch)| ch.len_utf16())
            .sum::<usize>();
        SaveError::InvalidJson {
            message: error.to_string(),
            line,
            column,
        }
    })?;
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SaveFormat {
    Json,
    JsonLines,
    Text,
}

fn save_format(path: &Path) -> SaveFormat {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match extension.as_str() {
        "json" | "jsonc" => SaveFormat::Json,
        "jsonl" | "ndjson" => SaveFormat::JsonLines,
        _ => SaveFormat::Text,
    }
}

fn validate_json_lines(text: &str) -> Result<(), SaveError> {
    for (index, line) in text.split('\n').enumerate() {
        let trimmed = line.trim_end_matches('\r').trim();
        if trimmed.is_empty() {
            continue;
        }
        serde_json::from_str::<&serde_json::value::RawValue>(trimmed).map_err(|error| {
            let line = index + error.line().max(1);
            SaveError::InvalidJson {
                message: format!("Line {}: {}", index + 1, error),
                line,
                column: 1 + error.column().saturating_sub(1),
            }
        })?;
    }
    Ok(())
}

fn encode_document(path: &Path, text: &str, has_bom: bool) -> Result<Vec<u8>, SaveError> {
    let bom_len = if has_bom { UTF8_BOM.len() } else { 0 };
    if text.len() > MAX_BYTES as usize - bom_len {
        return Err("File exceeds the 32 MiB limit.".to_owned().into());
    }

    match save_format(path) {
        SaveFormat::Json => validate_json(text)?,
        SaveFormat::JsonLines => validate_json_lines(text)?,
        SaveFormat::Text => {}
    }
    let mut bytes = Vec::with_capacity(text.len() + bom_len);
    if has_bom {
        bytes.extend_from_slice(UTF8_BOM);
    }
    bytes.extend_from_slice(text.as_bytes());
    Ok(bytes)
}

fn verify_target(path: &Path, previous: Option<&Snapshot>) -> Result<(), SaveError> {
    match (Snapshot::read(path), previous) {
        (Ok(current), Some(previous)) if previous.matches(&current) => {
            if current.metadata.permissions().readonly() || current.metadata.nlink() > 1 {
                return Err(
                    "This file is read-only or has multiple hard links. Use Save As."
                        .to_owned()
                        .into(),
                );
            }
            Ok(())
        }
        (Err(err), None) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        (Err(err), _) if err.kind() == io::ErrorKind::PermissionDenied => {
            Err(write_error(err).into())
        }
        _ => Err(save_conflict()),
    }
}

fn replace_file(
    path: &Path,
    bytes: &[u8],
    digest: [u8; 32],
    previous: Option<&Snapshot>,
) -> Result<Snapshot, SaveError> {
    let parent = path
        .parent()
        .ok_or_else(|| "Missing destination directory.".to_owned())?;
    let mut temp = NamedTempFile::new_in(parent).map_err(write_error)?;
    temp.write_all(bytes).map_err(write_error)?;
    if let Some(previous) = previous {
        temp.as_file()
            .set_permissions(fs::Permissions::from_mode(previous.metadata.mode() & 0o777))
            .map_err(write_error)?;
    }
    temp.as_file().sync_all().map_err(write_error)?;
    verify_target(path, previous)?;
    let file = if previous.is_some() {
        temp.persist(path)
    } else {
        temp.persist_noclobber(path)
    }
    .map_err(|err| {
        if previous.is_none() && err.error.kind() == io::ErrorKind::AlreadyExists {
            save_conflict()
        } else {
            write_error(err.error).into()
        }
    })?;
    let metadata = file.metadata().map_err(write_error)?;
    Ok(Snapshot { digest, metadata })
}

fn write_error(err: io::Error) -> String {
    format!("Could not save the file. {err}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_preserves_bom_newlines_and_large_numbers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("示例.json");
        let original = b"\xef\xbb\xbf{\r\n  \"n\": 9007199254740993, \"n\": 1e999\r\n}\r\n";
        fs::write(&path, original).unwrap();
        let OpenFile::Editable {
            document: mut doc,
            info,
            text,
            ..
        } = inspect_document(path.clone(), &AtomicBool::new(false), None).unwrap()
        else {
            panic!("Expected editable document");
        };
        assert!(info.crlf);
        assert!(info.bom);
        assert_eq!(text.as_bytes(), &original[UTF8_BOM.len()..]);
        doc.save(&text).unwrap();
        assert_eq!(fs::read(&path).unwrap(), original);

        let changed = text.replace("9007199254740993", "9007199254740994");
        doc.save(&changed).unwrap();
        assert_eq!(
            fs::read(&path).unwrap(),
            encode_document(&path, &changed, true).unwrap()
        );
    }

    #[test]
    fn invalid_or_externally_changed_documents_are_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("data.json");
        let (mut doc, _) = Document::save_as(path.clone(), "{}", false).unwrap();
        assert!(doc.save("{invalid").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{}");
        fs::write(&path, "{\"external\":true}").unwrap();
        assert!(doc.save("{\"mine\":true}").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"external\":true}");
    }

    #[test]
    fn non_json_documents_save_in_their_native_format() {
        let dir = tempfile::tempdir().unwrap();
        let yaml = dir.path().join("service.yaml");
        let (mut doc, _) =
            Document::save_as(yaml.clone(), "name: api\nreplicas: 3\n", false).unwrap();
        assert_eq!(
            fs::read_to_string(&yaml).unwrap(),
            "name: api\nreplicas: 3\n"
        );
        doc.save("name: api\nreplicas: 4\n").unwrap();
        assert_eq!(
            fs::read_to_string(&yaml).unwrap(),
            "name: api\nreplicas: 4\n"
        );

        let jsonl = dir.path().join("events.jsonl");
        let (mut lines, _) = Document::save_as(jsonl.clone(), "{\"a\":1}\n{\"b\":2}\n", false)
            .unwrap();
        assert!(lines.save("{\"a\":1}\nnot json\n").is_err());
        assert_eq!(
            fs::read_to_string(&jsonl).unwrap(),
            "{\"a\":1}\n{\"b\":2}\n"
        );
        lines.save("{\"a\":1}\n{\"b\":3}\n").unwrap();

        let csv = dir.path().join("report.csv");
        Document::save_as(csv.clone(), "id,name\n1,Ada\n", false).unwrap();
        assert_eq!(fs::read_to_string(&csv).unwrap(), "id,name\n1,Ada\n");
    }

    #[test]
    fn save_validation_reports_editor_columns() {
        let invalid = "{\r\n  \"🧪\": ,\r\n}";
        let error = validate_json(invalid).unwrap_err();
        let json = serde_json::to_value(error).unwrap();
        assert_eq!(json["kind"], "invalidJson");
        assert_eq!(json["line"], 2);
        assert_eq!(json["column"], 9);
    }

    #[test]
    fn large_files_go_directly_to_bounded_preview() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("500-mib.json");
        File::create(&path)
            .unwrap()
            .set_len(500 * 1024 * 1024)
            .unwrap();
        let cancel = AtomicBool::new(false);
        let OpenFile::Preview(preview) = inspect_document(path.clone(), &cancel, None).unwrap()
        else {
            panic!("Expected paged preview");
        };
        let info = preview.info(1);
        let page = preview.page(0, false, &cancel).unwrap();
        assert_eq!(info.bytes, 500 * 1024 * 1024);
        assert_eq!(page.text.len(), crate::preview::PAGE_BYTES as usize);
        assert!(inspect_document(path, &AtomicBool::new(true), None).is_err());
    }

    #[test]
    fn long_lines_and_deep_nesting_trigger_different_fallbacks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shape.json");
        let cancel = AtomicBool::new(false);
        fs::write(&path, format!("\"{}\"", "x".repeat(MAX_LINE_BYTES))).unwrap();
        assert!(matches!(
            inspect_document(path.clone(), &cancel, None).unwrap(),
            OpenFile::Preview(_)
        ));
        let nested = format!(
            "{}0{}",
            "[".repeat(MAX_DEPTH + 2),
            "]".repeat(MAX_DEPTH + 2)
        );
        fs::write(&path, &nested).unwrap();
        let OpenFile::Editable {
            text, text_only, ..
        } = inspect_document(path, &cancel, None).unwrap()
        else {
            panic!("Expected lightweight text editing");
        };
        assert!(text_only);
        assert_eq!(text, nested);
    }
}
