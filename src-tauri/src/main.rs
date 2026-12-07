#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;
use std::fs;
use std::io::Read;
use std::collections::HashMap;
use zip::ZipArchive;
use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SystemSnapshot {
    operating_system: String,
    architecture: String,
    macos_version: String,
    cpu_threads: String,
    memory_gb: String,
    disk_summary: String,
}

fn fixed_command(program: &str, args: &[&str]) -> Result<String, String> {
    let output = Command::new(program)
        .args(args)
        .output()
        .map_err(|error| format!("Could not read system information: {error}"))?;
    if !output.status.success() {
        return Err("A system information request was unsuccessful.".to_string());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[tauri::command]
fn system_status() -> Result<SystemSnapshot, String> {
    #[cfg(target_os = "macos")]
    {
        let version = fixed_command("/usr/bin/sw_vers", &["-productVersion"])?;
        let threads = fixed_command("/usr/sbin/sysctl", &["-n", "hw.ncpu"])
            .unwrap_or_else(|_| "Unavailable".to_string());
        let memory_bytes = fixed_command("/usr/sbin/sysctl", &["-n", "hw.memsize"])
            .unwrap_or_default()
            .parse::<u64>()
            .unwrap_or(0);
        let memory = if memory_bytes > 0 {
            format!("{:.1} GB", memory_bytes as f64 / 1_073_741_824.0)
        } else {
            "Unavailable".to_string()
        };
        let disk = fixed_command("/bin/df", &["-h", "/"])
            .ok()
            .and_then(|value| value.lines().nth(1).map(|line| line.split_whitespace().collect::<Vec<_>>().join("  ")))
            .unwrap_or_else(|| "Unavailable".to_string());

        return Ok(SystemSnapshot {
            operating_system: "macOS".to_string(),
            architecture: std::env::consts::ARCH.to_string(),
            macos_version: version,
            cpu_threads: threads,
            memory_gb: memory,
            disk_summary: disk,
        });
    }

    #[cfg(not(target_os = "macos"))]
    {
        Ok(SystemSnapshot {
            operating_system: std::env::consts::OS.to_string(),
            architecture: std::env::consts::ARCH.to_string(),
            macos_version: "Not applicable".to_string(),
            cpu_threads: std::thread::available_parallelism()
                .map(|n| n.get().to_string())
                .unwrap_or_else(|_| "Unavailable".to_string()),
            memory_gb: "Not available in this build".to_string(),
            disk_summary: "Not available in this build".to_string(),
        })
    }
}

#[tauri::command]
fn open_app(app_name: String) -> Result<String, String> {
    let app = app_name.trim();
    if app.is_empty() || app.contains('\0') {
        return Err("Enter an application name first.".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        let status = Command::new("/usr/bin/open")
            .arg("-a")
            .arg(app)
            .status()
            .map_err(|error| format!("Could not ask macOS to open that app: {error}"))?;
        if !status.success() {
            return Err(format!("macOS could not open an app named {app}. Check the app name and try again."));
        }
        return Ok(format!("Launch request sent to macOS for {app}."));
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("The app launcher in this starter build is configured for macOS.".to_string())
    }
}

fn expand_home_path(input: &str) -> Result<PathBuf, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("Enter a folder path first.".to_string());
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "Could not determine your home folder.".to_string())?;

    let expanded = if trimmed == "~" {
        home.clone()
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        home.join(rest)
    } else {
        PathBuf::from(trimmed)
    };

    let canonical = expanded
        .canonicalize()
        .map_err(|_| "That path does not exist or cannot be opened.".to_string())?;
    let canonical_home = home
        .canonicalize()
        .map_err(|_| "Could not validate your home folder.".to_string())?;

    if !canonical.starts_with(&canonical_home) {
        return Err("For safety, OperaSYNC v0.1 only opens paths inside your home folder.".to_string());
    }

    if !canonical.exists() {
        return Err("That path does not exist.".to_string());
    }
    Ok(canonical)
}

#[tauri::command]
fn open_path(path: String) -> Result<String, String> {
    let canonical = expand_home_path(&path)?;

    #[cfg(target_os = "macos")]
    {
        let status = Command::new("/usr/bin/open")
            .arg(&canonical)
            .status()
            .map_err(|error| format!("Could not open that location: {error}"))?;
        if !status.success() {
            return Err("macOS could not open that location.".to_string());
        }
        return Ok(format!("Opened {}", canonical.display()));
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = canonical;
        Err("The folder opener in this starter build is configured for macOS.".to_string())
    }
}

#[tauri::command]
fn save_debug_log(contents: String, file_name: String) -> Result<String, String> {
    const MAX_DEBUG_LOG_BYTES: usize = 2 * 1024 * 1024;
    if contents.len() > MAX_DEBUG_LOG_BYTES {
        return Err("Debug log is larger than the 2 MB safety limit. Stop recording and try a shorter capture.".to_string());
    }
    if file_name.is_empty()
        || file_name.len() > 120
        || !file_name.ends_with(".txt")
        || !file_name.chars().all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.'))
    {
        return Err("The generated debug filename was not valid.".to_string());
    }

    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "Could not determine your home folder.".to_string())?;
    let debug_directory = home.join("Documents").join("OperaSYNC").join("Debug");
    fs::create_dir_all(&debug_directory)
        .map_err(|error| format!("Could not create the OperaSYNC debug folder: {error}"))?;

    let destination = debug_directory.join(&file_name);
    fs::write(&destination, contents)
        .map_err(|error| format!("Could not write the debug file: {error}"))?;

    Ok(format!("Saved to {}", destination.display()))
}


