import AppKit
import AVFoundation
import Foundation
import Darwin

private let allowedUpdateFiles: Set<String> = [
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
    "README.md"
]

struct UpdateManifest: Codable {
    let version: String
    var notes: String = ""
    let files: [String]
}

struct ProcessIdentity: Codable {
    let pid: Int32
    let command: String
}

struct UpdateJob: Codable {
    let projectRoot: String
    let payloadRoot: String
    let jobDirectory: String
    let fileName: String
    let fromVersion: String
    let version: String
    let notes: String
    let files: [String]
    let appPid: Int32
    let parentProcesses: [ProcessIdentity]
    let path: String
    let loaderVideoPath: String? = nil
}

struct RemoteMonitorConfiguration: Codable {
    let progressPath: String
    let loaderVideoPath: String
    let appBundleIdentifier: String
    let initialAppPid: Int32
    let readyPath: String
}

struct RemoteProgressState: Codable {
    let status: String?
    let phase: String?
    let detail: String?
    let percent: Double?
    let downloadedBytes: UInt64?
    let totalBytes: UInt64?
    let error: String?
}

struct UpdateResult: Codable {
    let status: String
    let fromVersion: String
    let toVersion: String
    let fileName: String
    let files: [String]
    let notes: String
    let backupDirectory: String
    let installerMessage: String
    let error: String
    let recordedAt: String
}

private func nowStamp() -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: Date())
}

private func supportDirectory() -> URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
    return base.appendingPathComponent("OperaSYNC/Updater", isDirectory: true)
}

private func runProcess(_ executable: String, _ arguments: [String]) -> (Int32, String) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = arguments
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = pipe
    do {
        try process.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return (process.terminationStatus, String(data: data, encoding: .utf8) ?? "")
    } catch {
        return (-1, String(describing: error))
    }
}

private func processCommand(_ pid: Int32) -> String? {
    let (status, output) = runProcess("/bin/ps", ["-o", "command=", "-p", String(pid)])
    guard status == 0 else { return nil }
    return output.trimmingCharacters(in: .whitespacesAndNewlines)
}

private func parentChain(for originalPid: Int32) -> [ProcessIdentity] {
    var chain: [ProcessIdentity] = []
    var current = originalPid
    for _ in 0..<8 {
        let (status, output) = runProcess("/bin/ps", ["-o", "ppid=", "-p", String(current)])
        guard status == 0, let parent = Int32(output.trimmingCharacters(in: .whitespacesAndNewlines)), parent > 1 else { break }
        guard let command = processCommand(parent), !command.isEmpty else { break }
        let lower = command.lowercased()
        if lower.contains("cargo") || lower.contains("tauri") || lower.contains("npm") || lower.contains("node") || lower.contains("sh -c") {
            chain.append(ProcessIdentity(pid: parent, command: command))
            current = parent
        } else {
            break
        }
    }
    return chain
}

private func processWorkingDirectory(_ pid: Int32) -> String? {
    let (status, output) = runProcess("/usr/sbin/lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"])
    guard status == 0 else { return nil }
    return output.components(separatedBy: .newlines).first(where: { $0.hasPrefix("n") }).map { String($0.dropFirst()) }
}

private func findRunningProjectApp(_ projectRoot: String) -> (Int32, [ProcessIdentity])? {
    let (status, output) = runProcess("/bin/ps", ["-axo", "pid=,command="])
    guard status == 0 else { return nil }
    let root = projectRoot.lowercased()
    for line in output.components(separatedBy: .newlines) {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        let parts = trimmed.split(maxSplits: 1, whereSeparator: { $0 == " " || $0 == "\t" })
        guard parts.count == 2, let pid = Int32(parts[0]) else { continue }
        let command = String(parts[1])
        let lower = command.lowercased()
        let belongsToProject = lower.contains(root) || (lower.contains("operasync") && processWorkingDirectory(pid)?.lowercased().hasPrefix(root) == true)
        if belongsToProject && lower.contains("operasync") && !lower.contains("operasyncupdater") {
            return (pid, parentChain(for: pid))
        }
    }
    return nil
}

private func readCurrentVersion(_ projectRoot: URL) -> String {
    let packageURL = projectRoot.appendingPathComponent("package.json")
    guard let data = try? Data(contentsOf: packageURL),
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let version = object["version"] as? String else { return "Unknown" }
    return version
}

