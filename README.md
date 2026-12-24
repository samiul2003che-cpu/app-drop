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
| `DATA_ROOT` | *(project root)* | Base directory for both `data/` and `uploads/` (set to `/var/data` or `/data` on cloud hosts with a single persistent volume) |
| `MAX_UPLOAD_MB` | `2048` | Maximum allowed file size per upload (in MB) |
| `ADMIN_PASSWORD` | *(unset)* | Optional initial admin password; if omitted, you set it in the browser on first visit to `/admin` |

## One-Click Deploy

- **Render**: Open [`render.com/deploy?repo=https://github.com/samiul2003che-cpu/app-drop`](https://render.com/deploy?repo=https://github.com/samiul2003che-cpu/app-drop) (uses `render.yaml` with a persistent disk at `/var/data`).
- **Railway**: Create a new project from `samiul2003che-cpu/app-drop` (uses `Dockerfile` + `railway.json`). Attach a volume mounted at `/data`.
- **Docker / VPS**:
  ```bash
  docker build -t app-drop .
  docker run -d -p 3000:3000 -v appdrop_data:/data --name app-drop app-drop
  ```

## Data Storage

- Uploaded app builds are saved in `<DATA_ROOT>/uploads/`
- Custom app icons are saved in `<DATA_ROOT>/uploads/icons/`
- Release metadata and app settings are stored atomically in `<DATA_ROOT>/data/store.json`
