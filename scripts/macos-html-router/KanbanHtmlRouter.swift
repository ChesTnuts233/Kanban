import AppKit
import CoreServices
import Foundation
import UniformTypeIdentifiers

private let routerBundleId = "dev.kanban.html-router"
private let kanbanBundleId = "dev.kanban.app"

struct RouterConfig: Codable {
    var browserBundleId: String?
    var browserAppPath: String?
    var kanbanBundleId: String?
    var kanbanAppPath: String?
    var updatedAt: String?
}

enum ConfigStore {
    static var directoryURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/KanbanHtmlRouter", isDirectory: true)
    }

    static var fileURL: URL {
        directoryURL.appendingPathComponent("config.json", isDirectory: false)
    }

    static var dispatchLogURL: URL {
        directoryURL.appendingPathComponent("last-dispatch.json", isDirectory: false)
    }

    static func recordDispatch(urls: [URL], routeKind: String, targetAppURL: URL, runningApp: NSRunningApplication?, error: Error?) {
        guard ProcessInfo.processInfo.environment["KANBAN_ROUTER_DEBUG"] == "1" else {
            return
        }
        let formatter = ISO8601DateFormatter()
        let entry: [String: Any] = [
            "timestamp": formatter.string(from: Date()),
            "routeKind": routeKind,
            "inputs": urls.map { $0.isFileURL ? $0.path : $0.absoluteString },
            "targetAppPath": targetAppURL.path,
            "launchedBundleId": runningApp?.bundleIdentifier ?? NSNull(),
            "launchedPid": runningApp.map { Int($0.processIdentifier) } ?? NSNull(),
            "error": error?.localizedDescription ?? NSNull()
        ]
        if let data = try? JSONSerialization.data(withJSONObject: entry, options: [.prettyPrinted, .sortedKeys]) {
            try? FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
            try? data.write(to: dispatchLogURL, options: .atomic)
        }
    }

    static func load() -> RouterConfig {
        guard let data = try? Data(contentsOf: fileURL),
              let decoded = try? JSONDecoder().decode(RouterConfig.self, from: data) else {
            return RouterConfig()
        }
        return decoded
    }

    static func save(_ config: RouterConfig) throws {
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(config)
        try data.write(to: fileURL, options: .atomic)
    }
}

func isValidBrowserBundle(_ bundleId: String?, appURL: URL?) -> Bool {
    if let bid = bundleId {
        if bid == routerBundleId || bid == kanbanBundleId {
            return false
        }
    }
    if let url = appURL {
        if url.standardizedFileURL.path == Bundle.main.bundleURL.standardizedFileURL.path {
            return false
        }
        if url.lastPathComponent.lowercased().contains("kanban") {
            return false
        }
    }
    return appURL != nil
}

func detectRealDefaultBrowser(existing: RouterConfig) -> (bundleId: String?, appPath: String?) {
    if let htmlApp = NSWorkspace.shared.urlForApplication(toOpen: .html) {
        let bid = Bundle(url: htmlApp)?.bundleIdentifier
        if isValidBrowserBundle(bid, appURL: htmlApp) {
            return (bid, htmlApp.path)
        }
    }
    if let savedBid = existing.browserBundleId,
       savedBid != routerBundleId,
       savedBid != kanbanBundleId,
       let savedURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: savedBid) {
        return (savedBid, savedURL.path)
    }
    if let savedPath = existing.browserAppPath,
       FileManager.default.fileExists(atPath: savedPath) {
        let url = URL(fileURLWithPath: savedPath)
        let bid = Bundle(url: url)?.bundleIdentifier
        if isValidBrowserBundle(bid, appURL: url) {
            return (bid, savedPath)
        }
    }
    if let httpsURL = URL(string: "https://example.com"),
       let httpsApp = NSWorkspace.shared.urlForApplication(toOpen: httpsURL) {
        let bid = Bundle(url: httpsApp)?.bundleIdentifier
        if isValidBrowserBundle(bid, appURL: httpsApp) {
            return (bid, httpsApp.path)
        }
    }
    for fallback in [
        "/Applications/Google Chrome.app",
        "/Applications/Safari.app",
        "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app"
    ] where FileManager.default.fileExists(atPath: fallback) {
        let url = URL(fileURLWithPath: fallback)
        return (Bundle(url: url)?.bundleIdentifier, fallback)
    }
    return (nil, nil)
}

func resolveBrowserAppURL(config: RouterConfig) -> URL? {
    if let bid = config.browserBundleId,
       bid != routerBundleId,
       bid != kanbanBundleId,
       let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bid),
       isValidBrowserBundle(bid, appURL: url) {
        return url
    }
    if let path = config.browserAppPath,
       FileManager.default.fileExists(atPath: path) {
        let url = URL(fileURLWithPath: path)
        let bid = Bundle(url: url)?.bundleIdentifier
        if isValidBrowserBundle(bid, appURL: url) {
            return url
        }
    }
    let detected = detectRealDefaultBrowser(existing: config)
    if let path = detected.appPath {
        return URL(fileURLWithPath: path)
    }
    return nil
}

