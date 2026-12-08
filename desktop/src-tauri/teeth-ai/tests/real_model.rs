//! The real thing: downloads the model and the engine (about 250-310 MB) and runs one
//! block. Not part of an ordinary test run:
//!
//!   cargo test -p voxa-teeth --release -- --ignored --nocapture
//!
//! Set VOXA_TEETH_DIR to keep the download for the next time.

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

#[tokio::test]
#[ignore = "downloads about 300 MB"]
async fn downloads_checks_and_runs() {
    let kept = std::env::var_os("VOXA_TEETH_DIR").map(PathBuf::from);
    let dir = kept.clone().unwrap_or_else(|| std::env::temp_dir().join(format!("voxa-teeth-real-{}", std::process::id())));
    let never = AtomicBool::new(false);
    assert!(voxa_teeth::supported(), "no engine for this computer");

    let started = Instant::now();
    voxa_teeth::install(&dir, &never, &mut |_, _, _| {}).await.expect("install");
    let status = voxa_teeth::status(&dir);
    assert!(status.installed);
    println!("installed in {:.0?}: {} MB", started.elapsed(), status.installed_bytes / 1_000_000);

    // A soft box with a dense one inside: no teeth, but a full pass through the network.
    let dims = [64, 160, 160];
    let mut image = vec![-1000f32; 64 * 160 * 160];
    for z in 10..54 {
        for y in 30..130 {
            for x in 30..130 {
                image[(z * 160 + y) * 160 + x] = if (60..100).contains(&x) && (60..100).contains(&y) { 2000.0 } else { 50.0 };
            }
        }
    }
    let started = Instant::now();
    let mut blocks = (0, 0);
    let first = voxa_teeth::run(&dir, &image, dims, &never, &mut |a, b| blocks = (a, b)).expect("run");
    println!("one block in {:.0?}", started.elapsed());
    assert_eq!(first.len(), image.len() * 4);
    assert_eq!(blocks, (1, 1));
    // Teeth are numbered 1..=32, then bridge, crown, implant.
    assert!(first.chunks_exact(4).all(|v| v[0] <= 35 && v[2] <= 35));
    let again = voxa_teeth::run(&dir, &image, dims, &never, &mut |_, _| {}).expect("run again");
    assert_eq!(first, again);

    if kept.is_none() {
        voxa_teeth::remove(&dir).expect("remove");
    }
}
