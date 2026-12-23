mod ai;
mod fetch;
mod files;
mod preview;
mod resources;
mod workspace;

use files::{inspect_document, Document, FileInfo, OpenFile, SaveError};
use preview::{Page, PreviewFile, PreviewInfo};
use resources::{current_memory_pressure, WorkspaceResources};
use serde::Serialize;
use std::{
    collections::{btree_map::Entry, BTreeMap},
    fs::File,
    io::Read,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{
    async_runtime::spawn_blocking,
    menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder},
    AppHandle, DragDropEvent, Emitter, Manager, State, WebviewEvent, WebviewWindow,
};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
struct Documents {
    tabs: Mutex<BTreeMap<u64, Option<Document>>>,
    comparison_files: Mutex<BTreeMap<u64, PathBuf>>,
    pending_drop: Mutex<Option<PathBuf>>,
    opening: Mutex<Option<Opening>>,
    previews: Mutex<BTreeMap<u64, PreviewSession>>,
}

struct Opening {
    id: u64,
    cancelled: Arc<AtomicBool>,
    ready: Option<Ready>,
}

enum Ready {
    Editable(Document),
    Preview(Arc<PreviewFile>),
}

#[derive(Clone)]
struct PreviewSession {
    file: Arc<PreviewFile>,
    cancelled: Arc<AtomicBool>,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum OpenPayload {
    Existing {
        id: u64,
    },
    Editable {
        info: FileInfo,
        text: String,
        text_only: bool,
    },
    Preview {
        preview: PreviewInfo,
        page: Page,
    },
}

// Each session retains one file handle and a bounded visible page.
const MAX_OPEN_PREVIEWS: usize = 8;

impl Documents {
    fn commit_preview(
        &self,
        id: u64,
        file: Arc<PreviewFile>,
        cancelled: Arc<AtomicBool>,
    ) -> Result<u64, String> {
        let mut previews = self.previews.lock().map_err(|err| err.to_string())?;
        let previous = previews
            .iter()
            .find(|(_, preview)| preview.file.path() == file.path());
        if let Some((&previous_id, preview)) = previous {
            if preview.file.same_version(&file) {
                return Ok(previous_id);
            }
            if let Some(preview) = previews.remove(&previous_id) {
                preview.cancelled.store(true, Ordering::Relaxed);
            }
        } else if previews.len() >= MAX_OPEN_PREVIEWS {
            return Err(format!(
                "Close a preview before opening more than {MAX_OPEN_PREVIEWS} large files."
            ));
        }
        previews.insert(id, PreviewSession { file, cancelled });
        Ok(id)
    }

