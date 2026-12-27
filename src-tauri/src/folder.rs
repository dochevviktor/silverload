//! Moving between the images of a folder.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::fs;
use std::io;
use std::iter::Peekable;
use std::path::{Path, PathBuf};
use std::str::Chars;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, Result};
use crate::media::{self, ImageInfo};

/// A cached listing is reused for this long, as long as the folder itself did not change.
const MAX_LISTING_AGE: Duration = Duration::from_secs(30);
const MAX_CACHED_LISTINGS: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SortOrder {
    Name,
    Date,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Next,
    Prev,
}

/// An image together with where it sits in its folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    pub image: ImageInfo,
    pub index: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderPosition {
    /// `None` when the file is no longer part of the folder.
    pub index: Option<usize>,
    pub total: usize,
}

/// Compares names the way file managers do: case-insensitively, and with runs of digits
/// compared as numbers so that `img2` sorts before `img10`.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let mut left = a.chars().peekable();
    let mut right = b.chars().peekable();

    loop {
        match (left.peek().copied(), right.peek().copied()) {
            (None, None) => break,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let (x, y) = (take_number(&mut left), take_number(&mut right));
                let by_value = x.len().cmp(&y.len()).then_with(|| x.cmp(&y));
                if by_value != Ordering::Equal {
                    return by_value;
                }
            }
            (Some(x), Some(y)) => {
                let by_letter = x.to_lowercase().cmp(y.to_lowercase());
                if by_letter != Ordering::Equal {
                    return by_letter;
                }
                left.next();
                right.next();
            }
        }
    }
    // Names that only differ in case or in leading zeros still need a stable order.
    a.cmp(b)
}

/// Consumes a run of digits and returns it without leading zeros.
fn take_number(chars: &mut Peekable<Chars>) -> String {
    let mut digits = String::new();
    while let Some(digit) = chars.next_if(char::is_ascii_digit) {
        digits.push(digit);
    }
    let significant = digits.trim_start_matches('0');
    if significant.is_empty() {
        "0".to_owned()
    } else {
        significant.to_owned()
    }
}

struct Candidate {
    path: PathBuf,
    name: String,
    modified: Option<SystemTime>,
}

fn is_image(path: &Path) -> bool {
    media::has_image_extension(path) || matches!(media::sniff_file(path), Ok(Some(_)))
}

/// Lists the images directly inside `dir`, sorted.
///
/// Files with a well known image extension are accepted by name; anything else is opened and
/// checked by content, so images without an extension are still found.
pub fn list_images(dir: &Path, order: SortOrder) -> io::Result<Vec<PathBuf>> {
    let mut candidates = Vec::new();
    for entry in fs::read_dir(dir)?.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()).map(str::to_owned) else {
            continue;
        };
        let Ok(file_type) = entry.file_type() else { continue };

        // `stat` is only paid for when it is needed: to follow a link or to sort by date.
        let metadata = if file_type.is_symlink() || order == SortOrder::Date {
            fs::metadata(&path).ok()
        } else {
            None
        };
        let is_file = match &metadata {
            Some(metadata) => metadata.is_file(),
            None => file_type.is_file(),
        };
        if !is_file || !is_image(&path) {
            continue;
        }
        let modified = metadata.and_then(|metadata| metadata.modified().ok());
        candidates.push(Candidate { path, name, modified });
    }

    match order {
        SortOrder::Name => candidates.sort_by(|a, b| natural_cmp(&a.name, &b.name)),
        SortOrder::Date => {
            candidates.sort_by(|a, b| a.modified.cmp(&b.modified).then_with(|| natural_cmp(&a.name, &b.name)))
        }
    }
    Ok(candidates.into_iter().map(|candidate| candidate.path).collect())
}

struct CachedListing {
    folder_modified: Option<SystemTime>,
    listed_at: Instant,
    files: Arc<Vec<PathBuf>>,
}

/// Remembers folder listings so that holding an arrow key does not re-read the folder for
/// every image.
#[derive(Default)]
pub struct FolderCache {
    listings: Mutex<HashMap<(PathBuf, SortOrder), CachedListing>>,
}

impl FolderCache {
    pub fn listing(&self, dir: &Path, order: SortOrder) -> io::Result<Arc<Vec<PathBuf>>> {
        // Adding, removing or renaming a file changes the folder's own modification time.
        let folder_modified = fs::metadata(dir)?.modified().ok();
        let key = (dir.to_path_buf(), order);

        {
            let listings = self.listings.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(cached) = listings.get(&key) {
                if cached.folder_modified == folder_modified && cached.listed_at.elapsed() < MAX_LISTING_AGE {
                    return Ok(Arc::clone(&cached.files));
                }
            }
        }

        let files = Arc::new(list_images(dir, order)?);
        let mut listings = self.listings.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if listings.len() >= MAX_CACHED_LISTINGS {
            listings.clear();
        }
        listings.insert(
            key,
            CachedListing {
                folder_modified,
                listed_at: Instant::now(),
                files: Arc::clone(&files),
            },
        );
        Ok(files)
    }
}

