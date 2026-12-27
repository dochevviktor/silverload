//! Silverload's backend: file access, the SQLite database and FFmpeg, behind Tauri commands.

mod commands;
pub mod db;
pub mod error;
pub mod ffmpeg;
pub mod folder;
pub mod gif;
pub mod launch;
pub mod media;

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager};

use db::Database;
use ffmpeg::FfmpegService;
use folder::FolderCache;

/// Sent to the frontend with the paths of files to open while the application is running.
pub const OPEN_FILES_EVENT: &str = "open-files";

pub struct AppState {
    pub db: Database,
    pub folders: FolderCache,
    pub ffmpeg: FfmpegService,
}

/// Files handed to the application from outside: on the command line, by a second launch, or
/// by the operating system's "Open with".
///
/// They can arrive before the frontend exists. Until it asks for them they are collected here;
/// afterwards they are passed straight on as events.
#[derive(Default)]
pub struct Inbox {
    state: Mutex<InboxState>,
}

#[derive(Default)]
struct InboxState {
    frontend_ready: bool,
    waiting: Vec<String>,
}

impl Inbox {
    /// Takes in new files. Returns them back if the frontend is ready to be told right away.
    pub fn accept(&self, files: Vec<String>) -> Option<Vec<String>> {
        let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if state.frontend_ready {
            return Some(files);
        }
        state.waiting.extend(files);
        None
    }

    /// Hands over everything collected so far and marks the frontend as ready.
    pub fn drain(&self) -> Vec<String> {
        let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        state.frontend_ready = true;
        std::mem::take(&mut state.waiting)
    }
}

fn deliver(app: &AppHandle, files: Vec<PathBuf>) {
    let paths: Vec<String> = files
        .iter()
        .filter_map(|file| file.to_str().map(str::to_owned))
        .collect();
    if paths.is_empty() {
        return;
    }
    if let Some(paths) = app.state::<Inbox>().accept(paths) {
        let _ = app.emit(OPEN_FILES_EVENT, paths);
    }
}

fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn build_state(app: &tauri::App) -> Result<AppState, Box<dyn std::error::Error>> {
    let database_file = app.path().app_data_dir()?.join("silverload.db");
    let db = Database::open(&database_file).or_else(|err| {
        // Losing saved tabs is better than not starting at all.
        eprintln!(
            "silverload: cannot use {}: {err}. Nothing will be saved.",
            database_file.display()
        );
        Database::in_memory()
    })?;

    let video_cache = app.path().app_cache_dir()?.join("video");
    if video_cache.is_dir() {
        let _ = ffmpeg::prune_cache(&video_cache, ffmpeg::MAX_CACHE_BYTES);
    }

    Ok(AppState {
        db,
        folders: FolderCache::default(),
        ffmpeg: FfmpegService::new(video_cache),
    })
}

/// Changes to `dir` and returns the directory to come back to, or nothing if it did not move.
fn enter(dir: PathBuf) -> Option<PathBuf> {
    let from = std::env::current_dir().ok()?;
    std::env::set_current_dir(dir).ok()?;
    Some(from)
}

pub fn run() {
    // An AppImage starts the application inside its own directory, where WebKit later looks
    // for its helper programs. Relative paths on the command line belong to the directory the
    // user was in, so the application goes there while the command line is read, which
    // includes a second launch telling the running instance where it was started, and comes
    // back before the first window is created.
    let appimage_dir = launch::original_working_dir(|name| std::env::var_os(name)).and_then(enter);

    let args: Vec<String> = std::env::args_os().filter_map(|arg| arg.into_string().ok()).collect();
    let startup_files = launch::files_from_args(args, &std::env::current_dir().unwrap_or_default());

    let app = tauri::Builder::default()
        // Must be the first plugin: a second launch hands its files to the running instance.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            deliver(app, launch::files_from_args(args, Path::new(&cwd)));
            focus_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(Inbox::default())
        .setup(move |app| {
            app.manage(build_state(app)?);
            deliver(app.handle(), startup_files);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap,
            commands::open_image,
            commands::sibling_image,
            commands::folder_position,
            commands::convert_gif,
            commands::ffmpeg_status,
            commands::save_settings,
            commands::load_tabs,
            commands::save_tabs,
            commands::clear_tabs,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Silverload");

    if let Some(dir) = appimage_dir {
        let _ = std::env::set_current_dir(dir);
    }

    app.run(|_app, _event| {
        // macOS does not pass files on the command line. Finder's "Open With" and files dropped
        // on the Dock icon arrive as events instead.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = _event {
            let files = urls.into_iter().filter_map(|url| url.to_file_path().ok()).collect();
            deliver(_app, files);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_inbox_holds_files_until_the_frontend_asks() {
        let inbox = Inbox::default();
        assert_eq!(inbox.accept(vec!["a.png".into()]), None);
        assert_eq!(inbox.accept(vec!["b.png".into(), "c.png".into()]), None);

        assert_eq!(inbox.drain(), ["a.png", "b.png", "c.png"]);
        assert!(inbox.drain().is_empty());
    }

    #[test]
    fn the_inbox_passes_files_on_once_the_frontend_is_ready() {
        let inbox = Inbox::default();
        inbox.drain();

        assert_eq!(inbox.accept(vec!["late.png".into()]), Some(vec!["late.png".into()]));
        assert!(inbox.drain().is_empty());
    }
}