    fn start_open(&self, id: u64) -> Result<Arc<AtomicBool>, String> {
        let mut opening = self.opening.lock().map_err(|err| err.to_string())?;
        if opening.is_some() {
            return Err("Another file is being opened.".into());
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        *opening = Some(Opening {
            id,
            cancelled: cancelled.clone(),
            ready: None,
        });
        Ok(cancelled)
    }

    fn cancel_open(&self, id: u64) -> Result<(), String> {
        let mut opening = self.opening.lock().map_err(|err| err.to_string())?;
        if opening.as_ref().is_some_and(|current| current.id == id) {
            if let Some(request) = opening.take() {
                request.cancelled.store(true, Ordering::Relaxed);
            }
        }
        Ok(())
    }
}

#[tauri::command]
async fn open_document(
    window: WebviewWindow,
    request_id: u64,
    editable_limit: Option<u64>,
) -> Result<Option<OpenPayload>, String> {
    let documents = window.state::<Documents>();
    let cancelled = documents.start_open(request_id)?;
    let selected = window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter(
            "Structured data and text",
            &[
                "json", "jsonc", "jsonl", "ndjson", "yaml", "yml", "toml", "csv", "tsv",
                "xml", "ini", "cfg", "conf", "log", "txt", "md", "js", "ts", "py",
            ],
        )
        .blocking_pick_file();
    let path = match selected.map(|file| file.into_path()).transpose() {
        Ok(Some(path)) => path,
        Ok(None) => {
            documents.cancel_open(request_id)?;
            return Ok(None);
        }
        Err(err) => {
            documents.cancel_open(request_id)?;
            return Err(err.to_string());
        }
    };
    stage_open(
        window.app_handle().clone(),
        request_id,
        path,
        cancelled,
        editable_limit,
    )
    .await
}

#[tauri::command]
async fn open_dropped_document(
    app: AppHandle,
    request_id: u64,
    editable_limit: Option<u64>,
) -> Result<Option<OpenPayload>, String> {
    let documents = app.state::<Documents>();
    let path = documents
        .pending_drop
        .lock()
        .map_err(|err| err.to_string())?
        .take();
    let Some(path) = path else {
        return Ok(None);
    };
    let cancelled = documents.start_open(request_id)?;
    stage_open(app, request_id, path, cancelled, editable_limit).await
}

#[tauri::command]
async fn open_recent_document(
    app: AppHandle,
    request_id: u64,
    path: String,
    editable_limit: Option<u64>,
) -> Result<Option<OpenPayload>, String> {
    let documents = app.state::<Documents>();
    let cancelled = documents.start_open(request_id)?;
    let path = PathBuf::from(path);
    if path.as_os_str().is_empty() || !path.is_absolute() {
        documents.cancel_open(request_id)?;
        return Err("Recent-file path must be absolute.".into());
    }
    stage_open(app, request_id, path, cancelled, editable_limit).await
}

async fn stage_open(
    app: AppHandle,
    id: u64,
    path: PathBuf,
    cancelled: Arc<AtomicBool>,
    editable_limit: Option<u64>,
) -> Result<Option<OpenPayload>, String> {
    let documents = app.state::<Documents>();
    if let Ok(normalized) = files::normalize_parent(path.clone()) {
        let existing = documents
            .tabs
            .lock()
            .map_err(|err| err.to_string())?
            .iter()
            .find_map(|(&id, tab)| {
                tab.as_ref()
                    .filter(|doc| doc.binds_path(&normalized))
                    .map(|_| id)
            });
        if let Some(existing) = existing {
            documents.cancel_open(id)?;
            return Ok(Some(OpenPayload::Existing { id: existing }));
        }
    }
    let task_cancelled = cancelled.clone();
    let result = spawn_blocking(move || {
        let pressure = current_memory_pressure();
        let opened = inspect_document(
            path,
            &task_cancelled,
            Some(pressure.editable_limit(editable_limit)),
        )?;
        match opened {
            OpenFile::Editable {
                document,
                info,
                text,
                text_only,
            } => Ok((
                Ready::Editable(document),
                OpenPayload::Editable {
                    info,
                    text,
                    text_only,
                },
            )),
            OpenFile::Preview(file) => {
                let page = file.page(0, false, &task_cancelled)?;
                let preview = file.info(id);
                Ok((
                    Ready::Preview(Arc::new(file)),
                    OpenPayload::Preview { preview, page },
                ))
            }
        }
    })
    .await
    .map_err(|err| err.to_string())
    .and_then(|result| result);

    let documents = app.state::<Documents>();
    if cancelled.load(Ordering::Relaxed) {
        return Ok(None);
    }
    match result {
        Ok((ready, payload)) => {
            let mut opening = documents.opening.lock().map_err(|err| err.to_string())?;
            if let Some(request) = opening.as_mut().filter(|request| request.id == id) {
                request.ready = Some(ready);
                Ok(Some(payload))
            } else {
                Ok(None)
            }
        }
        Err(err) => {
            documents.cancel_open(id)?;
            Err(err)
        }
    }
}

#[tauri::command]
fn finish_document_open(documents: State<'_, Documents>, request_id: u64) -> Result<u64, String> {
    let mut opening = documents.opening.lock().map_err(|err| err.to_string())?;
    let request = opening
        .as_ref()
        .filter(|request| request.id == request_id)
        .ok_or("The file open request ended.")?;
    if request.ready.is_none() {
        return Err("The file is still being read.".into());
    }
    let request = opening.take().ok_or("The file open request ended.")?;
    match request.ready.ok_or("The file is still being read.")? {
        Ready::Editable(document) => {
            let mut tabs = documents.tabs.lock().map_err(|err| err.to_string())?;
            let document_id = match tabs.iter().find(|(_, open)| {
                open.as_ref()
                    .is_some_and(|open| open.same_document(&document))
            }) {
                Some((&id, _)) => id,
                None => {
                    match tabs.entry(request_id) {
                        Entry::Vacant(entry) => {
                            entry.insert(Some(document));
                        }
                        Entry::Occupied(_) => return Err("A document already uses this ID.".into()),
                    }
                    request_id
                }
            };
            Ok(document_id)
        }
        Ready::Preview(file) => documents.commit_preview(request_id, file, request.cancelled),
    }
}

#[tauri::command]
fn cancel_document_open(documents: State<'_, Documents>, request_id: u64) -> Result<(), String> {
    documents.cancel_open(request_id)
}

#[tauri::command]
async fn read_preview(
    documents: State<'_, Documents>,
    id: u64,
    offset: u64,
    before: bool,
) -> Result<Page, String> {
    let preview = documents
        .previews
        .lock()
        .map_err(|err| err.to_string())?
        .get(&id)
        .cloned()
        .ok_or("The preview is closed.")?;
    spawn_blocking(move || preview.file.page(offset, before, &preview.cancelled))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
fn close_preview(documents: State<'_, Documents>, id: u64) -> Result<(), String> {
    let mut previews = documents.previews.lock().map_err(|err| err.to_string())?;
    if let Some(preview) = previews.remove(&id) {
        preview.cancelled.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
fn new_document(documents: State<'_, Documents>, document_id: u64) -> Result<(), String> {
    let mut tabs = documents.tabs.lock().map_err(|err| err.to_string())?;
    match tabs.entry(document_id) {
        Entry::Vacant(entry) => {
            entry.insert(None);
            Ok(())
        }
        Entry::Occupied(_) => Err("A document already uses this ID.".into()),
    }
}

#[tauri::command]
fn close_document(documents: State<'_, Documents>, document_id: u64) -> Result<(), String> {
    documents
        .tabs
        .lock()
        .map_err(|err| err.to_string())?
        .remove(&document_id);
    documents
        .comparison_files
        .lock()
        .map_err(|err| err.to_string())?
        .remove(&document_id);
    Ok(())
}

#[derive(Serialize)]
struct ComparisonInput {
    name: String,
    text: String,
}

#[tauri::command]
async fn read_comparison_file(
    window: WebviewWindow,
    document_id: u64,
    reload: bool,
) -> Result<Option<ComparisonInput>, String> {
    let documents = window.state::<Documents>();
    if !documents
        .tabs
        .lock()
        .map_err(|err| err.to_string())?
        .contains_key(&document_id)
    {
        return Err("This tab is closed.".into());
    }
    let path = if reload {
        documents
            .comparison_files
            .lock()
            .map_err(|err| err.to_string())?
            .get(&document_id)
            .cloned()
            .ok_or("No comparison file has been loaded.")?
    } else {
        let selected = window
            .dialog()
            .file()
            .set_parent(&window)
            .add_filter(
                "Structured data and text",
                &[
                    "json", "jsonc", "jsonl", "ndjson", "yaml", "yml", "toml", "csv", "tsv",
                    "xml", "ini", "cfg", "conf", "log", "txt", "md", "js", "ts", "py",
                ],
            )
            .blocking_pick_file();
        let Some(path) = selected else {
            return Ok(None);
        };
        path.into_path().map_err(|err| err.to_string())?
    };

    let app = window.app_handle().clone();
    spawn_blocking(move || {
        let limit = current_memory_pressure().comparison_limit();
        let path = files::normalize_parent(path).map_err(|err| err.to_string())?;
        let metadata = std::fs::symlink_metadata(&path).map_err(|err| err.to_string())?;
        if !metadata.is_file() || metadata.len() > limit {
            return Err("The comparison file exceeds the current resource limit.".into());
        }
        let file = File::open(&path).map_err(|err| err.to_string())?;
        let mut bytes = Vec::new();
        file.take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|err| err.to_string())?;
        let current = std::fs::symlink_metadata(&path).map_err(|err| err.to_string())?;
        if bytes.len() as u64 > limit || !files::same_file_version(&metadata, &current) {
            return Err("The comparison file changed while being read.".into());
        }
        let text = std::str::from_utf8(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))
            .map_err(|_| "The comparison file is not valid UTF-8.")?
            .to_owned();
        let name = path
            .file_name()
            .unwrap_or(path.as_os_str())
            .to_string_lossy()
            .into_owned();
        let documents = app.state::<Documents>();
        let tabs = documents.tabs.lock().map_err(|err| err.to_string())?;
        if !tabs.contains_key(&document_id) {
            return Err("This tab is closed.".into());
        }
        documents
            .comparison_files
            .lock()
            .map_err(|err| err.to_string())?
            .insert(document_id, path);
        Ok(Some(ComparisonInput { name, text }))
    })
    .await
    .map_err(|err| err.to_string())?
}

fn save_tab(documents: &Documents, id: u64, text: &str) -> Result<FileInfo, SaveError> {
    let mut tabs = documents.tabs.lock().map_err(|err| err.to_string())?;
    tabs.get_mut(&id)
        .ok_or_else(|| "This tab is closed.".to_owned())?
        .as_mut()
        .ok_or_else(|| "Choose a save location first.".to_owned())?
        .save(text)
}

#[tauri::command]
async fn save_document(
    app: AppHandle,
    document_id: u64,
    text: String,
) -> Result<FileInfo, SaveError> {
    spawn_blocking(move || save_tab(&app.state::<Documents>(), document_id, &text))
        .await
        .map_err(|err| err.to_string())?
}

fn reload_tab(documents: &Documents, id: u64, editable_limit: u64) -> Result<OpenPayload, String> {
    let mut tabs = documents.tabs.lock().map_err(|err| err.to_string())?;
    let document = tabs
        .get_mut(&id)
        .and_then(Option::as_mut)
        .ok_or("This tab is not bound to a file.")?;
    match document.reload(editable_limit)? {
        OpenFile::Editable { document: loaded, info, text, text_only } => {
            *document = loaded;
            Ok(OpenPayload::Editable { info, text, text_only })
        }
        OpenFile::Preview(_) => Err(
            "The file exceeds the current editing limits. Open it in a separate preview to read it.".into(),
        ),
    }
}

#[tauri::command]
async fn reload_document(
    app: AppHandle,
    document_id: u64,
    editable_limit: u64,
) -> Result<OpenPayload, String> {
    spawn_blocking(move || {
        let limit = current_memory_pressure().editable_limit(Some(editable_limit));
        reload_tab(&app.state::<Documents>(), document_id, limit)
    })
    .await
    .map_err(|err| err.to_string())?
}

fn save_tab_as(
    documents: &Documents,
    id: u64,
    path: PathBuf,
    text: &str,
) -> Result<FileInfo, SaveError> {
    let path = files::normalize_parent(path).map_err(|err| err.to_string())?;
    let mut tabs = documents.tabs.lock().map_err(|err| err.to_string())?;
    let has_bom = tabs
        .get(&id)
        .ok_or_else(|| "This tab is closed.".to_owned())?
        .as_ref()
        .is_some_and(Document::has_bom);
    if tabs.iter().any(|(&other_id, tab)| {
        other_id != id && tab.as_ref().is_some_and(|doc| doc.binds_path(&path))
    }) {
        return Err("The destination is already open in another tab."
            .to_owned()
            .into());
    }
    let (document, info) = Document::save_as(path, text, has_bom)?;
    tabs.insert(id, Some(document));
    Ok(info)
}

#[tauri::command]
async fn save_document_as(
    window: WebviewWindow,
    document_id: u64,
    text: String,
    suggested_name: Option<String>,
) -> Result<Option<FileInfo>, SaveError> {
    let suggested_name = {
        let documents = window.state::<Documents>();
        let tabs = documents.tabs.lock().map_err(|err| err.to_string())?;
        let default_name = tabs
            .get(&document_id)
            .ok_or_else(|| "This tab is closed.".to_owned())?
            .as_ref()
            .map_or_else(|| "untitled.json".to_owned(), Document::name);
        suggested_name
            .filter(|name| {
                !name.is_empty()
                    && !name.contains('/')
                    && !name.contains('\\')
                    && name != "."
                    && name != ".."
            })
            .unwrap_or(default_name)
    };
    let selected = window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter(
            "Structured data and text",
            &[
                "json", "jsonc", "jsonl", "ndjson", "yaml", "yml", "toml", "csv", "tsv",
                "xml", "ini", "cfg", "conf", "log", "txt", "md", "js", "ts", "py",
            ],
        )
        .set_file_name(&suggested_name)
        .blocking_save_file();
    let Some(path) = selected else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|err| err.to_string())?;
    let app = window.app_handle().clone();
    spawn_blocking(move || {
        save_tab_as(&app.state::<Documents>(), document_id, path, &text).map(Some)
    })
    .await
    .map_err(|err| err.to_string())?
}

#[cfg(test)]
mod workspace_tests {
    use super::*;
    use std::fs;