private func makeBootstrapJob(patchRoot: URL, projectRoot: URL) throws -> UpdateJob {
    let manifestURL = patchRoot.appendingPathComponent("operasync-update.json")
    let manifestData = try Data(contentsOf: manifestURL)
    let manifest = try JSONDecoder().decode(UpdateManifest.self, from: manifestData)
    guard !manifest.files.isEmpty, manifest.files.count <= allowedUpdateFiles.count else {
        throw NSError(domain: "OperaSYNCUpdater", code: 2, userInfo: [NSLocalizedDescriptionKey: "The update manifest has an invalid file count."])
    }
    for path in manifest.files {
        guard allowedUpdateFiles.contains(path), !path.hasPrefix("/"), !path.contains(".."), !path.contains("\\") else {
            throw NSError(domain: "OperaSYNCUpdater", code: 3, userInfo: [NSLocalizedDescriptionKey: "The update contains a file path that is not approved: \(path)"])
        }
        let source = patchRoot.appendingPathComponent(path).standardizedFileURL
        guard source.path.hasPrefix(patchRoot.standardizedFileURL.path + "/"), FileManager.default.fileExists(atPath: source.path) else {
            throw NSError(domain: "OperaSYNCUpdater", code: 4, userInfo: [NSLocalizedDescriptionKey: "The patch is missing declared file: \(path)"])
        }
    }
    let project = projectRoot.standardizedFileURL.resolvingSymlinksInPath()
    let found = findRunningProjectApp(project.path)
    let support = supportDirectory()
    let jobID = "bootstrap-\(Int(Date().timeIntervalSince1970))-\(ProcessInfo.processInfo.processIdentifier)"
    let jobDir = support.appendingPathComponent("Jobs/\(jobID)", isDirectory: true)
    try FileManager.default.createDirectory(at: jobDir, withIntermediateDirectories: true)
    return UpdateJob(
        projectRoot: project.path,
        payloadRoot: patchRoot.standardizedFileURL.path,
        jobDirectory: jobDir.path,
        fileName: "OperaSYNC-v\(manifest.version)-patch.zip",
        fromVersion: readCurrentVersion(project),
        version: manifest.version,
        notes: manifest.notes,
        files: manifest.files,
        appPid: found?.0 ?? 0,
        parentProcesses: found?.1 ?? [],
        path: ProcessInfo.processInfo.environment["PATH"] ?? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        loaderVideoPath: patchRoot.appendingPathComponent("src-tauri/resources/OperaSYNC-loader-HQ.mp4").path
    )
}