func resolveKanbanAppURL(config: RouterConfig, explicitPath: String? = nil) -> URL? {
    let homeApps = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Applications/Kanban.app").path
    let candidates = [
        explicitPath,
        config.kanbanAppPath,
        "/Applications/Kanban.app",
        homeApps
    ].compactMap { $0 }

    for path in candidates where FileManager.default.fileExists(atPath: path) {
        return URL(fileURLWithPath: path)
    }
    if let bid = config.kanbanBundleId,
       let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bid) {
        return url
    }
    return NSWorkspace.shared.urlForApplication(withBundleIdentifier: kanbanBundleId)
}

func captureAndPersistConfig(explicitKanbanPath: String?) throws -> RouterConfig {
    var config = ConfigStore.load()
    let browser = detectRealDefaultBrowser(existing: config)
    if let bid = browser.bundleId { config.browserBundleId = bid }
    if let path = browser.appPath { config.browserAppPath = path }
    config.kanbanBundleId = kanbanBundleId
    if let kanbanURL = resolveKanbanAppURL(config: config, explicitPath: explicitKanbanPath) {
        config.kanbanAppPath = kanbanURL.path
    }
    let formatter = ISO8601DateFormatter()
    config.updatedAt = formatter.string(from: Date())
    try ConfigStore.save(config)
    return config
}

func printJSON(_ dict: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: dict, options: [.prettyPrinted, .sortedKeys]),
       let str = String(data: data, encoding: .utf8) {
        print(str)
    }
}

func runCLI() -> Bool {
    let args = Array(CommandLine.arguments.dropFirst())
    guard let first = args.first, first.hasPrefix("--") else {
        return false
    }

    var explicitKanban: String?
    if let idx = args.firstIndex(of: "--kanban-app"), idx + 1 < args.count {
        explicitKanban = args[idx + 1]
    }

    switch first {
    case "--status":
        let config = ConfigStore.load()
        let htmlDefault = NSWorkspace.shared.urlForApplication(toOpen: .html)
        let kanbanType = UTType(filenameExtension: "kanban")
        let kanbanDefault = kanbanType.flatMap { NSWorkspace.shared.urlForApplication(toOpen: $0) }
        printJSON([
            "htmlDefaultApp": htmlDefault?.path ?? NSNull(),
            "htmlDefaultBundleId": htmlDefault.flatMap { Bundle(url: $0)?.bundleIdentifier } ?? NSNull(),
            "kanbanDefaultApp": kanbanDefault?.path ?? NSNull(),
            "kanbanDefaultBundleId": kanbanDefault.flatMap { Bundle(url: $0)?.bundleIdentifier } ?? NSNull(),
            "configFile": ConfigStore.fileURL.path,
            "savedBrowserBundleId": config.browserBundleId ?? NSNull(),
            "savedBrowserAppPath": config.browserAppPath ?? NSNull(),
            "savedKanbanAppPath": config.kanbanAppPath ?? NSNull()
        ])
        return true

    case "--capture-browser":
        do {
            let saved = try captureAndPersistConfig(explicitKanbanPath: explicitKanban)
            printJSON([
                "ok": true,
                "configFile": ConfigStore.fileURL.path,
                "savedBrowserBundleId": saved.browserBundleId ?? NSNull(),
                "savedBrowserAppPath": saved.browserAppPath ?? NSNull(),
                "savedKanbanAppPath": saved.kanbanAppPath ?? NSNull()
            ])
            return true
        } catch {
            fputs("Capture failed: \(error)\n", stderr)
            exit(1)
        }

    case "--register-default":
        do {
            let saved = try captureAndPersistConfig(explicitKanbanPath: explicitKanban)
            let defaultRouterURL = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Applications/Kanban HTML Router.app")
            let routerURL = Bundle.main.bundleURL.pathExtension == "app"
                ? Bundle.main.bundleURL
                : defaultRouterURL

            var setError: Error?
            let sema = DispatchSemaphore(value: 0)
            NSWorkspace.shared.setDefaultApplication(at: routerURL, toOpen: .html) { err in
                setError = err
                sema.signal()
            }
            while sema.wait(timeout: .now() + 0.05) == .timedOut {
                RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.05))
            }

            if setError != nil {
                _ = LSSetDefaultRoleHandlerForContentType("public.html" as CFString, .all, routerBundleId as CFString)
            }
            if let xhtmlType = UTType("public.xhtml") {
                let s2 = DispatchSemaphore(value: 0)
                NSWorkspace.shared.setDefaultApplication(at: routerURL, toOpen: xhtmlType) { _ in s2.signal() }
                while s2.wait(timeout: .now() + 0.05) == .timedOut {
                    RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.05))
                }
            }

            if let kanbanURL = resolveKanbanAppURL(config: saved, explicitPath: explicitKanban),
               let kanbanType = UTType(filenameExtension: "kanban") {
                let s3 = DispatchSemaphore(value: 0)
                NSWorkspace.shared.setDefaultApplication(at: kanbanURL, toOpen: kanbanType) { _ in s3.signal() }
                while s3.wait(timeout: .now() + 0.05) == .timedOut {
                    RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.05))
                }
            }

            let currentHtmlDefault = NSWorkspace.shared.urlForApplication(toOpen: .html)
            let currentBid = currentHtmlDefault.flatMap { Bundle(url: $0)?.bundleIdentifier }
            printJSON([
                "ok": currentBid == routerBundleId,
                "htmlDefaultApp": currentHtmlDefault?.path ?? NSNull(),
                "htmlDefaultBundleId": currentBid ?? NSNull(),
                "savedBrowserBundleId": saved.browserBundleId ?? NSNull(),
                "savedBrowserAppPath": saved.browserAppPath ?? NSNull(),
                "savedKanbanAppPath": saved.kanbanAppPath ?? NSNull(),
                "error": setError?.localizedDescription ?? NSNull()
            ])
            if currentBid != routerBundleId {
                exit(2)
            }
            return true
        } catch {
            fputs("Register failed: \(error)\n", stderr)
            exit(1)
        }

    default:
        return false
    }
}