    #[test]
    fn preview_sessions_keep_separate_handles_and_reuse_unchanged_files() {
        let docs = Documents::default();
        let folder = tempfile::tempdir().unwrap();
        let first = folder.path().join("first.json");
        let second = folder.path().join("second.json");
        fs::write(&first, b"first").unwrap();
        fs::write(&second, b"second").unwrap();

        let open = |path: &std::path::Path| {
            let file = fs::File::open(path).unwrap();
            let metadata = file.metadata().unwrap();
            Arc::new(PreviewFile::new(path.to_owned(), file, metadata))
        };
        let first_cancel = Arc::new(AtomicBool::new(false));
        let second_cancel = Arc::new(AtomicBool::new(false));
        assert_eq!(
            docs.commit_preview(1, open(&first), first_cancel.clone())
                .unwrap(),
            1
        );
        assert_eq!(
            docs.commit_preview(2, open(&second), second_cancel.clone())
                .unwrap(),
            2
        );
        assert_eq!(
            docs.commit_preview(3, open(&first), Arc::new(AtomicBool::new(false)))
                .unwrap(),
            1
        );

        let replacement = folder.path().join("replacement.json");
        fs::write(&replacement, b"updated").unwrap();
        fs::rename(replacement, &first).unwrap();
        assert_eq!(
            docs.commit_preview(4, open(&first), Arc::new(AtomicBool::new(false)))
                .unwrap(),
            4
        );
        assert!(first_cancel.load(Ordering::Relaxed));
        assert!(!second_cancel.load(Ordering::Relaxed));
        let previews = docs.previews.lock().unwrap();
        let retained = &previews[&2];
        assert_eq!(
            retained
                .file
                .page(0, false, &retained.cancelled)
                .unwrap()
                .text,
            "second"
        );
        assert_eq!(previews.keys().copied().collect::<Vec<_>>(), vec![2, 4]);
    }

