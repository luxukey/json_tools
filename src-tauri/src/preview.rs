use crate::files::same_file_version;
use serde::Serialize;
use std::{
    fs::{self, File, Metadata},
    os::unix::fs::FileExt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

pub const PAGE_BYTES: u64 = 64 * 1024;

pub struct PreviewFile {
    path: PathBuf,
    file: File,
    metadata: Metadata,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewInfo {
    pub id: u64,
    pub name: String,
    pub path: String,
    pub bytes: u64,
}

#[derive(Serialize)]
pub struct Page {
    pub start: u64,
    pub end: u64,
    pub text: String,
}

impl PreviewFile {
    pub fn new(path: PathBuf, file: File, metadata: Metadata) -> Self {
        Self {
            path,
            file,
            metadata,
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn same_version(&self, other: &Self) -> bool {
        same_file_version(&self.metadata, &other.metadata)
    }

    pub fn info(&self, id: u64) -> PreviewInfo {
        PreviewInfo {
            id,
            name: self
                .path
                .file_name()
                .unwrap_or(self.path.as_os_str())
                .to_string_lossy()
                .into(),
            path: self.path.to_string_lossy().into(),
            bytes: self.metadata.len(),
        }
    }

    pub fn page(
        &self,
        position: u64,
        before: bool,
        cancelled: &AtomicBool,
    ) -> Result<Page, String> {
        let length = self.metadata.len();
        self.check_version(cancelled)?;
        if length == 0 {
            return Ok(Page {
                start: 0,
                end: 0,
                text: String::new(),
            });
        }

        let target = if before {
            position.clamp(1, length)
        } else {
            position.min(length - 1)
        };
        let requested_start = if before {
            target.saturating_sub(PAGE_BYTES)
        } else {
            target
        };
        // Look back at most three bytes to keep UTF-8 code points intact.
        let scan_start = requested_start.saturating_sub(3);
        let scan_end = if before {
            target.saturating_add(3).min(length)
        } else {
            target.saturating_add(PAGE_BYTES + 3).min(length)
        };
        let mut bytes = vec![0; (scan_end - scan_start) as usize];
        let read = self.file.read_exact_at(&mut bytes, scan_start);
        self.check_version(cancelled)?;
        read.map_err(|err| format!("Could not read this range. {err}"))?;

        let mut start = (requested_start - scan_start) as usize;
        let mut end = if before {
            (target - scan_start) as usize
        } else {
            start
        };
        if before {
            // A previous page ends exactly where the current page begins.
            while start < end && is_continuation(bytes[start]) {
                start += 1;
            }
            end = align_backward(&bytes, end);
        } else {
            start = align_backward(&bytes, start);
            end = align_backward(&bytes, (start + PAGE_BYTES as usize).min(bytes.len()));
        }
        start = start.min(end);
        let text = std::str::from_utf8(&bytes[start..end])
            .map_err(|_| "This range is not valid UTF-8.")?;
        let start = scan_start + start as u64;
        let text = if start == 0 {
            text.strip_prefix('\u{feff}').unwrap_or(text)
        } else {
            text
        };
        Ok(Page {
            start,
            end: scan_start + end as u64,
            text: text.into(),
        })
    }

    fn check_version(&self, cancelled: &AtomicBool) -> Result<(), String> {
        if cancelled.load(Ordering::Relaxed) {
            return Err("Opening the file was cancelled.".into());
        }
        let current = fs::symlink_metadata(&self.path).ok();
        if current
            .as_ref()
            .is_some_and(|current| same_file_version(current, &self.metadata))
        {
            Ok(())
        } else {
            Err("The file changed on disk. Reopen it to continue.".into())
        }
    }
}

fn align_backward(bytes: &[u8], mut index: usize) -> usize {
    while index > 0 && index < bytes.len() && is_continuation(bytes[index]) {
        index -= 1;
    }
    index
}

fn is_continuation(byte: u8) -> bool {
    byte & 0b1100_0000 == 0b1000_0000
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_preserve_utf8_and_meet_without_gaps() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("large.json");
        let original = format!(
            "{}🙂{}",
            "a".repeat(PAGE_BYTES as usize - 1),
            "中".repeat(PAGE_BYTES as usize)
        );
        fs::write(&path, &original).unwrap();
        let file = File::open(&path).unwrap();
        let preview = PreviewFile::new(path, file.try_clone().unwrap(), file.metadata().unwrap());
        let cancel = AtomicBool::new(false);
        let first = preview.page(0, false, &cancel).unwrap();
        let second = preview.page(first.end, false, &cancel).unwrap();
        let previous = preview.page(second.start, true, &cancel).unwrap();
        assert_eq!(first.end, PAGE_BYTES - 1);
        assert_eq!(previous.text, first.text);
        assert_eq!(previous.end, second.start);
        assert!(second.text.starts_with('🙂'));
        assert_eq!(
            preview.page(PAGE_BYTES + 1, false, &cancel).unwrap().start,
            second.start
        );
        assert_eq!(
            second.text,
            original[second.start as usize..second.end as usize]
        );
    }

    #[test]
    fn page_read_rejects_cancelled_or_changed_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("large.json");
        fs::write(&path, "[]").unwrap();
        let file = File::open(&path).unwrap();
        let preview = PreviewFile::new(
            path.clone(),
            file.try_clone().unwrap(),
            file.metadata().unwrap(),
        );
        assert!(preview.page(0, false, &AtomicBool::new(true)).is_err());
        fs::write(&path, "[1]").unwrap();
        assert!(preview.page(0, false, &AtomicBool::new(false)).is_err());
    }
}
