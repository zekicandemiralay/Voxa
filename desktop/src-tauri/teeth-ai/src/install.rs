//! Downloading, checking and unpacking. Everything is prepared in a folder beside the
//! final one and renamed into place at the end, so a half-done install never counts.

use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use sha2::{Digest, Sha256};

use crate::pack::{self, Download};
use crate::Error;

const MARKER: &str = "installed.txt";
/// A connection that sends nothing for this long is given up.
const SILENCE: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Stage {
    Downloading,
    Unpacking,
}

fn disk(err: io::Error) -> Error {
    Error::new("disk", err)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn staging(dir: &Path) -> PathBuf {
    let mut name = dir.file_name().unwrap_or_default().to_os_string();
    name.push(".part");
    dir.with_file_name(name)
}

pub fn is_installed(dir: &Path) -> bool {
    let Some(engine) = pack::ENGINE else { return false };
    fs::read_to_string(dir.join(MARKER)).is_ok_and(|id| id == pack::PACK_ID)
        && dir.join(engine.file).is_file()
        && dir.join(pack::GRAPH_FILE).is_file()
        && fs::metadata(dir.join(pack::WEIGHTS_FILE)).is_ok_and(|m| m.len() == pack::WEIGHTS_BYTES)
}

pub fn size_of(dir: &Path) -> u64 {
    fs::read_dir(dir).map_or(0, |list| list.flatten().filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum())
}

/// Deletes what an install puts in the folder, each file on its own: one that is in use
/// must not keep the others. The folder goes too if nothing is left in it.
fn delete_files(dir: &Path) {
    let engine = pack::ENGINE.map(|e| e.file);
    for name in [Some(pack::WEIGHTS_FILE), Some(pack::GRAPH_FILE), engine].into_iter().flatten() {
        let _ = fs::remove_file(dir.join(name));
    }
    let _ = fs::remove_dir(dir);
}

pub fn remove(dir: &Path) -> Result<(), Error> {
    // The marker first: whatever else stays behind, it no longer counts as installed.
    // (Windows will not delete the engine while this run of the app has it loaded.)
    let marker = dir.join(MARKER);
    if marker.exists() {
        fs::remove_file(marker).map_err(disk)?;
    }
    let _ = fs::remove_dir_all(staging(dir));
    delete_files(dir);
    Ok(())
}

/// Deletes what could not be deleted earlier: the engine a removal had to leave because
/// it was loaded, and a download that was cut off by the app closing. For the start of
/// the app, before anything is loaded or downloading.
pub fn sweep(dir: &Path) {
    let _ = fs::remove_dir_all(staging(dir));
    if !dir.join(MARKER).exists() {
        delete_files(dir);
    }
}

/// `progress(stage, bytes so far, bytes in all)`.
pub async fn install(
    dir: &Path,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(Stage, u64, u64) + Send),
) -> Result<(), Error> {
    let Some(engine) = pack::ENGINE else {
        return Err(Error::new("unsupported", "no engine for this computer"));
    };
    if is_installed(dir) {
        return Ok(());
    }
    let work = staging(dir);
    let _ = fs::remove_dir_all(&work);
    fs::create_dir_all(&work).map_err(disk)?;
    let result = prepare(&work, &engine, cancel, progress).await;
    if result.is_err() {
        let _ = fs::remove_dir_all(&work);
        return result;
    }
    delete_files(dir);
    if dir.exists() {
        // Something there is still in use: move the new files in one by one.
        for entry in fs::read_dir(&work).map_err(disk)?.flatten() {
            let target = dir.join(entry.file_name());
            if fs::rename(entry.path(), &target).is_err() && !target.is_file() {
                return Err(Error::new("disk", "an old copy is in use: restart Voxa and try again"));
            }
        }
        let _ = fs::remove_dir_all(&work);
    } else {
        fs::rename(&work, dir).map_err(disk)?;
    }
    fs::write(dir.join(MARKER), pack::PACK_ID).map_err(disk)
}

