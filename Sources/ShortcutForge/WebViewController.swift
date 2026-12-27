import UIKit
@preconcurrency import WebKit

/// unqforge's logo colors.
enum Palette {
    static let charcoal = UIColor(red: 0x1E / 255.0, green: 0x1D / 255.0, blue: 0x19 / 255.0, alpha: 1)
    static let cream = UIColor(red: 0xE9 / 255.0, green: 0xE3 / 255.0, blue: 0xD5 / 255.0, alpha: 1)
}

/// The builder page (Web/index.html) with a native Paste button. The page asks for
/// anything it can't do itself through `webkit.messageHandlers.app`.
final class WebViewController: UIViewController {
    private var webView: WKWebView?
    private let pasteButton = UIButton(type: .system)
    private let toast = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.charcoal

        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(PageFiles(), forURLScheme: PageFiles.scheme)
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "app")

        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.allowsBackForwardNavigationGestures = true
        web.isOpaque = false
        web.backgroundColor = Palette.charcoal
        web.scrollView.backgroundColor = Palette.charcoal
        web.scrollView.bounces = false
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        webView = web
        setUpPasteButton()
        setUpToast()

        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        if let home = PageFiles.home { web.load(URLRequest(url: home)) }
    }

    // MARK: Paste button

    private func setUpPasteButton() {
        var config = UIButton.Configuration.filled()
        config.title = L10n.pasteButton
        config.image = UIImage(systemName: "doc.on.clipboard")
        config.imagePadding = 4
        config.buttonSize = .small
        config.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold)
        config.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 12, bottom: 8, trailing: 14)
        config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
            var out = attributes
            out.font = .systemFont(ofSize: 15, weight: .semibold)
            return out
        }
        config.cornerStyle = .capsule
        config.baseBackgroundColor = Palette.charcoal
        config.baseForegroundColor = Palette.cream
        config.background.strokeColor = Palette.cream
        config.background.strokeWidth = 1
        pasteButton.configuration = config
        pasteButton.accessibilityHint = L10n.pasteHint
        pasteButton.layer.shadowColor = UIColor.black.cgColor
        pasteButton.layer.shadowOpacity = 0.4
        pasteButton.layer.shadowRadius = 6
        pasteButton.layer.shadowOffset = CGSize(width: 0, height: 2)
        pasteButton.addTarget(self, action: #selector(pasteTapped), for: .touchUpInside)
        pasteButton.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(pasteButton)

        NSLayoutConstraint.activate([
            pasteButton.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16),
            pasteButton.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -16),
        ])
    }

    @objc private func pasteTapped() {
        guard let text = UIPasteboard.general.string, !text.isEmpty else {
            showToast(L10n.clipboardEmpty)
            return
        }
        Task {
            let done = try? await webView?.callAsyncJavaScript(
                "return window.forgePaste(text);",
                arguments: ["text": text],
                in: nil,
                contentWorld: .page
            )
            if done is String { showToast(L10n.pasted) }
        }
    }

    // MARK: Toast

    private func setUpToast() {
        toast.font = .preferredFont(forTextStyle: .subheadline)
        toast.textColor = .white
        toast.backgroundColor = UIColor(white: 0.15, alpha: 0.95)
        toast.textAlignment = .center
        toast.layer.cornerRadius = 14
        toast.layer.masksToBounds = true
        toast.alpha = 0
        toast.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(toast)

        NSLayoutConstraint.activate([
            toast.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            toast.bottomAnchor.constraint(equalTo: pasteButton.topAnchor, constant: -12),
            toast.heightAnchor.constraint(equalToConstant: 32),
            toast.widthAnchor.constraint(greaterThanOrEqualToConstant: 140),
        ])
    }

    private func showToast(_ message: String) {
        toast.text = "  \(message)  "
        UIAccessibility.post(notification: .announcement, argument: message)
        UIView.animate(withDuration: 0.2) { self.toast.alpha = 1 }
        UIView.animate(withDuration: 0.3, delay: 1.6, options: []) { self.toast.alpha = 0 }
    }

    // MARK: Sharing files

    private func share(_ data: Data, as name: String) throws {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appendingPathComponent(name)
        try data.write(to: file)
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = pasteButton
        present(sheet, animated: true)
    }
}

// MARK: - Requests from the page

extension WebViewController: WKScriptMessageHandlerWithReply {
    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        let body = message.body as? [String: Any] ?? [:]
        let request = PageRequest(
            op: body["op"] as? String ?? "",
            name: body["name"] as? String ?? "",
            text: (body["text"] ?? body["link"]) as? String ?? "",
            data: (body["data"] as? String).flatMap { Data(base64Encoded: $0) },
            show: body["show"] as? Bool ?? true
        )
        Task {
            do {
                replyHandler(try await answer(request), nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }
    }

    private struct PageRequest {
        let op: String
        let name: String
        let text: String
        let data: Data?
        let show: Bool
    }

    private func answer(_ request: PageRequest) async throws -> Any {
        switch request.op {
        case "version":
            return BuildInfo.label
        case "paste":
            pasteButton.isHidden = !request.show
        case "read":
            return try KeptFiles.read(request.name)
        case "write":
            try KeptFiles.write(request.text, to: request.name)
        case "copy":
            UIPasteboard.general.string = request.text
        case "share":
            guard let data = request.data else { break }
            try share(data, as: request.name)
        case "doc":
            guard ["sclib.py", "guide.md", "actions.md"].contains(request.name) else { break }
            let file = PageFiles.folder.appendingPathComponent("docs/\(request.name)")
            try share(Data(contentsOf: file), as: request.name)
        case "sign":
            guard let data = request.data else { break }
            let signed = try await Signer.sign(data, name: request.name)
            try share(signed, as: "\(request.name).shortcut")
        case "icloud":
            let found = try await SharedShortcut.load(request.text)
            return ["name": found.name, "data": found.plist.base64EncodedString()]
        default:
            break
        }
        return true
    }
}

// MARK: - Navigation

extension WebViewController: WKNavigationDelegate {
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url, url.scheme != PageFiles.scheme else {
            decisionHandler(.allow)
            return
        }
        // Everything outside the app's own page opens in Safari.
        decisionHandler(.cancel)
        if navigationAction.navigationType == .linkActivated, ["http", "https"].contains(url.scheme) {
            UIApplication.shared.open(url)
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }
}