#[derive(Deserialize)]
struct LocalUpdateManifest {
    version: String,
    #[serde(default)]
    notes: String,
    files: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalUpdateInfo {
    version: String,
    notes: String,
    file_name: String,
    files: Vec<String>,
}

const ALLOWED_UPDATE_FILES: &[&str] = &[
    "src/main.js",
    "src/style.css",
    "package.json",
    "src-tauri/src/main.rs",
    "src-tauri/Cargo.toml",
    "src-tauri/tauri.conf.json",
    "src-tauri/updater/OperaSYNCUpdater.swift",
    "src-tauri/resources/OperaSYNC-loader-HQ.mp4",
    "src-tauri/resources/OperaSYNCUpdater",
    "src-tauri/capabilities/default.json",
    ".github/workflows/release.yml",
    "scripts/build-updater-helper.mjs",
    "scripts/configure-updater.mjs",
    "scripts/bump-version.mjs",
    "scripts/publish-release.sh",
    "RELEASE-SERVER-SETUP.md",
    ".gitignore",
    "README.md",
];
const MAX_UPDATE_ARCHIVE_BYTES: u64 = 40 * 1024 * 1024;
const MAX_UPDATE_TOTAL_BYTES: u64 = 32 * 1024 * 1024;

fn parse_version(value: &str) -> Option<(u64, u64, u64)> {
    let trimmed = value.trim().trim_start_matches('v');
    let mut parts = trimmed.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    if parts.next().is_some() { return None; }
    Some((major, minor, patch))
}

fn current_version_tuple() -> (u64, u64, u64) {
    parse_version(env!("CARGO_PKG_VERSION")).unwrap_or((0, 3, 0))
}

fn downloads_directory() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "Could not determine your home folder.".to_string())?;
    Ok(home.join("Downloads"))
}

