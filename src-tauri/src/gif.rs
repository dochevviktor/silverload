//! A minimal GIF block walker.
//!
//! It counts frames and adds up their delays without decoding any pixels, which is all that is
//! needed to tell a still GIF from an animation and to report conversion progress.

use std::fs::File;
use std::io::{self, BufReader, ErrorKind, Read};
use std::path::Path;

const TRAILER: u8 = 0x3B;
const EXTENSION: u8 = 0x21;
const IMAGE_DESCRIPTOR: u8 = 0x2C;
const GRAPHIC_CONTROL: u8 = 0xF9;
const HAS_COLOR_TABLE: u8 = 0x80;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct GifSummary {
    pub frames: u32,
    /// Sum of all frame delays, in hundredths of a second.
    pub duration_cs: u64,
}

/// Walks the blocks of a GIF stream. Stops early once `max_frames` frames were seen.
///
/// A stream that ends in the middle of a block is treated as ending there, so truncated files
/// still report the frames they do contain.
pub fn summarize<R: Read>(mut reader: R, max_frames: Option<u32>) -> io::Result<GifSummary> {
    let mut header = [0u8; 13];
    reader.read_exact(&mut header)?;
    if &header[..6] != b"GIF87a" && &header[..6] != b"GIF89a" {
        return Err(io::Error::new(ErrorKind::InvalidData, "not a GIF stream"));
    }
    skip_color_table(&mut reader, header[10])?;

    let mut summary = GifSummary::default();
    match walk_blocks(&mut reader, max_frames, &mut summary) {
        Err(err) if err.kind() != ErrorKind::UnexpectedEof => Err(err),
        _ => Ok(summary),
    }
}

/// Whether the GIF at `path` has more than one frame.
pub fn is_animated(path: &Path) -> io::Result<bool> {
    let reader = BufReader::new(File::open(path)?);
    Ok(summarize(reader, Some(2))?.frames > 1)
}

fn walk_blocks<R: Read>(reader: &mut R, max_frames: Option<u32>, summary: &mut GifSummary) -> io::Result<()> {
    let mut pending_delay = 0u16;
    loop {
        match read_u8(reader)? {
            EXTENSION => {
                if read_u8(reader)? == GRAPHIC_CONTROL {
                    let mut block = vec![0u8; usize::from(read_u8(reader)?)];
                    reader.read_exact(&mut block)?;
                    if block.len() >= 3 {
                        pending_delay = u16::from_le_bytes([block[1], block[2]]);
                    }
                }
                skip_sub_blocks(reader)?;
            }
            IMAGE_DESCRIPTOR => {
                let mut descriptor = [0u8; 9];
                reader.read_exact(&mut descriptor)?;
                skip_color_table(reader, descriptor[8])?;
                read_u8(reader)?; // LZW minimum code size
                skip_sub_blocks(reader)?;

                summary.frames += 1;
                summary.duration_cs += u64::from(pending_delay);
                pending_delay = 0;
                if max_frames.is_some_and(|max| summary.frames >= max) {
                    return Ok(());
                }
            }
            TRAILER => return Ok(()),
            // Junk after the last block: there is nothing left that can be read.
            _ => return Ok(()),
        }
    }
}

fn read_u8<R: Read>(reader: &mut R) -> io::Result<u8> {
    let mut byte = [0u8; 1];
    reader.read_exact(&mut byte)?;
    Ok(byte[0])
}

fn skip<R: Read>(reader: &mut R, bytes: u64) -> io::Result<()> {
    let skipped = io::copy(&mut reader.by_ref().take(bytes), &mut io::sink())?;
    if skipped < bytes {
        return Err(ErrorKind::UnexpectedEof.into());
    }
    Ok(())
}

fn skip_color_table<R: Read>(reader: &mut R, packed: u8) -> io::Result<()> {
    if packed & HAS_COLOR_TABLE == 0 {
        return Ok(());
    }
    skip(reader, 3 * (1u64 << ((packed & 0x07) + 1)))
}

fn skip_sub_blocks<R: Read>(reader: &mut R) -> io::Result<()> {
    loop {
        match read_u8(reader)? {
            0 => return Ok(()),
            len => skip(reader, u64::from(len))?,
        }
    }
}

