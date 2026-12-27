#!/usr/bin/env node
/**
 * Puts an FFmpeg binary where Tauri bundles it from:
 *
 *   src-tauri/binaries/silverload-ffmpeg-<target triple>[.exe]
 *
 * Usage: node scripts/fetch-ffmpeg.mjs [--target <triple>] [--force] [--print-path]
 *
 * By default the static build for the target is downloaded from a pinned release of the
 * ffmpeg-static project and checked against the digests below, together with the licence it
 * is distributed under. To bundle a build of your own instead, point FFMPEG_BIN at it (and
 * FFMPEG_LICENSE at its licence, if you have one).
 *
 * The target is, in this order: --target, the target of the running `tauri build`, the host.
 * With --print-path the only thing written to the standard output is where the binary is, for
 * use in scripts: SILVERLOAD_FFMPEG=$(node scripts/fetch-ffmpeg.mjs --print-path)
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const RELEASE = 'b6.1.1';
const BASE_URL = `https://github.com/eugeneware/ffmpeg-static/releases/download/${RELEASE}`;
const SIDECAR = 'silverload-ffmpeg';

/** SHA-256 of the files of the release, per platform. `binary` is the gzipped executable. */
const BUILDS = {
  'darwin-arm64': {
    binary: '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa',
    license: 'cb48bf09a11f5fb576cddb0431c8f5ed0a60157a9ec942adffc13907cbe083f2',
    readme: '05ba4b92c96605434b1aaae3eedf5a2c280c9607bf78ffca9a5b536d9af2dc6a',
  },
  'darwin-x64': {
    binary: '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106',
    license: '2e1d16c72fd74e12063776371da757322f8b77589386532f4fd8634bde7de1af',
    readme: 'e88a0325f8e5b75210355e37341824f074d3cd82def2125be54c914b62848a36',
  },
  'linux-arm64': {
    binary: '754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0',
    license: '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903',
    readme: 'd6777d2fd276b23f0ac6666fa619e88ffe4826521881c7ff83836e30cb4acec2',
  },
  'linux-x64': {
    binary: 'bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa',
    license: '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903',
    readme: '72f4b1b06d419d22ace6e7cc75f06826f90737345aa0b1736158929f4aacc537',
  },
  'win32-x64': {
    binary: '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77',
    license: '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903',
    readme: 'a636a7183c58006351acbaf35303c0ed85c6e1320fd4e80de453ba6157de6311',
  },
};

/** Which build goes with which Rust target. The Linux builds are static, so they suit musl too. */
const PLATFORMS = {
  'aarch64-apple-darwin': 'darwin-arm64',
  'x86_64-apple-darwin': 'darwin-x64',
  'aarch64-unknown-linux-gnu': 'linux-arm64',
  'aarch64-unknown-linux-musl': 'linux-arm64',
  'x86_64-unknown-linux-gnu': 'linux-x64',
  'x86_64-unknown-linux-musl': 'linux-x64',
  'x86_64-pc-windows-msvc': 'win32-x64',
  'x86_64-pc-windows-gnu': 'win32-x64',
};

const CUSTOM_NOTICE = `This copy of Silverload bundles an FFmpeg executable that was supplied by whoever built it.
FFmpeg is free software, licensed under the LGPL or the GPL depending on how it was built.
See https://ffmpeg.org/legal.html for what that means, and ask the distributor of this copy
for the corresponding source code.
`;

const binariesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', 'binaries');

function parseArgs(args) {
  const options = { target: undefined, force: false, printPath: false };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--force') options.force = true;
    else if (arg === '--print-path') options.printPath = true;
    else if (arg === '--target') options.target = args[++index];
    else if (arg.startsWith('--target=')) options.target = arg.slice('--target='.length);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function hostTriple() {
  try {
    const host = /^host: (.+)$/m.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))?.[1];
    if (host) return host.trim();
  } catch {
    // Reported below.
  }
  throw new Error('Could not ask rustc which target to fetch FFmpeg for. Pass --target <triple>.');
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

