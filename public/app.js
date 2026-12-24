(() => {
  'use strict';

  const state = {
    app: null,
    latest: null,
    releases: [],
    totalDownloads: 0,
    maxUploadMb: 2048,
    auth: { configured: false, authenticated: false },
    selectedFile: null,
    activeXhr: null,
    deleteTargetId: null,
    deferredInstallPrompt: null,
  };

  // ---------- Helpers ----------

  const $ = (id) => document.getElementById(id);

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

  function toast(message, isError = false) {
    const container = $('toast-container');
    const el = document.createElement('div');
    el.className = `toast${isError ? ' toast-error' : ''}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3400);
  }

  // Safely render plain text with "- " bullet lists (no innerHTML injection)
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

  async function apiJson(url, options = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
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

  // ---------- Routing ----------

  function currentRoute() {
    return window.location.pathname.startsWith('/admin') ? '/admin' : '/';
  }

  function navigate(route) {
    if (window.location.pathname !== route) {
      history.pushState({}, '', route);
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
    document.body.classList.toggle('admin-mobile-active', isAdmin && state.auth.authenticated);
    $('mobile-admin-nav').classList.toggle('hidden', !(isAdmin && state.auth.authenticated));

    if (isAdmin) {
      renderAdminView();
    }
  }

  // ---------- Data Loading ----------

  async function loadAppData() {
    try {
      const data = await apiJson('/api/app');
      state.app = data.app;
      state.latest = data.latest;
      state.releases = data.releases || [];
      state.totalDownloads = data.totalDownloads || 0;
      state.maxUploadMb = data.maxUploadMb || 2048;
      renderPublicView();
      if (state.auth.authenticated) {
        renderAdminReleases();
        populateSettingsForm();
      }
    } catch (err) {
      console.error(err);
      toast('Could not load app data from server.', true);
    }
  }

  async function loadAuthStatus() {
    try {
      const data = await apiJson('/api/auth/status');
      state.auth = data;
      if (currentRoute() === '/admin') {
        renderAdminView();
      }
    } catch (err) {
      console.error(err);
    }
  }

  // ---------- Render Public View ----------

  function renderPublicView() {
    const app = state.app;
    if (!app) return;

    document.title = `${app.name} — Official App Download`;
    const iconSrc = app.iconUrl || '/default-icon.jpg';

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
        : '';

    // About links
    const linksWrap = $('about-links');
    linksWrap.textContent = '';
    if (app.website) {
      const a = document.createElement('a');
      a.href = app.website;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.className = 'about-link-item';
      a.textContent = `Visit website →`;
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

      $('download-latest-label').textContent = `Download v${latest.version} · ${formatBytes(latest.size)}`;
      $('meta-version').textContent = `v${latest.version}`;
      $('meta-size').textContent = formatBytes(latest.size);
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

    // Platform filter options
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
      meta.innerHTML = '';
      for (const piece of [
        rel.fileName,
        formatBytes(rel.size),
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
      dlBtn.href = `/api/download/${encodeURIComponent(rel.id)}`;
      dlBtn.className = `btn btn-sm ${rel.isLatest ? 'btn-primary' : 'btn-secondary'}`;
      dlBtn.textContent = 'Download';
      dlBtn.addEventListener('click', () => {
        setTimeout(loadAppData, 1000);
      });
      actions.appendChild(dlBtn);

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-subtle btn-sm';
      copyBtn.textContent = 'Link';
      copyBtn.addEventListener('click', () => {
        copyText(`${window.location.origin}/api/download/${encodeURIComponent(rel.id)}`, `Copied link for v${rel.version}`);
      });
      actions.appendChild(copyBtn);

      row.appendChild(main);
      row.appendChild(actions);
      wrap.appendChild(row);
    }
  }

  // ---------- Render Admin View ----------

  function renderAdminView() {
    const authed = state.auth.authenticated;
    $('auth-gate').classList.toggle('hidden', authed);
    $('admin-dashboard').classList.toggle('hidden', !authed);
    const showMobileBar = currentRoute() === '/admin' && authed;
    document.body.classList.toggle('admin-mobile-active', showMobileBar);
    $('mobile-admin-nav').classList.toggle('hidden', !showMobileBar);

    if (!authed) {
      const setupMode = !state.auth.configured;
      $('auth-title').textContent = setupMode ? 'Create admin password' : 'Admin sign in';
      $('auth-subtitle').textContent = setupMode
        ? 'Set a password to protect app uploads and version management on this website.'
        : 'Enter your password to upload releases and manage your app.';
      $('auth-confirm-wrap').classList.toggle('hidden', !setupMode);
      $('auth-password-confirm').required = setupMode;
      $('auth-password').setAttribute('autocomplete', setupMode ? 'new-password' : 'current-password');
      $('auth-submit-btn').textContent = setupMode ? 'Set password & continue' : 'Sign in';
      $('auth-error').classList.add('hidden');
    } else {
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
        formatBytes(rel.size),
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

      if (!rel.isLatest) {
        const setBtn = document.createElement('button');
        setBtn.type = 'button';
        setBtn.className = 'btn btn-secondary btn-sm';
        setBtn.textContent = 'Set latest';
        setBtn.addEventListener('click', async () => {
          try {
            await apiJson(`/api/admin/releases/${encodeURIComponent(rel.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ isLatest: true }),
            });
            toast(`v${rel.version} is now the latest release.`);
            await loadAppData();
          } catch (err) {
            toast(err.message, true);
          }
        });
        actions.appendChild(setBtn);
      }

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
    if (!state.app) return;
    $('settings-icon-preview').src = state.app.iconUrl || '/default-icon.jpg';
    $('setting-name').value = state.app.name || '';
    $('setting-publisher').value = state.app.publisher || '';
    $('setting-tagline').value = state.app.tagline || '';
    $('setting-description').value = state.app.description || '';
    $('setting-website').value = state.app.website || '';
    $('setting-email').value = state.app.supportEmail || '';
  }

  // ---------- Modals ----------

  function openEditModal(rel) {
    $('edit-release-id').value = rel.id;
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
    $('delete-modal-text').textContent = `This will permanently delete v${rel.version} (${rel.fileName}) from the server.`;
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
      const detected = detectPlatformFromName(file.name);
      $('release-platform').value = detected;
      // Suggest version from filename if version field is empty (e.g. myapp-1.2.3.apk)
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

  // ---------- Event Bindings ----------

  function bindEvents() {
    // Route links
    document.addEventListener('click', (e) => {
      const routeEl = e.target.closest('[data-route]');
      if (routeEl) {
        e.preventDefault();
        navigate(routeEl.getAttribute('data-route'));
      }
    });

    $('nav-releases').addEventListener('click', (e) => {
      if (currentRoute() !== '/') {
        e.preventDefault();
        navigate('/');
        setTimeout(() => {
          $('releases').scrollIntoView({ behavior: 'smooth' });
        }, 60);
      }
    });

    window.addEventListener('popstate', syncView);

    // Public buttons
    $('btn-download-latest').addEventListener('click', () => {
      setTimeout(loadAppData, 1000);
    });

    if (navigator.share && $('share-latest-label')) {
      $('share-latest-label').textContent = 'Share link';
    }

    $('btn-copy-latest-link').addEventListener('click', async () => {
      const url = `${window.location.origin}/api/download/latest`;
      if (navigator.share) {
        try {
          await navigator.share({
            title: state.app?.name || 'App Download',
            text: state.latest ? `Download ${state.app?.name || 'App'} v${state.latest.version}` : 'Download the latest release',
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

    // PWA Install prompt (Android Chrome / desktop Chromium)
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      $('btn-install-app')?.classList.remove('hidden');
    });
    $('btn-install-app')?.addEventListener('click', async () => {
      const promptEvent = state.deferredInstallPrompt;
      if (!promptEvent) return;
      promptEvent.prompt();
      await promptEvent.userChoice.catch(() => {});
      state.deferredInstallPrompt = null;
      $('btn-install-app').classList.add('hidden');
    });
    window.addEventListener('appinstalled', () => {
      $('btn-install-app')?.classList.add('hidden');
      toast('Installed to your home screen!');
    });

    // Auth form
    $('auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('auth-error');
      errBox.classList.add('hidden');
      const password = $('auth-password').value;

      if (!state.auth.configured) {
        const confirm = $('auth-password-confirm').value;
        if (password.length < 6) {
          errBox.textContent = 'Password must be at least 6 characters.';
          errBox.classList.remove('hidden');
          return;
        }
        if (password !== confirm) {
          errBox.textContent = 'Passwords do not match.';
          errBox.classList.remove('hidden');
          return;
        }
      }

      try {
        const endpoint = state.auth.configured ? '/api/auth/login' : '/api/auth/setup';
        await apiJson(endpoint, {
          method: 'POST',
          body: JSON.stringify({ password }),
        });
        state.auth = { configured: true, authenticated: true };
        $('auth-password').value = '';
        $('auth-password-confirm').value = '';
        renderAdminView();
        toast(endpoint.includes('setup') ? 'Admin password created!' : 'Signed in.');
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });

    $('btn-logout').addEventListener('click', async () => {
      await apiJson('/api/auth/logout', { method: 'POST' }).catch(() => {});
      state.auth.authenticated = false;
      renderAdminView();
      toast('Signed out.');
    });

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

    // Upload form with real XHR progress
    $('upload-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const errBox = $('upload-error');
      errBox.classList.add('hidden');

      if (!state.selectedFile) {
        errBox.textContent = 'Please select an app file to upload.';
        errBox.classList.remove('hidden');
        return;
      }
      const version = $('release-version').value.trim();
      if (!version) {
        errBox.textContent = 'Please enter a version number.';
        errBox.classList.remove('hidden');
        return;
      }

      const formData = new FormData();
      formData.append('file', state.selectedFile);
      formData.append('version', version);
      formData.append('platform', $('release-platform').value);
      formData.append('channel', $('release-channel').value);
      formData.append('notes', $('release-notes').value);
      formData.append('setLatest', $('release-set-latest').checked ? 'true' : 'false');

      const xhr = new XMLHttpRequest();
      state.activeXhr = xhr;
      $('btn-publish-release').disabled = true;
      $('upload-progress-wrap').classList.remove('hidden');
      $('upload-progress-bar').style.width = '0%';
      $('upload-progress-pct').textContent = '0%';
      $('upload-progress-label').textContent = `Uploading ${state.selectedFile.name}…`;

      xhr.upload.addEventListener('progress', (ev) => {
        if (!ev.lengthComputable) return;
        const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
        $('upload-progress-bar').style.width = `${pct}%`;
        $('upload-progress-pct').textContent = `${pct}%`;
        if (pct === 100) {
          $('upload-progress-label').textContent = 'Finalizing & computing SHA-256 checksum…';
        }
      });

      xhr.addEventListener('load', async () => {
        state.activeXhr = null;
        $('btn-publish-release').disabled = false;
        $('upload-progress-wrap').classList.add('hidden');

        let payload = {};
        try {
          payload = JSON.parse(xhr.responseText);
        } catch {}

        if (xhr.status >= 200 && xhr.status < 300) {
          setSelectedFile(null);
          $('release-version').value = '';
          $('release-notes').value = '';
          $('release-set-latest').checked = true;
          toast(`Published v${payload.release?.version || version}!`);
          await loadAppData();
          switchTab('manage');
        } else {
          errBox.textContent = payload.error || `Upload failed (${xhr.status}).`;
          errBox.classList.remove('hidden');
        }
      });

      xhr.addEventListener('error', () => {
        state.activeXhr = null;
        $('btn-publish-release').disabled = false;
        $('upload-progress-wrap').classList.add('hidden');
        errBox.textContent = 'Network error while uploading file.';
        errBox.classList.remove('hidden');
      });

      xhr.addEventListener('abort', () => {
        state.activeXhr = null;
        $('btn-publish-release').disabled = false;
        $('upload-progress-wrap').classList.add('hidden');
        toast('Upload canceled.');
      });

      xhr.open('POST', '/api/admin/releases');
      xhr.send(formData);
    });

    $('btn-cancel-upload').addEventListener('click', () => {
      if (state.activeXhr) state.activeXhr.abort();
    });

    // Icon upload
    $('btn-change-icon').addEventListener('click', () => $('icon-file-input').click());
    $('icon-file-input').addEventListener('change', async () => {
      const file = $('icon-file-input').files?.[0];
      if (!file) return;
      const fd = new FormData();
      fd.append('icon', file);
      try {
        const res = await fetch('/api/admin/app/icon', {
          method: 'POST',
          credentials: 'same-origin',
          body: fd,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Icon upload failed.');
        toast('App icon updated.');
        await loadAppData();
      } catch (err) {
        toast(err.message, true);
      } finally {
        $('icon-file-input').value = '';
      }
    });

    // Settings form
    $('settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('settings-error');
      errBox.classList.add('hidden');
      try {
        await apiJson('/api/admin/app', {
          method: 'PUT',
          body: JSON.stringify({
            name: $('setting-name').value.trim(),
            publisher: $('setting-publisher').value.trim(),
            tagline: $('setting-tagline').value.trim(),
            description: $('setting-description').value.trim(),
            website: $('setting-website').value.trim(),
            supportEmail: $('setting-email').value.trim(),
          }),
        });
        toast('App details saved.');
        await loadAppData();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });

    // Password change form
    $('password-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('password-error');
      errBox.classList.add('hidden');
      try {
        await apiJson('/api/auth/password', {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: $('current-password').value,
            newPassword: $('new-password').value,
          }),
        });
        $('current-password').value = '';
        $('new-password').value = '';
        toast('Admin password updated.');
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });

    // Edit modal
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
      try {
        await apiJson(`/api/admin/releases/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            version: $('edit-version').value.trim(),
            platform: $('edit-platform').value,
            channel: $('edit-channel').value,
            notes: $('edit-notes').value,
          }),
        });
        closeEditModal();
        toast('Release updated.');
        await loadAppData();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });

    // Delete modal
    $('delete-modal-close').addEventListener('click', closeDeleteModal);
    $('delete-modal-cancel').addEventListener('click', closeDeleteModal);
    $('delete-modal').addEventListener('click', (e) => {
      if (e.target === $('delete-modal')) closeDeleteModal();
    });
    $('delete-modal-confirm').addEventListener('click', async () => {
      if (!state.deleteTargetId) return;
      try {
        await apiJson(`/api/admin/releases/${encodeURIComponent(state.deleteTargetId)}`, {
          method: 'DELETE',
        });
        closeDeleteModal();
        toast('Release deleted.');
        await loadAppData();
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  // ---------- Init ----------
  bindEvents();
  const initialTab = new URLSearchParams(window.location.search).get('tab');
  if (initialTab && ['upload', 'manage', 'settings'].includes(initialTab)) {
    switchTab(initialTab);
  }
  syncView();
  Promise.all([loadAppData(), loadAuthStatus()]);

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }
})();
