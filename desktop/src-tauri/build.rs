fn main() {
    // Quarc Store single sign-on commands are listed here and allowed in
    // capabilities/default.json (Quarc_Store/sso-kit/README.md).
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&["quarc_sso_peek", "quarc_sso_sync", "quarc_sso_open_store"]),
        ),
    )
    .expect("failed to run tauri-build");
}
