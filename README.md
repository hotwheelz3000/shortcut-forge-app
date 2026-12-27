# unqforge (offline builder)

An iPhone app that turns Python into iOS Shortcuts, with the same screen as the unqx.site/sclib builder, which went offline in December 2026. Unofficial: [unqforge](https://github.com/anupml/unqforge) is by Anup (MIT License), and this app isn't made by or affiliated with him.

- **Build:** runs your Python on the phone with the real unqforge library, so every action is checked against its list of 596. No internet needed.
- **Sign & download .shortcut:** signs the shortcut with [Shortcuty](https://sign.shortcuty.app/) (free, no key), then opens the share sheet so you can pick Shortcuts. The shortcut is uploaded to Shortcuty, so keep passwords out of the code.
- **Download .plist:** the unsigned file.
- **Decompile:** turns a shortcut back into Python, from its iCloud link or a .plist file. Signed .shortcut files can't be read directly; use the iCloud link.
- **Paste button:** replaces the code in the editor with what you copied.
- **Build with AI, Guide, Showcase:** the prompt and the three files for Claude or ChatGPT, unqforge's guide and action reference, and the projects listed in its README.

## Download

Every push to `main` gets its own release with an unsigned IPA. The newest one is at `https://github.com/hotwheelz3000/shortcut-forge-app/releases/latest`. Sign it when installing (Signulous, Sideloadly, AltStore).

## How it's put together

- `Sources/ShortcutForge/Web/`: the page (`index.html`, `app.css`, `app.js`), Python ([Pyodide](https://pyodide.org)), `unqforge.zip` (the library at commit 4893152 and its `topython.py` decompiler, unchanged) and its docs.
- `WebViewController.swift`: shows the page, and handles Paste, sharing and links.
- `PageFiles.swift`: serves the page's files to the web view.
- `ShortcutServices.swift`: Shortcuty signing and iCloud links.

To update unqforge, replace `unqforge.zip` and the files in `Web/docs/` from its repo. Licenses are in `Web/docs/licenses.md`, shown in the app under MIT License at the bottom of the page.

Built with [xtool](https://xtool.sh) on GitHub Actions (`.github/workflows/build-ipa.yml`). Push to a branch first; when that build passes, fast-forward `main` to it. The version is in `ShortcutForge-Info.plist`.

Before each build, `scripts/check-page/` opens the page in WebKit and runs a build and a decompile. It uses a stand-in for signing, so it never contacts Shortcuty.