    #[test]
    fn saves_are_bound_to_the_requested_tab() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.json");
        let b = dir.path().join("b.json");
        let documents = Documents::default();
        documents
            .tabs
            .lock()
            .unwrap()
            .extend([(1, None), (2, None)]);
        save_tab_as(&documents, 1, a.clone(), "1").unwrap();
        save_tab_as(&documents, 2, b.clone(), "2").unwrap();

        save_tab(&documents, 1, "3").unwrap();
        assert!(save_tab_as(&documents, 1, b.clone(), "4").is_err());
        documents.tabs.lock().unwrap().remove(&1);
        assert!(save_tab(&documents, 1, "5").is_err());
        assert_eq!(fs::read_to_string(a).unwrap(), "3");
        assert_eq!(fs::read_to_string(b).unwrap(), "2");
    }

    #[test]
    fn a_failed_reload_preserves_the_old_save_baseline() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        let docs = Documents::default();
        docs.tabs.lock().unwrap().insert(1, None);
        save_tab_as(&docs, 1, path.clone(), "{\"current\":1}").unwrap();
        fs::write(&path, b"\xff").unwrap();

        assert!(matches!(
            save_tab(&docs, 1, "0"),
            Err(SaveError::Conflict { .. })
        ));
        assert!(reload_tab(&docs, 1, 1024).is_err());
        assert!(matches!(
            save_tab(&docs, 1, "0"),
            Err(SaveError::Conflict { .. })
        ));
        assert_eq!(fs::read(&path).unwrap(), b"\xff");

