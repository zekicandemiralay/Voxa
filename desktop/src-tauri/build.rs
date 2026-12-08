fn main() {
    // The app's own commands are listed here and allowed in capabilities/default.json:
    // Quarc Store single sign-on (Quarc_Store/sso-kit/README.md) and the tooth finder.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
        "quarc_sso_peek",
        "quarc_sso_sync",
        "quarc_sso_open_store",
        "teeth_status",
        "teeth_install",
        "teeth_cancel",
        "teeth_remove",
        "teeth_run",
    ])))
    .expect("failed to run tauri-build");
}
