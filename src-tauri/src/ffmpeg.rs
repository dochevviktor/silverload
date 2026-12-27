//! Converting animated GIFs to video with FFmpeg.
//!
//! FFmpeg runs as a separate process: either the copy bundled next to the application, or
//! whatever `ffmpeg` is installed on the system. Converted videos are cached on disk.

use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{self, BufReader as StdBufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{OnceCell, Semaphore};

use crate::error::{AppError, Result};
use crate::gif;

/// File name of the bundled FFmpeg. It is deliberately not just `ffmpeg`: Linux packages
/// install it into `/usr/bin`, where it would collide with the distribution's own.
pub const SIDECAR_NAME: &str = "silverload-ffmpeg";
/// Environment variable that points at the FFmpeg to use instead of the bundled or system one.
pub const OVERRIDE_ENV: &str = "SILVERLOAD_FFMPEG";
/// The video cache is trimmed to this size on startup.
pub const MAX_CACHE_BYTES: u64 = 512 * 1024 * 1024;

/// How many conversions may run at once. FFmpeg uses several threads by itself.
const MAX_PARALLEL_CONVERSIONS: usize = 2;
/// Part of every cache key. Bump it when the encoder arguments change.
const CACHE_VERSION: u8 = 1;
/// Marks the files of conversions that are still running.
const PARTIAL_MARKER: &str = ".part.";
/// Video encoders need even dimensions, so odd ones are rounded up.
const EVEN_SIZE_FILTER: &str = "scale=ceil(iw/2)*2:ceil(ih/2)*2";

static PARTIAL_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// Named by `SILVERLOAD_FFMPEG`.
    Custom,
    /// Shipped with the application.
    Bundled,
    /// Found on the `PATH`.
    System,
}

/// A video format the webview may or may not be able to play.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Codec {
    H264,
    Vp9,
    Vp8,
}

/// One way of producing a codec. Where two encoders produce the same codec, the better one
/// comes first.
#[derive(Debug, PartialEq, Eq)]
pub struct Encoder {
    pub name: &'static str,
    pub codec: Codec,
    pub extension: &'static str,
    pub mime: &'static str,
    pub args: &'static [&'static str],
}

pub const ENCODERS: &[Encoder] = &[
    Encoder {
        name: "libx264",
        codec: Codec::H264,
        extension: "mp4",
        mime: "video/mp4",
        args: &[
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "23",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
        ],
    },
    // Distributions that cannot ship x264, such as Fedora, offer OpenH264 instead.
    Encoder {
        name: "libopenh264",
        codec: Codec::H264,
        extension: "mp4",
        mime: "video/mp4",
        args: &[
            "-c:v",
            "libopenh264",
            "-b:v",
            "6M",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
        ],
    },
    Encoder {
        name: "libvpx-vp9",
        codec: Codec::Vp9,
        extension: "webm",
        mime: "video/webm",
        args: &[
            "-c:v",
            "libvpx-vp9",
            "-crf",
            "32",
            "-b:v",
            "0",
            "-deadline",
            "realtime",
            "-cpu-used",
            "8",
            "-row-mt",
            "1",
            "-pix_fmt",
            "yuv420p",
        ],
    },
    Encoder {
        name: "libvpx",
        codec: Codec::Vp8,
        extension: "webm",
        mime: "video/webm",
        args: &[
            "-c:v",
            "libvpx",
            "-crf",
            "10",
            "-b:v",
            "4M",
            "-deadline",
            "realtime",
            "-cpu-used",
            "8",
            "-pix_fmt",
            "yuv420p",
        ],
    },
];

/// The encoders this application can use, out of the output of `ffmpeg -encoders`.
pub fn usable_encoders(listing: &str) -> Vec<&'static Encoder> {
    let available: Vec<&str> = listing
        .lines()
        .filter_map(|line| {
            let mut columns = line.split_whitespace();
            let flags = columns.next()?;
            let name = columns.next()?;
            flags.starts_with('V').then_some(name)
        })
        .collect();
    ENCODERS
        .iter()
        .filter(|encoder| available.contains(&encoder.name))
        .collect()
}