final class OperaSYNCUpdaterApp: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let job: UpdateJob
    private var window: NSWindow!
    private var progress: NSProgressIndicator!
    private var titleLabel: NSTextField!
    private var statusLabel: NSTextField!
    private var detailLabel: NSTextField!
    private var etaLabel: NSTextField!
    private var phaseLabel: NSTextField!
    private var footerLabel: NSTextField!
    private var backupButton: NSButton!
    private var logButton: NSButton!
    private var closeButton: NSButton!
    private var timer: Timer?
    private var startedAt = Date()
    private var estimatedSeconds = 35
    private var backupURL: URL?
    private var logURL: URL?
    private var buildProcess: Process?
    private var buildLogHandle: FileHandle?
    private var isWorking = true
    private var installCompleted = false
    private var progressValue: Double = 0
    private var player: AVPlayer?
    private var playerLayer: AVPlayerLayer?
    private var percentLabel: NSTextField!
    private var initialProcessIDs: Set<Int32> = []
    private var appliedFiles: [(destination: URL, backup: URL?)] = []

    init(job: UpdateJob) {
        self.job = job
        super.init()
        initialProcessIDs = Set((try? processIDsForProject(job.projectRoot)) ?? [])
        let changesRust = job.files.contains { $0.hasPrefix("src-tauri/") }
        estimatedSeconds = changesRust ? max(35, 24 + job.files.count * 2) : max(18, 12 + job.files.count)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildWindow()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        player?.play()
        writeReadySignal()
        updateUI(progressValue: 0.04, stage: "Preparing the update", detail: "The Command Deck is closing so the updater can work independently.")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) {
            self.startEtaTimer()
            DispatchQueue.global(qos: .userInitiated).async {
                self.performUpdate()
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        return !isWorking
    }

    private func buildWindow() {
        // The updater uses the custom OperaSYNC movie as its full-window backdrop.
        // The progress UI lives in the negative space below the centered OS mark.
        let rect = NSRect(x: 0, y: 0, width: 900, height: 506)
        window = NSWindow(contentRect: rect, styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "OperaSYNC Updater"
        window.isReleasedWhenClosed = false
        window.center()
        window.delegate = self
        window.appearance = NSAppearance(named: .darkAqua)

        let root = NSView(frame: NSRect(origin: .zero, size: rect.size))
        root.wantsLayer = true
        root.layer?.backgroundColor = NSColor(calibratedRed: 0.035, green: 0.055, blue: 0.068, alpha: 1).cgColor
        window.contentView = root

        if let path = job.loaderVideoPath, FileManager.default.fileExists(atPath: path) {
            let item = AVPlayerItem(url: URL(fileURLWithPath: path))
            player = AVPlayer(playerItem: item)
            player?.actionAtItemEnd = .pause
            let layer = AVPlayerLayer(player: player)
            layer.frame = root.bounds
            layer.videoGravity = .resizeAspectFill
            root.layer?.addSublayer(layer)
            playerLayer = layer
        }

        // Soft lower panel: legible against the animation without hiding the OS emblem.
        let panel = NSView(frame: NSRect(x: 190, y: 22, width: 520, height: 150))
        panel.wantsLayer = true
        panel.layer?.backgroundColor = NSColor(calibratedRed: 0.015, green: 0.035, blue: 0.045, alpha: 0.82).cgColor
        panel.layer?.cornerRadius = 14
        panel.layer?.borderWidth = 1
        panel.layer?.borderColor = NSColor(calibratedRed: 0.20, green: 0.47, blue: 0.46, alpha: 0.65).cgColor
        root.addSubview(panel)

        titleLabel = label("OPERA//SYNC UPDATE", size: 10, weight: .semibold, color: NSColor(calibratedRed: 0.34, green: 0.90, blue: 0.80, alpha: 1), frame: NSRect(x: 22, y: 119, width: 476, height: 14), mono: true)
        titleLabel.alignment = .center
        panel.addSubview(titleLabel)

        statusLabel = label("Preparing update…", size: 17, weight: .semibold, color: .white, frame: NSRect(x: 20, y: 91, width: 480, height: 24))
        statusLabel.alignment = .center
        panel.addSubview(statusLabel)

        detailLabel = label("Checking the package and preparing a safe restore point.", size: 10, weight: .regular, color: NSColor(white: 0.78, alpha: 1), frame: NSRect(x: 20, y: 70, width: 480, height: 16))
        detailLabel.alignment = .center
        panel.addSubview(detailLabel)

        progress = NSProgressIndicator(frame: NSRect(x: 26, y: 46, width: 468, height: 7))
        progress.style = .bar
        progress.controlSize = .regular
        progress.minValue = 0
        progress.maxValue = 100
        progress.doubleValue = 4
        progress.isIndeterminate = false
        progress.isBezeled = false
        panel.addSubview(progress)

        percentLabel = label("4%", size: 10, weight: .semibold, color: NSColor(calibratedRed: 0.34, green: 0.90, blue: 0.80, alpha: 1), frame: NSRect(x: 26, y: 23, width: 50, height: 14), mono: true)
        panel.addSubview(percentLabel)

        etaLabel = label("Estimating time remaining…", size: 10, weight: .medium, color: NSColor(white: 0.75, alpha: 1), frame: NSRect(x: 190, y: 23, width: 304, height: 14), mono: true)
        etaLabel.alignment = .right
        panel.addSubview(etaLabel)

        phaseLabel = label("VALIDATE  ·  BACK UP  ·  INSTALL  ·  REOPEN", size: 9, weight: .medium, color: NSColor(white: 0.92, alpha: 0.84), frame: NSRect(x: 190, y: 8, width: 520, height: 12), mono: true)
        phaseLabel.alignment = .center
        root.addSubview(phaseLabel)

        footerLabel = label("This window stays open while OperaSYNC updates and relaunches.", size: 10, weight: .regular, color: NSColor(white: 0.77, alpha: 0.82), frame: NSRect(x: 190, y: 2, width: 520, height: 12))
        footerLabel.alignment = .center
        root.addSubview(footerLabel)

        backupButton = NSButton(title: "Open Backup Folder", target: self, action: #selector(openBackupFolder))
        backupButton.frame = NSRect(x: 24, y: 18, width: 145, height: 28)
        backupButton.isHidden = true
        root.addSubview(backupButton)

        logButton = NSButton(title: "Open Build Log", target: self, action: #selector(openBuildLog))
        logButton.frame = NSRect(x: 24, y: 52, width: 145, height: 28)
        logButton.isHidden = true
        root.addSubview(logButton)

        closeButton = NSButton(title: "Close", target: self, action: #selector(closeUpdater))
        closeButton.frame = NSRect(x: 788, y: 18, width: 88, height: 28)
        closeButton.isHidden = true
        root.addSubview(closeButton)

        window.standardWindowButton(.closeButton)?.isEnabled = false
        window.standardWindowButton(.miniaturizeButton)?.isEnabled = false
    }

    private func label(_ text: String, size: CGFloat, weight: NSFont.Weight, color: NSColor, frame: NSRect, mono: Bool = false) -> NSTextField {
        let field = NSTextField(labelWithString: text)
        field.frame = frame
        field.font = mono ? NSFont.monospacedSystemFont(ofSize: size, weight: weight) : NSFont.systemFont(ofSize: size, weight: weight)
        field.textColor = color
        field.lineBreakMode = .byTruncatingTail
        field.maximumNumberOfLines = 2
        return field
    }

    private func writeReadySignal() {
        let ready = URL(fileURLWithPath: job.jobDirectory).appendingPathComponent("updater-ready")
        try? FileManager.default.createDirectory(at: ready.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? Data("ready".utf8).write(to: ready, options: .atomic)
    }

    private func startEtaTimer() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            guard let self else { return }
            let elapsed = Int(Date().timeIntervalSince(self.startedAt))
            let remaining = self.estimatedSeconds - elapsed
            if remaining > 0 {
                self.etaLabel.stringValue = "Estimated time remaining: ~\(remaining)s"
            } else {
                self.etaLabel.stringValue = "Finishing the rebuild…"
            }
        }
    }

    private func updateUI(progressValue: Double, stage: String, detail: String) {
        DispatchQueue.main.async {
            let normalizedProgress = progressValue <= 1 ? progressValue * 100 : progressValue
            self.progressValue = max(self.progressValue, min(normalizedProgress, 100))
            self.progress.doubleValue = self.progressValue
            self.percentLabel?.stringValue = "\(Int(self.progressValue.rounded()))%"
            self.statusLabel.stringValue = stage
            self.detailLabel.stringValue = detail
        }
    }

    private func performUpdate() {
        do {
            updateUI(progressValue: 0.08, stage: "Closing Command Deck…", detail: "The main window is closing. This updater is running separately.")
            try closeCommandDeckAndWait()

            updateUI(progressValue: 0.18, stage: "Creating restore point…", detail: "Saving the current project files before replacement.")
            let projectRoot = URL(fileURLWithPath: job.projectRoot, isDirectory: true).standardizedFileURL
            let backupRoot = projectRoot.appendingPathComponent(".operasync-backups/v\(job.version)-\(Int(Date().timeIntervalSince1970))", isDirectory: true)
            try FileManager.default.createDirectory(at: backupRoot, withIntermediateDirectories: true)
            let canonicalBackupParent = backupRoot.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL
            guard canonicalBackupParent.path.hasPrefix(projectRoot.path + "/") else {
                throw NSError(domain: "OperaSYNCUpdater", code: 15, userInfo: [NSLocalizedDescriptionKey: "The backup folder resolves outside the OperaSYNC project."])
            }
            backupURL = backupRoot

            appliedFiles.removeAll()
            var totalBytes: Int64 = 0
            for relative in job.files {
                guard allowedUpdateFiles.contains(relative), !relative.hasPrefix("/"), !relative.contains(".."), !relative.contains("\\") else {
                    throw NSError(domain: "OperaSYNCUpdater", code: 10, userInfo: [NSLocalizedDescriptionKey: "Refusing unapproved package path: \(relative)"])
                }
                let source = URL(fileURLWithPath: job.payloadRoot, isDirectory: true).appendingPathComponent(relative).standardizedFileURL
                let destination = projectRoot.appendingPathComponent(relative).standardizedFileURL
                let sourceValues = try? source.resourceValues(forKeys: [.isSymbolicLinkKey])
                guard source.path.hasPrefix(URL(fileURLWithPath: job.payloadRoot).standardizedFileURL.path + "/"),
                      destination.path.hasPrefix(projectRoot.path + "/"),
                      sourceValues?.isSymbolicLink != true,
                      FileManager.default.fileExists(atPath: source.path) else {
                    throw NSError(domain: "OperaSYNCUpdater", code: 11, userInfo: [NSLocalizedDescriptionKey: "Missing or invalid update file: \(relative)"])
                }
                let attrs = try FileManager.default.attributesOfItem(atPath: source.path)
                let fileSize = (attrs[.size] as? NSNumber)?.int64Value ?? 0
                totalBytes += fileSize
                if totalBytes > 32 * 1024 * 1024 {
                    throw NSError(domain: "OperaSYNCUpdater", code: 12, userInfo: [NSLocalizedDescriptionKey: "The update exceeds the 32 MB total file limit."])
                }
            }

            for (index, relative) in job.files.enumerated() {
                let source = URL(fileURLWithPath: job.payloadRoot, isDirectory: true).appendingPathComponent(relative)
                let destination = projectRoot.appendingPathComponent(relative)
                let backup = backupRoot.appendingPathComponent(relative)
                try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
                let canonicalParent = destination.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL
                guard canonicalParent.path.hasPrefix(projectRoot.path + "/") else {
                    throw NSError(domain: "OperaSYNCUpdater", code: 14, userInfo: [NSLocalizedDescriptionKey: "The update destination resolves outside the project folder: \(relative)"])
                }
                var backupForRollback: URL? = nil
                if FileManager.default.fileExists(atPath: destination.path) {
                    let values = try destination.resourceValues(forKeys: [.isSymbolicLinkKey])
                    if values.isSymbolicLink == true {
                        throw NSError(domain: "OperaSYNCUpdater", code: 13, userInfo: [NSLocalizedDescriptionKey: "Refusing to replace a symbolic link: \(relative)"])
                    }
                    try FileManager.default.createDirectory(at: backup.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try FileManager.default.copyItem(at: destination, to: backup)
                    backupForRollback = backup
                }
                let data = try Data(contentsOf: source)
                try data.write(to: destination, options: .atomic)
                appliedFiles.append((destination, backupForRollback))
                let fraction = Double(index + 1) / Double(max(job.files.count, 1))
                updateUI(progressValue: 20 + fraction * 46, stage: "Installing files…", detail: "Applying \(index + 1) of \(job.files.count): \(relative)")
            }

            let resultURL = supportDirectory().appendingPathComponent("last-update-result.json")
            let pending = UpdateResult(
                status: "pending",
                fromVersion: job.fromVersion,
                toVersion: job.version,
                fileName: job.fileName,
                files: job.files,
                notes: job.notes,
                backupDirectory: backupRoot.path,
                installerMessage: "All declared files have been applied. Waiting for the updated Command Deck to relaunch.",
                error: "",
                recordedAt: nowStamp()
            )
            try writeReport(pending, to: resultURL)

            updateUI(progressValue: 70, stage: "Rebuilding OperaSYNC…", detail: "Starting the updated development environment. This can take a little longer when Rust files changed.")
            try launchDevelopmentSession(projectRoot: projectRoot)
            monitorDevelopmentSession(resultURL: resultURL, backupRoot: backupRoot, applied: appliedFiles)
        } catch {
            finishFailure(String(describing: error), backup: backupURL, applied: appliedFiles)
        }
    }

    private func closeCommandDeckAndWait() throws {
        var appPid = job.appPid
        var parentProcesses = job.parentProcesses
        if appPid <= 1, let found = findRunningProjectApp(job.projectRoot) {
            appPid = found.0
            parentProcesses = found.1
        }

        if appPid > 1, let command = processCommand(appPid), command.lowercased().contains("operasync") {
            _ = Darwin.kill(appPid, SIGTERM)
            let deadline = Date().addingTimeInterval(12)
            while Date() < deadline && processIsAlive(appPid) {
                Thread.sleep(forTimeInterval: 0.2)
            }
        }

        // Stop only the recorded Tauri/Cargo/npm wrapper processes for this app session.
        // The user's Terminal shell itself is intentionally not included.
        for identity in parentProcesses {
            guard let current = processCommand(identity.pid), current == identity.command else { continue }
            let lower = current.lowercased()
            guard lower.contains("cargo") || lower.contains("tauri") || lower.contains("npm") || lower.contains("node") || lower.contains("sh -c") else { continue }
            _ = Darwin.kill(identity.pid, SIGTERM)
        }
        let waitUntil = Date().addingTimeInterval(4)
        while Date() < waitUntil && parentProcesses.contains(where: { processIsAlive($0.pid) }) {
            Thread.sleep(forTimeInterval: 0.2)
        }
    }

    private func processIsAlive(_ pid: Int32) -> Bool {
        if pid <= 1 { return false }
        if Darwin.kill(pid, 0) == 0 { return true }
        return errno == EPERM
    }

    private func launchDevelopmentSession(projectRoot: URL) throws {
        let jobDir = URL(fileURLWithPath: job.jobDirectory, isDirectory: true)
        let log = jobDir.appendingPathComponent("rebuild.log")
        FileManager.default.createFile(atPath: log.path, contents: nil)
        logURL = log
        let handle = try FileHandle(forWritingTo: log)
        buildLogHandle = handle

        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["npm", "run", "tauri", "dev"]
        process.currentDirectoryURL = projectRoot
        var environment = ProcessInfo.processInfo.environment
        environment["PATH"] = job.path
        environment["HOME"] = NSHomeDirectory()
        process.environment = environment
        process.standardOutput = handle
        process.standardError = handle
        process.terminationHandler = { [weak self] process in
            DispatchQueue.main.async {
                guard let self, !self.installCompleted else { return }
                if process.terminationStatus != 0 {
                    self.finishFailure("The updated development session exited with code \(process.terminationStatus). Review the build log.", backup: self.backupURL, applied: self.appliedFiles)
                } else {
                    self.finishFailure("The development session closed before the new Command Deck could be confirmed.", backup: self.backupURL, applied: self.appliedFiles)
                }
            }
        }
        try process.run()
        buildProcess = process
    }

    private func monitorDevelopmentSession(resultURL: URL, backupRoot: URL, applied: [(destination: URL, backup: URL?)]) {
        let timeout = Date().addingTimeInterval(240)
        let monitor = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] timer in
            guard let self else { timer.invalidate(); return }
            guard !self.installCompleted else { timer.invalidate(); return }
            var launchConfirmedByLog = false
            if let logURL = self.logURL, let contents = try? String(contentsOf: logURL, encoding: .utf8) {
                if contents.contains("VITE v") || contents.contains("ready in") {
                    self.updateUI(progressValue: 78, stage: "Frontend ready…", detail: "The native macOS app is compiling against the updated source.")
                }
                if contents.contains("Finished `dev` profile") || contents.contains("Finished dev profile") {
                    self.updateUI(progressValue: 88, stage: "Starting Command Deck…", detail: "The updated native application is launching.")
                }
                launchConfirmedByLog = contents.contains("Running `target/debug/operasync`") || contents.contains("Running target/debug/operasync")
            }
            if findNewProjectApp(self.job.projectRoot, excluding: self.initialProcessIDs) != nil || launchConfirmedByLog {
                timer.invalidate()
                self.installCompleted = true
                self.timer?.invalidate()
                let message = "Installed OperaSYNC v\(self.job.version) from \(self.job.fileName).\nBackups: \(backupRoot.path)\nThe separate updater confirmed that the updated Command Deck process relaunched."
                let report = UpdateResult(status: "success", fromVersion: self.job.fromVersion, toVersion: self.job.version, fileName: self.job.fileName, files: self.job.files, notes: self.job.notes, backupDirectory: backupRoot.path, installerMessage: message, error: "", recordedAt: nowStamp())
                try? self.writeReport(report, to: resultURL)
                self.updateUI(progressValue: 100, stage: "Command Deck reopened", detail: "OperaSYNC v\(self.job.version) is running. Finishing up…")
                DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) {
                    self.isWorking = false
                    self.window.standardWindowButton(.closeButton)?.isEnabled = true
                    NSApp.terminate(nil)
                }
                return
            }
            if Date() > timeout {
                timer.invalidate()
                self.finishFailure("The Command Deck did not relaunch within four minutes. The update files remain in place and the build log is available.", backup: backupRoot, applied: applied, rollback: false)
            }
        }
        RunLoop.main.add(monitor, forMode: .common)
    }

    private func finishFailure(_ message: String, backup: URL?, applied: [(destination: URL, backup: URL?)] = [], rollback: Bool = true) {
        guard !installCompleted else { return }
        installCompleted = true
        timer?.invalidate()
        if rollback && !applied.isEmpty {
            for item in applied.reversed() {
                do {
                    if let backup = item.backup {
                        try? FileManager.default.removeItem(at: item.destination)
                        try FileManager.default.copyItem(at: backup, to: item.destination)
                    } else {
                        try? FileManager.default.removeItem(at: item.destination)
                    }
                } catch { /* keep the original failure visible; backup remains available */ }
            }
        }
        let resultURL = supportDirectory().appendingPathComponent("last-update-result.json")
        let report = UpdateResult(status: "failed", fromVersion: job.fromVersion, toVersion: job.version, fileName: job.fileName, files: job.files, notes: job.notes, backupDirectory: backup?.path ?? "", installerMessage: "The separate updater could not confirm that the new Command Deck relaunched.", error: message, recordedAt: nowStamp())
        try? writeReport(report, to: resultURL)
        DispatchQueue.main.async {
            self.isWorking = false
            self.statusLabel.stringValue = "Update needs attention"
            self.detailLabel.stringValue = message
            self.progress.isIndeterminate = false
            self.progress.doubleValue = self.progressValue
            self.etaLabel.stringValue = "No completion time available"
            self.footerLabel.stringValue = "The updater is staying open so you can inspect the error and recovery files."
            self.backupButton.isHidden = backup == nil
            self.logButton.isHidden = self.logURL == nil
            self.closeButton.isHidden = false
            self.window.standardWindowButton(.closeButton)?.isEnabled = true
        }
    }

    private func writeReport(_ report: UpdateResult, to url: URL) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(report)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }

    @objc private func openBackupFolder() {
        if let backupURL { NSWorkspace.shared.open(backupURL) }
    }

    @objc private func openBuildLog() {
        if let logURL { NSWorkspace.shared.open(logURL) }
    }

    @objc private func closeUpdater() {
        isWorking = false
        NSApp.terminate(nil)
    }
}