async function download(name, expected) {
  const url = `${BASE_URL}/${name}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Downloading ${url} failed: ${response.status} ${response.statusText}`);
  const data = Buffer.from(await response.arrayBuffer());
  const actual = sha256(data);
  if (actual !== expected) {
    throw new Error(`${url} is not the file that was expected.\n  expected sha256 ${expected}\n  received sha256 ${actual}`);
  }
  return data;
}

/** Writes through a temporary file, so that an interrupted run leaves no half-written binary. */
async function write(file, data, mode) {
  const partial = `${file}.part`;
  await writeFile(partial, data);
  if (mode) await chmod(partial, mode);
  await rename(partial, file);
}

async function readIfExists(file) {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  // Progress goes to the standard error when the standard output is reserved for the path.
  const log = options.printPath ? console.error : console.log;
  const target = options.target ?? process.env.TAURI_ENV_TARGET_TRIPLE ?? hostTriple();
  const output = path.join(binariesDir, `${SIDECAR}-${target}${target.includes('windows') ? '.exe' : ''}`);
  // Remembers what the binary was made from, so that the work is only done once.
  const stampFile = path.join(binariesDir, `.${SIDECAR}-${target}.stamp`);
  // The licence files have one name for all targets, so they need a stamp of their own.
  const licenseFile = path.join(binariesDir, 'ffmpeg-LICENSE.txt');
  const readmeFile = path.join(binariesDir, 'ffmpeg-README.txt');
  const noticeStampFile = path.join(binariesDir, '.ffmpeg-notice.stamp');
  const relative = path.relative(process.cwd(), output);

  await mkdir(binariesDir, { recursive: true });

  const custom = process.env.FFMPEG_BIN;
  let stamp;
  if (custom) {
    const { size, mtimeMs } = await stat(custom).catch(() => {
      throw new Error(`FFMPEG_BIN points at ${custom}, which does not exist.`);
    });
    stamp = `custom ${path.resolve(custom)} ${size} ${mtimeMs} ${process.env.FFMPEG_LICENSE ?? ''}`;
  } else {
    const platform = PLATFORMS[target];
    if (!platform) {
      const known = Object.keys(PLATFORMS).join('\n  ');
      throw new Error(
        `There is no prebuilt FFmpeg for ${target}. Either build for one of\n  ${known}\n` +
          'or set FFMPEG_BIN to an FFmpeg binary for that target.'
      );
    }
    stamp = `ffmpeg-static ${RELEASE} ${platform} ${BUILDS[platform].binary}`;
  }

  const upToDate =
    (await readIfExists(stampFile)) === stamp &&
    (await readIfExists(noticeStampFile)) === stamp &&
    [output, licenseFile, readmeFile].every(existsSync);
  if (upToDate && !options.force) {
    log(`FFmpeg for ${target} is already in place: ${relative}`);
    if (options.printPath) console.log(output);
    return;
  }

  if (custom) {
    await copyFile(custom, `${output}.part`);
    await chmod(`${output}.part`, 0o755);
    await rename(`${output}.part`, output);
    const license = process.env.FFMPEG_LICENSE;
    await write(licenseFile, license ? await readFile(license) : CUSTOM_NOTICE);
    await write(readmeFile, CUSTOM_NOTICE);
    log(`Copied ${custom} to ${relative}`);
  } else {
    const platform = PLATFORMS[target];
    const digests = BUILDS[platform];
    log(`Downloading FFmpeg for ${target} (ffmpeg-static ${RELEASE})…`);
    const [archive, license, readme] = await Promise.all([
      download(`ffmpeg-${platform}.gz`, digests.binary),
      download(`${platform}.LICENSE`, digests.license),
      download(`${platform}.README`, digests.readme),
    ]);
    await write(output, gunzipSync(archive), 0o755);
    await write(licenseFile, license);
    await write(readmeFile, readme);
    log(`Saved ${relative} (${(archive.length / 1024 / 1024).toFixed(1)} MB download, checksum verified)`);
  }

  await writeFile(stampFile, stamp);
  await writeFile(noticeStampFile, stamp);
  if (options.printPath) console.log(output);
}

main().catch((error) => {
  console.error(`fetch-ffmpeg: ${error.message}`);
  process.exitCode = 1;
});
