//! Recognising image files and describing them to the frontend.

use std::fs::{self, File};
use std::io::{self, Read};
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::error::{AppError, Result};
use crate::gif;

/// How much of a file is read to work out what it is.
const SNIFF_BYTES: u64 = 4096;

/// Extensions that are accepted as images without opening the file, when listing a folder.
pub const IMAGE_EXTENSIONS: &[&str] = &[
    "apng", "avif", "bmp", "gif", "ico", "jfif", "jpeg", "jpg", "png", "svg", "webp",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInfo {
    pub path: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
    /// Milliseconds since the Unix epoch.
    pub modified: Option<u64>,
    /// Only ever true for GIFs with more than one frame.
    pub animated: bool,
}

fn extension(path: &Path) -> Option<String> {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
}

pub fn has_image_extension(path: &Path) -> bool {
    extension(path).is_some_and(|ext| IMAGE_EXTENSIONS.contains(&ext.as_str()))
}

/// Works out the image type from the first bytes of a file.
///
/// The content decides, not the name: a JPEG called `photo.png` is a JPEG. The extension only
/// helps with SVG, which has no magic number.
pub fn sniff_bytes(head: &[u8], extension: Option<&str>) -> Option<&'static str> {
    match infer::get(head).map(|kind| kind.mime_type()) {
        Some("image/jpeg") => return Some("image/jpeg"),
        Some("image/png") => return Some("image/png"),
        Some("image/gif") => return Some("image/gif"),
        Some("image/webp") => return Some("image/webp"),
        Some("image/bmp") => return Some("image/bmp"),
        Some("image/avif") => return Some("image/avif"),
        Some("image/vnd.microsoft.icon") => return Some("image/x-icon"),
        _ => {}
    }
    looks_like_svg(head, extension).then_some("image/svg+xml")
}

fn looks_like_svg(head: &[u8], extension: Option<&str>) -> bool {
    let text = String::from_utf8_lossy(head);
    let text = text.trim_start_matches('\u{feff}').trim_start();
    if !text.starts_with('<') {
        return false;
    }
    // A long licence comment can push the root element past the bytes that were read.
    text.contains("<svg") || extension == Some("svg")
}

/// Reads the start of `path` and returns its image type, or `None` if it is not an image.
pub fn sniff_file(path: &Path) -> io::Result<Option<&'static str>> {
    let mut head = Vec::with_capacity(SNIFF_BYTES as usize);
    File::open(path)?.take(SNIFF_BYTES).read_to_end(&mut head)?;
    Ok(sniff_bytes(&head, extension(path).as_deref()))
}

/// Checks that `path` is a supported image and collects what the frontend shows about it.
pub fn describe(path: &Path) -> Result<ImageInfo> {
    let shown = path.display().to_string();
    let metadata = fs::metadata(path).map_err(|err| match err.kind() {
        io::ErrorKind::NotFound => AppError::NotFound(shown.clone()),
        _ => AppError::Io(err),
    })?;
    if !metadata.is_file() {
        return Err(AppError::Unsupported(shown));
    }
    // Paths travel to the webview as JSON strings, so they have to be valid Unicode.
    let (Some(path_str), Some(name)) = (path.to_str(), path.file_name().and_then(|name| name.to_str())) else {
        return Err(AppError::Unsupported(shown));
    };
    let Some(mime) = sniff_file(path)? else {
        return Err(AppError::Unsupported(shown));
    };

    Ok(ImageInfo {
        path: path_str.to_owned(),
        name: name.to_owned(),
        mime: mime.to_owned(),
        size: metadata.len(),
        modified: metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|elapsed| elapsed.as_millis() as u64),
        animated: mime == "image/gif" && gif::is_animated(path).unwrap_or(false),
    })
}

/// Tiny but valid files of each kind, for tests.
#[cfg(test)]
pub(crate) mod fixtures {
    pub const PNG: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
        0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89,
    ];
    pub const JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01];
    pub const BMP: &[u8] = &[0x42, 0x4D, 0x3A, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x36, 0x00];
    pub const ICO: &[u8] = &[0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10, 0x10, 0x00, 0x00, 0x01, 0x00];
    pub const WEBP: &[u8] = b"RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00";
    pub const AVIF: &[u8] = b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf";
    pub const SVG: &[u8] = b"<?xml version=\"1.0\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\"/>";
}