async fn prepare(
    work: &Path,
    engine: &pack::Engine,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(Stage, u64, u64) + Send),
) -> Result<(), Error> {
    let client = reqwest::Client::builder()
        .user_agent("Voxa")
        .connect_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| Error::new("network", e))?;
    let total = engine.download.bytes + pack::MODEL.bytes;

    // The engine first: it is the smaller one, and a computer that cannot have it learns soon.
    let engine_archive = work.join("engine.download");
    fetch(&client, &engine.download, &engine_archive, cancel, &mut |n| progress(Stage::Downloading, n, total)).await?;
    let model_archive = work.join("model.download");
    let before = engine.download.bytes;
    fetch(&client, &pack::MODEL, &model_archive, cancel, &mut |n| progress(Stage::Downloading, before + n, total)).await?;

    progress(Stage::Unpacking, 0, total);
    take_library(&engine_archive, engine.member, &work.join(engine.file))?;
    fs::remove_file(&engine_archive).map_err(disk)?;
    check_cancel(cancel)?;
    let checkpoint = work.join("checkpoint.download");
    take_from_zip(&model_archive, pack::CHECKPOINT, &checkpoint)?;
    fs::remove_file(&model_archive).map_err(disk)?;
    check_cancel(cancel)?;
    assemble(&checkpoint, pack::PARTS, &work.join(pack::WEIGHTS_FILE), pack::WEIGHTS_SHA256)?;
    fs::remove_file(&checkpoint).map_err(disk)?;
    fs::write(work.join(pack::GRAPH_FILE), pack::GRAPH).map_err(disk)
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), Error> {
    if cancel.load(Ordering::Relaxed) {
        Err(Error::cancelled())
    } else {
        Ok(())
    }
}

async fn fetch(
    client: &reqwest::Client,
    download: &Download,
    to: &Path,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(u64) + Send),
) -> Result<(), Error> {
    let network = |e: reqwest::Error| Error::new("network", e);
    let silent = |_| Error::new("network", "the server stopped answering");
    let mut response = tokio::time::timeout(SILENCE, client.get(download.url).send())
        .await
        .map_err(silent)?
        .map_err(network)?
        .error_for_status()
        .map_err(network)?;
    let mut file = BufWriter::new(File::create(to).map_err(disk)?);
    let mut hash = Sha256::new();
    let mut done = 0u64;
    let mut reported = 0u64;
    loop {
        check_cancel(cancel)?;
        let chunk = tokio::time::timeout(SILENCE, response.chunk()).await.map_err(silent)?.map_err(network)?;
        let Some(chunk) = chunk else { break };
        done += chunk.len() as u64;
        if done > download.bytes {
            return Err(Error::new("corrupt", "the download is longer than expected"));
        }
        hash.update(&chunk);
        file.write_all(&chunk).map_err(disk)?;
        if done - reported >= 1 << 20 || done == download.bytes {
            reported = done;
            progress(done);
        }
    }
    file.flush().map_err(disk)?;
    if done != download.bytes || hex(&hash.finalize()) != download.sha256 {
        return Err(Error::new("corrupt", "the download does not match what was expected"));
    }
    Ok(())
}

/// Copies the one file of a zip whose name ends with `suffix`.
fn take_from_zip(archive: &Path, suffix: &str, to: &Path) -> Result<(), Error> {
    let corrupt = |e: zip::result::ZipError| Error::new("corrupt", e);
    let mut zip = zip::ZipArchive::new(BufReader::new(File::open(archive).map_err(disk)?)).map_err(corrupt)?;
    let name = zip
        .file_names()
        .filter_map(Result::ok)
        .find(|n| n.ends_with(suffix))
        .map(|n| n.into_owned())
        .ok_or_else(|| Error::new("corrupt", format!("{suffix} is not in the archive")))?;
    let mut entry = zip.by_name(&name).map_err(corrupt)?;
    let mut file = File::create(to).map_err(disk)?;
    io::copy(&mut entry, &mut file).map_err(disk)?;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn take_library(archive: &Path, member: &str, to: &Path) -> Result<(), Error> {
    take_from_zip(archive, member, to)
}

#[cfg(target_os = "macos")]
fn take_library(archive: &Path, member: &str, to: &Path) -> Result<(), Error> {
    let file = BufReader::new(File::open(archive).map_err(disk)?);
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(file));
    for entry in tar.entries().map_err(disk)? {
        let mut entry = entry.map_err(disk)?;
        let matches = entry.header().entry_type().is_file()
            && entry.path().map_err(disk)?.to_string_lossy().ends_with(member);
        if matches {
            let mut out = File::create(to).map_err(disk)?;
            io::copy(&mut entry, &mut out).map_err(disk)?;
            return Ok(());
        }
    }
    Err(Error::new("corrupt", format!("{member} is not in the archive")))
}

