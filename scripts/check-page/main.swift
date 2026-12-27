// Loads the builder page in WebKit (the iPhone's web engine) with the app's own
// PageFiles.swift, then builds the sample, signs it with a stand-in, and decompiles
// it back, stops an endless loop, and undoes a paste. Run by the Build IPA workflow; see the "Check the page" step.
import AppKit
@preconcurrency import WebKit

extension Bundle {
    /// Stands in for the app's resource bundle, which holds Web/.
    static let module = Bundle(path: CommandLine.arguments[1]) ?? .main
}

let script = """
const wait = async (test, what) => {
  for (let i = 0; i < 600; i++) { if (test()) { return; } await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(what + ': ' + document.querySelector('#msg').textContent + ' ' + document.querySelector('#dmsg').textContent);
};
const msg = () => document.querySelector('#msg');
await wait(() => document.querySelector('#status span').textContent === 'ready', 'Python did not start');
document.querySelector('#do-build').click();
await wait(() => msg().className.includes('ok'), 'Build failed');
const first = msg().textContent;
document.querySelector('#get-shortcut').click();
await wait(() => msg().textContent.startsWith('signed'), 'Signing step failed');
document.querySelector('#tab-decompile').click();
document.querySelector('#do-decompile').click();
await wait(() => msg().textContent.startsWith('decompiled'), 'Decompile failed');
const second = msg().textContent;
document.querySelector('#do-build').click();
await wait(() => msg().textContent === first, 'Rebuild failed');
const before = document.querySelector('#editor textarea').value;
window.forgePaste('while True: pass');
document.querySelector('#do-build').click();
await wait(() => document.querySelector('#do-build').textContent === 'Stop', 'Stop button missing');
document.querySelector('#do-build').click();
await wait(() => msg().textContent.startsWith('stopped'), 'Stop failed');
await wait(() => document.querySelector('#status span').textContent === 'ready', 'Python did not restart');
document.querySelector('#undo').click();
if (document.querySelector('#editor textarea').value !== before) { throw new Error('Undo failed'); }
document.querySelector('#do-build').click();
await wait(() => msg().textContent === first, 'Build after Stop failed');
if (!document.querySelector('#list .row')) { throw new Error('Saved list is empty'); }
await document.fonts.ready;
return first + ' / ' + second;
"""

@MainActor
final class Check: NSObject, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    var signed = ""

    func userContentController(
        _ controller: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        let body = message.body as? [String: Any] ?? [:]
        switch body["op"] as? String {
        case "sign":
            signed = body["data"] as? String ?? ""
            replyHandler(true, nil)
        case "icloud":
            replyHandler(["name": "Back again", "data": signed], nil)
        case "version":
            replyHandler("Version", nil)
        default:
            replyHandler(true, nil)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation?) {
        Task {
            do {
                let result = try await webView.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page)
                print("Page works in WebKit: \(result ?? "")")
                exit(0)
            } catch {
                let info = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? error
                print("::error::Page check: \(info)")
                exit(1)
            }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation?, withError error: any Error) {
        print("::error::Page check: \(error)")
        exit(1)
    }
}

let check = Check()
let config = WKWebViewConfiguration()
config.setURLSchemeHandler(PageFiles(), forURLScheme: PageFiles.scheme)
config.userContentController.addScriptMessageHandler(check, contentWorld: .page, name: "app")
let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 402, height: 812), configuration: config)
web.navigationDelegate = check
if let home = PageFiles.home { web.load(URLRequest(url: home)) }
DispatchQueue.main.asyncAfter(deadline: .now() + 180) {
    print("::error::Page check: timed out")
    exit(1)
}
NSApplication.shared.setActivationPolicy(.prohibited)
NSApplication.shared.run()
