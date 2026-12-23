(() => {
  'use strict';

  const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const EQ_PRESETS = {
    Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    Rock: [4, 3, 2, 0, -1, 0, 2, 3, 4, 4],
    'Bass Boost': [7, 6, 4, 2, 0, 0, 0, 0, 1, 1],
    Vocal: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1],
  };

  const state = {
    user: null,
    roots: [],
    currentPath: '',
    parentPath: null,
    queue: [],
    filteredQueue: [],
    currentIndex: -1,
    shuffle: false,
    repeat: 'off', // off | all | one
    eqGains: [...EQ_PRESETS.Flat],
    eqActivePreset: 'Flat',
    favorites: [],
    playlists: [],
    eqProfiles: [],
    sources: [],
    deferredInstallPrompt: null,
  };

  const audio = document.getElementById('audio-el');
  let audioCtx = null;
  let eqFilters = [];
  let gainNode = null;

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => { el.hidden = true; }, 3200);
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  async function api(url, opts = {}) {
    const headers = { ...(opts.headers || {}), 'X-Requested-With': 'JP-MusicPlayer' };
    if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const res = await fetch(url, { ...opts, headers, credentials: 'same-origin' });
    if (res.status === 401 && url !== '/api/login' && url !== '/api/session') {
      showLogin();
      throw new Error('Sessão expirada.');
    }
    if (!res.ok) {
      let detail = `Erro HTTP ${res.status}`;
      try {
        const j = await res.json();
        detail = j.detail || detail;
      } catch { /* ignore */ }
      throw new Error(detail);
    }
    return res.json();
  }

  function initWebAudio() {
    if (audioCtx) {
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      return;
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    audioCtx = new Ctx();
    const source = audioCtx.createMediaElementSource(audio);
    let node = source;
    eqFilters = EQ_FREQS.map((freq, idx) => {
      const f = audioCtx.createBiquadFilter();
      f.type = idx === 0 ? 'lowshelf' : (idx === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking');
      f.frequency.value = freq;
      f.Q.value = 1.4;
      f.gain.value = state.eqGains[idx];
      node.connect(f);
      node = f;
      return f;
    });
    gainNode = audioCtx.createGain();
    gainNode.gain.value = parseFloat($('volume-slider').value);
    audio.volume = 1;
    node.connect(gainNode);
    gainNode.connect(audioCtx.destination);
  }

  function applyEqGains(gains, presetName = 'Personalizado') {
    state.eqGains = gains.map((g) => Math.max(-12, Math.min(12, Number(g) || 0)));
    state.eqActivePreset = presetName;
    eqFilters.forEach((f, idx) => {
      f.gain.value = state.eqGains[idx];
    });
    renderEqBands();
  }

  function trackStreamUrl(track) {
    if (track.source === 'local') {
      return `/api/stream/local?path=${encodeURIComponent(track.path)}`;
    }
    return `/api/stream/network/${track.source_id}?ref=${encodeURIComponent(track.remote_ref)}`;
  }

  function trackCoverUrl(track) {
    const params = new URLSearchParams({
      artist: track.artist || '',
      album: track.album || '',
      title: track.title || '',
    });
    if (track.source === 'local' && track.path) params.set('path', track.path);
    return `/api/covers/track?${params.toString()}`;
  }

  function updateMediaSession(track) {
    if (!('mediaSession' in navigator) || !track) return;
    const cover = trackCoverUrl(track);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title || 'Faixa',
      artist: track.artist || 'Desconhecido',
      album: track.album || '',
      artwork: [{ src: cover, sizes: '512x512', type: 'image/jpeg' }],
    });
    navigator.mediaSession.setActionHandler('play', () => audio.play());
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('previoustrack', playPrev);
    navigator.mediaSession.setActionHandler('nexttrack', playNext);
  }

  function playTrack(index) {
    if (index < 0 || index >= state.queue.length) return;
    initWebAudio();
    state.currentIndex = index;
    const track = state.queue[index];
    audio.src = trackStreamUrl(track);
    audio.play().catch((err) => showToast(`Erro ao tocar: ${err.message}`));

    const cover = trackCoverUrl(track);
    $('cover-art').src = cover;
    $('pb-cover').src = cover;
    $('ambient-bg').style.backgroundImage = `url("${cover}")`;
    $('track-title').textContent = track.title;
    $('track-artist').textContent = `${track.artist} · ${track.album}`;
    $('track-meta-line').textContent = `${track.format || 'AUDIO'}${track.bitrate ? ` · ${track.bitrate} kbps` : ''}`;
    $('pb-title').textContent = track.title;
    $('pb-artist').textContent = track.artist;
    $('player-bar').hidden = false;

    updateMediaSession(track);
    renderTrackTable();
  }

  function playNext() {
    if (!state.queue.length) return;
    if (state.repeat === 'one' && state.currentIndex >= 0) {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }
    if (state.shuffle && state.queue.length > 1) {
      let next = Math.floor(Math.random() * state.queue.length);
      if (next === state.currentIndex) next = (next + 1) % state.queue.length;
      playTrack(next);
      return;
    }
    const next = state.currentIndex + 1;
    if (next < state.queue.length) playTrack(next);
    else if (state.repeat === 'all') playTrack(0);
  }

  function playPrev() {
    if (!state.queue.length) return;
    if (audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    const prev = state.currentIndex > 0 ? state.currentIndex - 1 : state.queue.length - 1;
    playTrack(prev);
  }

  function renderTrackTable() {
    const q = $('quick-search').value.trim().toLowerCase();
    state.filteredQueue = state.queue
      .map((track, idx) => ({ track, idx }))
      .filter(({ track }) =>
        !q ||
        (track.title || '').toLowerCase().includes(q) ||
        (track.artist || '').toLowerCase().includes(q) ||
        (track.album || '').toLowerCase().includes(q)
      );

    $('queue-count').textContent = `${state.filteredQueue.length} faixas`;
    const body = $('track-list-body');
    body.innerHTML = '';
    if (!state.filteredQueue.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.className = 'muted';
      td.textContent = state.queue.length ? 'Nenhuma faixa corresponde à busca.' : 'Fila vazia. Selecione uma pasta em "Pastas".';
      tr.appendChild(td);
      body.appendChild(tr);
      return;
    }
    state.filteredQueue.forEach(({ track, idx }) => {
      const tr = document.createElement('tr');
      if (idx === state.currentIndex) tr.className = 'active';
      tr.addEventListener('click', () => playTrack(idx));
      [String(idx + 1), track.title, track.artist, track.album, track.format || '-', formatTime(track.duration)].forEach((val, ci) => {
        const td = document.createElement('td');
        td.textContent = val;
        if (ci === 0 || ci === 5) td.className = 'mono';
        if (ci === 5) td.classList.add('right');
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
  }

  async function loadRoots() {
    const data = await api('/api/fs/roots');
    state.roots = data.roots || [];
    const bar = $('fs-roots');
    bar.innerHTML = '';
    state.roots.forEach((r) => {
      const btn = document.createElement('button');
      btn.className = 'btn-ghost btn-sm';
      btn.textContent = r.path;
      btn.disabled = !r.accessible;
      btn.addEventListener('click', () => browseDir(r.path));
      bar.appendChild(btn);
    });
    const first = state.roots.find((r) => r.accessible);
    if (first && !state.currentPath) browseDir(first.path);
  }

  async function browseDir(path) {
    try {
      const data = await api(`/api/fs/browse?path=${encodeURIComponent(path)}`);
      state.currentPath = data.current_path;
      state.parentPath = data.parent_path;
      $('fs-current-path').textContent = data.current_path;
      $('fs-up-btn').disabled = !data.parent_path;

      const dirsEl = $('fs-dirs');
      dirsEl.innerHTML = '';
      if (!data.folders.length) {
        const empty = document.createElement('p');
        empty.className = 'muted';
        empty.textContent = 'Nenhuma subpasta aqui.';
        dirsEl.appendChild(empty);
      }
      data.folders.forEach((f) => {
        const btn = document.createElement('button');
        btn.className = `fs-item${f.accessible ? '' : ' locked'}`;
        btn.disabled = !f.accessible;
        const nameSpan = document.createElement('span');
        nameSpan.textContent = f.name;
        const hintSpan = document.createElement('span');
        hintSpan.className = 'muted';
        hintSpan.textContent = f.accessible ? 'Abrir' : 'Sem permissão';
        btn.append(nameSpan, hintSpan);
        btn.addEventListener('click', () => browseDir(f.path));
        dirsEl.appendChild(btn);
      });

      const filesEl = $('fs-files');
      filesEl.innerHTML = '';
      if (!data.audio_files.length) {
        const empty = document.createElement('p');
        empty.className = 'muted';
        empty.textContent = 'Nenhum arquivo de áudio direto nesta pasta.';
        filesEl.appendChild(empty);
      }
      data.audio_files.forEach((f) => {
        const row = document.createElement('div');
        row.className = 'fs-item';
        const nm = document.createElement('span');
        nm.textContent = f.name;
        const ext = document.createElement('span');
        ext.className = 'muted mono';
        ext.textContent = f.ext.toUpperCase();
        row.append(nm, ext);
        filesEl.appendChild(row);
      });
    } catch (err) {
      showToast(err.message);
    }
  }

  async function loadCurrentFolder() {
    if (!state.currentPath) return;
    const recursive = $('fs-recursive').checked;
    try {
      const data = await api(`/api/fs/load?path=${encodeURIComponent(state.currentPath)}&recursive=${recursive}`);
      state.queue = data.tracks || [];
      state.currentIndex = -1;
      renderTrackTable();
      switchTab('player');
      showToast(`${state.queue.length} faixa(s) carregada(s)${data.truncated ? ' (limite atingido)' : ''}.`);
    } catch (err) {
      showToast(err.message);
    }
  }

  async function refreshFavorites() {
    const data = await api('/api/fs/favorites');
    state.favorites = data.favorites || [];
    const list = $('favorites-list');
    list.innerHTML = '';
    if (!state.favorites.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.style.fontSize = '0.8rem';
      p.style.padding = '0 8px';
      p.textContent = 'Nenhum favorito salvo.';
      list.appendChild(p);
      return;
    }
    state.favorites.forEach((fav) => {
      const row = document.createElement('div');
      row.className = 'fav-row';
      const openBtn = document.createElement('button');
      openBtn.textContent = fav.label;
      openBtn.title = fav.path;
      openBtn.addEventListener('click', () => {
        switchTab('folders');
        browseDir(fav.path);
      });
      const delBtn = document.createElement('button');
      delBtn.textContent = '×';
      delBtn.title = 'Remover favorito';
      delBtn.addEventListener('click', async () => {
        await api(`/api/fs/favorites/${fav.id}`, { method: 'DELETE' });
        refreshFavorites();
      });
      row.append(openBtn, delBtn);
      list.appendChild(row);
    });
  }

  async function refreshPlaylists() {
    const data = await api('/api/playlists');
    state.playlists = data.playlists || [];
    const grid = $('playlists-grid');
    grid.innerHTML = '';
    state.playlists.forEach((pl) => {
      const card = document.createElement('div');
      card.className = 'item-card';
      const h = document.createElement('h4');
      h.textContent = pl.name;
      const meta = document.createElement('span');
      meta.className = 'muted mono';
      meta.textContent = `${pl.tracks.length} faixa(s)`;
      const actions = document.createElement('div');
      actions.className = 'card-actions';
      const playBtn = document.createElement('button');
      playBtn.className = 'btn-primary btn-sm';
      playBtn.textContent = 'Carregar na fila';
      playBtn.addEventListener('click', () => {
        state.queue = [...pl.tracks];
        renderTrackTable();
        switchTab('player');
        if (state.queue.length) playTrack(0);
      });
      const delBtn = document.createElement('button');
      delBtn.className = 'btn-ghost btn-sm';
      delBtn.textContent = 'Excluir';
      delBtn.addEventListener('click', async () => {
        await api(`/api/playlists/${pl.id}`, { method: 'DELETE' });
        refreshPlaylists();
      });
      actions.append(playBtn, delBtn);
      card.append(h, meta, actions);
      grid.appendChild(card);
    });
  }

  function renderEqBands() {
    const wrap = $('eq-bands');
    wrap.innerHTML = '';
    EQ_FREQS.forEach((freq, idx) => {
      const col = document.createElement('div');
      col.className = 'eq-band';
      const gainLabel = document.createElement('span');
      gainLabel.className = 'eq-gain mono';
      gainLabel.textContent = `${state.eqGains[idx] > 0 ? '+' : ''}${state.eqGains[idx]} dB`;
      const sliderWrap = document.createElement('div');
      sliderWrap.className = 'eq-slider-wrap';
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '-12';
      slider.max = '12';
      slider.step = '0.5';
      slider.value = String(state.eqGains[idx]);
      slider.className = 'eq-slider';
      slider.addEventListener('input', () => {
        initWebAudio();
        const val = parseFloat(slider.value);
        state.eqGains[idx] = val;
        if (eqFilters[idx]) eqFilters[idx].gain.value = val;
        gainLabel.textContent = `${val > 0 ? '+' : ''}${val} dB`;
      });
      sliderWrap.appendChild(slider);
      const freqLabel = document.createElement('span');
      freqLabel.className = 'eq-freq mono';
      freqLabel.textContent = freq >= 1000 ? `${freq / 1000} kHz` : `${freq} Hz`;
      col.append(gainLabel, sliderWrap, freqLabel);
      wrap.appendChild(col);
    });
    document.querySelectorAll('#eq-presets button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === state.eqActivePreset);
    });
  }

  async function refreshEqProfiles() {
    const data = await api('/api/eq');
    state.eqProfiles = data.profiles || [];
    const el = $('eq-saved-list');
    el.innerHTML = '';
    state.eqProfiles.forEach((prof) => {
      const btn = document.createElement('button');
      btn.className = 'btn-ghost btn-sm';
      btn.textContent = prof.name;
      btn.addEventListener('click', () => applyEqGains(prof.gains, prof.name));
      el.appendChild(btn);
    });
    const active = state.eqProfiles.find((p) => p.is_active);
    if (active) applyEqGains(active.gains, active.name);
  }

  async function refreshSources() {
    const data = await api('/api/sources');
    state.sources = data.sources || [];
    const grid = $('sources-list');
    grid.innerHTML = '';
    state.sources.forEach((src) => {
      const card = document.createElement('div');
      card.className = 'item-card';
      const h = document.createElement('h4');
      h.textContent = src.name;
      const meta = document.createElement('span');
      meta.className = 'muted mono';
      meta.textContent = `${src.source_type.toUpperCase()} · ${src.url}`;
      const actions = document.createElement('div');
      actions.className = 'card-actions';
      const loadBtn = document.createElement('button');
      loadBtn.className = 'btn-primary btn-sm';
      loadBtn.textContent = 'Carregar músicas';
      loadBtn.addEventListener('click', async () => {
        try {
          const res = await api(`/api/sources/${src.id}/browse`);
          state.queue = res.tracks || [];
          state.currentIndex = -1;
          renderTrackTable();
          switchTab('player');
          showToast(`${state.queue.length} faixa(s) recebida(s) de ${src.name}.`);
        } catch (err) {
          showToast(err.message);
        }
      });
      const delBtn = document.createElement('button');
      delBtn.className = 'btn-ghost btn-sm';
      delBtn.textContent = 'Remover';
      delBtn.addEventListener('click', async () => {
        await api(`/api/sources/${src.id}`, { method: 'DELETE' });
        refreshSources();
      });
      actions.append(loadBtn, delBtn);
      card.append(h, meta, actions);
      grid.appendChild(card);
    });
  }

  function switchTab(tab) {
    const titles = {
      player: 'Reproduzindo',
      folders: 'Explorador de pastas',
      playlists: 'Playlists',
      eq: 'Equalizador gráfico',
      sources: 'Fontes de rede',
    };
    $('view-title').textContent = titles[tab] || 'JP-MusicPlayer';
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
  }

  function showLogin() {
    $('login-view').hidden = false;
    $('app-view').hidden = true;
    $('player-bar').hidden = true;
    audio.pause();
  }

  async function showApp(username) {
    state.user = username;
    $('current-user').textContent = `Linux: ${username}`;
    $('login-view').hidden = true;
    $('app-view').hidden = false;
    renderEqBands();
    renderTrackTable();
    await Promise.allSettled([loadRoots(), refreshFavorites(), refreshPlaylists(), refreshEqProfiles(), refreshSources()]);
  }

  // --- Eventos ---
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').hidden = true;
    $('login-submit').disabled = true;
    try {
      const data = await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({
          username: $('login-username').value.trim(),
          password: $('login-password').value,
        }),
      });
      $('login-password').value = '';
      await showApp(data.username);
    } catch (err) {
      $('login-error').textContent = err.message;
      $('login-error').hidden = false;
    } finally {
      $('login-submit').disabled = false;
    }
  });

  $('logout-btn').addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST' }).catch(() => {});
    showLogin();
  });

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  $('goto-folders-btn').addEventListener('click', () => switchTab('folders'));
  $('quick-search').addEventListener('input', renderTrackTable);
  $('fs-up-btn').addEventListener('click', () => state.parentPath && browseDir(state.parentPath));
  $('fs-load-btn').addEventListener('click', loadCurrentFolder);
  $('fs-fav-btn').addEventListener('click', async () => {
    if (!state.currentPath) return;
    await api('/api/fs/favorites', {
      method: 'POST',
      body: JSON.stringify({ path: state.currentPath }),
    });
    showToast('Pasta adicionada aos favoritos.');
    refreshFavorites();
  });

  $('playlist-create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('playlist-name-input').value.trim();
    if (!name) return;
    await api('/api/playlists', {
      method: 'POST',
      body: JSON.stringify({ name, tracks: state.queue }),
    });
    $('playlist-name-input').value = '';
    showToast('Playlist salva.');
    refreshPlaylists();
  });

  $('save-queue-pl-btn').addEventListener('click', () => {
    switchTab('playlists');
    $('playlist-name-input').focus();
  });

  document.querySelectorAll('#eq-presets button').forEach((btn) => {
    btn.addEventListener('click', () => applyEqGains(EQ_PRESETS[btn.dataset.preset], btn.dataset.preset));
  });
  $('eq-reset-btn').addEventListener('click', () => applyEqGains(EQ_PRESETS.Flat, 'Flat'));
  $('eq-save-btn').addEventListener('click', async () => {
    const name = $('eq-profile-name').value.trim() || state.eqActivePreset;
    await api('/api/eq', {
      method: 'POST',
      body: JSON.stringify({ name, gains: state.eqGains, set_active: true }),
    });
    $('eq-profile-name').value = '';
    showToast(`Perfil "${name}" salvo.`);
    refreshEqProfiles();
  });

  $('source-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/sources', {
        method: 'POST',
        body: JSON.stringify({
          name: $('src-name').value.trim(),
          source_type: $('src-type').value,
          url: $('src-url').value.trim(),
          auth_user: $('src-user').value.trim(),
          auth_secret: $('src-secret').value,
        }),
      });
      $('source-form').reset();
      showToast('Fonte de rede adicionada.');
      refreshSources();
    } catch (err) {
      showToast(err.message);
    }
  });

  $('dlna-scan-btn').addEventListener('click', async () => {
    $('dlna-results').textContent = 'Buscando na rede local...';
    try {
      const res = await api('/api/sources/dlna/discover');
      const count = (res.servers || []).length;
      $('dlna-results').textContent = count
        ? res.servers.map((s) => `${s.server} (${s.ip})`).join(' · ')
        : 'Nenhum servidor DLNA respondeu.';
    } catch (err) {
      $('dlna-results').textContent = err.message;
    }
  });

  // Controles de áudio
  $('btn-play').addEventListener('click', () => {
    if (!audio.src && state.queue.length) { playTrack(0); return; }
    initWebAudio();
    if (audio.paused) audio.play().catch(() => {}); else audio.pause();
  });
  $('btn-prev').addEventListener('click', playPrev);
  $('btn-next').addEventListener('click', playNext);
  $('btn-shuffle').addEventListener('click', () => {
    state.shuffle = !state.shuffle;
    $('btn-shuffle').classList.toggle('active', state.shuffle);
  });
  $('btn-repeat').addEventListener('click', () => {
    state.repeat = state.repeat === 'off' ? 'all' : (state.repeat === 'all' ? 'one' : 'off');
    $('btn-repeat').classList.toggle('active', state.repeat !== 'off');
    $('btn-repeat').textContent = state.repeat === 'one' ? '↻1' : '↻';
  });
  $('volume-slider').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (gainNode) gainNode.gain.value = v;
    else audio.volume = v;
    $('volume-label').textContent = `${Math.round(v * 100)}%`;
  });
  $('btn-mute').addEventListener('click', () => {
    const cur = gainNode ? gainNode.gain.value : audio.volume;
    const next = cur > 0 ? 0 : 0.8;
    if (gainNode) gainNode.gain.value = next;
    else audio.volume = next;
    $('volume-slider').value = String(next);
    $('volume-label').textContent = `${Math.round(next * 100)}%`;
  });
  $('seek-slider').addEventListener('input', (e) => {
    if (audio.duration) audio.currentTime = (parseFloat(e.target.value) / 100) * audio.duration;
  });

  audio.addEventListener('play', () => { $('btn-play').textContent = '⏸'; });
  audio.addEventListener('pause', () => { $('btn-play').textContent = '▶'; });
  audio.addEventListener('ended', playNext);
  audio.addEventListener('timeupdate', () => {
    $('time-current').textContent = formatTime(audio.currentTime);
    $('time-total').textContent = formatTime(audio.duration);
    if (audio.duration) $('seek-slider').value = String((audio.currentTime / audio.duration) * 100);
  });

  // PWA Service Worker & Install Prompt
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    $('pwa-install-btn').hidden = false;
  });
  $('pwa-install-btn').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    await state.deferredInstallPrompt.prompt();
    state.deferredInstallPrompt = null;
    $('pwa-install-btn').hidden = true;
  });

  // Boot
  api('/api/session')
    .then((data) => {
      if (data.authenticated) showApp(data.username);
      else showLogin();
    })
    .catch(showLogin);
})();
