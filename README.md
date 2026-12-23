# Toolityy Suite

> **All-in-one, 100% local, offline desktop productivity & media suite** — Office (`.docx`, `.xlsx`, `.pptx`), Pro PDF Editor, Live IMAP/SMTP Mail, Layer Photo Studio, Multitrack Video Editor, Hi-Fi Music Player, AES-256 Vault, Toolityy Drop & 50+ tools.  
> Website: **[https://toolityy.com](https://toolityy.com)** • Downloads: **[https://toolityy.com/suite](https://toolityy.com/suite)**

---

## Core Principles

- **100% Free & MIT Open Source** — zero ads, zero subscriptions, zero artificial limits.
- **Zero Cloud & Offline-First** — all document, photo, audio, video, and encryption processing executes locally on your device.
- **Zero Generative AI / External LLMs** — deterministic local algorithms and inspectable open-source engines (Rust, FFmpeg, PDF.js, pdf-lib, Tesseract.js).
- **Lightweight** — runs smoothly starting at **2 GB RAM** (4–8 GB recommended for video/photo pro editing) and **~250 MB disk space** on Windows 10/11 (x64), macOS 11+ (Universal Apple Silicon & Intel), and Linux (x64 AppImage / DEB / RPM).

---

## Key Modules (`toolityy-365-rust`)

- **Office Suite** : Word processor (`.docx`/PDF/HTML/Markdown), Spreadsheets (`.xlsx`/CSV/charts/formulas), Slides (`.pptx`/PDF 16:9), plus 300 real structured templates across 33 countries and jurisdictions.
- **Pro PDF Editor** : Edit text, signatures, initials, AcroForm interactive fields, redaction (200 DPI flatten), Bates numbering, CropBox, OCR, Preflight, Diff v2.
- **Unified Mail, Calendar & Contacts** : Real-time multi-account IMAP/SMTP with deterministic local anti-phishing shield.
- **Viewer & Pro Photo Studio** : Live layers, masks, curves, levels, HSL mixer, RAW development, liquify, spot healing, 1-click edge cutout.
- **Multitrack Video Editor & Universal Media Player** : Trim, snapping, silence removal, karaoke subtitles, Chroma Key, MP4/GIF export via FFmpeg + DLNA/UPnP server.
- **Hi-Fi Music Player** : 10-band EQ, Bit-Perfect mode, configurable crossfade & gapless playback, spectrum & VU meter.
- **Security & Utilities** : AES-256-GCM encrypted vault + Windows Hello, EXIF/GPS scrubber, duplicate finder, disk radar, file shredder, Toolityy Drop (QR/PIN LAN transfer), 3 themes (Light, Dark, Ultra Girly), 31 languages.

---

## Development Setup

### Prerequisites

- **Node.js** 22+ and **npm**
- **Rust** stable toolchain (`cargo`, `rustc`)
- Platform build deps for **Tauri v2** (WebView2 on Windows, Xcode Command Line Tools on macOS, WebKitGTK 4.1 on Linux)

### Run & Test

```bash
cd toolityy-365-rust
npm install
npx tsc --noEmit
npx vitest run
npm run build
```

### Build Native Bundles (Tauri v2)

```bash
cd toolityy-365-rust
npx tauri build
```

---

## Architecture Notes

- **Frontend** (`toolityy-365-rust/src/`): TypeScript, Vite, CSS themes, modular workspaces.
- **Native Backend** (`toolityy-365-rust/src-tauri/`): Rust + Tauri v2 (IMAP/SMTP, AES-256-GCM + Scrypt/DPAPI vault, SHA-256 verified auto-updater, FFmpeg bridge, LAN HTTP Drop & DLNA server).
- **CI Releases** (`.github/workflows/build-toolityy-suite.yml`): Automated cross-platform builds for Windows (`.msi`, `.exe`), macOS (`Universal .dmg`), and Linux (`.AppImage`, `.deb`, `.rpm`).

---

## License

Released under the [MIT License](LICENSE).