final class RemoteUpdateMonitorApp: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let configuration: RemoteMonitorConfiguration
    private var window: NSWindow!
    private var player: AVPlayer?
    private var playerLayer: AVPlayerLayer?
    private var statusLabel: NSTextField!
    private var detailLabel: NSTextField!
    private var etaLabel: NSTextField!
    private var percentLabel: NSTextField!
    private var progress: NSProgressIndicator!
    private var timer: Timer?
    private var startedAt = Date()
    private var previousDownloaded: UInt64 = 0
    private var previousSampleAt = Date()
    private var bytesPerSecond: Double = 0
    private var isWorking = true
    private var successReceivedAt: Date?

    init(configuration: RemoteMonitorConfiguration) {
        self.configuration = configuration
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildWindow()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        player?.play()
        try? FileManager.default.createDirectory(at: URL(fileURLWithPath: configuration.readyPath).deletingLastPathComponent(), withIntermediateDirectories: true)
        try? Data("ready".utf8).write(to: URL(fileURLWithPath: configuration.readyPath), options: .atomic)
        timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in self?.refreshProgress() }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func windowShouldClose(_ sender: NSWindow) -> Bool { !isWorking }

    private func buildWindow() {
        let rect = NSRect(x: 0, y: 0, width: 900, height: 506)
        window = NSWindow(contentRect: rect, styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "OperaSYNC Updater"
        window.isReleasedWhenClosed = false
        window.center()
        window.delegate = self
        window.appearance = NSAppearance(named: .darkAqua)

        let root = NSView(frame: NSRect(origin: .zero, size: rect.size))
        root.wantsLayer = true
        root.layer?.backgroundColor = NSColor(calibratedRed: 0.035, green: 0.055, blue: 0.068, alpha: 1).cgColor
        window.contentView = root

        if FileManager.default.fileExists(atPath: configuration.loaderVideoPath) {
            let item = AVPlayerItem(url: URL(fileURLWithPath: configuration.loaderVideoPath))
            player = AVPlayer(playerItem: item)
            player?.actionAtItemEnd = .pause
            let layer = AVPlayerLayer(player: player)
            layer.frame = root.bounds
            layer.videoGravity = .resizeAspectFill
            root.layer?.addSublayer(layer)
            playerLayer = layer
        }

        let panel = NSView(frame: NSRect(x: 190, y: 22, width: 520, height: 150))
        panel.wantsLayer = true
        panel.layer?.backgroundColor = NSColor(calibratedRed: 0.015, green: 0.035, blue: 0.045, alpha: 0.86).cgColor
        panel.layer?.cornerRadius = 14
        panel.layer?.borderWidth = 1
        panel.layer?.borderColor = NSColor(calibratedRed: 0.20, green: 0.47, blue: 0.46, alpha: 0.70).cgColor
        root.addSubview(panel)

        let brand = NSTextField(labelWithString: "OPERA//SYNC SECURE UPDATE")
        brand.frame = NSRect(x: 20, y: 119, width: 480, height: 14)
        brand.alignment = .center
        brand.font = NSFont.monospacedSystemFont(ofSize: 10, weight: .semibold)
        brand.textColor = NSColor(calibratedRed: 0.34, green: 0.90, blue: 0.80, alpha: 1)
        panel.addSubview(brand)

        statusLabel = NSTextField(labelWithString: "Connecting to the release server…")
        statusLabel.frame = NSRect(x: 20, y: 91, width: 480, height: 24)
        statusLabel.alignment = .center
        statusLabel.font = NSFont.systemFont(ofSize: 17, weight: .semibold)
        statusLabel.textColor = .white
        panel.addSubview(statusLabel)

        detailLabel = NSTextField(labelWithString: "Verifying the signed OperaSYNC update.")
        detailLabel.frame = NSRect(x: 20, y: 70, width: 480, height: 16)
        detailLabel.alignment = .center
        detailLabel.font = NSFont.systemFont(ofSize: 10, weight: .regular)
        detailLabel.textColor = NSColor(white: 0.78, alpha: 1)
        detailLabel.lineBreakMode = .byTruncatingTail
        panel.addSubview(detailLabel)

        progress = NSProgressIndicator(frame: NSRect(x: 26, y: 46, width: 468, height: 7))
        progress.style = .bar
        progress.controlSize = .regular
        progress.minValue = 0
        progress.maxValue = 100
        progress.isIndeterminate = true
        progress.isBezeled = false
        panel.addSubview(progress)

        percentLabel = NSTextField(labelWithString: "…")
        percentLabel.frame = NSRect(x: 26, y: 23, width: 80, height: 14)
        percentLabel.font = NSFont.monospacedSystemFont(ofSize: 10, weight: .semibold)
        percentLabel.textColor = NSColor(calibratedRed: 0.34, green: 0.90, blue: 0.80, alpha: 1)
        panel.addSubview(percentLabel)

        etaLabel = NSTextField(labelWithString: "Waiting for download data…")
        etaLabel.frame = NSRect(x: 180, y: 23, width: 314, height: 14)
        etaLabel.alignment = .right
        etaLabel.font = NSFont.monospacedSystemFont(ofSize: 10, weight: .medium)
        etaLabel.textColor = NSColor(white: 0.75, alpha: 1)
        panel.addSubview(etaLabel)

        let phase = NSTextField(labelWithString: "CONNECT  ·  VERIFY  ·  DOWNLOAD  ·  INSTALL  ·  REOPEN")
        phase.frame = NSRect(x: 190, y: 8, width: 520, height: 12)
        phase.alignment = .center
        phase.font = NSFont.monospacedSystemFont(ofSize: 9, weight: .medium)
        phase.textColor = NSColor(white: 0.92, alpha: 0.84)
        root.addSubview(phase)

        let footer = NSTextField(labelWithString: "This window stays open while the updated Command Deck restarts.")
        footer.frame = NSRect(x: 190, y: 2, width: 520, height: 12)
        footer.alignment = .center
        footer.font = NSFont.systemFont(ofSize: 10, weight: .regular)
        footer.textColor = NSColor(white: 0.77, alpha: 0.82)
        root.addSubview(footer)

        window.standardWindowButton(.miniaturizeButton)?.isEnabled = false
    }

    private func refreshProgress() {
        let progressURL = URL(fileURLWithPath: configuration.progressPath)
        guard let data = try? Data(contentsOf: progressURL),
              let state = try? JSONDecoder().decode(RemoteProgressState.self, from: data) else {
            updateText(stage: "Connecting to the release server…", detail: "The verified updater is initializing.", percent: nil, eta: "Waiting for download data…")
            return
        }

        let percent = state.percent.map { max(0, min(100, $0)) }
        if let downloaded = state.downloadedBytes, let total = state.totalBytes, total > 0 {
            let now = Date()
            let delta = downloaded > previousDownloaded ? downloaded - previousDownloaded : 0
            let seconds = max(0.25, now.timeIntervalSince(previousSampleAt))
            if delta > 0 { bytesPerSecond = Double(delta) / seconds }
            previousDownloaded = downloaded
            previousSampleAt = now
            if bytesPerSecond > 0, downloaded < total {
                let remaining = Int(Double(total - downloaded) / bytesPerSecond)
                updateText(stage: state.phase ?? "Downloading update…", detail: state.detail ?? "Downloading the signed update package.", percent: percent, eta: "About \(remaining)s remaining")
            } else {
                updateText(stage: state.phase ?? "Downloading update…", detail: state.detail ?? "Downloading the signed update package.", percent: percent, eta: "Calculating time remaining…")
            }
        } else {
            updateText(stage: state.phase ?? "Preparing update…", detail: state.detail ?? "The updater is working.", percent: percent, eta: "Elapsed \(Int(Date().timeIntervalSince(startedAt)))s")
        }

        if state.status == "failed" {
            timer?.invalidate()
            isWorking = false
            statusLabel.stringValue = "Update needs attention"
            detailLabel.stringValue = state.error ?? state.detail ?? "The update could not be completed."
            etaLabel.stringValue = "No completion time available"
            progress.isIndeterminate = false
            window.standardWindowButton(.closeButton)?.isEnabled = true
            return
        }

        if state.status == "success" || state.status == "relaunching" {
            successReceivedAt = successReceivedAt ?? Date()
            if isUpdatedAppRunning() {
                timer?.invalidate()
                isWorking = false
                progress.isIndeterminate = false
                progress.doubleValue = 100
                percentLabel.stringValue = "100%"
                statusLabel.stringValue = "OperaSYNC is up to date"
                detailLabel.stringValue = "The updated Command Deck has reopened successfully."
                etaLabel.stringValue = "Complete"
                window.standardWindowButton(.closeButton)?.isEnabled = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 2.2) { NSApp.terminate(nil) }
            } else if let successReceivedAt, Date().timeIntervalSince(successReceivedAt) > 180 {
                timer?.invalidate()
                isWorking = false
                statusLabel.stringValue = "Waiting for OperaSYNC"
                detailLabel.stringValue = "The update was installed, but the new app process was not detected. Reopen OperaSYNC manually."
                etaLabel.stringValue = "Restart confirmation timed out"
                window.standardWindowButton(.closeButton)?.isEnabled = true
            }
        }
    }

    private func updateText(stage: String, detail: String, percent: Double?, eta: String) {
        statusLabel.stringValue = stage
        detailLabel.stringValue = detail
        etaLabel.stringValue = eta
        if let percent {
            progress.isIndeterminate = false
            progress.doubleValue = percent
            percentLabel.stringValue = "\(Int(percent.rounded()))%"
        } else {
            progress.isIndeterminate = true
            percentLabel.stringValue = "…"
        }
    }

    private func isUpdatedAppRunning() -> Bool {
        return NSWorkspace.shared.runningApplications.contains { app in
            app.bundleIdentifier == configuration.appBundleIdentifier && app.processIdentifier != configuration.initialAppPid
        }
    }
}

