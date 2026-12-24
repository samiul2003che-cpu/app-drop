# AppDrop — Self-Hosted App Download & Update Portal

A lightweight web application for uploading your app, publishing updated versions later, and letting anyone visit your site to download the latest (or any previous) release.

## Features

- **Public Download Page** (`/`): Clean landing page with your app icon, name, tagline, description, prominent **Download Latest** button, SHA-256 checksum verification, download counter, release notes, and full version history.
- **Protected Admin Upload Portal** (`/admin`): First-run password setup (hashed with `scrypt`), session cookie authentication, drag-and-drop uploads with live progress bar, auto-detection of platform from file extension (`.apk`, `.aab`, `.exe`, `.msi`, `.dmg`, `.ipa`, `.AppImage`, `.deb`, `.rpm`, `.zip`, etc.), and up to 2 GB per file (configurable).
- **Version Management**: Upload new builds and mark them as **Latest**, promote older releases back to latest, edit release notes, or delete outdated files.
- **App Customization**: Update your app icon, name, publisher, tagline, description, website link, and support email directly from the **App Settings** tab.
- **Mobile-First Control (PWA)**: Install AppDrop directly to your Android or iOS home screen (**Add to Home Screen**). Includes a thumb-friendly bottom tab bar (**Upload**, **Releases**, **Settings**, **Site**), native mobile sharing (`navigator.share`), bottom-sheet modals, `16px` no-zoom inputs on iOS, and home-screen shortcuts straight to **Upload Release** and **Manage Releases**.

## Quick Start

```bash
npm install
npm start
```

Open `http://localhost:3000` in your browser. Click **Upload / Manage** (or go to `/admin`) to create your admin password and publish your first release.

## Configuration

| Environment variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | Port the HTTP server listens on |
| `MAX_UPLOAD_MB` | `2048` | Maximum allowed file size per upload (in MB) |
| `ADMIN_PASSWORD` | *(unset)* | Optional initial admin password; if omitted, you set it in the browser on first visit to `/admin` |

## Data Storage

- Uploaded app builds are saved in `uploads/`
- Custom app icons are saved in `uploads/icons/`
- Release metadata and app settings are stored atomically in `data/store.json`

To deploy to a VPS, Render, Railway, Fly.io, or similar host, run `npm start` and attach a persistent volume for `data/` and `uploads/` so your uploaded builds survive restarts.