final class RouterAppDelegate: NSObject, NSApplicationDelegate {
    private var inFlight = 0
    private var receivedOpen = false
    private var idleWorkItem: DispatchWorkItem?

    private func isKanbanProjectURL(_ url: URL) -> Bool {
        guard url.isFileURL else { return false }
        let lower = url.path.lowercased()
        return lower.hasSuffix(".kanban.html") || lower.hasSuffix(".kanban") || lower.hasSuffix(".docmap")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let cliURLs = CommandLine.arguments.dropFirst().compactMap { arg -> URL? in
            if arg.hasPrefix("-") { return nil }
            if arg.hasPrefix("file://") || arg.hasPrefix("http://") || arg.hasPrefix("https://") {
                return URL(string: arg)
            }
            if FileManager.default.fileExists(atPath: arg) {
                return URL(fileURLWithPath: arg)
            }
            return nil
        }
        if !cliURLs.isEmpty {
            route(urls: cliURLs)
            return
        }
        scheduleIdleTermination(delay: 1.0)
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        route(urls: urls)
    }

    private func route(urls: [URL]) {
        guard !urls.isEmpty else {
            scheduleIdleTermination(delay: 0.2)
            return
        }
        receivedOpen = true
        idleWorkItem?.cancel()

        let config = ConfigStore.load()
        var kanbanURLs: [URL] = []
        var browserURLs: [URL] = []
        for url in urls {
            if isKanbanProjectURL(url) {
                kanbanURLs.append(url)
            } else {
                browserURLs.append(url)
            }
        }

        if !kanbanURLs.isEmpty {
            if let kanbanApp = resolveKanbanAppURL(config: config) {
                dispatchOpen(urls: kanbanURLs, appURL: kanbanApp, routeKind: "kanban")
            } else if let browserApp = resolveBrowserAppURL(config: config) {
                dispatchOpen(urls: kanbanURLs, appURL: browserApp, routeKind: "browser-fallback")
            }
        }

        if !browserURLs.isEmpty {
            if let browserApp = resolveBrowserAppURL(config: config) {
                dispatchOpen(urls: browserURLs, appURL: browserApp, routeKind: "browser")
            }
        }

        if inFlight == 0 {
            scheduleIdleTermination(delay: 0.1)
        }
    }

    private func dispatchOpen(urls: [URL], appURL: URL, routeKind: String) {
        inFlight += 1
        let openConfig = NSWorkspace.OpenConfiguration()
        openConfig.activates = true
        openConfig.promptsUserIfNeeded = false
        if routeKind == "kanban" && NSRunningApplication.runningApplications(withBundleIdentifier: kanbanBundleId).isEmpty {
            let filePaths = urls.filter(\.isFileURL).map(\.path)
            if !filePaths.isEmpty {
                openConfig.arguments = filePaths
            }
        }
        NSWorkspace.shared.open(urls, withApplicationAt: appURL, configuration: openConfig) { [weak self] runningApp, err in
            ConfigStore.recordDispatch(urls: urls, routeKind: routeKind, targetAppURL: appURL, runningApp: runningApp, error: err)
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.inFlight = max(0, self.inFlight - 1)
                if self.inFlight == 0 {
                    self.scheduleIdleTermination(delay: 0.15)
                }
            }
        }
    }

    private func scheduleIdleTermination(delay: TimeInterval) {
        idleWorkItem?.cancel()
        let item = DispatchWorkItem { [weak self] in
            guard let self = self, self.inFlight == 0 else { return }
            NSApp.terminate(nil)
        }
        idleWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
    }
}

if runCLI() {
    exit(0)
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let delegate = RouterAppDelegate()
app.delegate = delegate
app.run()
