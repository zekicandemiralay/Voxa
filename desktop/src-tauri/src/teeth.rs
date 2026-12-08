//! The optional tooth finder (teeth-ai/) as commands for the page: what this computer
//! has, downloading it when the person asks, removing it, and running it on a region of
//! a CT. Nothing here reaches the network except `teeth_install`.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State};

/// The one download or run that may be under way, and the flag that stops it.
#[derive(Default)]
pub struct Job(Mutex<Option<Arc<AtomicBool>>>);

impl Job {
    fn current(&self) -> std::sync::MutexGuard<'_, Option<Arc<AtomicBool>>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn start(&self) -> Result<Running<'_>, Failure> {
        let mut current = self.current();
        if current.is_some() {
            return Err(Failure::new("busy", "the tooth finder is already at work"));
        }
        let cancel = Arc::new(AtomicBool::new(false));
        *current = Some(cancel.clone());
        Ok(Running { job: self, cancel })
    }
}

/// Frees the place again, however the work ends.
struct Running<'a> {
    job: &'a Job,
    cancel: Arc<AtomicBool>,
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        *self.job.current() = None;
    }
}

/// `code` is what the interface translates; `detail` is for a bug report.
#[derive(Serialize)]
pub struct Failure {
    code: &'static str,
    detail: String,
}

impl Failure {
    fn new(code: &'static str, detail: impl std::fmt::Display) -> Self {
        Failure { code, detail: detail.to_string() }
    }
}

impl From<voxa_teeth::Error> for Failure {
    fn from(e: voxa_teeth::Error) -> Self {
        Failure::new(e.code, e.detail)
    }
}

#[derive(Serialize, Clone)]
struct Progress {
    phase: &'static str,
    done: u64,
    total: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    supported: bool,
    installed: bool,
    installed_bytes: u64,
    download_bytes: u64,
    /// This computer; 0 where it could not be read.
    memory_bytes: u64,
    free_bytes: u64,
    cores: usize,
    busy: bool,
}

fn folder(app: &AppHandle) -> Result<PathBuf, Failure> {
    // For trying a development build without touching the installed app's files.
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("VOXA_TEETH_DIR") {
        return Ok(dir.into());
    }
    app.path()
        .app_local_data_dir()
        .map(|dir| dir.join("teeth-ai"))
        .map_err(|e| Failure::new("disk", e))
}

/// At the start of the app: clears away what an earlier run could not.
pub fn sweep(app: &AppHandle) {
    if let Ok(dir) = folder(app) {
        voxa_teeth::sweep(&dir);
    }
}

fn tell(app: &AppHandle, phase: &'static str, done: u64, total: u64) {
    let _ = app.emit("teeth-progress", Progress { phase, done, total });
}

#[tauri::command]
pub async fn teeth_status(app: AppHandle, job: State<'_, Job>) -> Result<Info, Failure> {
    let dir = folder(&app)?;
    let status = voxa_teeth::status(&dir);
    Ok(Info {
        supported: status.supported,
        installed: status.installed,
        installed_bytes: status.installed_bytes,
        download_bytes: voxa_teeth::download_bytes(),
        memory_bytes: computer::memory_bytes(),
        free_bytes: computer::free_bytes(&dir),
        cores: std::thread::available_parallelism().map_or(0, |n| n.get()),
        busy: job.current().is_some(),
    })
}

#[tauri::command]
pub async fn teeth_install(app: AppHandle, job: State<'_, Job>) -> Result<(), Failure> {
    let running = job.start()?;
    let dir = folder(&app)?;
    voxa_teeth::install(&dir, &running.cancel, &mut |stage, done, total| {
        let phase = match stage {
            voxa_teeth::Stage::Downloading => "download",
            voxa_teeth::Stage::Unpacking => "unpack",
        };
        tell(&app, phase, done, total);
    })
    .await?;
    Ok(())
}

#[tauri::command]
pub fn teeth_cancel(job: State<'_, Job>) {
    if let Some(cancel) = job.current().as_ref() {
        cancel.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
pub async fn teeth_remove(app: AppHandle, job: State<'_, Job>) -> Result<(), Failure> {
    let _running = job.start()?;
    voxa_teeth::remove(&folder(&app)?)?;
    Ok(())
}

/// The body is the region as little-endian 32-bit floats, the `x-dims` header
/// "depth,height,width" (see `voxa_teeth::run`). Answers with its bytes.
#[tauri::command]
pub async fn teeth_run(app: AppHandle, job: State<'_, Job>, request: Request<'_>) -> Result<Response, Failure> {
    // First of all, so that a "stop" that follows at once finds the run it means.
    let running = job.start()?;
    let broken = || Failure::new("failed", "the region did not arrive whole");
    let InvokeBody::Raw(body) = request.body() else { return Err(broken()) };
    let dims: Vec<usize> = request
        .headers()
        .get("x-dims")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(broken)?
        .split(',')
        .map(|n| n.parse().map_err(|_| broken()))
        .collect::<Result<_, _>>()?;
    let dims: [usize; 3] = dims.try_into().map_err(|_| broken())?;
    let voxels = dims.iter().try_fold(1usize, |a, &n| a.checked_mul(n)).ok_or_else(broken)?;
    if voxels.checked_mul(4) != Some(body.len()) {
        return Err(broken());
    }
    let image: Vec<f32> = body.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();

    let dir = folder(&app)?;
    let cancel = running.cancel.clone();
    let handle = app.clone();
    let answer = tauri::async_runtime::spawn_blocking(move || {
        voxa_teeth::run(&dir, &image, dims, &cancel, &mut |done, total| tell(&handle, "run", done as u64, total as u64))
    })
    .await
    .map_err(|e| Failure::new("failed", e))??;
    Ok(Response::new(answer))
}

/// Memory and free disk space, to compare with what the tooth finder needs.
mod computer {
    use super::Path;

    fn existing(dir: &Path) -> Option<&Path> {
        dir.ancestors().find(|p| p.exists())
    }

    #[cfg(windows)]
    pub fn memory_bytes() -> u64 {
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if unsafe { GlobalMemoryStatusEx(&mut status) } == 0 {
            return 0;
        }
        status.ullTotalPhys
    }

    #[cfg(windows)]
    pub fn free_bytes(dir: &Path) -> u64 {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let Some(dir) = existing(dir) else { return 0 };
        let wide: Vec<u16> = dir.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut free = 0u64;
        let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
        if ok == 0 {
            return 0;
        }
        free
    }

    #[cfg(target_os = "macos")]
    pub fn memory_bytes() -> u64 {
        let mut value = 0u64;
        let mut size = std::mem::size_of::<u64>();
        let ok = unsafe {
            libc::sysctlbyname(
                c"hw.memsize".as_ptr(),
                (&mut value as *mut u64).cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            )
        };
        if ok == 0 { value } else { 0 }
    }

    #[cfg(target_os = "macos")]
    pub fn free_bytes(dir: &Path) -> u64 {
        use std::os::unix::ffi::OsStrExt;
        let Some(dir) = existing(dir) else { return 0 };
        let Ok(path) = std::ffi::CString::new(dir.as_os_str().as_bytes()) else { return 0 };
        let mut stats: libc::statvfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statvfs(path.as_ptr(), &mut stats) } != 0 {
            return 0;
        }
        u64::from(stats.f_bavail) * stats.f_frsize as u64
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    pub fn memory_bytes() -> u64 {
        0
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    pub fn free_bytes(dir: &Path) -> u64 {
        let _ = existing(dir);
        0
    }
}
