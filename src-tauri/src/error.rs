use serde::ser::SerializeStruct;
use serde::{Serialize, Serializer};

/// Every failure a command can report to the frontend.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("File not found: {0}")]
    NotFound(String),
    #[error("Not a supported image: {0}")]
    Unsupported(String),
    #[error("No images found in {0}")]
    EmptyFolder(String),
    #[error("FFmpeg is not available")]
    FfmpegUnavailable,
    #[error("FFmpeg cannot produce a video format that can be played here")]
    NoVideoFormat,
    #[error("FFmpeg failed: {0}")]
    Ffmpeg(String),
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("Database error: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("{0}")]
    Other(String),
}

impl AppError {
    /// Stable identifier the frontend can branch on.
    pub fn kind(&self) -> &'static str {
        match self {
            AppError::NotFound(_) => "notFound",
            AppError::Unsupported(_) => "unsupported",
            AppError::EmptyFolder(_) => "emptyFolder",
            AppError::FfmpegUnavailable => "ffmpegUnavailable",
            AppError::NoVideoFormat => "noVideoFormat",
            AppError::Ffmpeg(_) => "ffmpeg",
            AppError::Io(_) => "io",
            AppError::Database(_) => "database",
            AppError::Other(_) => "other",
        }
    }
}

/// Errors cross the IPC boundary as `{ kind, message }`.
impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        let mut state = serializer.serialize_struct("AppError", 2)?;
        state.serialize_field("kind", self.kind())?;
        state.serialize_field("message", &self.to_string())?;
        state.end()
    }
}

pub type Result<T> = std::result::Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_as_kind_and_message() {
        let json = serde_json::to_value(AppError::Unsupported("notes.txt".into())).unwrap();
        assert_eq!(json["kind"], "unsupported");
        assert_eq!(json["message"], "Not a supported image: notes.txt");
    }

    #[test]
    fn io_errors_convert() {
        let err: AppError = std::io::Error::other("disk on fire").into();
        assert_eq!(err.kind(), "io");
        assert_eq!(err.to_string(), "disk on fire");
    }
}
