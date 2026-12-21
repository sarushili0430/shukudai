// 宿題.app: updates the checkout and starts the shukudai server when it opens, and stops the server when it quits,
// so nothing syncs while the app is closed.
// Closing the window quits the app.
// Links that leave the server open in the default browser.
import AppKit
import WebKit

let environment = ProcessInfo.processInfo.environment
let port = environment["SHUKUDAI_PORT"] ?? "4870"
let serverURL = URL(string: "http://127.0.0.1:\(port)/")!
// scripts/install-mac-app.sh writes these into Info.plist.
let repo = Bundle.main.object(forInfoDictionaryKey: "ShukudaiRepo") as! String
let node = Bundle.main.object(forInfoDictionaryKey: "ShukudaiNode") as! String
let logs = (environment["SHUKUDAI_HOME"] ?? NSString(string: "~/.shukudai").expandingTildeInPath) + "/logs"
// A server that dies sooner than this after starting is broken, not restarted by deploy: show the error instead of looping.
let minUptime: TimeInterval = 10
// The node the app was installed with comes first, so scripts that run pnpm through npx use it too.
let childEnvironment = environment.merging([
	"PATH": "\(URL(fileURLWithPath: node).deletingLastPathComponent().path):\(NSHomeDirectory())/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
]) { _, new in new }

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
	private var window: NSWindow!
	private var webView: WKWebView!
	private var server: Process?
	private var serverStarted = Date.distantPast

	func applicationDidFinishLaunching(_ notification: Notification) {
		NSApp.mainMenu = makeMainMenu()

		webView = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
		webView.navigationDelegate = self
		webView.uiDelegate = self
		webView.allowsBackForwardNavigationGestures = false

		window = NSWindow(
			contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800),
			styleMask: [.titled, .closable, .miniaturizable, .resizable],
			backing: .buffered,
			defer: false
		)
		window.title = "宿題"
		window.contentView = webView
		window.minSize = NSSize(width: 480, height: 360)
		window.center()
		window.setFrameAutosaveName("Main")
		window.makeKeyAndOrderFront(nil)

		showMessage("宿題を開いています…")
		Task {
			await update()
			openWhenServerAnswers()
		}
	}

	func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
		true
	}

	// MARK: Server

	// scripts/deploy.sh brings the checkout to the latest main that passed CI. When it refuses, for example offline or
	// while CI still runs, the app opens the code it already has.
	private func update() async {
		let process = Process()
		process.executableURL = URL(fileURLWithPath: "/bin/bash")
		process.arguments = ["\(repo)/scripts/deploy.sh"]
		process.currentDirectoryURL = URL(fileURLWithPath: repo)
		process.environment = childEnvironment
		process.standardOutput = appendingLog("deploy.log")
		process.standardError = process.standardOutput
		await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
			process.terminationHandler = { _ in done.resume() }
			do { try process.run() } catch { done.resume() }
		}
	}

	private func openWhenServerAnswers() {
		showMessage("宿題を開いています…")
		Task {
			if server == nil {
				let occupied = await serverAnswers()
				// Another call may have started the server while this one waited.
				if server == nil {
					if occupied {
						showMessage("ポート \(port) で別の宿題サーバーが動いています", detail: "止めてから、もう一度試してください。", retry: true)
						return
					}
					startServer()
				}
			}
			for _ in 0..<30 {
				guard server != nil else { return }
				if await serverAnswers() {
					webView.load(URLRequest(url: serverURL))
					return
				}
				try? await Task.sleep(for: .seconds(1))
			}
			showMessage("サーバーが応答しません", detail: "ログは \(logs) にあります。", retry: true)
		}
	}

	// The server's stdin is a pipe this process holds: when the app quits or crashes, the pipe closes and the server
	// stops itself and its claude runs (SHUKUDAI_EXIT_WITH_STDIN in server/index.ts).
	private func startServer() {
		let process = Process()
		process.executableURL = URL(fileURLWithPath: node)
		process.arguments = ["\(repo)/server/index.ts"]
		process.currentDirectoryURL = URL(fileURLWithPath: repo)
		var env = childEnvironment
		env["SHUKUDAI_EXIT_WITH_STDIN"] = "1"
		process.environment = env
		process.standardInput = Pipe()
		process.standardOutput = appendingLog("server.log")
		process.standardError = appendingLog("server.err.log")
		process.terminationHandler = { exited in
			Task { @MainActor in self.serverExited(exited) }
		}
		do {
			try process.run()
		} catch {
			showMessage("サーバーを起動できません", detail: "\(node): \(error.localizedDescription)", retry: true)
			return
		}
		server = process
		serverStarted = Date()
	}

	// scripts/deploy.sh stops the server after updating the checkout; starting it again picks up the new code.
	private func serverExited(_ exited: Process) {
		guard exited === server else { return }
		server = nil
		if Date().timeIntervalSince(serverStarted) >= minUptime {
			startServer()
		} else {
			showMessage(
				"サーバーが起動直後に止まりました",
				detail: "\(logs)/server.err.log を見てください。",
				retry: true
			)
		}
	}

	private func appendingLog(_ name: String) -> FileHandle? {
		let path = "\(logs)/\(name)"
		try? FileManager.default.createDirectory(atPath: logs, withIntermediateDirectories: true)
		if !FileManager.default.fileExists(atPath: path) { FileManager.default.createFile(atPath: path, contents: nil) }
		let handle = FileHandle(forWritingAtPath: path)
		handle?.seekToEndOfFile()
		return handle
	}

	private func serverAnswers() async -> Bool {
		var request = URLRequest(url: serverURL.appendingPathComponent("api/status"))
		request.timeoutInterval = 2
		guard let (_, response) = try? await URLSession.shared.data(for: request) else { return false }
		return (response as? HTTPURLResponse)?.statusCode == 200
	}

	private func showMessage(_ title: String, detail: String = "", retry: Bool = false) {
		let button = retry ? #"<p><a href="shukudai:retry">もう一度試す</a></p>"# : ""
		let html = """
			<!doctype html><meta charset="utf-8">
			<style>
			:root { color-scheme: light dark; }
			body { font: 14px system-ui, "Hiragino Sans", sans-serif; display: grid; place-items: center; height: 100vh; margin: 0; color: #5e5e65; }
			main { max-width: 420px; text-align: center; line-height: 1.7; }
			h1 { font-size: 15px; font-weight: 600; color: CanvasText; }
			a { color: #bc4229; }
			</style>
			<main><h1>\(title)</h1><p>\(detail)</p>\(button)</main>
			"""
		webView.loadHTMLString(html, baseURL: nil)
	}

	// MARK: Navigation

	private func isServerPage(_ url: URL) -> Bool {
		url.scheme == serverURL.scheme && url.host == serverURL.host && url.port == serverURL.port
	}

	func webView(
		_ webView: WKWebView,
		decidePolicyFor action: WKNavigationAction,
		decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
	) {
		guard let url = action.request.url else { return decisionHandler(.cancel) }
		if url.scheme == "shukudai" {
			decisionHandler(.cancel)
			openWhenServerAnswers()
		} else if isServerPage(url) || url.scheme == "about" {
			decisionHandler(.allow)
		} else {
			decisionHandler(.cancel)
			NSWorkspace.shared.open(url)
		}
	}

	// target="_blank" and window.open: hand the URL to the default browser instead of opening a window.
	func webView(
		_ webView: WKWebView,
		createWebViewWith configuration: WKWebViewConfiguration,
		for action: WKNavigationAction,
		windowFeatures: WKWindowFeatures
	) -> WKWebView? {
		if let url = action.request.url { NSWorkspace.shared.open(url) }
		return nil
	}

	func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
		openWhenServerAnswers()
	}

	// The server restarts on deploy; wait for it instead of leaving an error page.
	func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
		openWhenServerAnswers()
	}

	@objc func reload(_ sender: Any?) {
		if webView.url.map(isServerPage) == true { webView.reload() } else { openWhenServerAnswers() }
	}

	// MARK: Menus

	private func makeMainMenu() -> NSMenu {
		let main = NSMenu()

		let app = NSMenu()
		app.addItem(withTitle: "宿題について", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
		app.addItem(.separator())
		app.addItem(withTitle: "宿題を隠す", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
		let others = app.addItem(withTitle: "ほかを隠す", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
		others.keyEquivalentModifierMask = [.command, .option]
		app.addItem(.separator())
		app.addItem(withTitle: "宿題を終了", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
		main.addItem(submenu: app, title: "宿題")

		let edit = NSMenu(title: "編集")
		edit.addItem(withTitle: "取り消す", action: Selector(("undo:")), keyEquivalent: "z")
		let redo = edit.addItem(withTitle: "やり直す", action: Selector(("redo:")), keyEquivalent: "z")
		redo.keyEquivalentModifierMask = [.command, .shift]
		edit.addItem(.separator())
		edit.addItem(withTitle: "カット", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
		edit.addItem(withTitle: "コピー", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
		edit.addItem(withTitle: "ペースト", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
		edit.addItem(withTitle: "すべてを選択", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
		main.addItem(submenu: edit, title: "編集")

		let view = NSMenu(title: "表示")
		view.addItem(withTitle: "再読み込み", action: #selector(reload(_:)), keyEquivalent: "r")
		main.addItem(submenu: view, title: "表示")

		let windowMenu = NSMenu(title: "ウインドウ")
		windowMenu.addItem(withTitle: "しまう", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
		windowMenu.addItem(withTitle: "閉じる", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
		main.addItem(submenu: windowMenu, title: "ウインドウ")
		NSApp.windowsMenu = windowMenu

		return main
	}
}

extension NSMenu {
	func addItem(submenu: NSMenu, title: String) {
		let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
		item.submenu = submenu
		addItem(item)
	}
}

let delegate = AppDelegate()
NSApplication.shared.delegate = delegate
NSApplication.shared.setActivationPolicy(.regular)
NSApplication.shared.run()