fn project_root_for_dev() -> Result<PathBuf, String> {
    if !cfg!(debug_assertions) {
        return Err("Local ZIP updates are enabled only in the development build. Packaged .app updates require signed Tauri updater releases.".to_string());
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .ok_or_else(|| "Could not locate the OperaSYNC project folder.".to_string())?
        .canonicalize()
        .map_err(|error| format!("Could not access the OperaSYNC project folder: {error}"))
}

fn read_update_package(path: &PathBuf) -> Result<(LocalUpdateManifest, HashMap<String, Vec<u8>>), String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| format!("Could not inspect update package: {error}"))?;
    if !metadata.file_type().is_file() || metadata.len() > MAX_UPDATE_ARCHIVE_BYTES {
        return Err("Update package is not a regular ZIP file or exceeds the 40 MB size limit.".to_string());
    }

    let file = fs::File::open(path).map_err(|error| format!("Could not open update package: {error}"))?;
    let mut archive = ZipArchive::new(file).map_err(|error| format!("Update package is not a valid ZIP: {error}"))?;
    let manifest: LocalUpdateManifest = {
        let mut entry = archive.by_name("operasync-update.json")
            .map_err(|_| "Update package is missing operasync-update.json.".to_string())?;
        if entry.size() > 32 * 1024 { return Err("Update manifest is too large.".to_string()); }
        let mut contents = String::new();
        entry.read_to_string(&mut contents).map_err(|error| format!("Could not read update manifest: {error}"))?;
        serde_json::from_str(&contents).map_err(|error| format!("Update manifest is invalid: {error}"))?
    };

    let package_version = parse_version(&manifest.version)
        .ok_or_else(|| "Update manifest version must use numeric X.Y.Z format.".to_string())?;
    if package_version <= current_version_tuple() {
        return Err(format!("Package version {} is not newer than the current version {}.", manifest.version, env!("CARGO_PKG_VERSION")));
    }
    let expected_prefix = format!("OperaSYNC-v{}", manifest.version);
    let file_name = path.file_name().and_then(|name| name.to_str()).unwrap_or("");
    if !file_name.starts_with(&expected_prefix) || !file_name.ends_with(".zip") {
        return Err("Package filename must begin with OperaSYNC-v followed by the same version in its manifest.".to_string());
    }
    if manifest.files.is_empty() || manifest.files.len() > ALLOWED_UPDATE_FILES.len() {
        return Err(format!("Update manifest must list between 1 and {} project files.", ALLOWED_UPDATE_FILES.len()));
    }

    let mut seen = std::collections::HashSet::new();
    let mut total_bytes = 0_u64;
    let mut files = HashMap::new();
    for relative_path in &manifest.files {
        if !ALLOWED_UPDATE_FILES.contains(&relative_path.as_str()) || !seen.insert(relative_path.clone()) {
            return Err(format!("Update contains a disallowed or duplicate path: {relative_path}"));
        }
        let mut entry = archive.by_name(relative_path)
            .map_err(|_| format!("Update package is missing declared file: {relative_path}"))?;
        if entry.is_dir() || entry.size() > MAX_UPDATE_TOTAL_BYTES {
            return Err(format!("Update entry is invalid or too large: {relative_path}"));
        }
        total_bytes = total_bytes.saturating_add(entry.size());
        if total_bytes > MAX_UPDATE_TOTAL_BYTES {
            return Err("Combined update files exceed the 32 MB safety limit.".to_string());
        }
        let mut bytes = Vec::with_capacity(entry.size() as usize);
        entry.read_to_end(&mut bytes).map_err(|error| format!("Could not read {relative_path}: {error}"))?;
        files.insert(relative_path.clone(), bytes);
    }
    Ok((manifest, files))
}

#[tauri::command]
fn find_local_update() -> Result<Option<LocalUpdateInfo>, String> {
    if !cfg!(debug_assertions) {
        return Err("Local ZIP updates are enabled only in the development build. Packaged .app updates require signed Tauri updater releases.".to_string());
    }
    let downloads = downloads_directory()?;
    let entries = match fs::read_dir(&downloads) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Could not scan Downloads: {error}")),
    };
    let mut latest: Option<((u64, u64, u64), LocalUpdateInfo)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = path.file_name().and_then(|value| value.to_str()).unwrap_or("");
        let Ok(metadata) = fs::symlink_metadata(&path) else { continue; };
        if !name.starts_with("OperaSYNC-v") || !name.ends_with(".zip") || !metadata.file_type().is_file() { continue; }
        let Ok((manifest, _)) = read_update_package(&path) else { continue; };
        let Some(version) = parse_version(&manifest.version) else { continue; };
        let info = LocalUpdateInfo {
            version: manifest.version,
            notes: manifest.notes,
            file_name: name.to_string(),
            files: manifest.files,
        };
        if latest.as_ref().map(|(current, _)| version > *current).unwrap_or(true) {
            latest = Some((version, info));
        }
    }
    Ok(latest.map(|(_, info)| info))
}

fn emit_update_progress(app: &AppHandle, phase: &str, message: &str) {
    // Progress reporting is best-effort: a webview reload must not fail an otherwise valid update.
    let _ = app.emit(
        "operasync-update-progress",
        serde_json::json!({ "phase": phase, "message": message }),
    );
}