/// Picks the encoder for the first of the `accepted` codecs that can be produced. The order
/// of `accepted` is the caller's preference.
pub fn pick_encoder(usable: &[&'static Encoder], accepted: &[Codec]) -> Option<&'static Encoder> {
    accepted
        .iter()
        .find_map(|codec| usable.iter().copied().find(|encoder| encoder.codec == *codec))
}

/// Extracts the version from the first line of `ffmpeg -version`.
pub fn parse_version(output: &str) -> Option<String> {
    let token = output
        .lines()
        .next()?
        .strip_prefix("ffmpeg version ")?
        .split_whitespace()
        .next()?;
    // Release builds often append a build name: "6.1.1-static", "7.0-essentials_build".
    let version = match token.split_once('-') {
        Some((number, _)) if number.starts_with(|first: char| first.is_ascii_digit()) => number,
        _ => token,
    };
    Some(version.to_owned())
}

/// Where to look for FFmpeg, most specific first.
pub fn candidates(exe_dir: Option<&Path>, override_path: Option<&OsStr>) -> Vec<(PathBuf, Source)> {
    let mut found = Vec::new();
    if let Some(path) = override_path.filter(|path| !path.is_empty()) {
        found.push((PathBuf::from(path), Source::Custom));
    }
    if let Some(dir) = exe_dir {
        found.push((
            dir.join(format!("{SIDECAR_NAME}{}", std::env::consts::EXE_SUFFIX)),
            Source::Bundled,
        ));
    }
    found.push((PathBuf::from("ffmpeg"), Source::System));
    found
}

/// An FFmpeg that was found, runs, and has at least one encoder that can be used.
#[derive(Debug)]
pub struct Ffmpeg {
    pub program: PathBuf,
    pub source: Source,
    pub version: Option<String>,
    pub encoders: Vec<&'static Encoder>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegStatus {
    pub available: bool,
    pub source: Option<Source>,
    pub version: Option<String>,
    /// The codecs it can produce, best first.
    pub codecs: Vec<Codec>,
}

impl From<Option<&Ffmpeg>> for FfmpegStatus {
    fn from(ffmpeg: Option<&Ffmpeg>) -> Self {
        Self {
            available: ffmpeg.is_some(),
            source: ffmpeg.map(|ffmpeg| ffmpeg.source),
            version: ffmpeg.and_then(|ffmpeg| ffmpeg.version.clone()),
            codecs: ffmpeg.map(|ffmpeg| codecs_of(&ffmpeg.encoders)).unwrap_or_default(),
        }
    }
}

fn codecs_of(encoders: &[&'static Encoder]) -> Vec<Codec> {
    let mut codecs = Vec::new();
    for encoder in encoders {
        if !codecs.contains(&encoder.codec) {
            codecs.push(encoder.codec);
        }
    }
    codecs
}

fn command(program: &Path) -> Command {
    let mut command = Command::new(program);
    command.stdin(Stdio::null()).kill_on_drop(true);
    // Without this, every FFmpeg run flashes a console window on Windows.
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    command
}

async fn capture(program: &Path, args: &[&str]) -> Option<String> {
    let output = command(program).args(args).stderr(Stdio::null()).output().await.ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Returns the first candidate that runs and offers a usable encoder.
pub async fn detect(candidates: Vec<(PathBuf, Source)>) -> Option<Ffmpeg> {
    for (program, source) in candidates {
        // The system one is looked up on the PATH; the others must exist where they are named.
        if source != Source::System && !program.is_file() {
            continue;
        }
        let Some(version) = capture(&program, &["-hide_banner", "-version"]).await else {
            continue;
        };
        let Some(listing) = capture(&program, &["-hide_banner", "-encoders"]).await else {
            continue;
        };
        let encoders = usable_encoders(&listing);
        if encoders.is_empty() {
            continue;
        }
        return Some(Ffmpeg {
            program,
            source,
            version: parse_version(&version),
            encoders,
        });
    }
    None
}

/// The complete FFmpeg command line for one conversion.
pub fn build_args(input: &Path, output: &Path, encoder: &Encoder) -> Vec<OsString> {
    let mut args: Vec<OsString> = ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-i"]
        .map(Into::into)
        .into();
    args.push(input.into());
    args.extend(["-an", "-vf", EVEN_SIZE_FILTER].map(Into::into));
    args.extend(encoder.args.iter().map(Into::into));
    // Machine readable progress on stdout instead of the usual status line.
    args.extend(["-progress", "pipe:1", "-nostats"].map(Into::into));
    args.push(output.into());
    args
}

/// The number of frames written so far, from a line of `-progress` output.
pub fn parse_frame(line: &str) -> Option<u64> {
    line.trim().strip_prefix("frame=")?.trim().parse().ok()
}

/// Progress in percent. It only reaches 100 once FFmpeg has finished successfully.
pub fn percent(frame: u64, total_frames: u64) -> u8 {
    if total_frames == 0 {
        return 0;
    }
    (frame.saturating_mul(100) / total_frames).min(99) as u8
}

/// Identifies a conversion result: the same file, unchanged, encoded the same way.
pub fn cache_key(input: &Path, size: u64, modified_secs: u64, encoder: &str) -> String {
    // FNV-1a. Unlike the standard library's hasher its output never changes between releases,
    // which would silently invalidate the whole cache.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut feed = |bytes: &[u8]| {
        for byte in bytes {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        // Keeps "ab" + "c" apart from "a" + "bc".
        hash ^= 0xff;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    };
    feed(&[CACHE_VERSION]);
    feed(input.to_string_lossy().as_bytes());
    feed(&size.to_le_bytes());
    feed(&modified_secs.to_le_bytes());
    feed(encoder.as_bytes());
    format!("{hash:016x}")
}

/// Deletes leftovers of interrupted conversions, then the least recently used videos until
/// the cache fits into `max_bytes`.
pub fn prune_cache(dir: &Path, max_bytes: u64) -> io::Result<()> {
    let mut videos = Vec::new();
    for entry in fs::read_dir(dir)?.flatten() {
        let Ok(metadata) = entry.metadata() else { continue };
        if !metadata.is_file() {
            continue;
        }
        if entry.file_name().to_string_lossy().contains(PARTIAL_MARKER) {
            let _ = fs::remove_file(entry.path());
            continue;
        }
        videos.push((metadata.modified().unwrap_or(UNIX_EPOCH), metadata.len(), entry.path()));
    }

    // Newest first.
    videos.sort_by_key(|video| std::cmp::Reverse(video.0));
    let mut kept = 0u64;
    for (_, size, path) in videos {
        kept = kept.saturating_add(size);
        if kept > max_bytes {
            let _ = fs::remove_file(path);
        }
    }
    Ok(())
}

fn last_lines(text: &str, count: usize) -> String {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
    lines[lines.len().saturating_sub(count)..].join(" · ")
}

/// Whether a finished FFmpeg run produced a video.
///
/// The exit status alone does not say: FFmpeg before 6.1 reports success for a file it could
/// not read a single frame from, and leaves a video with nothing in it.
fn judge(succeeded: bool, frames_written: u64, errors: &str, status: &str) -> Result<()> {
    if succeeded && frames_written > 0 {
        return Ok(());
    }
    let reason = last_lines(errors, 3);
    Err(AppError::Ffmpeg(if !reason.is_empty() {
        reason
    } else if succeeded {
        "FFmpeg found no frames to convert".into()
    } else {
        status.into()
    }))
}

async fn run_ffmpeg(
    program: &Path,
    encoder: &Encoder,
    input: &Path,
    output: &Path,
    total_frames: u64,
    on_progress: &(impl Fn(u8) + Sync),
) -> Result<()> {
    let mut child = command(program)
        .args(build_args(input, output, encoder))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| AppError::Ffmpeg(err.to_string()))?;
    let stdout = child.stdout.take().expect("stdout is piped");
    let mut stderr = child.stderr.take().expect("stderr is piped");

    let report_progress = async {
        let mut lines = BufReader::new(stdout).lines();
        let mut reported = None;
        let mut written = 0;
        while let Ok(Some(line)) = lines.next_line().await {
            let Some(frame) = parse_frame(&line) else { continue };
            written = written.max(frame);
            let progress = percent(frame, total_frames);
            if reported != Some(progress) {
                reported = Some(progress);
                on_progress(progress);
            }
        }
        written
    };
    let collect_errors = async {
        let mut bytes = Vec::new();
        let _ = stderr.read_to_end(&mut bytes).await;
        String::from_utf8_lossy(&bytes).into_owned()
    };
    // Both pipes are drained together so that a chatty FFmpeg can never block on a full one.
    let (frames_written, errors) = tokio::join!(report_progress, collect_errors);

    let status = child.wait().await?;
    judge(status.success(), frames_written, &errors, &status.to_string())?;
    on_progress(100);
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Converted {
    pub path: PathBuf,
    pub codec: Codec,
    pub mime: &'static str,
    /// Whether the video was already there from an earlier conversion.
    pub cached: bool,
}

/// Finds FFmpeg once, and runs conversions with it.
pub struct FfmpegService {
    cache_dir: PathBuf,
    candidates: Vec<(PathBuf, Source)>,
    detected: OnceCell<Option<Arc<Ffmpeg>>>,
    permits: Semaphore,
}

impl FfmpegService {
    /// Looks for FFmpeg next to the running executable, then on the `PATH`.
    pub fn new(cache_dir: PathBuf) -> Self {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf));
        let override_path = std::env::var_os(OVERRIDE_ENV);
        Self::with_candidates(cache_dir, candidates(exe_dir.as_deref(), override_path.as_deref()))
    }

    pub fn with_candidates(cache_dir: PathBuf, candidates: Vec<(PathBuf, Source)>) -> Self {
        Self {
            cache_dir,
            candidates,
            detected: OnceCell::new(),
            permits: Semaphore::new(MAX_PARALLEL_CONVERSIONS),
        }
    }

    async fn ffmpeg(&self) -> Option<Arc<Ffmpeg>> {
        self.detected
            .get_or_init(|| async { detect(self.candidates.clone()).await.map(Arc::new) })
            .await
            .clone()
    }

    pub async fn status(&self) -> FfmpegStatus {
        self.ffmpeg().await.as_deref().into()
    }

    fn cached(&self, output: &Path, encoder: &Encoder) -> Option<Converted> {
        if !output.is_file() {
            return None;
        }
        // Touch it, so that pruning removes the videos that were not watched for the longest.
        if let Ok(file) = File::options().write(true).open(output) {
            let _ = file.set_modified(SystemTime::now());
        }
        Some(Converted {
            path: output.to_path_buf(),
            codec: encoder.codec,
            mime: encoder.mime,
            cached: true,
        })
    }

    /// Converts the GIF at `input` to the first of the `accepted` codecs that this FFmpeg can
    /// produce, reporting progress in percent. Returns the cached video right away if the same
    /// file was converted before.
    pub async fn convert_gif(
        &self,
        input: &Path,
        accepted: &[Codec],
        on_progress: impl Fn(u8) + Sync,
    ) -> Result<Converted> {
        let ffmpeg = self.ffmpeg().await.ok_or(AppError::FfmpegUnavailable)?;
        let encoder = pick_encoder(&ffmpeg.encoders, accepted).ok_or(AppError::NoVideoFormat)?;

        let metadata = fs::metadata(input)?;
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok());
        let key = cache_key(
            input,
            metadata.len(),
            modified.map_or(0, |elapsed| elapsed.as_secs()),
            encoder.name,
        );
        let output = self.cache_dir.join(format!("{key}.{}", encoder.extension));
        if let Some(converted) = self.cached(&output, encoder) {
            return Ok(converted);
        }

        fs::create_dir_all(&self.cache_dir)?;
        let _permit = self
            .permits
            .acquire()
            .await
            .map_err(|err| AppError::Other(err.to_string()))?;
        // Another tab may have converted the same file while this one was waiting its turn.
        if let Some(converted) = self.cached(&output, encoder) {
            return Ok(converted);
        }

        let gif_path = input.to_path_buf();
        let summary =
            tokio::task::spawn_blocking(move || gif::summarize(StdBufReader::new(File::open(gif_path)?), None))
                .await
                .map_err(|err| AppError::Other(err.to_string()))??;

        // FFmpeg writes to a file of its own, which only takes the final name once it is
        // complete. A half written video can therefore never be served from the cache.
        let serial = PARTIAL_COUNTER.fetch_add(1, Ordering::Relaxed);
        let partial = self.cache_dir.join(format!(
            "{key}{PARTIAL_MARKER}{}-{serial}.{}",
            std::process::id(),
            encoder.extension
        ));

        let frames = u64::from(summary.frames);
        match run_ffmpeg(&ffmpeg.program, encoder, input, &partial, frames, &on_progress).await {
            Ok(()) => {
                fs::rename(&partial, &output)?;
                Ok(Converted {
                    path: output,
                    codec: encoder.codec,
                    mime: encoder.mime,
                    cached: false,
                })
            }
            Err(err) => {
                let _ = fs::remove_file(&partial);
                Err(err)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gif::fixtures::gif;
    use std::sync::Mutex;
    use std::time::Duration;

    const FEDORA_ENCODERS: &str = "Encoders:
 V..... = Video
 A..... = Audio
 ------
 V....D libaom-av1           libaom AV1 (codec av1)
 V....D libopenh264          OpenH264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (codec h264)
 V....D libvpx               libvpx VP8 (codec vp8)
 V....D libvpx-vp9           libvpx VP9 (codec vp9)
 A....D aac                  AAC (Advanced Audio Coding)
";

    const ANY_CODEC: &[Codec] = &[Codec::H264, Codec::Vp9, Codec::Vp8];

    fn names(encoders: &[&'static Encoder]) -> Vec<&'static str> {
        encoders.iter().map(|encoder| encoder.name).collect()
    }

    #[test]
    fn finds_the_usable_encoders_in_order_of_preference() {
        assert_eq!(
            names(&usable_encoders(FEDORA_ENCODERS)),
            ["libopenh264", "libvpx-vp9", "libvpx"]
        );

        let with_x264 = format!("{FEDORA_ENCODERS} V....D libx264              libx264 H.264 (codec h264)\n");
        assert_eq!(
            names(&usable_encoders(&with_x264)),
            ["libx264", "libopenh264", "libvpx-vp9", "libvpx"]
        );
    }

    #[test]
    fn needs_a_video_encoder_with_exactly_that_name() {
        assert!(usable_encoders("").is_empty());
        assert!(usable_encoders(" A....D libx264              pretending to be audio\n").is_empty());
        assert!(usable_encoders(" V....D libx264rgb           libx264 RGB (codec h264)\n").is_empty());
        assert!(usable_encoders(" V....D mpeg4                MPEG-4 part 2\n").is_empty());
    }

    #[test]
    fn picks_the_encoder_for_the_first_accepted_codec() {
        let usable = usable_encoders(FEDORA_ENCODERS);
        assert_eq!(pick_encoder(&usable, ANY_CODEC).unwrap().name, "libopenh264");
        assert_eq!(
            pick_encoder(&usable, &[Codec::Vp9, Codec::H264]).unwrap().name,
            "libvpx-vp9"
        );
        assert_eq!(pick_encoder(&usable, &[Codec::Vp8]).unwrap().name, "libvpx");
    }

    #[test]
    fn prefers_x264_over_openh264() {
        let listing = format!("{FEDORA_ENCODERS} V....D libx264              libx264 H.264 (codec h264)\n");
        assert_eq!(
            pick_encoder(&usable_encoders(&listing), ANY_CODEC).unwrap().name,
            "libx264"
        );
    }

    #[test]
    fn has_no_encoder_when_nothing_matches() {
        let vp8_only = usable_encoders(" V....D libvpx               libvpx VP8 (codec vp8)\n");
        assert_eq!(pick_encoder(&vp8_only, &[Codec::H264, Codec::Vp9]), None);
        assert_eq!(pick_encoder(&vp8_only, &[]), None);
        assert_eq!(pick_encoder(&[], ANY_CODEC), None);
    }

    #[test]
    fn reports_each_codec_once() {
        let listing = format!("{FEDORA_ENCODERS} V....D libx264              libx264 H.264 (codec h264)\n");
        assert_eq!(
            codecs_of(&usable_encoders(&listing)),
            [Codec::H264, Codec::Vp9, Codec::Vp8]
        );
    }

    #[test]
    fn codecs_travel_as_lowercase_names() {
        assert_eq!(serde_json::to_string(ANY_CODEC).unwrap(), r#"["h264","vp9","vp8"]"#);
        assert_eq!(serde_json::from_str::<Vec<Codec>>(r#"["vp9"]"#).unwrap(), [Codec::Vp9]);
    }

    #[test]
    fn every_encoder_names_itself_in_its_arguments() {
        for encoder in ENCODERS {
            assert_eq!(encoder.args[..2], ["-c:v", encoder.name]);
            assert!(encoder.mime.ends_with(encoder.extension));
        }
    }

    #[test]
    fn reads_versions() {
        assert_eq!(
            parse_version("ffmpeg version 8.1.2 Copyright (c) 2000-2026").as_deref(),
            Some("8.1.2")
        );
        assert_eq!(
            parse_version("ffmpeg version 6.1.1-static https://x\nbuilt with gcc").as_deref(),
            Some("6.1.1")
        );
        assert_eq!(
            parse_version("ffmpeg version N-112233-gabcdef Copyright").as_deref(),
            Some("N-112233-gabcdef")
        );
        assert_eq!(parse_version("something else entirely"), None);
        assert_eq!(parse_version(""), None);
    }

    #[test]
    fn looks_for_ffmpeg_in_the_right_order() {
        let found = candidates(Some(Path::new("/opt/app")), Some(OsStr::new("/custom/ffmpeg")));
        let sidecar = format!("{SIDECAR_NAME}{}", std::env::consts::EXE_SUFFIX);
        assert_eq!(
            found,
            [
                (PathBuf::from("/custom/ffmpeg"), Source::Custom),
                (Path::new("/opt/app").join(sidecar), Source::Bundled),
                (PathBuf::from("ffmpeg"), Source::System),
            ]
        );

        assert_eq!(
            candidates(None, Some(OsStr::new(""))),
            [(PathBuf::from("ffmpeg"), Source::System)]
        );
    }

    #[test]
    fn builds_the_command_line() {
        let args = build_args(Path::new("/in/cat.gif"), Path::new("/out/cat.mp4"), &ENCODERS[0]);
        let args: Vec<&str> = args.iter().map(|arg| arg.to_str().unwrap()).collect();

        assert_eq!(
            args[..7],
            [
                "-hide_banner",
                "-nostdin",
                "-loglevel",
                "error",
                "-y",
                "-i",
                "/in/cat.gif"
            ]
        );
        assert_eq!(args.last(), Some(&"/out/cat.mp4"));
        assert!(args.windows(2).any(|pair| pair == ["-vf", EVEN_SIZE_FILTER]));
        assert!(args.windows(2).any(|pair| pair == ["-c:v", "libx264"]));
        assert!(args.windows(2).any(|pair| pair == ["-progress", "pipe:1"]));
        assert!(args.contains(&"-an"));
    }

    #[test]
    fn reads_progress_lines() {
        assert_eq!(parse_frame("frame=80"), Some(80));
        assert_eq!(parse_frame("frame=   12\r"), Some(12));
        assert_eq!(parse_frame("fps=25.0"), None);
        assert_eq!(parse_frame("progress=end"), None);
        assert_eq!(parse_frame("frame=N/A"), None);
    }

    #[test]
    fn progress_stays_below_one_hundred_until_done() {
        assert_eq!(percent(0, 80), 0);
        assert_eq!(percent(40, 80), 50);
        assert_eq!(percent(80, 80), 99);
        assert_eq!(percent(500, 80), 99);
        assert_eq!(percent(5, 0), 0);
    }

    #[test]
    fn cache_keys_follow_the_file() {
        let key = cache_key(Path::new("/pics/cat.gif"), 1234, 99, "libx264");
        assert_eq!(key.len(), 16);
        assert_eq!(key, cache_key(Path::new("/pics/cat.gif"), 1234, 99, "libx264"));

        assert_ne!(key, cache_key(Path::new("/pics/dog.gif"), 1234, 99, "libx264"));
        assert_ne!(key, cache_key(Path::new("/pics/cat.gif"), 1235, 99, "libx264"));
        assert_ne!(key, cache_key(Path::new("/pics/cat.gif"), 1234, 100, "libx264"));
        assert_ne!(key, cache_key(Path::new("/pics/cat.gif"), 1234, 99, "libvpx"));
    }

    #[test]
    fn keeps_the_last_lines_of_an_error() {
        assert_eq!(last_lines("one\n\n  two  \nthree\nfour\n", 2), "three · four");
        assert_eq!(last_lines("only", 3), "only");
        assert_eq!(last_lines("", 3), "");
    }

    fn write_aged(path: &Path, bytes: usize, age_secs: u64) {
        fs::write(path, vec![0u8; bytes]).unwrap();
        let time = SystemTime::now() - Duration::from_secs(age_secs);
        File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(time)
            .unwrap();
    }

    #[test]
    fn pruning_drops_the_oldest_videos_and_all_leftovers() {
        let dir = tempfile::tempdir().unwrap();
        write_aged(&dir.path().join("oldest.mp4"), 400, 300);
        write_aged(&dir.path().join("middle.mp4"), 400, 200);
        write_aged(&dir.path().join("newest.mp4"), 400, 100);
        write_aged(&dir.path().join("abc.part.1-0.mp4"), 10, 0);

        prune_cache(dir.path(), 900).unwrap();

        let mut left: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(left, ["middle.mp4", "newest.mp4"]);
    }

    #[test]
    fn pruning_a_missing_cache_is_an_error_not_a_panic() {
        assert!(prune_cache(Path::new("/no/such/cache"), 10).is_err());
    }

    #[tokio::test]
    async fn reports_when_there_is_no_ffmpeg() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("no-such-ffmpeg");
        let service = FfmpegService::with_candidates(dir.path().join("cache"), vec![(missing, Source::Custom)]);

        let status = service.status().await;
        assert_eq!(
            status,
            FfmpegStatus {
                available: false,
                source: None,
                version: None,
                codecs: vec![]
            }
        );

        let gif_path = dir.path().join("a.gif");
        fs::write(&gif_path, gif(16, 16, &[5, 5])).unwrap();
        let err = service.convert_gif(&gif_path, ANY_CODEC, |_| {}).await.unwrap_err();
        assert_eq!(err.kind(), "ffmpegUnavailable");
    }

    /// The FFmpeg of this machine, or `None` on machines without one, where the tests that
    /// need it skip themselves. With `SILVERLOAD_REQUIRE_FFMPEG` set, as it is in CI, a missing
    /// FFmpeg is a failure instead of something that goes unnoticed.
    async fn real_service(cache_dir: PathBuf) -> Option<FfmpegService> {
        let override_path = std::env::var_os(OVERRIDE_ENV);
        let service = FfmpegService::with_candidates(cache_dir, candidates(None, override_path.as_deref()));
        if service.status().await.available {
            return Some(service);
        }
        assert!(
            std::env::var_os("SILVERLOAD_REQUIRE_FFMPEG").is_none(),
            "FFmpeg is required but was not found (looked at {override_path:?} and on the PATH)"
        );
        eprintln!("skipped: no usable ffmpeg on this machine");
        None
    }

    /// Runs the real thing.
    #[tokio::test]
    async fn converts_a_gif_and_then_serves_it_from_the_cache() {
        let dir = tempfile::tempdir().unwrap();
        let Some(service) = real_service(dir.path().join("cache")).await else {
            return;
        };
        let status = service.status().await;
        eprintln!(
            "converting with ffmpeg {:?}, which offers {:?}",
            status.version, status.codecs
        );

        // 33 pixels wide on purpose: the size has to be rounded up to an even number.
        let gif_path = dir.path().join("spinner.gif");
        fs::write(&gif_path, gif(33, 32, &[5; 12])).unwrap();
        let progress = Mutex::new(Vec::new());

        let first = service
            .convert_gif(&gif_path, ANY_CODEC, |pct| progress.lock().unwrap().push(pct))
            .await
            .unwrap();
        assert!(!first.cached);
        assert!(first.path.starts_with(dir.path().join("cache")));
        assert!(fs::metadata(&first.path).unwrap().len() > 0);
        assert_eq!(first.codec, status.codecs[0]);
        assert!(first.mime.ends_with(first.path.extension().unwrap().to_str().unwrap()));

        let progress = progress.into_inner().unwrap();
        assert_eq!(progress.last(), Some(&100));
        assert!(
            progress.windows(2).all(|pair| pair[0] < pair[1]),
            "progress went backwards: {progress:?}"
        );

        let second = service
            .convert_gif(&gif_path, ANY_CODEC, |_| panic!("a cached video reports no progress"))
            .await
            .unwrap();
        assert!(second.cached);
        assert_eq!((&second.path, second.codec), (&first.path, first.codec));

        let leftovers = fs::read_dir(dir.path().join("cache")).unwrap().count();
        assert_eq!(leftovers, 1, "only the finished video stays in the cache");

        // Every codec this FFmpeg offers gets a video of its own.
        for codec in &status.codecs[1..] {
            let other = service.convert_gif(&gif_path, &[*codec], |_| {}).await.unwrap();
            assert_eq!(other.codec, *codec);
            assert_ne!(other.path, first.path);
        }

        let err = service.convert_gif(&gif_path, &[], |_| {}).await.unwrap_err();
        assert_eq!(err.kind(), "noVideoFormat");
    }

    #[test]
    fn a_run_only_counts_if_it_wrote_frames() {
        assert!(judge(true, 12, "", "exit status: 0").is_ok());
        // Warnings on the way to a video do not spoil it.
        assert!(judge(true, 12, "deprecated pixel format used", "exit status: 0").is_ok());

        // FFmpeg 6.0 says it succeeded when it could not read the file at all.
        let empty = judge(true, 0, "[gif @ 0x1] invalid block label\n", "exit status: 0").unwrap_err();
        assert_eq!(empty.kind(), "ffmpeg");
        assert!(empty.to_string().contains("invalid block label"));
        let silent = judge(true, 0, "", "exit status: 0").unwrap_err();
        assert!(silent.to_string().contains("no frames"));
    }

    #[test]
    fn a_failed_run_is_explained_by_what_ffmpeg_said_last() {
        let err = judge(false, 3, "one\ntwo\nthree\nfour\n", "exit status: 69").unwrap_err();
        assert!(err.to_string().contains("two · three · four"));
        assert!(!err.to_string().contains("one"));

        let wordless = judge(false, 0, "", "exit status: 69").unwrap_err();
        assert!(wordless.to_string().contains("exit status: 69"));
    }

    #[tokio::test]
    async fn a_failed_conversion_leaves_nothing_behind() {
        let dir = tempfile::tempdir().unwrap();
        let Some(service) = real_service(dir.path().join("cache")).await else {
            return;
        };

        // A valid header followed by nonsense: the frame count works, the decoding does not.
        // Newer FFmpeg gives up with an error; older FFmpeg finds nothing and calls that success.
        let broken = dir.path().join("broken.gif");
        let mut bytes = gif(16, 16, &[5, 5]);
        let len = bytes.len();
        bytes[40..len - 1].fill(0x55);
        fs::write(&broken, bytes).unwrap();

        let err = service.convert_gif(&broken, ANY_CODEC, |_| {}).await.unwrap_err();
        assert_eq!(err.kind(), "ffmpeg");
        assert_eq!(fs::read_dir(dir.path().join("cache")).unwrap().count(), 0);
    }
}