fn parent_dir(path: &Path) -> &Path {
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent,
        _ => Path::new("."),
    }
}

fn position_of(files: &[PathBuf], current: &Path) -> Option<usize> {
    let name = current.file_name()?;
    files.iter().position(|file| file.file_name() == Some(name))
}

/// The index one step away from `current`, wrapping around at both ends. `len` must not be 0.
pub fn step_index(current: Option<usize>, len: usize, direction: Direction) -> usize {
    match (current, direction) {
        (Some(index), Direction::Next) => (index + 1) % len,
        (Some(index), Direction::Prev) => (index + len - 1) % len,
        // The current file is gone: start from the matching end of the folder.
        (None, Direction::Next) => 0,
        (None, Direction::Prev) => len - 1,
    }
}

/// Finds the image before or after `current` in its folder.
pub fn sibling(cache: &FolderCache, current: &Path, direction: Direction, order: SortOrder) -> Result<FolderEntry> {
    let dir = parent_dir(current);
    let files = cache.listing(dir, order)?;
    let total = files.len();
    let mut index = position_of(&files, current);

    // A file can have an image extension and still not be an image, so keep stepping until
    // one opens. Going round the whole folder once is enough.
    for _ in 0..total {
        let next = step_index(index, total, direction);
        if let Ok(image) = media::describe(&files[next]) {
            return Ok(FolderEntry {
                image,
                index: next,
                total,
            });
        }
        index = Some(next);
    }
    Err(AppError::EmptyFolder(dir.display().to_string()))
}

