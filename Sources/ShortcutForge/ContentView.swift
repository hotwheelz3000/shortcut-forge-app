import SwiftUI

struct ContentView: View {
    var body: some View {
        // Charcoal under the clock and home bar too, so no black strips show.
        BuilderView()
            .ignoresSafeArea()
            .background(Color(uiColor: Palette.charcoal))
            .preferredColorScheme(.dark)
    }
}

/// Hosts the builder page in SwiftUI.
struct BuilderView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> WebViewController {
        WebViewController()
    }

    func updateUIViewController(_ controller: WebViewController, context: Context) {}
}
