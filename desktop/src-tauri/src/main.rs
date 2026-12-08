#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::Mutex;

use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager};
use tauri_plugin_fs::FsExt;

// Quarc Store single sign-on (see Quarc_Store/sso-kit/README.md).
mod quarc_sso;
mod quarc_sso_shared;

// The optional tooth finder for CT scans (teeth-ai/).
mod teeth;

// "Open with Voxa": files double-clicked, chosen with "Open with…", dropped on the app's icon or given on
// the command line. Each file is added to the fs plugin's scope (just that file) and the page is told with
// `window.__voxaOpenFiles` + a 'voxa-open-files' event (frontend/src/lib/openWith.js).
//   Windows: the files arrive as arguments — of this process, or of a second launch, which the
//            single-instance plugin forwards here.
//   macOS:   the system sends an "open" event to the running app (RunEvent::Opened).

/// Paths not yet told to the page, and whether the page is loaded (before that nobody is listening).
#[derive(Default)]
struct Queue {
    paths: Vec<String>,
    page_ready: bool,
}

struct Pending(Mutex<Queue>);

/// A command-line argument that names a file: a plain path or a file:// URL.
fn file_from_arg(arg: &str) -> Option<PathBuf> {
    if arg.starts_with('-') {
        return None;
    }
    let path = match url::Url::parse(arg) {
        Ok(u) if u.scheme() == "file" => u.to_file_path().ok()?,
        _ => PathBuf::from(arg),
    };
    path.is_file().then_some(path)
}

fn files_from_args<I: IntoIterator<Item = String>>(args: I) -> Vec<PathBuf> {
    args.into_iter().skip(1).filter_map(|a| file_from_arg(&a)).collect()
}

/// Tells the page about whatever is waiting, if it can hear it. Otherwise it waits for the page load.
fn flush(app: &AppHandle) {
    let paths = {
        let pending = app.state::<Pending>();
        let mut queue = pending.0.lock().unwrap();
        if !queue.page_ready || queue.paths.is_empty() {
            return;
        }
        std::mem::take(&mut queue.paths)
    };
    if let (Some(window), Ok(json)) = (app.get_webview_window("main"), serde_json::to_string(&paths)) {
        let _ = window.eval(&format!(
            "window.__voxaOpenFiles=(window.__voxaOpenFiles||[]).concat({json});window.dispatchEvent(new Event('voxa-open-files'));"
        ));
    }
}

fn open_files(app: &AppHandle, paths: Vec<PathBuf>) {
    let paths: Vec<PathBuf> = paths.into_iter().filter(|p| p.is_file()).collect();
    if paths.is_empty() {
        return;
    }
    for path in &paths {
        // The page may read this file (and no other one it was not given).
        let _ = app.fs_scope().allow_file(path);
    }
    app.state::<Pending>()
        .0
        .lock()
        .unwrap()
        .paths
        .extend(paths.iter().map(|p| p.to_string_lossy().into_owned()));
    flush(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn main() {
    let app = tauri::Builder::default()
        // First, as the plugin requires: a second launch ends here and its arguments come to us.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            open_files(app, files_from_args(args));
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .invoke_handler(tauri::generate_handler![
            quarc_sso::quarc_sso_peek,
            quarc_sso::quarc_sso_sync,
            quarc_sso::quarc_sso_open_store,
            teeth::teeth_status,
            teeth::teeth_install,
            teeth::teeth_cancel,
            teeth::teeth_remove,
            teeth::teeth_run
        ])
        .manage(teeth::Job::default())
        .manage(Pending(Mutex::new(Queue::default())))
        .on_page_load(|webview, payload| {
            if webview.label() != "main" {
                return;
            }
            let app = webview.app_handle();
            match payload.event() {
                PageLoadEvent::Started => app.state::<Pending>().0.lock().unwrap().page_ready = false,
                PageLoadEvent::Finished => {
                    app.state::<Pending>().0.lock().unwrap().page_ready = true;
                    flush(app);
                }
            }
        })
        .setup(|app| {
            teeth::sweep(app.handle());
            open_files(app.handle(), files_from_args(std::env::args()));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Voxa");

    app.run(|app, event| {
        #[cfg(target_os = "macos")]
        {
            if let tauri::RunEvent::Opened { urls } = event {
                open_files(app, urls.iter().filter_map(|u| u.to_file_path().ok()).collect());
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (app, event);
        }
    });
}
