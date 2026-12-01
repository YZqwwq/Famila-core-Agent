import SwiftUI
import WebKit

@main
struct FamilaApp: App {
    var body: some Scene {
        WindowGroup { ChatView().ignoresSafeArea(.container, edges: .bottom) }
    }
}

struct ChatView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> ChatController { ChatController() }
    func updateUIViewController(_ controller: ChatController, context: Context) {}
}

final class ChatController: UIViewController, WKNavigationDelegate {
    private let web = WKWebView()
    private let retry = UIButton(type: .system)
    private let origin = (Bundle.main.object(forInfoDictionaryKey: "FamilaOrigin") as? String).flatMap(URL.init(string:))

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        web.navigationDelegate = self
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        retry.translatesAutoresizingMaskIntoConstraints = false
        retry.setTitle("连接失败，点此重试", for: .normal)
        retry.addTarget(self, action: #selector(loadChat), for: .touchUpInside)
        view.addSubview(retry)
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor), web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            retry.centerXAnchor.constraint(equalTo: view.centerXAnchor), retry.centerYAnchor.constraint(equalTo: view.centerYAnchor)
        ])
        loadChat()
    }

    private var checkedRelease = false
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !checkedRelease, let origin, origin.scheme == "https",
              let current = Int(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") else { return }
        checkedRelease = true
        let endpoint = origin.appendingPathComponent("updates/ios")
        Task {
            struct Release: Decodable { let build: Int; let url: URL }
            guard let (data, response) = try? await URLSession.shared.data(from: endpoint),
                  (response as? HTTPURLResponse)?.statusCode == 200,
                  let release = try? JSONDecoder().decode(Release.self, from: data), release.build > current,
                  release.url.scheme == "https", ["apps.apple.com","testflight.apple.com"].contains(release.url.host ?? ""),
                  release.url.user == nil, release.url.password == nil, release.url.port == nil,
                  view.window != nil else { return }
            let alert = UIAlertController(title: "Famila 有新版本", message: "版本 \(release.build) 已发布。", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "稍后", style: .cancel))
            alert.addAction(UIAlertAction(title: "查看更新", style: .default) { _ in UIApplication.shared.open(release.url) })
            present(alert, animated: true)
        }
    }

    @objc private func loadChat() {
        guard let origin, origin.scheme == "https", origin.host != nil else {
            retry.setTitle("请配置 Famila HTTPS 服务地址", for: .normal)
            return
        }
        retry.isHidden = true
        web.load(URLRequest(url: origin))
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        let allowed = url?.scheme == "https" && url?.host == origin?.host && (url?.port ?? 443) == (origin?.port ?? 443)
        decisionHandler(allowed && action.targetFrame != nil ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { retry.isHidden = false }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { retry.isHidden = false }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { retry.isHidden = false }
}
