//! The commands the frontend can invoke. Everything here is a thin wrapper: the work is done
//! by the other modules, off the main thread.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::db::{SavedTab, Settings};
use crate::error::{AppError, Result};
use crate::ffmpeg::{Codec, FfmpegStatus};
use crate::folder::{self, Direction, FolderEntry, FolderPosition, SortOrder};
use crate::media::{self, ImageInfo};
use crate::{AppState, Inbox};

/// Runs file system and database work on the blocking thread pool.
async fn blocking<T, F>(app: &AppHandle, work: F) -> Result<T>
where
    T: Send + 'static,
    F: FnOnce(&AppState) -> Result<T> + Send + 'static,
{
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || work(&app.state::<AppState>()))
        .await
        .map_err(|err| AppError::Other(err.to_string()))?
}

/// Lets the webview load `path` through the asset protocol. Nothing is readable by default:
/// only files that were checked by one of the commands below are.
fn allow(app: &AppHandle, path: &Path) -> Result<()> {
    app.asset_protocol_scope()
        .allow_file(path)
        .map_err(|err| AppError::Other(err.to_string()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    platform: &'static str,
    version: String,
    settings: Settings,
    saved_tabs: Vec<SavedTab>,
    /// Files the application was started with.
    files: Vec<String>,
}

/// Everything the frontend needs to start, in a single round trip.
#[tauri::command]
pub async fn bootstrap(app: AppHandle, inbox: State<'_, Inbox>) -> Result<Bootstrap> {
    let (settings, saved_tabs) = blocking(&app, |state| Ok((state.db.settings()?, state.db.tabs()?))).await?;
    Ok(Bootstrap {
        platform: std::env::consts::OS,
        version: app.package_info().version.to_string(),
        settings,
        saved_tabs,
        // From here on, files that arrive later are sent as events.
        files: inbox.drain(),
    })
}

#[tauri::command]
pub async fn open_image(app: AppHandle, path: String) -> Result<ImageInfo> {
    let image = blocking(&app, move |_| media::describe(Path::new(&path))).await?;
    allow(&app, Path::new(&image.path))?;
    Ok(image)
}

#[tauri::command]
pub async fn sibling_image(
    app: AppHandle,
    path: String,
    direction: Direction,
    order: SortOrder,
) -> Result<FolderEntry> {
    let entry = blocking(&app, move |state| {
        folder::sibling(&state.folders, Path::new(&path), direction, order)
    })
    .await?;
    allow(&app, Path::new(&entry.image.path))?;
    Ok(entry)
}

#[tauri::command]
pub async fn folder_position(app: AppHandle, path: String, order: SortOrder) -> Result<FolderPosition> {
    blocking(&app, move |state| {
        folder::locate(&state.folders, Path::new(&path), order)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoInfo {
    path: String,
    codec: Codec,
    mime: &'static str,
    cached: bool,
}

/// Converts a GIF to video. `codecs` are the formats the webview can play, best first.
#[tauri::command]
pub async fn convert_gif(
    app: AppHandle,
    path: String,
    codecs: Vec<Codec>,
    on_progress: Channel<u8>,
) -> Result<VideoInfo> {
    let input = PathBuf::from(path);
    let image = {
        let input = input.clone();
        blocking(&app, move |_| media::describe(&input)).await?
    };
    if image.mime != "image/gif" {
        return Err(AppError::Unsupported(image.path));
    }

    let state = app.state::<AppState>();
    let converted = state
        .ffmpeg
        .convert_gif(&input, &codecs, |progress| {
            // The tab may be gone by now; nobody listening is not an error.
            let _ = on_progress.send(progress);
        })
        .await?;

    allow(&app, &converted.path)?;
    let Some(path) = converted.path.to_str() else {
        return Err(AppError::Other("the video cache path is not valid Unicode".into()));
    };
    Ok(VideoInfo {
        path: path.to_owned(),
        codec: converted.codec,
        mime: converted.mime,
        cached: converted.cached,
    })
}

#[tauri::command]
pub async fn ffmpeg_status(state: State<'_, AppState>) -> Result<FfmpegStatus> {
    Ok(state.ffmpeg.status().await)
}

#[tauri::command]
pub async fn save_settings(app: AppHandle, settings: Settings) -> Result<()> {
    blocking(&app, move |state| state.db.save_settings(&settings)).await
}

#[tauri::command]
pub async fn load_tabs(app: AppHandle) -> Result<Vec<SavedTab>> {
    blocking(&app, |state| state.db.tabs()).await
}

#[tauri::command]
pub async fn save_tabs(app: AppHandle, tabs: Vec<SavedTab>) -> Result<()> {
    blocking(&app, move |state| state.db.replace_tabs(&tabs)).await
}

#[tauri::command]
pub async fn clear_tabs(app: AppHandle) -> Result<()> {
    blocking(&app, |state| state.db.clear_tabs()).await
}