/// Builds real, decodable GIF files for tests.
#[cfg(test)]
pub(crate) mod fixtures {
    /// A `width`x`height` GIF with one solid-colour frame per entry of `delays_cs`.
    pub fn gif(width: u16, height: u16, delays_cs: &[u16]) -> Vec<u8> {
        let mut out = b"GIF89a".to_vec();
        out.extend(width.to_le_bytes());
        out.extend(height.to_le_bytes());
        // Global colour table with four entries.
        out.extend([0x81, 0, 0]);
        out.extend([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
        // Loop forever.
        out.extend([0x21, 0xFF, 0x0B]);
        out.extend(b"NETSCAPE2.0");
        out.extend([0x03, 0x01, 0x00, 0x00, 0x00]);

        for (index, delay) in delays_cs.iter().enumerate() {
            out.extend([0x21, 0xF9, 0x04, 0x00]);
            out.extend(delay.to_le_bytes());
            out.extend([0x00, 0x00]);

            out.push(0x2C);
            out.extend([0, 0, 0, 0]);
            out.extend(width.to_le_bytes());
            out.extend(height.to_le_bytes());
            out.push(0x00);

            let colour = (index % 4) as u8;
            let pixels = usize::from(width) * usize::from(height);
            out.push(0x02);
            for chunk in lzw(colour, pixels).chunks(255) {
                out.push(chunk.len() as u8);
                out.extend(chunk);
            }
            out.push(0x00);
        }
        out.push(0x3B);
        out
    }

    /// Encodes `pixels` copies of `colour` with a clear code after every second pixel, which
    /// keeps every code three bits wide and so needs no real LZW dictionary.
    fn lzw(colour: u8, pixels: usize) -> Vec<u8> {
        const CLEAR: u8 = 4;
        const END: u8 = 5;
        let mut codes = Vec::new();
        for pixel in 0..pixels {
            if pixel % 2 == 0 {
                codes.push(CLEAR);
            }
            codes.push(colour);
        }
        codes.push(END);

        let mut bytes = Vec::new();
        let (mut buffer, mut bits) = (0u32, 0u32);
        for code in codes {
            buffer |= u32::from(code) << bits;
            bits += 3;
            while bits >= 8 {
                bytes.push(buffer as u8);
                buffer >>= 8;
                bits -= 8;
            }
        }
        if bits > 0 {
            bytes.push(buffer as u8);
        }
        bytes
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::gif;
    use super::*;

    /// The well known 43 byte single pixel GIF.
    const PIXEL: &[u8] = &[
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0xff, 0xff, 0xff, 0x00, 0x00,
        0x00, 0x21, 0xf9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
        0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
    ];

    #[test]
    fn counts_a_single_frame() {
        let summary = summarize(PIXEL, None).unwrap();
        assert_eq!(
            summary,
            GifSummary {
                frames: 1,
                duration_cs: 0
            }
        );
    }

    #[test]
    fn counts_frames_and_adds_up_delays() {
        let summary = summarize(gif(8, 8, &[10, 20, 5]).as_slice(), None).unwrap();
        assert_eq!(
            summary,
            GifSummary {
                frames: 3,
                duration_cs: 35
            }
        );
    }

    #[test]
    fn stops_at_the_frame_limit() {
        let summary = summarize(gif(8, 8, &[10, 10, 10, 10]).as_slice(), Some(2)).unwrap();
        assert_eq!(summary.frames, 2);
    }

    #[test]
    fn rejects_other_formats() {
        let err = summarize(&b"\x89PNG\r\n\x1a\n and then some more bytes"[..], None).unwrap_err();
        assert_eq!(err.kind(), ErrorKind::InvalidData);
    }

    #[test]
    fn rejects_streams_shorter_than_a_header() {
        assert!(summarize(&b"GIF89a"[..], None).is_err());
    }

    #[test]
    fn truncated_streams_report_the_complete_frames() {
        let bytes = gif(8, 8, &[10, 10, 10]);
        let cut = &bytes[..bytes.len() - 12];
        assert_eq!(summarize(cut, None).unwrap().frames, 2);
    }

    #[test]
    fn tolerates_trailing_junk() {
        let mut bytes = gif(4, 4, &[7, 7]);
        bytes.extend(b"not part of the image");
        assert_eq!(summarize(bytes.as_slice(), None).unwrap().frames, 2);
    }

    #[test]
    fn detects_animation_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let still = dir.path().join("still.gif");
        let moving = dir.path().join("moving.gif");
        std::fs::write(&still, gif(4, 4, &[0])).unwrap();
        std::fs::write(&moving, gif(4, 4, &[5, 5])).unwrap();

        assert!(!is_animated(&still).unwrap());
        assert!(is_animated(&moving).unwrap());
    }
}
