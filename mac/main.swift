// 宿題.app: a window onto the shukudai server that launchd keeps running.
// Closing the window only hides it, so syncing goes on; the Dock icon brings it back.
// Links that leave the server open in the default browser.
import AppKit
import WebKit

let serverURL = URL(string: "http://127.0.0.1:4870/")!
let launchdLabel = "com.shukudai.server"

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
	private var window: NSWindow!
	private var webView: WKWebView!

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
		window.delegate = self
		window.center()
		window.setFrameAutosaveName("Main")
		window.makeKeyAndOrderFront(nil)

		openWhenServerAnswers()
	}

	func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
		window.makeKeyAndOrderFront(nil)
		return true
	}

	// ⌘W hides instead of closing, so the list and an unsent draft are still there on reopen.
	func windowShouldClose(_ sender: NSWindow) -> Bool {
		window.orderOut(nil)
		return false
	}

	// MARK: Server

	private func openWhenServerAnswers() {
		showMessage("宿題を開いています…")
		Task {
			if await serverAnswers() {
				webView.load(URLRequest(url: serverURL))
				return
			}
			kickstartServer()
			for _ in 0..<30 {
				try? await Task.sleep(for: .seconds(1))
				if await serverAnswers() {
					webView.load(URLRequest(url: serverURL))
					return
				}
			}
			showMessage(
				"サーバーが応答しません",
				detail: "常駐させていなければ、リポジトリで scripts/install-launchd.sh を実行してください。ログは ~/.shukudai/logs にあります。",
				retry: true
			)
		}
	}

	private func serverAnswers() async -> Bool {
		var request = URLRequest(url: serverURL.appendingPathComponent("api/status"))
		request.timeoutInterval = 2
		guard let (_, response) = try? await URLSession.shared.data(for: request) else { return false }
		return (response as? HTTPURLResponse)?.statusCode == 200
	}

	private func kickstartServer() {
		let process = Process()
		process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
		process.arguments = ["kickstart", "gui/\(getuid())/\(launchdLabel)"]
		try? process.run()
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

	// The server restarts on deploy; retry instead of leaving an error page.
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