        fs::write(&path, "{\"current\":2}").unwrap();
        let loaded = reload_tab(&docs, 1, 1024).unwrap();
        assert!(matches!(loaded, OpenPayload::Editable { text, .. } if text == "{\"current\":2}"));
        save_tab(&docs, 1, "{\"current\":3}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"current\":3}");
    }
}

#[tauri::command]
fn workspace_resources() -> WorkspaceResources {
    current_memory_pressure().resources()
}

#[tauri::command]
fn startup_arguments() -> Vec<String> {
    std::env::args().skip(1).collect()
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Documents::default())
        .manage(ai::AiState::default())
        .setup(|app| {
            let about = MenuItemBuilder::with_id("about", "About JSON4U").build(app)?;
            let quit = MenuItemBuilder::with_id("close", "Quit JSON4U")
                .accelerator("CmdOrCtrl+Q")
                .build(app)?;
            let app_menu = SubmenuBuilder::new(app, "JSON4U")
                .item(&about)
                .item(&quit)
                .build()?;

            let new = MenuItemBuilder::with_id("new", "New")
                .accelerator("CmdOrCtrl+N")
                .build(app)?;
            let open = MenuItemBuilder::with_id("open", "Open…")
                .accelerator("CmdOrCtrl+O")
                .build(app)?;
            let open_url = MenuItemBuilder::with_id("open-url", "Open from URL…").build(app)?;
            let save = MenuItemBuilder::with_id("save", "Save")
                .accelerator("CmdOrCtrl+S")
                .build(app)?;
            let save_as = MenuItemBuilder::with_id("save-as", "Save As…")
                .accelerator("CmdOrCtrl+Shift+S")
                .build(app)?;
            let reload = MenuItemBuilder::with_id("reload", "Reload from Disk…").build(app)?;
            let repair = MenuItemBuilder::with_id("repair", "Preview Repair…").build(app)?;
            let close_tab = MenuItemBuilder::with_id("close-tab", "Close Tab")
                .accelerator("CmdOrCtrl+W")
                .build(app)?;
            let file_menu = SubmenuBuilder::new(app, "File")
                .items(&[&new, &open, &open_url, &save, &save_as, &reload, &repair, &close_tab])
                .build()?;
            let edit_menu = SubmenuBuilder::new(app, "Edit")
                .items(&[
                    &PredefinedMenuItem::undo(app, None)?,
                    &PredefinedMenuItem::redo(app, None)?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, None)?,
                ])
                .build()?;
            let format = MenuItemBuilder::with_id("format", "Format Document").build(app)?;
            let minify = MenuItemBuilder::with_id("minify", "Minify Document").build(app)?;
            let compare = MenuItemBuilder::with_id("compare", "Compare Files…").build(app)?;
            let ai = MenuItemBuilder::with_id("ai", "AI Assistant…").build(app)?;
            let tools_menu = SubmenuBuilder::new(app, "Tools")
                .items(&[&format, &minify, &compare, &ai])
                .build()?;
            app.set_menu(
                MenuBuilder::new(app)
                    .items(&[&app_menu, &file_menu, &edit_menu, &tools_menu])
                    .build()?,
            )?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            let action = event.id().as_ref();
            if matches!(
                action,
                "new"
                    | "open"
                    | "open-url"
                    | "save"
                    | "save-as"
                    | "reload"
                    | "repair"
                    | "close"
                    | "close-tab"
                    | "format"
                    | "minify"
                    | "compare"
                    | "ai"
                    | "about"
            ) {
                let _ = app.emit("json4u-file-action", action);
            }
        })
        .on_webview_event(|webview, event| {
            if let WebviewEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                if let [path] = paths.as_slice() {
                    let documents = webview.state::<Documents>();
                    if let Ok(mut pending) = documents.pending_drop.lock() {
                        *pending = Some(path.clone());
                        let _ = webview.window().emit("json4u-file-action", "drop");
                    };
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            ai::ai_status,
            ai::ai_configure,
            ai::ai_clear,
            ai::ai_cancel,
            ai::ai_generate,
            fetch::fetch_remote_document,
            new_document,
            close_document,
            read_comparison_file,
            workspace_resources,
            startup_arguments,
            open_document,
            open_dropped_document,
            open_recent_document,
            finish_document_open,
            cancel_document_open,
            read_preview,
            close_preview,
            save_document,
            reload_document,
            save_document_as,
            workspace::draft_directory,
            workspace::list_drafts,
            workspace::read_draft,
            workspace::write_draft,
            workspace::delete_draft,
            workspace::probe_document_base,
            workspace::save_export_file,
            workspace::save_export_data_url
        ])
        .run(tauri::generate_context!())
        .expect("could not start JSON4U");
}