#[tauri::command]
fn install_local_update(app: AppHandle, file_name: String) -> Result<String, String> {
    if !cfg!(debug_assertions) {
        return Err("Local ZIP updates are enabled only in the development build. Packaged .app updates require signed Tauri updater releases.".to_string());
    }
    if file_name.is_empty() || file_name.len() > 180 || !file_name.starts_with("OperaSYNC-v") || !file_name.ends_with(".zip") || file_name.contains('/') || file_name.contains('\\') {
        return Err("Update package filename was not valid.".to_string());
    }
    emit_update_progress(&app, "validate", "Validating the package manifest and approved files…");
    let package_path = downloads_directory()?.join(&file_name);
    let (manifest, files) = read_update_package(&package_path)?;
    let project_root = project_root_for_dev()?;
    emit_update_progress(&app, "backup", "Creating a restore point for existing project files…");
    let timestamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "System clock was earlier than the Unix epoch.".to_string())?.as_secs();
    let backup_root = project_root.join(".operasync-backups").join(format!("v{}-{timestamp}", manifest.version));
    fs::create_dir_all(&backup_root).map_err(|error| format!("Could not create update backup folder: {error}"))?;
    emit_update_progress(&app, "apply", "Restore point created. Applying approved project files…");

    let mut changed: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
    for (index, relative_path) in manifest.files.iter().enumerate() {
        emit_update_progress(&app, "apply", &format!("Applying {} of {}: {}", index + 1, manifest.files.len(), relative_path));
        let destination = project_root.join(relative_path);
        let parent = destination.parent().ok_or_else(|| "Update destination did not have a parent folder.".to_string())?;
        let canonical_parent = parent.canonicalize().map_err(|error| format!("Could not validate update destination: {error}"))?;
        if !canonical_parent.starts_with(&project_root) {
            return Err(format!("Update destination escaped the project folder: {relative_path}"));
        }
        if fs::symlink_metadata(&destination)
            .map(|metadata| metadata.file_type().is_symlink())
            .unwrap_or(false)
        {
            return Err(format!("Refusing to replace a symbolic link: {relative_path}"));
        }
        let backup_path = backup_root.join(relative_path);
        let existed = destination.exists();
        if existed {
            if let Some(backup_parent) = backup_path.parent() {
                fs::create_dir_all(backup_parent).map_err(|error| format!("Could not create backup subfolder: {error}"))?;
            }
            fs::copy(&destination, &backup_path).map_err(|error| format!("Could not back up {relative_path}: {error}"))?;
        }
        let bytes = files.get(relative_path).ok_or_else(|| format!("Missing staged update file: {relative_path}"))?;
        let temp_path = destination.with_extension("operasync-update.tmp");
        if let Err(error) = fs::write(&temp_path, bytes).and_then(|_| fs::rename(&temp_path, &destination)) {
            let _ = fs::remove_file(&temp_path);
            for (changed_path, previous_backup) in changed.iter().rev() {
                match previous_backup {
                    Some(backup) => { let _ = fs::copy(backup, changed_path); }
                    None => { let _ = fs::remove_file(changed_path); }
                }
            }
            return Err(format!("Could not install {relative_path}; earlier files were rolled back: {error}"));
        }
        changed.push((destination, if existed { Some(backup_path) } else { None }));
    }

    emit_update_progress(&app, "restart", "All package files were applied. Reconnecting to the updated command deck…");
    Ok(format!("Installed OperaSYNC v{} from {}.\nBackups: {}\nThe Vite/Cargo watchers may reload or rebuild the development app automatically. If not, restart with npm run tauri dev.", manifest.version, file_name, backup_root.display()))
}


#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdaterProcessIdentity {
    pid: i32,
    command: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExternalUpdaterJob {
    project_root: String,
    payload_root: String,
    job_directory: String,
    file_name: String,
    from_version: String,
    version: String,
    notes: String,
    files: Vec<String>,
    app_pid: i32,
    parent_processes: Vec<UpdaterProcessIdentity>,
    path: String,
    loader_video_path: String,
}

fn app_support_updater_directory() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "Could not determine your home folder.".to_string())?;
    Ok(home.join("Library").join("Application Support").join("OperaSYNC").join("Updater"))
}

fn ps_field(pid: i32, field: &str) -> Option<String> {
    let pid_string = pid.to_string();
    let output = Command::new("/bin/ps")
        .args(["-o", field, "-p", pid_string.as_str()])
        .output()
        .ok()?;
    if !output.status.success() { return None; }
    let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if value.is_empty() { None } else { Some(value) }
}