/// Puts the weights file together from the raw tensors of the checkpoint (itself a zip).
/// The checkpoint's Python parts are never read.
fn assemble(checkpoint: &Path, parts: &str, to: &Path, sha256: &str) -> Result<(), Error> {
    let corrupt = |e: &dyn std::fmt::Display| Error::new("corrupt", e.to_string());
    let file = BufReader::new(File::open(checkpoint).map_err(disk)?);
    let mut zip = zip::ZipArchive::new(file).map_err(|e| corrupt(&e))?;
    let mut out = BufWriter::new(File::create(to).map_err(disk)?);
    let mut hash = Sha256::new();
    let mut buffer = Vec::new();
    for line in parts.lines().filter(|l| !l.is_empty()) {
        let (name, length) = line.split_once('\t').ok_or_else(|| corrupt(&"bad table"))?;
        let length: u64 = length.trim().parse().map_err(|e: std::num::ParseIntError| corrupt(&e))?;
        let mut entry = zip.by_name(name).map_err(|e| corrupt(&e))?;
        if entry.size() != length {
            return Err(corrupt(&format!("{name} has the wrong size")));
        }
        buffer.clear();
        entry.read_to_end(&mut buffer).map_err(disk)?;
        hash.update(&buffer);
        out.write_all(&buffer).map_err(disk)?;
    }
    out.flush().map_err(disk)?;
    if hex(&hash.finalize()) != sha256 {
        return Err(corrupt(&"the weights do not match what was expected"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("voxa-teeth-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn zip_of(path: &Path, files: &[(&str, &[u8])]) {
        let mut zip = zip::ZipWriter::new(File::create(path).unwrap());
        let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, data) in files {
            zip.start_file(*name, options).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn puts_the_weights_together_in_the_order_of_the_table() {
        let dir = temp("assemble");
        let checkpoint = dir.join("c.pth");
        zip_of(&checkpoint, &[("a/data/0", b"first"), ("a/data/1", b"second"), ("a/data.pkl", b"never read")]);
        let want = hex(&Sha256::digest(b"secondfirst"));
        let out = dir.join("w");
        assemble(&checkpoint, "a/data/1\t6\na/data/0\t5\n", &out, &want).unwrap();
        assert_eq!(fs::read(&out).unwrap(), b"secondfirst");
        assert_eq!(assemble(&checkpoint, "a/data/0\t5\n", &out, &want).unwrap_err().code, "corrupt");
        assert_eq!(assemble(&checkpoint, "a/data/0\t4\n", &out, &want).unwrap_err().code, "corrupt");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_table_adds_up_to_the_weights_file() {
        let total: u64 = pack::PARTS.lines().map(|l| l.split_once('\t').unwrap().1.parse::<u64>().unwrap()).sum();
        assert_eq!(total, pack::WEIGHTS_BYTES);
        for download in [Some(pack::MODEL), pack::ENGINE.map(|e| e.download)].into_iter().flatten() {
            assert_eq!(download.sha256.len(), 64, "{}", download.url);
        }
        assert_eq!(pack::WEIGHTS_SHA256.len(), 64);
    }

    #[test]
    fn the_next_start_clears_what_was_left_behind() {
        let Some(engine) = pack::ENGINE else { return };
        let dir = temp("sweep");
        let part = staging(&dir);
        fs::create_dir_all(&part).unwrap();
        fs::write(dir.join(engine.file), b"engine").unwrap();
        fs::write(dir.join(pack::GRAPH_FILE), b"graph").unwrap();

        // Something installed is left alone.
        fs::write(dir.join(MARKER), pack::PACK_ID).unwrap();
        sweep(&dir);
        assert!(dir.join(engine.file).exists() && !part.exists());

        fs::remove_file(dir.join(MARKER)).unwrap();
        sweep(&dir);
        assert!(!dir.exists());
    }

    #[cfg(windows)]
    #[test]
    fn a_file_in_use_does_not_keep_the_others() {
        use std::os::windows::fs::OpenOptionsExt;
        let engine = pack::ENGINE.unwrap();
        let dir = temp("in-use");
        for name in [MARKER, pack::WEIGHTS_FILE, pack::GRAPH_FILE, engine.file] {
            fs::write(dir.join(name), b"x").unwrap();
        }
        // Shared with nobody, like a library that is loaded.
        let held = fs::OpenOptions::new().read(true).share_mode(0).open(dir.join(engine.file)).unwrap();
        remove(&dir).unwrap();
        let left: Vec<_> = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, [engine.file]);
        drop(held);
        sweep(&dir);
        assert!(!dir.exists());
    }

    #[test]
    fn an_empty_or_half_made_folder_does_not_count_as_installed() {
        let dir = temp("status");
        assert!(!is_installed(&dir));
        fs::write(dir.join(MARKER), pack::PACK_ID).unwrap();
        assert!(!is_installed(&dir));
        remove(&dir).unwrap();
        assert!(!dir.exists());
    }
}
