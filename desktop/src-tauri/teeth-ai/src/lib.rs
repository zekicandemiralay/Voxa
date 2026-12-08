//! The optional tooth finder.
//!
//! Nothing of it is part of the app until the person asks for it. [`install`] then
//! fetches two things, each checked against a fixed SHA-256:
//!   - the trained network's weights, from its authors' own release (TotalSegmentator,
//!     task "teeth"), of which only the raw numbers are copied out;
//!   - the engine that runs it, Microsoft's official ONNX Runtime library.
//! The shape of the network (model/teeth.onnx, no weights in it) is part of the app.
//! [`run`] works entirely on this computer.

mod engine;
mod infer;
mod install;
mod pack;

use std::fmt;
use std::path::Path;
use std::sync::atomic::AtomicBool;

pub use install::{install, sweep, Stage};
pub use pack::{download_bytes, supported, PACK_ID};

/// Why something did not work. `code` is what the interface translates.
#[derive(Debug)]
pub struct Error {
    pub code: &'static str,
    pub detail: String,
}

impl Error {
    pub(crate) fn new(code: &'static str, detail: impl fmt::Display) -> Self {
        Error { code, detail: detail.to_string() }
    }
    pub(crate) fn cancelled() -> Self {
        Error::new("cancelled", "stopped")
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.detail)
    }
}

pub struct Status {
    pub supported: bool,
    pub installed: bool,
    /// What the installed files take on disk.
    pub installed_bytes: u64,
}

pub fn status(dir: &Path) -> Status {
    let installed = install::is_installed(dir);
    Status {
        supported: supported(),
        installed,
        installed_bytes: if installed { install::size_of(dir) } else { 0 },
    }
}

pub fn remove(dir: &Path) -> Result<(), Error> {
    install::remove(dir)
}

/// Runs the network on a scan resampled to 0.5 mm voxels.
///
/// `image[(z * height + y) * width + x]` with `dims = [depth, height, width]`, the axes
/// running towards the patient's head, front and right. Values are the scan's own.
///
/// Returns four bytes per voxel: `[thing, share, thing, share]`, the two likeliest
/// things there. A thing is a tooth, 1..=32 in FDI order (11..18, 21..28, 31..38,
/// 41..48), or 33 bridge, 34 crown, 35 implant; 0 is none. `share` is how strongly the
/// voxel is that thing against the best other answer, 0..=255, with 128 and up meaning
/// the network picks it.
pub fn run(
    dir: &Path,
    image: &[f32],
    dims: [usize; 3],
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(usize, usize),
) -> Result<Vec<u8>, Error> {
    if !install::is_installed(dir) {
        return Err(Error::new("not-installed", "the tooth finder is not installed"));
    }
    infer::check_size(image, dims)?;
    let mut network = engine::Network::load(dir)?;
    infer::infer(&mut network, image, dims, cancel, progress)
}