fn updater_parent_processes() -> Vec<UpdaterProcessIdentity> {
    let mut result = Vec::new();
    let mut current = std::process::id() as i32;
    for _ in 0..8 {
        let Some(parent_text) = ps_field(current, "ppid=") else { break; };
        let Ok(parent_pid) = parent_text.parse::<i32>() else { break; };
        if parent_pid <= 1 { break; }
        let Some(command) = ps_field(parent_pid, "command=") else { break; };
        let lower = command.to_lowercase();
        if lower.contains("cargo") || lower.contains("tauri") || lower.contains("npm") || lower.contains("node") || lower.contains("sh -c") {
            result.push(UpdaterProcessIdentity { pid: parent_pid, command });
            current = parent_pid;
        } else {
            break;
        }
    }
    result
}

#[tauri::command]
fn launch_external_updater(file_name: String) -> Result<String, String> {
    if !cfg!(debug_assertions) {
        return Err("The separate updater launcher is currently enabled for the local development build. Packaged .app updates will use signed Tauri updater releases.".to_string());
    }
    if file_name.is_empty() || file_name.len() > 180 || !file_name.starts_with("OperaSYNC-v") || !file_name.ends_with(".zip") || file_name.contains('/') || file_name.contains('\\') {
        return Err("Update package filename was not valid.".to_string());
    }

    let package_path = downloads_directory()?.join(&file_name);
    let (manifest, files) = read_update_package(&package_path)?;
    let project_root = project_root_for_dev()?;
    let support_root = app_support_updater_directory()?;
    let job_id = format!("{}-{}-{}", manifest.version, std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| "System clock was earlier than the Unix epoch.".to_string())?.as_nanos());
    let job_directory = support_root.join("Jobs").join(&job_id);
    let payload_root = job_directory.join("payload");
    fs::create_dir_all(&payload_root).map_err(|error| format!("Could not prepare the updater staging folder: {error}"))?;

    for relative_path in &manifest.files {
        let bytes = files.get(relative_path)
            .ok_or_else(|| format!("Missing staged update file: {relative_path}"))?;
        let destination = payload_root.join(relative_path);
        let parent = destination.parent().ok_or_else(|| "Updater staging path was invalid.".to_string())?;
        fs::create_dir_all(parent).map_err(|error| format!("Could not create staging folder: {error}"))?;
        fs::write(&destination, bytes).map_err(|error| format!("Could not stage {relative_path}: {error}"))?;
    }

    let loader_source = project_root.join("src-tauri/resources/OperaSYNC-loader-HQ.mp4");
    let loader_copy = job_directory.join("OperaSYNC-loader-HQ.mp4");
    if loader_source.is_file() {
        fs::copy(&loader_source, &loader_copy).map_err(|error| format!("Could not stage the OperaSYNC loader movie: {error}"))?;
    }
    let job = ExternalUpdaterJob {
        project_root: project_root.display().to_string(),
        payload_root: payload_root.display().to_string(),
        job_directory: job_directory.display().to_string(),
        file_name: file_name.clone(),
        from_version: env!("CARGO_PKG_VERSION").to_string(),
        version: manifest.version.clone(),
        notes: manifest.notes.clone(),
        files: manifest.files.clone(),
        app_pid: std::process::id() as i32,
        parent_processes: updater_parent_processes(),
        path: std::env::var("PATH").unwrap_or_else(|_| "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin".to_string()),
        loader_video_path: if loader_copy.is_file() { loader_copy.display().to_string() } else { String::new() },
    };
    let job_path = job_directory.join("job.json");
    let serialized = serde_json::to_vec_pretty(&job).map_err(|error| format!("Could not serialize updater job: {error}"))?;
    fs::write(&job_path, serialized).map_err(|error| format!("Could not save updater job: {error}"))?;

    let helper_source = project_root.join("src-tauri").join("updater").join("OperaSYNCUpdater.swift");
    if !helper_source.is_file() {
        return Err("The independent updater source is missing. Run the one-time updater bootstrap included with this release.".to_string());
    }
    fs::create_dir_all(&support_root).map_err(|error| format!("Could not create updater support folder: {error}"))?;
    let helper_binary = support_root.join("OperaSYNCUpdater");
    let compile = Command::new("/usr/bin/xcrun")
        .args(["swiftc", "-O", helper_source.to_str().ok_or_else(|| "Updater source path was not valid UTF-8.".to_string())?, "-o", helper_binary.to_str().ok_or_else(|| "Updater output path was not valid UTF-8.".to_string())?, "-framework", "AppKit", "-framework", "AVFoundation"])
        .output()
        .map_err(|error| format!("Could not start the macOS updater compiler: {error}"))?;
    if !compile.status.success() {
        let details = String::from_utf8_lossy(&compile.stderr).trim().to_string();
        return Err(format!("Could not compile the separate updater window. {}", if details.is_empty() { "Check that Apple Command Line Tools are installed.".to_string() } else { details }));
    }

    use std::os::unix::process::CommandExt;
    let mut child_command = Command::new(&helper_binary);
    child_command.arg("--job").arg(&job_path)
        .current_dir(&project_root)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    child_command.process_group(0);
    let mut child = child_command.spawn().map_err(|error| format!("Could not launch the separate updater window: {error}"))?;

    let ready_path = job_directory.join("updater-ready");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(12);
    while std::time::Instant::now() < deadline {
        if ready_path.is_file() {
            return Ok(format!("The separate OperaSYNC updater window is open. It will close the Command Deck, install v{}, and relaunch the updated app.", manifest.version));
        }
        if let Some(status) = child.try_wait().map_err(|error| format!("Could not check the updater launcher: {error}"))? {
            return Err(format!("The updater window closed before it was ready (exit status {status})."));
        }
        std::thread::sleep(std::time::Duration::from_millis(120));
    }
    let _ = child.kill();
    Err("The separate updater window did not become ready within 12 seconds. The Command Deck has not been closed.".to_string())
}