private func processIDsForProject(_ projectRoot: String) throws -> [Int32] {
    let (status, output) = runProcess("/bin/ps", ["-axo", "pid=,command="])
    guard status == 0 else { throw NSError(domain: "OperaSYNCUpdater", code: 20, userInfo: [NSLocalizedDescriptionKey: "Could not inspect running processes."]) }
    let root = projectRoot.lowercased()
    return output.components(separatedBy: .newlines).compactMap { line in
        let parts = line.trimmingCharacters(in: .whitespaces).split(maxSplits: 1, whereSeparator: { $0 == " " || $0 == "\t" })
        guard parts.count == 2, let pid = Int32(parts[0]) else { return nil }
        let command = String(parts[1]).lowercased()
        let belongsToProject = command.contains(root) || (command.contains("operasync") && processWorkingDirectory(pid)?.lowercased().hasPrefix(root) == true)
        return belongsToProject && command.contains("operasync") && !command.contains("operasyncupdater") ? pid : nil
    }
}

private func findNewProjectApp(_ projectRoot: String, excluding: Set<Int32>) -> Int32? {
    guard let pids = try? processIDsForProject(projectRoot) else { return nil }
    return pids.first(where: { !excluding.contains($0) })
}

private func parseBootstrapArguments() throws -> UpdateJob {
    let args = CommandLine.arguments
    guard args.count >= 4 else {
        throw NSError(domain: "OperaSYNCUpdater", code: 30, userInfo: [NSLocalizedDescriptionKey: "Usage: OperaSYNCUpdater --bootstrap PATCH_FOLDER PROJECT_FOLDER"])
    }
    let patchRoot = URL(fileURLWithPath: args[2], isDirectory: true).standardizedFileURL.resolvingSymlinksInPath()
    let projectRoot = URL(fileURLWithPath: args[3], isDirectory: true).standardizedFileURL.resolvingSymlinksInPath()
    return try makeBootstrapJob(patchRoot: patchRoot, projectRoot: projectRoot)
}