#[cfg(test)]
mod tests {
    use super::fixtures::*;
    use super::*;
    use crate::gif::fixtures::gif;

    #[test]
    fn recognises_every_supported_format() {
        assert_eq!(sniff_bytes(PNG, None), Some("image/png"));
        assert_eq!(sniff_bytes(JPEG, None), Some("image/jpeg"));
        assert_eq!(sniff_bytes(BMP, None), Some("image/bmp"));
        assert_eq!(sniff_bytes(ICO, None), Some("image/x-icon"));
        assert_eq!(sniff_bytes(WEBP, None), Some("image/webp"));
        assert_eq!(sniff_bytes(AVIF, None), Some("image/avif"));
        assert_eq!(sniff_bytes(SVG, None), Some("image/svg+xml"));
        assert_eq!(sniff_bytes(&gif(2, 2, &[0]), None), Some("image/gif"));
    }

    #[test]
    fn content_wins_over_the_extension() {
        assert_eq!(sniff_bytes(JPEG, Some("png")), Some("image/jpeg"));
        assert_eq!(sniff_bytes(b"just some text", Some("png")), None);
    }

    #[test]
    fn rejects_other_files() {
        assert_eq!(sniff_bytes(b"", None), None);
        assert_eq!(sniff_bytes(b"%PDF-1.7", None), None);
        assert_eq!(sniff_bytes(b"<html><body>hi</body></html>", Some("html")), None);
        assert_eq!(sniff_bytes(b"PK\x03\x04", Some("zip")), None);
    }

    #[test]
    fn svg_detection_handles_preambles() {
        assert_eq!(sniff_bytes(b"\xEF\xBB\xBF  <svg/>", None), Some("image/svg+xml"));
        let commented = format!("<!-- {} -->", "licence ".repeat(1000));
        assert_eq!(sniff_bytes(commented.as_bytes(), Some("svg")), Some("image/svg+xml"));
        assert_eq!(sniff_bytes(commented.as_bytes(), Some("xml")), None);
        assert_eq!(sniff_bytes(b"svg is a nice format", Some("svg")), None);
    }

    #[test]
    fn knows_image_extensions_in_any_case() {
        assert!(has_image_extension(Path::new("a/b/photo.JPG")));
        assert!(has_image_extension(Path::new("icon.svg")));
        assert!(!has_image_extension(Path::new("notes.txt")));
        assert!(!has_image_extension(Path::new("png")));
    }

    #[test]
    fn describes_an_image() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pixel.png");
        fs::write(&path, PNG).unwrap();

        let info = describe(&path).unwrap();
        assert_eq!(info.name, "pixel.png");
        assert_eq!(info.path, path.to_str().unwrap());
        assert_eq!(info.mime, "image/png");
        assert_eq!(info.size, PNG.len() as u64);
        assert!(info.modified.is_some());
        assert!(!info.animated);
    }

    #[test]
    fn flags_animated_gifs_only() {
        let dir = tempfile::tempdir().unwrap();
        let still = dir.path().join("still.gif");
        let moving = dir.path().join("moving.gif");
        fs::write(&still, gif(2, 2, &[0])).unwrap();
        fs::write(&moving, gif(2, 2, &[4, 4])).unwrap();

        assert!(!describe(&still).unwrap().animated);
        assert!(describe(&moving).unwrap().animated);
    }

    #[test]
    fn reports_missing_files_folders_and_non_images() {
        let dir = tempfile::tempdir().unwrap();
        let text = dir.path().join("notes.png");
        fs::write(&text, "not really a picture").unwrap();

        assert_eq!(describe(&dir.path().join("nope.png")).unwrap_err().kind(), "notFound");
        assert_eq!(describe(dir.path()).unwrap_err().kind(), "unsupported");
        assert_eq!(describe(&text).unwrap_err().kind(), "unsupported");
    }
}