#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteProgressWrite {
    status: String,
    phase: String,
    detail: String,
    percent: Option<f64>,
    downloaded_bytes: Option<u64>,
    total_bytes: Option<u64>,
    error: Option<String>,
}

fn remote_progress_file() -> Result<PathBuf, String> {
    Ok(app_support_updater_directory()?.join("remote-update-progress.json"))
}

#[tauri::command]
fn launch_remote_update_monitor(app: AppHandle) -> Result<String, String> {
    let support_root = app_support_updater_directory()?;
    fs::create_dir_all(&support_root).map_err(|error| format!("Could not prepare the updater support folder: {error}"))?;
    let progress_path = remote_progress_file()?;
    let ready_path = support_root.join("remote-updater-ready");
    let _ = fs::remove_file(&ready_path);
    let project_root = if cfg!(debug_assertions) { Some(project_root_for_dev()?) } else { None };

    let (helper_binary, loader_path) = if let Some(project) = project_root {
        let helper_source = project.join("src-tauri/updater/OperaSYNCUpdater.swift");
        let helper_binary = support_root.join("OperaSYNCUpdater");
        let compile = Command::new("/usr/bin/xcrun")
            .args([
                "swiftc", "-O",
                helper_source.to_str().ok_or_else(|| "Updater source path was not valid UTF-8.".to_string())?,
                "-o", helper_binary.to_str().ok_or_else(|| "Updater output path was not valid UTF-8.".to_string())?,
                "-framework", "AppKit", "-framework", "AVFoundation",
            ])
            .output()
            .map_err(|error| format!("Could not start the updater helper compiler: {error}"))?;
        if !compile.status.success() {
            return Err(format!("Could not compile the native updater window: {}", String::from_utf8_lossy(&compile.stderr).trim()));
        }
        (helper_binary, project.join("src-tauri/resources/OperaSYNC-loader-HQ.mp4"))
    } else {
        let resources = app.path().resource_dir().map_err(|error| format!("Could not locate OperaSYNC bundled resources: {error}"))?;
        (resources.join("resources/OperaSYNCUpdater"), resources.join("resources/OperaSYNC-loader-HQ.mp4"))
    };

    if !helper_binary.is_file() {
        return Err("The independent updater helper is missing from this installation. Reinstall OperaSYNC from its official package.".to_string());
    }
    if !loader_path.is_file() {
        return Err("The official OperaSYNC loader movie is missing from this installation.".to_string());
    }

    let initial_state = RemoteProgressWrite {
        status: "starting".to_string(),
        phase: "Preparing secure update…".to_string(),
        detail: "Opening the independent OperaSYNC updater window.".to_string(),
        percent: Some(2.0),
        downloaded_bytes: Some(0),
        total_bytes: None,
        error: None,
    };
    let initial_json = serde_json::to_vec_pretty(&initial_state).map_err(|error| format!("Could not initialize updater progress: {error}"))?;
    fs::write(&progress_path, initial_json).map_err(|error| format!("Could not write updater progress: {error}"))?;

    let mut child = Command::new(&helper_binary)
        .arg("--remote-monitor")
        .arg(&progress_path)
        .arg(&loader_path)
        .arg("com.operasync.desktop")
        .arg(std::process::id().to_string())
        .arg(&ready_path)
        .current_dir(&support_root)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|error| format!("Could not open the separate updater window: {error}"))?;

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(12);
    while std::time::Instant::now() < deadline {
        if ready_path.is_file() { return Ok(progress_path.display().to_string()); }
        if let Some(status) = child.try_wait().map_err(|error| format!("Could not inspect updater startup: {error}"))? {
            return Err(format!("The updater window exited before becoming ready (status {status})."));
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let _ = child.kill();
    Err("The separate updater window did not become ready. OperaSYNC has not started downloading the update.".to_string())
}

#[tauri::command]
fn write_remote_update_progress(
    status: String,
    phase: String,
    detail: String,
    percent: Option<f64>,
    downloaded_bytes: Option<u64>,
    total_bytes: Option<u64>,
    error: Option<String>,
) -> Result<(), String> {
    const ALLOWED: &[&str] = &["starting", "downloading", "verifying", "installing", "relaunching", "success", "failed"];
    if !ALLOWED.contains(&status.as_str()) {
        return Err("Updater progress status was not recognized.".to_string());
    }
    if phase.len() > 100 || detail.len() > 700 || error.as_deref().unwrap_or("").len() > 2000 {
        return Err("Updater progress message exceeded the safety limit.".to_string());
    }
    if percent.map(|value| !value.is_finite() || !(0.0..=100.0).contains(&value)).unwrap_or(false) {
        return Err("Updater progress percentage was invalid.".to_string());
    }
    if let (Some(downloaded), Some(total)) = (downloaded_bytes, total_bytes) {
        if total > 0 && downloaded > total.saturating_add(1024 * 1024) {
            return Err("Updater byte counters were inconsistent.".to_string());
        }
    }
    let state = RemoteProgressWrite { status, phase, detail, percent, downloaded_bytes, total_bytes, error };
    let bytes = serde_json::to_vec(&state).map_err(|error| format!("Could not encode updater progress: {error}"))?;
    let path = remote_progress_file()?;
    fs::create_dir_all(path.parent().ok_or_else(|| "Updater progress path was invalid.".to_string())?)
        .map_err(|error| format!("Could not prepare updater progress storage: {error}"))?;
    fs::write(&path, bytes).map_err(|error| format!("Could not save updater progress: {error}"))
}

#[tauri::command]
fn consume_update_result() -> Result<Option<String>, String> {
    let result_path = app_support_updater_directory()?.join("last-update-result.json");
    if !result_path.exists() { return Ok(None); }
    for _ in 0..160 {
        if result_path.is_file() {
            let contents = fs::read_to_string(&result_path)
                .map_err(|error| format!("Could not read the updater result: {error}"))?;
            let status = serde_json::from_str::<serde_json::Value>(&contents)
                .ok().and_then(|value| value.get("status").and_then(|value| value.as_str()).map(str::to_string));
            if status.as_deref() != Some("pending") {
                let _ = fs::remove_file(&result_path);
                return Ok(Some(contents));
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    Ok(None)
}



fn main() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_process::init());

    // The official network updater is enabled only in packaged release builds.
    // Development builds continue to use the local ZIP updater and do not need
    // a release signing key configured yet.
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .invoke_handler(tauri::generate_handler![system_status, open_app, open_path, save_debug_log, find_local_update, install_local_update, launch_external_updater, launch_remote_update_monitor, write_remote_update_progress, consume_update_result])
        .run(tauri::generate_context!())
        .expect("error while running OperaSYNC");
}