/// Where `current` sits among the images of its folder.
pub fn locate(cache: &FolderCache, current: &Path, order: SortOrder) -> Result<FolderPosition> {
    let files = cache.listing(parent_dir(current), order)?;
    Ok(FolderPosition {
        index: position_of(&files, current),
        total: files.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::fixtures::{JPEG, PNG};
    use std::fs::File;
    use tempfile::TempDir;

    fn names(files: &[PathBuf]) -> Vec<&str> {
        files
            .iter()
            .map(|file| file.file_name().unwrap().to_str().unwrap())
            .collect()
    }

    fn folder(files: &[&str]) -> TempDir {
        let dir = tempfile::tempdir().unwrap();
        for name in files {
            fs::write(dir.path().join(name), PNG).unwrap();
        }
        dir
    }

    fn set_modified(path: &Path, seconds: u64) {
        let time = SystemTime::UNIX_EPOCH + Duration::from_secs(seconds);
        File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(time)
            .unwrap();
    }

    #[test]
    fn natural_order_compares_numbers_by_value() {
        let mut names = vec!["img10.png", "img2.png", "IMG1.png", "img1b.png", "a.png", "img02.png"];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(
            names,
            ["a.png", "IMG1.png", "img1b.png", "img02.png", "img2.png", "img10.png"]
        );
    }

    #[test]
    fn natural_order_is_case_insensitive_but_total() {
        assert_eq!(natural_cmp("Beta", "alpha"), Ordering::Greater);
        assert_eq!(natural_cmp("same", "same"), Ordering::Equal);
        assert_ne!(natural_cmp("Same", "same"), Ordering::Equal);
        assert_eq!(natural_cmp("img", "img1"), Ordering::Less);
        assert_eq!(
            natural_cmp("99999999999999999999999a", "99999999999999999999999b"),
            Ordering::Less
        );
    }

    #[test]
    fn lists_only_images_sorted_by_name() {
        let dir = folder(&["b.png", "a.png", "c10.png", "c9.png"]);
        fs::write(dir.path().join("notes.txt"), "hello").unwrap();
        fs::write(dir.path().join("archive.zip"), b"PK\x03\x04").unwrap();
        fs::create_dir(dir.path().join("nested.png")).unwrap();

        let files = list_images(dir.path(), SortOrder::Name).unwrap();
        assert_eq!(names(&files), ["a.png", "b.png", "c9.png", "c10.png"]);
    }

    #[test]
    fn finds_images_without_an_extension() {
        let dir = folder(&["a.png"]);
        fs::write(dir.path().join("download"), JPEG).unwrap();
        fs::write(dir.path().join("README"), "plain text").unwrap();

        let files = list_images(dir.path(), SortOrder::Name).unwrap();
        assert_eq!(names(&files), ["a.png", "download"]);
    }

    #[test]
    fn sorts_by_date_then_name() {
        let dir = folder(&["new.png", "old.png", "tie-b.png", "tie-a.png"]);
        set_modified(&dir.path().join("old.png"), 1_000);
        set_modified(&dir.path().join("tie-a.png"), 2_000);
        set_modified(&dir.path().join("tie-b.png"), 2_000);
        set_modified(&dir.path().join("new.png"), 3_000);

        let files = list_images(dir.path(), SortOrder::Date).unwrap();
        assert_eq!(names(&files), ["old.png", "tie-a.png", "tie-b.png", "new.png"]);
    }

    #[cfg(unix)]
    #[test]
    fn follows_links_to_files() {
        let dir = folder(&["real.png"]);
        std::os::unix::fs::symlink(dir.path().join("real.png"), dir.path().join("link.png")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("missing.png"), dir.path().join("broken.png")).unwrap();

        let files = list_images(dir.path(), SortOrder::Name).unwrap();
        assert_eq!(names(&files), ["link.png", "real.png"]);
    }

    #[test]
    fn steps_wrap_around() {
        assert_eq!(step_index(Some(0), 3, Direction::Next), 1);
        assert_eq!(step_index(Some(2), 3, Direction::Next), 0);
        assert_eq!(step_index(Some(0), 3, Direction::Prev), 2);
        assert_eq!(step_index(None, 3, Direction::Next), 0);
        assert_eq!(step_index(None, 3, Direction::Prev), 2);
        assert_eq!(step_index(Some(0), 1, Direction::Next), 0);
    }

    #[test]
    fn walks_a_folder_in_both_directions() {
        let dir = folder(&["1.png", "2.png", "3.png"]);
        let cache = FolderCache::default();
        let at = |name: &str| dir.path().join(name);

        let next = sibling(&cache, &at("1.png"), Direction::Next, SortOrder::Name).unwrap();
        assert_eq!((next.image.name.as_str(), next.index, next.total), ("2.png", 1, 3));

        let wrapped = sibling(&cache, &at("3.png"), Direction::Next, SortOrder::Name).unwrap();
        assert_eq!(wrapped.image.name, "1.png");

        let prev = sibling(&cache, &at("1.png"), Direction::Prev, SortOrder::Name).unwrap();
        assert_eq!((prev.image.name.as_str(), prev.index), ("3.png", 2));
    }

    #[test]
    fn skips_files_that_only_look_like_images() {
        let dir = folder(&["1.png", "3.png"]);
        fs::write(dir.path().join("2.png"), "not an image").unwrap();
        let cache = FolderCache::default();

        let next = sibling(&cache, &dir.path().join("1.png"), Direction::Next, SortOrder::Name).unwrap();
        assert_eq!(next.image.name, "3.png");
    }

    #[test]
    fn a_folder_without_images_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("fake.png"), "nope").unwrap();
        let cache = FolderCache::default();

        let err = sibling(&cache, &dir.path().join("fake.png"), Direction::Next, SortOrder::Name).unwrap_err();
        assert_eq!(err.kind(), "emptyFolder");
    }

    #[test]
    fn a_deleted_file_restarts_from_the_ends() {
        let dir = folder(&["1.png", "2.png"]);
        let cache = FolderCache::default();
        let gone = dir.path().join("gone.png");

        assert_eq!(
            sibling(&cache, &gone, Direction::Next, SortOrder::Name)
                .unwrap()
                .image
                .name,
            "1.png"
        );
        assert_eq!(
            sibling(&cache, &gone, Direction::Prev, SortOrder::Name)
                .unwrap()
                .image
                .name,
            "2.png"
        );
    }

    #[test]
    fn locates_a_file_in_its_folder() {
        let dir = folder(&["a.png", "b.png", "c.png"]);
        let cache = FolderCache::default();

        let found = locate(&cache, &dir.path().join("b.png"), SortOrder::Name).unwrap();
        assert_eq!(
            found,
            FolderPosition {
                index: Some(1),
                total: 3
            }
        );

        let missing = locate(&cache, &dir.path().join("zzz.png"), SortOrder::Name).unwrap();
        assert_eq!(missing, FolderPosition { index: None, total: 3 });
    }

    #[test]
    fn the_cache_notices_new_files() {
        let dir = folder(&["a.png"]);
        let cache = FolderCache::default();
        assert_eq!(cache.listing(dir.path(), SortOrder::Name).unwrap().len(), 1);

        // File systems stamp changes with a coarse clock, so let it tick before the change.
        std::thread::sleep(Duration::from_millis(50));
        fs::write(dir.path().join("b.png"), PNG).unwrap();

        assert_eq!(cache.listing(dir.path(), SortOrder::Name).unwrap().len(), 2);
    }

    #[test]
    fn the_cache_reuses_an_unchanged_listing() {
        let dir = folder(&["a.png", "b.png"]);
        let cache = FolderCache::default();

        let first = cache.listing(dir.path(), SortOrder::Name).unwrap();
        let second = cache.listing(dir.path(), SortOrder::Name).unwrap();
        assert!(Arc::ptr_eq(&first, &second));

        let by_date = cache.listing(dir.path(), SortOrder::Date).unwrap();
        assert!(!Arc::ptr_eq(&first, &by_date));
    }

    #[test]
    fn a_missing_folder_is_an_io_error() {
        let cache = FolderCache::default();
        let err = locate(&cache, Path::new("/definitely/not/here/x.png"), SortOrder::Name).unwrap_err();
        assert_eq!(err.kind(), "io");
    }
}