let arguments = CommandLine.arguments
let application = NSApplication.shared
application.setActivationPolicy(.regular)

if arguments.count >= 7, arguments[1] == "--remote-monitor", let initialPID = Int32(arguments[5]) {
    let remoteConfiguration = RemoteMonitorConfiguration(
        progressPath: arguments[2],
        loaderVideoPath: arguments[3],
        appBundleIdentifier: arguments[4],
        initialAppPid: initialPID,
        readyPath: arguments[6]
    )
    let monitorDelegate = RemoteUpdateMonitorApp(configuration: remoteConfiguration)
    application.delegate = monitorDelegate
    application.run()
} else {
    let configuration: UpdateJob
    do {
        if arguments.count >= 3, arguments[1] == "--job" {
            let data = try Data(contentsOf: URL(fileURLWithPath: arguments[2]))
            configuration = try JSONDecoder().decode(UpdateJob.self, from: data)
        } else if arguments.count >= 2, arguments[1] == "--bootstrap" {
            configuration = try parseBootstrapArguments()
        } else {
            fputs("OperaSYNC updater: expected --job, --bootstrap, or --remote-monitor.\n", stderr)
            exit(2)
        }
    } catch {
        fputs("OperaSYNC updater could not start: \(error.localizedDescription)\n", stderr)
        exit(2)
    }
    let updaterDelegate = OperaSYNCUpdaterApp(job: configuration)
    application.delegate = updaterDelegate
    application.run()
}

