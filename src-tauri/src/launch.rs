//! Turning command line arguments into files to open.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// The directory the user started the application from, if an AppImage moved it elsewhere.
///
/// An AppImage starts its application from inside its own directory, which would make
/// relative paths on the command line point there. The directory the user was in is left
/// in `OWD` when the image is mounted, and otherwise still in the shell's `PWD`. Outside an
/// AppImage (no `APPDIR`) the working directory is already the right one.
///
/// The application cannot simply stay in that directory: the WebKit that an AppImage
/// carries finds its helper programs relative to the directory it was started in.
pub fn original_working_dir(env: impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    env("APPDIR")?;
    ["OWD", "PWD"]
        .into_iter()
        .filter_map(env)
        .map(PathBuf::from)
        .find(|dir| dir.is_absolute())
}

/// Resolves one argument to a path. Flags are ignored, `file://` URLs are decoded and relative
/// paths are taken from `cwd`.
pub fn resolve_arg(arg: &str, cwd: &Path) -> Option<PathBuf> {
    if arg.is_empty() || arg.starts_with('-') {
        return None;
    }
    if arg.starts_with("file://") {
        return tauri::Url::parse(arg).ok()?.to_file_path().ok();
    }
    let path = Path::new(arg);
    Some(if path.is_absolute() {
        path.to_path_buf()
    } else {
        cwd.join(path)
    })
}

/// The existing files named by `args`. The first argument is the program itself and is skipped.
pub fn files_from_args<I, S>(args: I, cwd: &Path) -> Vec<PathBuf>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .skip(1)
        .filter_map(|arg| resolve_arg(arg.as_ref(), cwd))
        .filter(|path| path.is_file())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// An environment made of the given variables.
    fn env_of<'a>(vars: &'a [(&'static str, OsString)]) -> impl Fn(&str) -> Option<OsString> + 'a {
        |name| {
            vars.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.clone())
        }
    }

    #[test]
    fn the_working_directory_is_left_alone_outside_an_appimage() {
        let here = std::env::temp_dir().into_os_string();
        assert_eq!(original_working_dir(env_of(&[])), None);
        assert_eq!(
            original_working_dir(env_of(&[("OWD", here.clone()), ("PWD", here)])),
            None
        );
    }

    #[test]
    fn an_appimage_says_where_it_was_started_from() {
        let appdir = OsString::from("/tmp/.mount_silver");
        let started_in = std::env::temp_dir();
        let shell_dir = started_in.join("elsewhere");

        // A mounted image names the directory itself, which beats the shell's idea of it.
        let mounted = [
            ("APPDIR", appdir.clone()),
            ("OWD", started_in.clone().into_os_string()),
            ("PWD", shell_dir.clone().into_os_string()),
        ];
        assert_eq!(original_working_dir(env_of(&mounted)), Some(started_in));

        // An extracted image does not, so the shell's variable is all there is.
        let extracted = [("APPDIR", appdir.clone()), ("PWD", shell_dir.clone().into_os_string())];
        assert_eq!(original_working_dir(env_of(&extracted)), Some(shell_dir.clone()));

        // Only a usable value is believed.
        let unusable = [
            ("APPDIR", appdir.clone()),
            ("OWD", OsString::from("pics")),
            ("PWD", shell_dir.clone().into_os_string()),
        ];
        assert_eq!(original_working_dir(env_of(&unusable)), Some(shell_dir));
        assert_eq!(original_working_dir(env_of(&[("APPDIR", appdir)])), None);
    }

    #[test]
    fn ignores_flags_and_blanks() {
        let cwd = Path::new("/work");
        assert_eq!(resolve_arg("", cwd), None);
        assert_eq!(resolve_arg("--verbose", cwd), None);
        assert_eq!(resolve_arg("-psn_0_12345", cwd), None);
    }

    #[test]
    fn resolves_relative_paths_against_the_working_directory() {
        let cwd = tempfile::tempdir().unwrap();
        assert_eq!(
            resolve_arg("pics/a.png", cwd.path()),
            Some(cwd.path().join("pics/a.png"))
        );

        let absolute = cwd.path().join("b.png");
        assert_eq!(
            resolve_arg(absolute.to_str().unwrap(), Path::new("/elsewhere")),
            Some(absolute)
        );
    }

    #[test]
    fn decodes_file_urls() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("my photo.png");
        let url = tauri::Url::from_file_path(&file).unwrap();

        assert!(url.as_str().contains("my%20photo.png"));
        assert_eq!(resolve_arg(url.as_str(), Path::new("/")), Some(file));
    }

    #[test]
    fn keeps_only_existing_files_and_skips_the_program() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("a.png"), "x").unwrap();
        fs::write(dir.path().join("b.png"), "x").unwrap();
        fs::create_dir(dir.path().join("folder")).unwrap();

        let args = ["a.png", "--flag", "a.png", "missing.png", "folder", "b.png"];
        let files = files_from_args(args, dir.path());

        assert_eq!(files, [dir.path().join("a.png"), dir.path().join("b.png")]);
    }
}
