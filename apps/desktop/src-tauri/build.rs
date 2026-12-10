// SPDX-License-Identifier: AGPL-3.0-only
// The app's commands under the ACL (capabilities/): the splash may start the agent and ask why it stopped; the
// page (a remote origin to Tauri, http://127.0.0.1:<port>) may use the bridge, nothing else. With an app manifest,
// a command no capability names is refused.
fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["start", "why", "bridge"])),
    )
    .expect("tauri-build");
}
