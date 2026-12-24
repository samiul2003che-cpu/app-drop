(() => {
  'use strict';

  const TOKEN_KEY = 'appdrop_gh_token';
  const DEFAULT_OWNER = 'samiul2003che-cpu';
  const DEFAULT_REPO = 'app-drop';

  const state = {
    owner: DEFAULT_OWNER,
    repo: DEFAULT_REPO,
    app: {
      name: 'Paperplane',
      publisher: 'App Publisher',
      tagline: 'Official downloads and updates straight from the developer.',
      description:
        'Download the latest version of this app directly. Every release includes version history, release notes, and verified download links hosted free on GitHub.',
      website: '',
      supportEmail: '',
      iconUrl: './default-icon.jpg',
    },
    latest: null,
    releases: [],
    totalDownloads: 0,
    token: localStorage.getItem(TOKEN_KEY) || '',
    authenticated: false,
    selectedFile: null,
    activeXhr: null,
    deleteTargetId: null,
    deferredInstallPrompt: null,
  };

  const $ = (id) => document.getElementById(id);

  // ---------- Helpers ----------

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    const val = bytes / Math.pow(1024, i);
    return `${val >= 100 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
  }

  function formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  }

  function detectPlatformFromName(name) {
    const lower = String(name || '').toLowerCase();
    if (lower.endsWith('.apk') || lower.endsWith('.aab')) return 'Android';
    if (lower.endsWith('.ipa')) return 'iOS';
    if (lower.endsWith('.exe') || lower.endsWith('.msi') || lower.endsWith('.msix')) return 'Windows';
    if (lower.endsWith('.dmg') || lower.endsWith('.pkg')) return 'macOS';
    if (lower.endsWith('.appimage') || lower.endsWith('.deb') || lower.endsWith('.rpm')) return 'Linux';
    if (lower.endsWith('.zip') || lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'Archive';
    return 'Universal';
  }

  function extractPlatformFromRelease(ghRel, asset) {
    if (asset && asset.name) return detectPlatformFromName(asset.name);
    const name = String(ghRel.name || '');
    const m = name.match(/\((Android|Windows|macOS|Linux|iOS|Archive|Universal)\)/i);
    if (m) return m[1];
    return 'Universal';
  }

  function toast(message, isError = false) {
    const container = $('toast-container');
    const el = document.createElement('div');
    el.className = `toast${isError ? ' toast-error' : ''}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3600);
  }

  function renderNotesInto(container, notes) {
    container.textContent = '';
    const raw = String(notes || '').trim();
    if (!raw) {
      const p = document.createElement('p');
      p.className = 'muted-text';
      p.textContent = 'No release notes provided for this version.';
      container.appendChild(p);
      return;
    }

    const lines = raw.split(/\r?\n/);
    let currentList = null;

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        currentList = null;
        continue;
      }
      if (/^[-*•]\s+/.test(trimmed)) {
        if (!currentList) {
          currentList = document.createElement('ul');
          container.appendChild(currentList);
        }
        const li = document.createElement('li');
        li.textContent = trimmed.replace(/^[-*•]\s+/, '');
        currentList.appendChild(li);
      } else {
        currentList = null;
        const p = document.createElement('p');
        p.textContent = trimmed;
        container.appendChild(p);
      }
    }
  }

  async function copyText(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      toast(successMsg);
    } catch {
      const input = document.createElement('textarea');
      input.value = text;
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      input.remove();
      toast(successMsg);
    }
  }

  function encodeUtf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  // ---------- GitHub API ----------

  async function ghFetch(endpoint, options = {}, overrideToken) {
    const token = overrideToken !== undefined ? overrideToken : state.token;
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.headers || {}),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const url = endpoint.startsWith('http') ? endpoint : `https://api.github.com${endpoint}`;
    const res = await fetch(url, { ...options, headers });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.message || `GitHub API error (${res.status})`;
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function mapGhReleases(rawList) {
    const mapped = rawList
      .filter((r) => !r.draft)
      .map((r) => {
        const asset = (r.assets && r.assets[0]) || null;
        const version = String(r.tag_name || r.name || '0.0.0').replace(/^v/i, '');
        const rawDigest = asset && typeof asset.digest === 'string' ? asset.digest : '';
        const sha256 = rawDigest.startsWith('sha256:') ? rawDigest.slice(7) : '';
        return {
          id: r.id,
          tagName: r.tag_name,
          version,
          platform: extractPlatformFromRelease(r, asset),
          channel: r.prerelease ? 'Beta' : 'Stable',
          notes: r.body || '',
          fileName: asset ? asset.name : 'No file attached',
          size: asset ? asset.size : 0,
          downloadUrl: asset ? asset.browser_download_url : r.html_url,
          hasAsset: Boolean(asset),
          sha256,
          downloads: asset ? asset.download_count || 0 : 0,
          isLatest: false,
          createdAt: r.published_at || r.created_at,
        };
      });

    // Latest = first non-prerelease release with an asset, else first release
    const latestIdx = mapped.findIndex((r) => r.channel === 'Stable' && r.hasAsset);
    if (latestIdx !== -1) {
      mapped[latestIdx].isLatest = true;
    } else if (mapped.length > 0) {
      mapped[0].isLatest = true;
    }
    return mapped;
  }

  // ---------- Routing (Hash-based for GitHub Pages) ----------

  function currentRoute() {
    const hash = window.location.hash || '#/';
    return hash.startsWith('#/admin') ? '/admin' : '/';
  }

  function navigate(route) {
    const targetHash = route === '/admin' ? '#/admin' : '#/';
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
    syncView();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function syncView() {
    const route = currentRoute();
    const isAdmin = route === '/admin';
    $('public-view').classList.toggle('hidden', isAdmin);
    $('admin-view').classList.toggle('hidden', !isAdmin);
    $('nav-download').classList.toggle('active', !isAdmin);
    const showMobileBar = isAdmin && state.authenticated;
    document.body.classList.toggle('admin-mobile-active', showMobileBar);
    $('mobile-admin-nav').classList.toggle('hidden', !showMobileBar);

    if (isAdmin) {
      renderAdminView();
    }
  }

  // ---------- Load Data ----------

  async function loadConfig() {
    try {
      const res = await fetch(`./app-config.json?t=${Date.now()}`, { cache: 'no-store' });
      if (res.ok) {
        const cfg = await res.json();
        state.app = { ...state.app, ...cfg };
        if (cfg.repoOwner) state.owner = cfg.repoOwner;
        if (cfg.repoName) state.repo = cfg.repoName;
      }
    } catch {}

    // Fallback auto-detect on *.github.io/<repo>
    if (window.location.hostname.endsWith('.github.io')) {
      const parts = window.location.pathname.split('/').filter(Boolean);
      const ownerFromHost = window.location.hostname.replace(/\.github\.io$/, '');
      if (ownerFromHost) state.owner = ownerFromHost;
      if (parts[0]) state.repo = parts[0];
    }
    if ($('token-repo-hint')) $('token-repo-hint').textContent = state.repo;
  }

  async function loadReleases() {
    try {
      const raw = await ghFetch(`/repos/${state.owner}/${state.repo}/releases?per_page=50`);
      state.releases = mapGhReleases(Array.isArray(raw) ? raw : []);
      state.latest = state.releases.find((r) => r.isLatest) || null;
      state.totalDownloads = state.releases.reduce((sum, r) => sum + (r.downloads || 0), 0);
    } catch (err) {
      console.error(err);
      if (err.status !== 404) {
        toast('Could not load releases from GitHub.', true);
      }
    }
    renderPublicView();
    if (state.authenticated) {
      renderAdminReleases();
      populateSettingsForm();
    }
  }

  async function verifyToken(token) {
    if (!token) return false;
    const repoData = await ghFetch(`/repos/${state.owner}/${state.repo}`, {}, token);
    if (repoData && repoData.permissions && repoData.permissions.push === false) {
      throw new Error('This token does not have Contents write permission for this repository.');
    }
    return true;
  }

  // ---------- Render Public View ----------

  function renderPublicView() {
    const app = state.app;
    document.title = `${app.name} — Official App Download`;
    const iconSrc = app.iconUrl || './default-icon.jpg';

    $('header-app-name').textContent = app.name;
    $('header-app-icon').src = iconSrc;
    $('hero-app-icon').src = iconSrc;
    $('hero-app-name').textContent = app.name;
    $('hero-publisher').textContent = app.publisher || 'App Publisher';
    $('hero-tagline').textContent = app.tagline || 'Official downloads and updates.';
    $('about-description').textContent = app.description || '';
    $('footer-copy').textContent = `© ${new Date().getFullYear()} ${app.publisher || app.name}`;

    const totalStr = state.totalDownloads.toLocaleString();
    $('footer-stats').textContent =
      state.releases.length > 0
        ? `${state.releases.length} ${state.releases.length === 1 ? 'release' : 'releases'} · ${totalStr} downloads`
        : 'Hosted free on GitHub Pages';

    const linksWrap = $('about-links');
    linksWrap.textContent = '';
    if (app.website) {
      const a = document.createElement('a');
      a.href = app.website;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.className = 'about-link-item';
      a.textContent = 'Visit website →';
      linksWrap.appendChild(a);
    }
    if (app.supportEmail) {
      const a = document.createElement('a');
      a.href = `mailto:${app.supportEmail}`;
      a.className = 'about-link-item';
      a.textContent = app.supportEmail;
      linksWrap.appendChild(a);
    }

    const latest = state.latest;
    if (latest) {
      $('hero-release-actions').classList.remove('hidden');
      $('hero-empty-state').classList.add('hidden');
      $('hero-meta-strip').classList.remove('hidden');

      $('hero-platform').textContent = latest.platform;
      const chBadge = $('hero-channel-badge');
      if (latest.channel === 'Beta') {
        chBadge.textContent = 'Beta';
        chBadge.className = 'badge badge-beta';
      } else {
        chBadge.textContent = 'Stable';
        chBadge.className = 'badge badge-neutral';
      }

      const dlBtn = $('btn-download-latest');
      dlBtn.href = latest.downloadUrl;
      $('download-latest-label').textContent = latest.hasAsset
        ? `Download v${latest.version} · ${formatBytes(latest.size)}`
        : `View v${latest.version}`;
      $('meta-version').textContent = `v${latest.version}`;
      $('meta-size').textContent = latest.hasAsset ? formatBytes(latest.size) : '—';
      $('meta-date').textContent = formatDate(latest.createdAt);
      $('meta-downloads').textContent = (latest.downloads || 0).toLocaleString();

      $('whats-new-version').textContent = `v${latest.version}`;
      renderNotesInto($('whats-new-body'), latest.notes);

      if (latest.sha256) {
        $('verify-checksum-box').classList.remove('hidden');
        $('latest-checksum').textContent = latest.sha256;
      } else {
        $('verify-checksum-box').classList.add('hidden');
      }
    } else {
      $('hero-release-actions').classList.add('hidden');
      $('hero-empty-state').classList.remove('hidden');
      $('hero-meta-strip').classList.add('hidden');
      $('hero-platform').textContent = 'Direct Release';
      $('hero-channel-badge').className = 'badge badge-neutral hidden';
      $('whats-new-version').textContent = 'No releases yet';
      $('verify-checksum-box').classList.add('hidden');
      $('whats-new-body').innerHTML =
        '<p class="muted-text">Release notes will appear here after you publish your first build.</p>';
    }

    const filterSelect = $('platform-filter');
    const prevVal = filterSelect.value || 'all';
    const platforms = [...new Set(state.releases.map((r) => r.platform))];
    filterSelect.textContent = '';
    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = 'All platforms';
    filterSelect.appendChild(allOpt);
    for (const plat of platforms) {
      const opt = document.createElement('option');
      opt.value = plat;
      opt.textContent = plat;
      filterSelect.appendChild(opt);
    }
    filterSelect.value = platforms.includes(prevVal) ? prevVal : 'all';
    $('platform-filter-wrap').classList.toggle('hidden', platforms.length <= 1);

    renderPublicReleasesList();
  }

  function renderPublicReleasesList() {
    const filter = $('platform-filter').value;
    const list = state.releases.filter((r) => filter === 'all' || r.platform === filter);
    const wrap = $('releases-list');
    wrap.textContent = '';

    $('release-count-label').textContent =
      state.releases.length === 0
        ? 'All published versions'
        : `${list.length} of ${state.releases.length} published ${state.releases.length === 1 ? 'version' : 'versions'}`;

    if (list.length === 0) {
      const p = document.createElement('p');
      p.className = 'muted-text empty-list-msg';
      p.textContent = state.releases.length === 0 ? 'No releases uploaded yet.' : 'No releases match this platform.';
      wrap.appendChild(p);
      return;
    }

    for (const rel of list) {
      const row = document.createElement('div');
      row.className = 'release-row';

      const main = document.createElement('div');
      main.className = 'release-main';

      const titleLine = document.createElement('div');
      titleLine.className = 'release-title-line';

      const ver = document.createElement('span');
      ver.className = 'release-ver';
      ver.textContent = `v${rel.version}`;
      titleLine.appendChild(ver);

      if (rel.isLatest) {
        const b = document.createElement('span');
        b.className = 'badge badge-latest';
        b.textContent = 'Latest';
        titleLine.appendChild(b);
      }
      if (rel.channel === 'Beta') {
        const b = document.createElement('span');
        b.className = 'badge badge-beta';
        b.textContent = 'Beta';
        titleLine.appendChild(b);
      }

      const platBadge = document.createElement('span');
      platBadge.className = 'badge badge-neutral';
      platBadge.textContent = rel.platform;
      titleLine.appendChild(platBadge);

      main.appendChild(titleLine);

      const meta = document.createElement('div');
      meta.className = 'release-meta';
      for (const piece of [
        rel.fileName,
        rel.hasAsset ? formatBytes(rel.size) : 'No file',
        formatDate(rel.createdAt),
        `${(rel.downloads || 0).toLocaleString()} downloads`,
      ]) {
        const span = document.createElement('span');
        span.textContent = piece;
        meta.appendChild(span);
      }
      main.appendChild(meta);

      if (rel.notes) {
        const notes = document.createElement('div');
        notes.className = 'release-notes-preview';
        renderNotesInto(notes, rel.notes);
        main.appendChild(notes);
      }

      const actions = document.createElement('div');
      actions.className = 'release-actions';

      const dlBtn = document.createElement('a');
      dlBtn.href = rel.downloadUrl;
      dlBtn.className = `btn btn-sm ${rel.isLatest ? 'btn-primary' : 'btn-secondary'}`;
      dlBtn.textContent = rel.hasAsset ? 'Download' : 'View';
      actions.appendChild(dlBtn);

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-subtle btn-sm';
      copyBtn.textContent = 'Link';
      copyBtn.addEventListener('click', () => {
        copyText(rel.downloadUrl, `Copied link for v${rel.version}`);
      });
      actions.appendChild(copyBtn);

      row.appendChild(main);
      row.appendChild(actions);
      wrap.appendChild(row);
    }
  }

  // ---------- Render Admin View ----------

  function renderAdminView() {
    const authed = state.authenticated;
    $('auth-gate').classList.toggle('hidden', authed);
    $('admin-dashboard').classList.toggle('hidden', !authed);
    const showMobileBar = currentRoute() === '/admin' && authed;
    document.body.classList.toggle('admin-mobile-active', showMobileBar);
    $('mobile-admin-nav').classList.toggle('hidden', !showMobileBar);

    if (authed) {
      renderAdminReleases();
      populateSettingsForm();
    }
  }

  function switchTab(name) {
    for (const tab of document.querySelectorAll('.tab')) {
      const active = tab.dataset.tab === name;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    }
    for (const btn of document.querySelectorAll('.mobile-nav-btn[data-tab]')) {
      btn.classList.toggle('active', btn.dataset.tab === name);
    }
    for (const panel of ['upload', 'manage', 'settings']) {
      $(`panel-${panel}`).classList.toggle('hidden', panel !== name);
    }
    if (window.innerWidth <= 780) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function renderAdminReleases() {
    const countStr = String(state.releases.length);
    $('admin-release-count').textContent = countStr;
    if ($('mobile-release-count')) $('mobile-release-count').textContent = countStr;
    const wrap = $('admin-releases-list');
    wrap.textContent = '';

    if (state.releases.length === 0) {
      const p = document.createElement('p');
      p.className = 'muted-text empty-list-msg';
      p.textContent = 'No releases uploaded yet. Switch to "Upload Release" to publish your first build.';
      wrap.appendChild(p);
      return;
    }

    for (const rel of state.releases) {
      const row = document.createElement('div');
      row.className = 'release-row';

      const main = document.createElement('div');
      main.className = 'release-main';

      const titleLine = document.createElement('div');
      titleLine.className = 'release-title-line';

      const ver = document.createElement('span');
      ver.className = 'release-ver';
      ver.textContent = `v${rel.version}`;
      titleLine.appendChild(ver);

      if (rel.isLatest) {
        const b = document.createElement('span');
        b.className = 'badge badge-latest';
        b.textContent = 'Latest';
        titleLine.appendChild(b);
      }
      if (rel.channel === 'Beta') {
        const b = document.createElement('span');
        b.className = 'badge badge-beta';
        b.textContent = 'Beta';
        titleLine.appendChild(b);
      }

      const plat = document.createElement('span');
      plat.className = 'badge badge-neutral';
      plat.textContent = rel.platform;
      titleLine.appendChild(plat);
      main.appendChild(titleLine);

      const meta = document.createElement('div');
      meta.className = 'release-meta';
      for (const piece of [
        rel.fileName,
        rel.hasAsset ? formatBytes(rel.size) : 'No file',
        formatDate(rel.createdAt),
        `${(rel.downloads || 0).toLocaleString()} downloads`,
      ]) {
        const s = document.createElement('span');
        s.textContent = piece;
        meta.appendChild(s);
      }
      main.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'release-actions';

      const dlBtn = document.createElement('a');
      dlBtn.href = rel.downloadUrl;
      dlBtn.className = 'btn btn-secondary btn-sm';
      dlBtn.textContent = 'Download';
      actions.appendChild(dlBtn);

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-subtle btn-sm';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => openEditModal(rel));
      actions.appendChild(editBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger-ghost btn-sm';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => openDeleteModal(rel));
      actions.appendChild(delBtn);

      row.appendChild(main);
      row.appendChild(actions);
      wrap.appendChild(row);
    }
  }

  function populateSettingsForm() {
    const app = state.app;
    $('setting-name').value = app.name || '';
    $('setting-publisher').value = app.publisher || '';
    $('setting-tagline').value = app.tagline || '';
    $('setting-description').value = app.description || '';
    $('setting-website').value = app.website || '';
    $('setting-email').value = app.supportEmail || '';
    $('setting-icon-url').value = app.iconUrl || './default-icon.jpg';
  }

  // ---------- Modals ----------

  function openEditModal(rel) {
    $('edit-release-id').value = String(rel.id);
    $('edit-version').value = rel.version;
    $('edit-platform').value = rel.platform;
    $('edit-channel').value = rel.channel || 'Stable';
    $('edit-notes').value = rel.notes || '';
    $('edit-error').classList.add('hidden');
    $('edit-modal').classList.remove('hidden');
  }

  function closeEditModal() {
    $('edit-modal').classList.add('hidden');
  }

  function openDeleteModal(rel) {
    state.deleteTargetId = rel.id;
    $('delete-modal-text').textContent = `This will permanently delete v${rel.version} (${rel.fileName}) from GitHub Releases.`;
    $('delete-modal').classList.remove('hidden');
  }

  function closeDeleteModal() {
    state.deleteTargetId = null;
    $('delete-modal').classList.add('hidden');
  }

  // ---------- File Dropzone ----------

  function setSelectedFile(file) {
    state.selectedFile = file || null;
    if (file) {
      $('dropzone-empty').classList.add('hidden');
      $('dropzone-selected').classList.remove('hidden');
      $('selected-file-name').textContent = file.name;
      $('selected-file-meta').textContent = formatBytes(file.size);
      $('release-platform').value = detectPlatformFromName(file.name);
      if (!$('release-version').value.trim()) {
        const match = file.name.match(/v?(\d+\.\d+(?:\.\d+)?)/i);
        if (match) $('release-version').value = match[1];
      }
    } else {
      $('dropzone-empty').classList.remove('hidden');
      $('dropzone-selected').classList.add('hidden');
      $('release-file-input').value = '';
    }
  }

  // ---------- Upload Asset to GitHub Releases ----------

  function uploadAssetWithProgress(uploadUrlTemplate, file) {
    return new Promise((resolve, reject) => {
      const baseUrl = uploadUrlTemplate.replace(/\{.*$/, '');
      const url = `${baseUrl}?name=${encodeURIComponent(file.name)}`;

      const xhr = new XMLHttpRequest();
      state.activeXhr = xhr;

      xhr.upload.addEventListener('progress', (ev) => {
        if (!ev.lengthComputable) return;
        const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
        $('upload-progress-bar').style.width = `${pct}%`;
        $('upload-progress-pct').textContent = `${pct}%`;
        if (pct === 100) {
          $('upload-progress-label').textContent = 'Finalizing on GitHub…';
        }
      });

      xhr.addEventListener('load', () => {
        state.activeXhr = null;
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(JSON.parse(xhr.responseText || '{}'));
        } else {
          let msg = `Asset upload failed (${xhr.status})`;
          try {
            msg = JSON.parse(xhr.responseText).message || msg;
          } catch {}
          reject(new Error(msg));
        }
      });

      xhr.addEventListener('error', () => {
        state.activeXhr = null;
        reject(new Error('Network error while uploading file to GitHub.'));
      });

      xhr.addEventListener('abort', () => {
        state.activeXhr = null;
        const err = new Error('Upload canceled.');
        err.aborted = true;
        reject(err);
      });

      xhr.open('POST', url);
      xhr.setRequestHeader('Authorization', `Bearer ${state.token}`);
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.setRequestHeader('Accept', 'application/vnd.github+json');
      xhr.send(file);
    });
  }

  // ---------- Event Bindings ----------

  function bindEvents() {
    document.addEventListener('click', (e) => {
      const routeEl = e.target.closest('[data-route]');
      if (routeEl) {
        e.preventDefault();
        navigate(routeEl.getAttribute('data-route'));
      }
    });

    $('nav-releases').addEventListener('click', (e) => {
      e.preventDefault();
      if (currentRoute() !== '/') {
        navigate('/');
      }
      setTimeout(() => $('releases')?.scrollIntoView({ behavior: 'smooth' }), 60);
    });

    window.addEventListener('hashchange', syncView);

    if (navigator.share && $('share-latest-label')) {
      $('share-latest-label').textContent = 'Share link';
    }

    $('btn-copy-latest-link').addEventListener('click', async () => {
      const url = state.latest?.downloadUrl || window.location.href;
      if (navigator.share) {
        try {
          await navigator.share({
            title: state.app.name,
            text: state.latest ? `Download ${state.app.name} v${state.latest.version}` : 'Download the latest release',
            url,
          });
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
      copyText(url, 'Download link copied to clipboard.');
    });

    $('btn-copy-checksum').addEventListener('click', () => {
      if (state.latest?.sha256) {
        copyText(state.latest.sha256, 'SHA-256 checksum copied.');
      }
    });

    $('platform-filter').addEventListener('change', renderPublicReleasesList);

    // PWA Install prompt
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      $('btn-install-app')?.classList.remove('hidden');
    });
    $('btn-install-app')?.addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice.catch(() => {});
      state.deferredInstallPrompt = null;
      $('btn-install-app').classList.add('hidden');
    });
    window.addEventListener('appinstalled', () => {
      $('btn-install-app')?.classList.add('hidden');
      toast('Installed to your home screen!');
    });

    // Token sign-in form
    $('auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('auth-error');
      errBox.classList.add('hidden');
      const token = $('auth-token').value.trim();
      const btn = $('auth-submit-btn');
      btn.disabled = true;
      btn.textContent = 'Checking token…';

      try {
        await verifyToken(token);
        state.token = token;
        state.authenticated = true;
        localStorage.setItem(TOKEN_KEY, token);
        $('auth-token').value = '';
        renderAdminView();
        await loadReleases();
        toast('Connected to GitHub!');
      } catch (err) {
        errBox.textContent = err.message || 'Invalid GitHub token.';
        errBox.classList.remove('hidden');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Connect & open uploader';
      }
    });

    function signOut() {
      localStorage.removeItem(TOKEN_KEY);
      state.token = '';
      state.authenticated = false;
      renderAdminView();
      toast('Signed out.');
    }

    $('btn-logout').addEventListener('click', signOut);
    $('btn-forget-token').addEventListener('click', signOut);

    // Tabs (desktop + mobile bottom nav)
    for (const tab of document.querySelectorAll('.tab, .mobile-nav-btn[data-tab]')) {
      tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    }

    // Dropzone
    const dropzone = $('file-dropzone');
    const fileInput = $('release-file-input');

    dropzone.addEventListener('click', (e) => {
      if (e.target.closest('#btn-clear-file')) return;
      fileInput.click();
    });
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener('change', () => {
      if (fileInput.files?.[0]) setSelectedFile(fileInput.files[0]);
    });
    $('btn-clear-file').addEventListener('click', (e) => {
      e.stopPropagation();
      setSelectedFile(null);
    });
    ['dragenter', 'dragover'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.add('drag-over');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.remove('drag-over');
      });
    });
    dropzone.addEventListener('drop', (e) => {
      const f = e.dataTransfer?.files?.[0];
      if (f) setSelectedFile(f);
    });

    // Publish new release
    $('upload-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('upload-error');
      errBox.classList.add('hidden');

      if (!state.selectedFile) {
        errBox.textContent = 'Please select an app file to upload.';
        errBox.classList.remove('hidden');
        return;
      }
      const version = $('release-version').value.trim().replace(/^v/i, '');
      if (!version) {
        errBox.textContent = 'Please enter a version number (e.g. 1.0.0).';
        errBox.classList.remove('hidden');
        return;
      }
      const platform = $('release-platform').value;
      const channel = $('release-channel').value;
      const notes = $('release-notes').value.trim();

      $('btn-publish-release').disabled = true;
      $('upload-progress-wrap').classList.remove('hidden');
      $('upload-progress-bar').style.width = '0%';
      $('upload-progress-pct').textContent = '0%';
      $('upload-progress-label').textContent = `Creating release v${version}…`;

      let createdRelease = null;
      try {
        createdRelease = await ghFetch(`/repos/${state.owner}/${state.repo}/releases`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tag_name: `v${version}`,
            name: `v${version} (${platform})`,
            body: notes,
            prerelease: channel === 'Beta',
            draft: false,
          }),
        });

        $('upload-progress-label').textContent = `Uploading ${state.selectedFile.name}…`;
        await uploadAssetWithProgress(createdRelease.upload_url, state.selectedFile);

        setSelectedFile(null);
        $('release-version').value = '';
        $('release-notes').value = '';
        toast(`Published v${version} to GitHub Releases!`);
        await loadReleases();
        switchTab('manage');
      } catch (err) {
        if (createdRelease && createdRelease.id && err.aborted) {
          await ghFetch(`/repos/${state.owner}/${state.repo}/releases/${createdRelease.id}`, {
            method: 'DELETE',
          }).catch(() => {});
          toast('Upload canceled.');
        } else {
          errBox.textContent = err.message || 'Upload failed.';
          errBox.classList.remove('hidden');
        }
      } finally {
        $('btn-publish-release').disabled = false;
        $('upload-progress-wrap').classList.add('hidden');
      }
    });

    $('btn-cancel-upload').addEventListener('click', () => {
      if (state.activeXhr) state.activeXhr.abort();
    });

    // Save app settings to docs/app-config.json via GitHub Contents API
    $('settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('settings-error');
      errBox.classList.add('hidden');
      const btn = $('btn-save-settings');
      btn.disabled = true;

      try {
        const updated = {
          name: $('setting-name').value.trim(),
          publisher: $('setting-publisher').value.trim(),
          tagline: $('setting-tagline').value.trim(),
          description: $('setting-description').value.trim(),
          website: $('setting-website').value.trim(),
          supportEmail: $('setting-email').value.trim(),
          iconUrl: $('setting-icon-url').value.trim() || './default-icon.jpg',
          repoOwner: state.owner,
          repoName: state.repo,
        };

        let sha;
        try {
          const existing = await ghFetch(`/repos/${state.owner}/${state.repo}/contents/docs/app-config.json`);
          sha = existing.sha;
        } catch {}

        await ghFetch(`/repos/${state.owner}/${state.repo}/contents/docs/app-config.json`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: `Update app details for ${updated.name}`,
            content: encodeUtf8ToBase64(JSON.stringify(updated, null, 2) + '\n'),
            ...(sha ? { sha } : {}),
          }),
        });

        state.app = updated;
        renderPublicView();
        toast('Saved! Live site will refresh shortly.');
      } catch (err) {
        errBox.textContent = err.message || 'Could not save settings.';
        errBox.classList.remove('hidden');
      } finally {
        btn.disabled = false;
      }
    });

    // Edit release modal
    $('edit-modal-close').addEventListener('click', closeEditModal);
    $('edit-modal-cancel').addEventListener('click', closeEditModal);
    $('edit-modal').addEventListener('click', (e) => {
      if (e.target === $('edit-modal')) closeEditModal();
    });
    $('edit-release-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('edit-release-id').value;
      const errBox = $('edit-error');
      errBox.classList.add('hidden');
      const version = $('edit-version').value.trim().replace(/^v/i, '');
      const platform = $('edit-platform').value;
      const channel = $('edit-channel').value;
      const notes = $('edit-notes').value;

      try {
        await ghFetch(`/repos/${state.owner}/${state.repo}/releases/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tag_name: `v${version}`,
            name: `v${version} (${platform})`,
            body: notes,
            prerelease: channel === 'Beta',
          }),
        });
        closeEditModal();
        toast('Release updated.');
        await loadReleases();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });

    // Delete release modal
    $('delete-modal-close').addEventListener('click', closeDeleteModal);
    $('delete-modal-cancel').addEventListener('click', closeDeleteModal);
    $('delete-modal').addEventListener('click', (e) => {
      if (e.target === $('delete-modal')) closeDeleteModal();
    });
    $('delete-modal-confirm').addEventListener('click', async () => {
      if (!state.deleteTargetId) return;
      const target = state.releases.find((r) => r.id === state.deleteTargetId);
      try {
        await ghFetch(`/repos/${state.owner}/${state.repo}/releases/${state.deleteTargetId}`, {
          method: 'DELETE',
        });
        if (target && target.tagName) {
          await ghFetch(`/repos/${state.owner}/${state.repo}/git/refs/tags/${encodeURIComponent(target.tagName)}`, {
            method: 'DELETE',
          }).catch(() => {});
        }
        closeDeleteModal();
        toast('Release deleted.');
        await loadReleases();
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  // ---------- Init ----------
  async function init() {
    bindEvents();
    await loadConfig();

    if (state.token) {
      try {
        await verifyToken(state.token);
        state.authenticated = true;
      } catch {
        localStorage.removeItem(TOKEN_KEY);
        state.token = '';
        state.authenticated = false;
      }
    }

    syncView();
    await loadReleases();

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      });
    }
  }

  init();
})();
