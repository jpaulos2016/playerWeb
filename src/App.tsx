import React, { useMemo, useRef, useState } from 'react';
import {
  Disc3,
  Download,
  FolderOpen,
  FolderPlus,
  Globe,
  ListMusic,
  LogOut,
  Pause,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  Save,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Star,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  FileArchive,
  X,
} from 'lucide-react';
import { LoginView } from './components/LoginView';
import { ProjectBundleView } from './components/ProjectBundleView';
import { useAudioEngine } from './hooks/useAudioEngine';
import { usePWAInstall } from './hooks/usePWAInstall';
import {
  EQ_FREQUENCIES,
  EQ_PRESETS,
  IMG_BACKDROP,
  IMG_COVER_DEFAULT,
  formatBytes,
  formatDuration,
  type AudioTrack,
  type EqProfile,
  type FavoriteFolder,
  type NetworkSourceConfig,
  type PlaylistRecord,
  type TabId,
} from './types';

function loadLS<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [sessionUser, setSessionUser] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>('player');
  const [queue, setQueue] = useState<AudioTrack[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  const [favorites, setFavorites] = useState<FavoriteFolder[]>(() =>
    loadLS<FavoriteFolder[]>('jp_mp_favs', [])
  );
  const [playlists, setPlaylists] = useState<PlaylistRecord[]>(() =>
    loadLS<PlaylistRecord[]>('jp_mp_playlists', [])
  );
  const [eqProfiles, setEqProfiles] = useState<EqProfile[]>(() =>
    loadLS<EqProfile[]>('jp_mp_eq_profiles', [])
  );
  const [sources, setSources] = useState<NetworkSourceConfig[]>(() =>
    loadLS<NetworkSourceConfig[]>('jp_mp_sources', [])
  );

  const [activePreset, setActivePreset] = useState<string>('Flat');
  const [eqProfileName, setEqProfileName] = useState('');
  const [playlistName, setPlaylistName] = useState('');
  const [favPathInput, setFavPathInput] = useState('/mnt/musicas');

  const [srcName, setSrcName] = useState('');
  const [srcType, setSrcType] = useState<NetworkSourceConfig['type']>('subsonic');
  const [srcUrl, setSrcUrl] = useState('');
  const [srcUser, setSrcUser] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const pwa = usePWAInstall();
  const engine = useAudioEngine({ queue, initialGains: EQ_PRESETS.Flat });

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const persist = <T,>(key: string, value: T) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* ignore */
    }
  };

  const handleFilesSelected = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const allowed = new Set(['mp3', 'ogg', 'wav', 'flac']);
    const loaded: AudioTrack[] = [];
    Array.from(fileList).forEach((file, idx) => {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      if (!allowed.has(ext)) return;
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
      const folderName = rel ? rel.split('/').slice(0, -1).join('/') : 'Seleção local';
      const stem = file.name.replace(/\.[^/.]+$/, '');
      const parts = stem.split(' - ');
      const artist = parts.length >= 2 ? parts[0].trim() : 'Arquivo local';
      const title = parts.length >= 2 ? parts.slice(1).join(' - ').trim() : stem;
      loaded.push({
        id: `${Date.now()}-${idx}-${file.name}`,
        title,
        artist,
        album: folderName || 'Biblioteca local',
        format: ext.toUpperCase(),
        duration: 0,
        size: file.size,
        folderName,
        objectUrl: URL.createObjectURL(file),
      });
    });

    if (!loaded.length) {
      notify('Nenhum arquivo MP3, OGG, WAV ou FLAC encontrado.');
      return;
    }
    setQueue(loaded);
    setActiveTab('player');
    notify(`${loaded.length} faixa(s) carregada(s) manualmente.`);
  };

  const filteredQueue = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return queue
      .map((track, idx) => ({ track, idx }))
      .filter(
        ({ track }) =>
          !q ||
          track.title.toLowerCase().includes(q) ||
          track.artist.toLowerCase().includes(q) ||
          track.album.toLowerCase().includes(q)
      );
  }, [queue, searchQuery]);

  const handleSaveEqProfile = () => {
    const name = eqProfileName.trim() || `Perfil ${eqProfiles.length + 1}`;
    const updated: EqProfile[] = [
      ...eqProfiles.filter((p) => p.name.toLowerCase() !== name.toLowerCase()),
      { id: `${Date.now()}`, name, gains: [...engine.eqGains] },
    ];
    setEqProfiles(updated);
    persist('jp_mp_eq_profiles', updated);
    setActivePreset(name);
    setEqProfileName('');
    notify(`Perfil "${name}" salvo.`);
  };

  const handleCreatePlaylist = (e: React.FormEvent) => {
    e.preventDefault();
    const name = playlistName.trim();
    if (!name) return;
    const next: PlaylistRecord[] = [
      {
        id: `${Date.now()}`,
        name,
        trackNames: queue.map((t) => `${t.artist} - ${t.title}`),
        createdAt: Date.now(),
      },
      ...playlists,
    ];
    setPlaylists(next);
    persist('jp_mp_playlists', next);
    setPlaylistName('');
    notify(`Playlist "${name}" salva.`);
  };

  const handleAddFavorite = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = favPathInput.trim();
    if (!cleaned) return;
    const label = cleaned.split('/').filter(Boolean).pop() || cleaned;
    const next: FavoriteFolder[] = [
      ...favorites.filter((f) => f.path !== cleaned),
      { id: `${Date.now()}`, path: cleaned, label },
    ];
    setFavorites(next);
    persist('jp_mp_favs', next);
    notify('Pasta favorita salva.');
  };

  const handleAddSource = (e: React.FormEvent) => {
    e.preventDefault();
    if (!srcName.trim() || !srcUrl.trim()) return;
    const next: NetworkSourceConfig[] = [
      {
        id: `${Date.now()}`,
        name: srcName.trim(),
        type: srcType,
        url: srcUrl.trim(),
        user: srcUser.trim(),
        createdAt: Date.now(),
      },
      ...sources,
    ];
    setSources(next);
    persist('jp_mp_sources', next);
    setSrcName('');
    setSrcUrl('');
    setSrcUser('');
    notify('Fonte de rede salva (pronta para uso no Debian 13).');
  };

  if (!sessionUser) {
    return <LoginView onSignIn={(u) => setSessionUser(u)} />;
  }

  const navItems: { id: TabId; label: string; icon: React.ReactNode }[] = [
    { id: 'player', label: 'Reproduzindo', icon: <Disc3 className="w-4 h-4" /> },
    { id: 'folders', label: 'Pastas', icon: <FolderOpen className="w-4 h-4" /> },
    { id: 'playlists', label: 'Playlists', icon: <ListMusic className="w-4 h-4" /> },
    { id: 'eq', label: 'Equalizador', icon: <SlidersHorizontal className="w-4 h-4" /> },
    { id: 'sources', label: 'Fontes de rede', icon: <Globe className="w-4 h-4" /> },
    { id: 'debian', label: 'Pacote Debian 13', icon: <FileArchive className="w-4 h-4" /> },
  ];

  const activeTitle = navItems.find((n) => n.id === activeTab)?.label || 'JP-MusicPlayer';
  const coverSrc = engine.currentTrack?.coverUrl || IMG_COVER_DEFAULT;

  return (
    <div className="relative min-h-screen bg-[#0b0b0d] text-zinc-100 overflow-x-hidden">
      {/* Atmospheric music backdrop */}
      <div className="fixed inset-0 z-0 pointer-events-none">
        <img
          src={IMG_BACKDROP}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover opacity-30 scale-105 blur-md"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-[#0b0b0d]/80 via-[#0b0b0d]/90 to-[#0b0b0d]" />
      </div>

      {/* Hidden manual file/folder pickers */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".mp3,.ogg,.wav,.flac,audio/*"
        className="hidden"
        onChange={(e) => handleFilesSelected(e.target.files)}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        accept=".mp3,.ogg,.wav,.flac,audio/*"
        className="hidden"
        onChange={(e) => handleFilesSelected(e.target.files)}
      />

      <div className="relative z-10 flex flex-col lg:flex-row min-h-screen pb-24">
        {/* Sidebar */}
        <aside className="w-full lg:w-64 shrink-0 bg-[#0f0f13]/92 border-b lg:border-b-0 lg:border-r border-white/8 flex flex-col p-4 gap-5">
          <div className="flex items-center justify-between lg:justify-start gap-2.5 px-2">
            <div className="flex items-center gap-2.5">
              <Disc3 className="w-6 h-6 text-red-500 shrink-0" />
              <span className="font-display font-semibold text-white tracking-tight whitespace-nowrap">
                JP-MusicPlayer
              </span>
            </div>
            <button
              onClick={() => setSessionUser(null)}
              className="lg:hidden inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sair
            </button>
          </div>

          <nav className="flex lg:flex-col gap-1 overflow-x-auto pb-1 lg:pb-0">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveTab(item.id)}
                  className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-red-600/18 text-white'
                      : 'text-zinc-400 hover:text-white hover:bg-white/5'
                  }`}
                >
                  <span className={active ? 'text-red-500' : 'text-zinc-500'}>{item.icon}</span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="hidden lg:block pt-3 border-t border-white/8 space-y-2">
            <div className="px-2 text-xs font-medium text-zinc-400">Pastas favoritas</div>
            {favorites.length === 0 ? (
              <p className="px-2 text-xs text-zinc-500">Nenhuma pasta favorita.</p>
            ) : (
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {favorites.map((fav) => (
                  <div
                    key={fav.id}
                    className="flex items-center justify-between gap-2 px-2 py-1 rounded-md hover:bg-white/5 text-xs"
                  >
                    <button
                      onClick={() => {
                        setFavPathInput(fav.path);
                        setActiveTab('folders');
                      }}
                      className="flex items-center gap-2 text-zinc-300 truncate cursor-pointer"
                      title={fav.path}
                    >
                      <Star className="w-3.5 h-3.5 text-red-500 shrink-0" />
                      <span className="truncate">{fav.label}</span>
                    </button>
                    <button
                      onClick={() => {
                        const next = favorites.filter((f) => f.id !== fav.id);
                        setFavorites(next);
                        persist('jp_mp_favs', next);
                      }}
                      className="text-zinc-500 hover:text-red-400 cursor-pointer"
                      aria-label="Remover favorito"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="hidden lg:flex flex-col gap-2.5 mt-auto pt-4 border-t border-white/8 px-2">
            <div className="text-xs text-zinc-400 truncate">
              Usuário: <span className="font-mono text-zinc-200">{sessionUser}</span>
            </div>
            {!pwa.isInstalled && pwa.isInstallable && (
              <button
                onClick={() => pwa.install()}
                className="w-full inline-flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-red-600/18 hover:bg-red-600/28 text-red-200 text-xs font-medium transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Instalar app (PWA)
              </button>
            )}
            {!pwa.isInstalled && !pwa.isInstallable && pwa.isIOS && (
              <button
                onClick={() => setShowIOSGuide(true)}
                className="w-full inline-flex items-center justify-center gap-2 py-2 px-3 rounded-lg border border-white/12 text-zinc-200 text-xs font-medium cursor-pointer"
              >
                Instalar no iPhone
              </button>
            )}
            <button
              onClick={() => setSessionUser(null)}
              className="w-full inline-flex items-center justify-center gap-2 py-2 px-3 rounded-lg border border-white/10 hover:border-white/25 text-zinc-300 text-xs font-medium transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sair
            </button>
          </div>
        </aside>

        {/* Main Workspace */}
        <main className="flex-1 min-w-0 p-5 sm:p-8 max-w-6xl mx-auto w-full">
          <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 mb-6 border-b border-white/8">
            <h1 className="font-display text-2xl sm:text-3xl font-semibold text-white tracking-tight">
              {activeTitle}
            </h1>
            <div className="flex items-center gap-3">
              {activeTab === 'player' && (
                <div className="relative flex-1 sm:w-64">
                  <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Buscar na fila..."
                    className="w-full pl-9 pr-3 py-2 rounded-lg bg-[#121216] border border-white/10 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500"
                  />
                </div>
              )}
              <a
                href="/api/project/download"
                download="JP-MusicPlayer-Debian13.zip"
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-white/12 hover:border-red-500/60 bg-[#121216] text-xs font-medium text-zinc-100 transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5 text-red-500" />
                Baixar Debian 13
              </a>
            </div>
          </header>

          {/* TAB: Player & Queue */}
          {activeTab === 'player' && (
            <div className="space-y-8">
              <section className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-6 items-center p-5 sm:p-6 rounded-2xl bg-[#121216]/85 border border-white/10">
                <div className="w-48 h-48 md:w-[200px] md:h-[200px] mx-auto md:mx-0 rounded-xl overflow-hidden bg-zinc-900 shrink-0">
                  <img
                    src={coverSrc}
                    alt={engine.currentTrack ? engine.currentTrack.title : 'Capa padrão em vinil'}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>

                <div className="text-center md:text-left space-y-2 min-w-0">
                  <p className="text-xs font-medium text-red-400">
                    {engine.currentTrack
                      ? `${engine.currentTrack.format} · ${formatBytes(engine.currentTrack.size)}`
                      : 'Seleção manual de arquivos · Sem varredura automática'}
                  </p>
                  <h2 className="font-display text-2xl sm:text-3xl font-semibold text-white truncate">
                    {engine.currentTrack ? engine.currentTrack.title : 'Carregue uma pasta ou arquivos de áudio'}
                  </h2>
                  <p className="text-sm text-zinc-400 truncate">
                    {engine.currentTrack
                      ? `${engine.currentTrack.artist} · ${engine.currentTrack.album}`
                      : 'Suporta MP3, OGG, WAV e FLAC com equalizador gráfico em tempo real.'}
                  </p>

                  <div className="flex flex-wrap items-center justify-center md:justify-start gap-2.5 pt-3">
                    <button
                      onClick={() => folderInputRef.current?.click()}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-semibold transition-colors cursor-pointer"
                    >
                      <FolderOpen className="w-4 h-4" />
                      Escolher pasta
                    </button>
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-white/12 hover:border-white/25 text-zinc-200 text-sm font-medium transition-colors cursor-pointer"
                    >
                      <Upload className="w-4 h-4" />
                      Selecionar arquivos
                    </button>
                    <button
                      onClick={() => setActiveTab('eq')}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-white/12 hover:border-white/25 text-zinc-200 text-sm font-medium transition-colors cursor-pointer"
                    >
                      <SlidersHorizontal className="w-4 h-4" />
                      Equalizador
                    </button>
                  </div>
                </div>
              </section>

              <section className="space-y-3">
                <div className="flex items-baseline justify-between">
                  <h3 className="font-display text-base font-semibold text-white">Fila de reprodução</h3>
                  <span className="font-mono text-xs text-zinc-400">{filteredQueue.length} faixa(s)</span>
                </div>

                <div className="rounded-xl bg-[#121216]/85 border border-white/10 overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-white/8 text-xs text-zinc-400">
                        <th className="py-3 px-4 font-medium w-12">#</th>
                        <th className="py-3 px-4 font-medium">Título</th>
                        <th className="py-3 px-4 font-medium">Artista</th>
                        <th className="py-3 px-4 font-medium hidden sm:table-cell">Álbum</th>
                        <th className="py-3 px-4 font-medium">Formato</th>
                        <th className="py-3 px-4 font-medium text-right">Tamanho</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredQueue.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-10 px-4 text-center text-sm text-zinc-500">
                            Nenhuma música carregada. Use <span className="text-zinc-300">Escolher pasta</span> ou{' '}
                            <span className="text-zinc-300">Selecionar arquivos</span> para reproduzir.
                          </td>
                        </tr>
                      ) : (
                        filteredQueue.map(({ track, idx }) => {
                          const active = idx === engine.currentIndex;
                          return (
                            <tr
                              key={track.id}
                              onClick={() => engine.playIndex(idx)}
                              className={`border-b border-white/5 last:border-b-0 cursor-pointer transition-colors ${
                                active ? 'bg-red-600/18 text-white' : 'hover:bg-white/4 text-zinc-200'
                              }`}
                            >
                              <td className="py-2.5 px-4 font-mono text-xs text-zinc-400">{idx + 1}</td>
                              <td className="py-2.5 px-4 font-medium truncate max-w-[220px]">{track.title}</td>
                              <td className="py-2.5 px-4 text-zinc-400 truncate max-w-[180px]">{track.artist}</td>
                              <td className="py-2.5 px-4 text-zinc-400 hidden sm:table-cell truncate max-w-[180px]">
                                {track.album}
                              </td>
                              <td className="py-2.5 px-4 font-mono text-xs text-zinc-400">{track.format}</td>
                              <td className="py-2.5 px-4 font-mono text-xs text-zinc-400 text-right">
                                {formatBytes(track.size)}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {/* TAB: Manual Folders */}
          {activeTab === 'folders' && (
            <div className="space-y-6">
              <div className="rounded-2xl bg-[#121216]/85 border border-white/10 p-6 space-y-4">
                <h3 className="font-display text-lg font-semibold text-white">
                  Seleção manual de pastas (sem busca automática)
                </h3>
                <p className="text-sm text-zinc-400 leading-relaxed max-w-2xl">
                  No navegador deste preview você pode selecionar qualquer pasta local de áudio. No servidor{' '}
                  <strong className="text-zinc-200 font-medium">Debian 13 (Trixie)</strong>, o explorador lê somente
                  o diretório escolhido dentro de <span className="font-mono text-zinc-200">ROOT_MUSIC_DIRS</span>{' '}
                  (<span className="font-mono text-zinc-300">/mnt:/media:/home</span>), respeitando permissões Unix do
                  usuário logado e bloqueando path traversal.
                </p>
                <div className="flex flex-wrap gap-3">
                  <button
                    onClick={() => folderInputRef.current?.click()}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-semibold transition-colors cursor-pointer"
                  >
                    <FolderOpen className="w-4 h-4" />
                    Abrir pasta local no player
                  </button>
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-white/12 hover:border-white/25 text-zinc-200 text-sm font-medium transition-colors cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    Escolher arquivos soltos
                  </button>
                </div>
              </div>

              <form
                onSubmit={handleAddFavorite}
                className="rounded-2xl bg-[#121216]/85 border border-white/10 p-6 space-y-4"
              >
                <h4 className="font-display text-base font-semibold text-white">
                  Favoritar caminho de servidor Linux (SMB / NFS / Local)
                </h4>
                <div className="flex flex-col sm:flex-row gap-3">
                  <input
                    type="text"
                    value={favPathInput}
                    onChange={(e) => setFavPathInput(e.target.value)}
                    placeholder="/mnt/nas/musicas"
                    className="flex-1 font-mono text-sm rounded-lg bg-[#0b0b0d] border border-white/12 px-3.5 py-2.5 text-white focus:outline-none focus:border-red-500"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-semibold cursor-pointer whitespace-nowrap"
                  >
                    <FolderPlus className="w-4 h-4" />
                    Adicionar favorito
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* TAB: Playlists */}
          {activeTab === 'playlists' && (
            <div className="space-y-6">
              <form onSubmit={handleCreatePlaylist} className="flex flex-col sm:flex-row gap-3">
                <input
                  type="text"
                  value={playlistName}
                  onChange={(e) => setPlaylistName(e.target.value)}
                  placeholder="Nome da nova playlist"
                  required
                  className="flex-1 rounded-lg bg-[#121216] border border-white/12 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-red-500"
                />
                <button
                  type="submit"
                  className="px-4 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-semibold cursor-pointer whitespace-nowrap"
                >
                  Salvar fila atual ({queue.length} faixas)
                </button>
              </form>

              {playlists.length === 0 ? (
                <div className="rounded-xl border border-white/10 bg-[#121216]/75 p-10 text-center text-sm text-zinc-500">
                  Nenhuma playlist criada ainda.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {playlists.map((pl) => (
                    <div
                      key={pl.id}
                      className="rounded-xl bg-[#121216]/90 border border-white/10 p-5 flex flex-col justify-between gap-4"
                    >
                      <div>
                        <h4 className="font-display font-semibold text-white">{pl.name}</h4>
                        <p className="mt-1 font-mono text-xs text-zinc-400">
                          {pl.trackNames.length} faixa(s)
                        </p>
                      </div>
                      <button
                        onClick={() => {
                          const next = playlists.filter((p) => p.id !== pl.id);
                          setPlaylists(next);
                          persist('jp_mp_playlists', next);
                        }}
                        className="self-start inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-red-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Excluir
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB: 10-band Web Audio Equalizer */}
          {activeTab === 'eq' && (
            <div className="space-y-6">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="flex flex-wrap gap-2">
                  {Object.keys(EQ_PRESETS).map((preset) => (
                    <button
                      key={preset}
                      onClick={() => {
                        engine.applyEqGains(EQ_PRESETS[preset]);
                        setActivePreset(preset);
                      }}
                      className={`px-3.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                        activePreset === preset
                          ? 'bg-red-600 text-white'
                          : 'border border-white/12 text-zinc-300 hover:border-white/25'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={eqProfileName}
                    onChange={(e) => setEqProfileName(e.target.value)}
                    placeholder="Nome do perfil..."
                    className="rounded-lg bg-[#121216] border border-white/12 px-3 py-2 text-xs text-white focus:outline-none focus:border-red-500"
                  />
                  <button
                    onClick={handleSaveEqProfile}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Salvar perfil
                  </button>
                  <button
                    onClick={() => {
                      engine.applyEqGains(EQ_PRESETS.Flat);
                      setActivePreset('Flat');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-white/12 hover:border-white/25 text-zinc-300 text-xs font-medium cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Resetar
                  </button>
                </div>
              </div>

              <div className="rounded-2xl bg-[#121216]/90 border border-white/10 p-6 overflow-x-auto">
                <div className="grid grid-cols-10 gap-3 min-w-[600px]">
                  {EQ_FREQUENCIES.map((freq, idx) => {
                    const gain = engine.eqGains[idx] ?? 0;
                    return (
                      <div key={freq} className="flex flex-col items-center gap-3">
                        <span className="font-mono text-xs text-red-400">
                          {gain > 0 ? `+${gain}` : gain} dB
                        </span>
                        <div className="h-44 flex items-center justify-center">
                          <input
                            type="range"
                            min={-12}
                            max={12}
                            step={0.5}
                            value={gain}
                            aria-label={`${freq} Hz`}
                            onChange={(e) => {
                              setActivePreset('Personalizado');
                              engine.applyEqBand(idx, parseFloat(e.target.value));
                            }}
                            className="jp-slider w-40 -rotate-90"
                          />
                        </div>
                        <span className="font-mono text-xs text-zinc-400">
                          {freq >= 1000 ? `${freq / 1000} kHz` : `${freq} Hz`}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {eqProfiles.length > 0 && (
                <div className="space-y-2.5">
                  <h4 className="text-sm font-medium text-zinc-300">Perfis salvos</h4>
                  <div className="flex flex-wrap gap-2">
                    {eqProfiles.map((prof) => (
                      <div
                        key={prof.id}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-[#121216] px-2.5 py-1.5"
                      >
                        <button
                          onClick={() => {
                            engine.applyEqGains(prof.gains);
                            setActivePreset(prof.name);
                          }}
                          className="text-xs text-zinc-200 hover:text-white cursor-pointer"
                        >
                          {prof.name}
                        </button>
                        <button
                          onClick={() => {
                            const next = eqProfiles.filter((p) => p.id !== prof.id);
                            setEqProfiles(next);
                            persist('jp_mp_eq_profiles', next);
                          }}
                          className="text-zinc-500 hover:text-red-400 cursor-pointer ml-1"
                          aria-label="Excluir perfil"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB: Network Sources */}
          {activeTab === 'sources' && (
            <div className="space-y-6">
              <p className="text-sm text-zinc-400 max-w-2xl leading-relaxed">
                Compartilhamentos <strong className="text-zinc-200 font-medium">SMB/CIFS</strong> e{' '}
                <strong className="text-zinc-200 font-medium">NFS</strong> montados no Debian são acessados direto
                pelo explorador manual. Para <strong className="text-zinc-200 font-medium">Subsonic/Navidrome</strong>,{' '}
                <strong className="text-zinc-200 font-medium">Emby/Jellyfin</strong>,{' '}
                <strong className="text-zinc-200 font-medium">WebDAV</strong> ou{' '}
                <strong className="text-zinc-200 font-medium">DLNA/UPnP</strong>, o backend Python faz proxy seguro
                mantendo suporte a HTTP Range.
              </p>

              <form
                onSubmit={handleAddSource}
                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 p-5 rounded-2xl bg-[#121216]/90 border border-white/10"
              >
                <input
                  type="text"
                  value={srcName}
                  onChange={(e) => setSrcName(e.target.value)}
                  required
                  placeholder="Nome (ex.: Navidrome)"
                  className="rounded-lg bg-[#0b0b0d] border border-white/12 px-3 py-2 text-sm text-white focus:outline-none focus:border-red-500"
                />
                <select
                  value={srcType}
                  onChange={(e) => setSrcType(e.target.value as NetworkSourceConfig['type'])}
                  className="rounded-lg bg-[#0b0b0d] border border-white/12 px-3 py-2 text-sm text-white focus:outline-none focus:border-red-500"
                >
                  <option value="subsonic">Subsonic / Navidrome</option>
                  <option value="jellyfin">Emby / Jellyfin</option>
                  <option value="webdav">WebDAV / HTTP(S)</option>
                  <option value="dlna">DLNA / UPnP</option>
                </select>
                <input
                  type="url"
                  value={srcUrl}
                  onChange={(e) => setSrcUrl(e.target.value)}
                  required
                  placeholder="http://192.168.1.10:4533"
                  className="rounded-lg bg-[#0b0b0d] border border-white/12 px-3 py-2 text-sm text-white focus:outline-none focus:border-red-500"
                />
                <input
                  type="text"
                  value={srcUser}
                  onChange={(e) => setSrcUser(e.target.value)}
                  placeholder="Usuário (opcional)"
                  className="rounded-lg bg-[#0b0b0d] border border-white/12 px-3 py-2 text-sm text-white focus:outline-none focus:border-red-500"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-semibold px-4 py-2 cursor-pointer"
                >
                  Salvar fonte
                </button>
              </form>

              {sources.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {sources.map((src) => (
                    <div
                      key={src.id}
                      className="rounded-xl bg-[#121216]/90 border border-white/10 p-5 flex items-start justify-between gap-4"
                    >
                      <div className="min-w-0">
                        <h4 className="font-display font-semibold text-white truncate">{src.name}</h4>
                        <p className="mt-1 font-mono text-xs text-zinc-400 truncate">
                          {src.type.toUpperCase()} · {src.url}
                        </p>
                      </div>
                      <button
                        onClick={() => {
                          const next = sources.filter((s) => s.id !== src.id);
                          setSources(next);
                          persist('jp_mp_sources', next);
                        }}
                        className="text-zinc-500 hover:text-red-400 cursor-pointer"
                        aria-label="Remover fonte"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB: Debian 13 Code & Bundle Explorer */}
          {activeTab === 'debian' && <ProjectBundleView />}
        </main>
      </div>

      {/* Fixed Mini-Player */}
      <footer className="fixed bottom-0 left-0 right-0 z-30 h-20 bg-[#0d0d11]/95 border-t border-white/10 backdrop-blur-md px-4 sm:px-6 grid grid-cols-[1fr_auto] md:grid-cols-[1fr_1.6fr_1fr] items-center gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <img
            src={coverSrc}
            alt="Capa"
            referrerPolicy="no-referrer"
            className="w-12 h-12 rounded-md object-cover bg-zinc-900 shrink-0"
          />
          <div className="min-w-0">
            <div className="text-sm font-medium text-white truncate">
              {engine.currentTrack ? engine.currentTrack.title : 'Nenhuma faixa'}
            </div>
            <div className="text-xs text-zinc-400 truncate">
              {engine.currentTrack ? engine.currentTrack.artist : 'JP-MusicPlayer'}
            </div>
          </div>
        </div>

        <div className="flex flex-col items-center gap-1.5">
          <div className="flex items-center gap-3 sm:gap-4">
            <button
              onClick={() => engine.setShuffle((s) => !s)}
              className={`hidden sm:inline-flex p-1.5 rounded-md cursor-pointer transition-colors ${
                engine.shuffle ? 'text-red-500' : 'text-zinc-400 hover:text-white'
              }`}
              aria-label="Aleatório"
            >
              <Shuffle className="w-4 h-4" />
            </button>
            <button
              onClick={engine.prevTrack}
              className="p-1.5 text-zinc-300 hover:text-white cursor-pointer"
              aria-label="Faixa anterior"
            >
              <SkipBack className="w-4 h-4" />
            </button>
            <button
              onClick={engine.togglePlay}
              className="w-9 h-9 rounded-full bg-red-600 hover:bg-red-500 text-white flex items-center justify-center transition-colors cursor-pointer"
              aria-label={engine.isPlaying ? 'Pausar' : 'Reproduzir'}
            >
              {engine.isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>
            <button
              onClick={engine.nextTrack}
              className="p-1.5 text-zinc-300 hover:text-white cursor-pointer"
              aria-label="Próxima faixa"
            >
              <SkipForward className="w-4 h-4" />
            </button>
            <button
              onClick={engine.cycleRepeat}
              className={`hidden sm:inline-flex p-1.5 rounded-md cursor-pointer transition-colors ${
                engine.repeat !== 'off' ? 'text-red-500' : 'text-zinc-400 hover:text-white'
              }`}
              aria-label="Repetir"
            >
              {engine.repeat === 'one' ? <Repeat1 className="w-4 h-4" /> : <Repeat className="w-4 h-4" />}
            </button>
          </div>
          <div className="hidden md:flex items-center gap-2.5 w-full max-w-md text-[11px] font-mono text-zinc-400">
            <span>{formatDuration(engine.currentTime)}</span>
            <input
              type="range"
              min={0}
              max={engine.duration || 100}
              step={0.1}
              value={engine.currentTime}
              onChange={(e) => engine.seekTo(parseFloat(e.target.value))}
              aria-label="Progresso"
              className="jp-slider flex-1"
            />
            <span>{formatDuration(engine.duration)}</span>
          </div>
        </div>

        <div className="hidden md:flex items-center justify-end gap-2.5">
          <button
            onClick={engine.toggleMute}
            className="text-zinc-400 hover:text-white cursor-pointer"
            aria-label="Silenciar"
          >
            {engine.isMuted || engine.volume === 0 ? (
              <VolumeX className="w-4 h-4" />
            ) : (
              <Volume2 className="w-4 h-4" />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={engine.isMuted ? 0 : engine.volume}
            onChange={(e) => engine.setVolume(parseFloat(e.target.value))}
            aria-label="Volume"
            className="jp-slider w-24"
          />
          <span className="font-mono text-xs text-zinc-400 w-9 text-right">
            {Math.round((engine.isMuted ? 0 : engine.volume) * 100)}%
          </span>
        </div>
      </footer>

      {toast && (
        <div className="fixed top-5 right-5 z-50 px-4 py-2.5 rounded-lg bg-[#18181f] border border-red-500/60 text-sm text-white shadow-xl">
          {toast}
        </div>
      )}

      {showIOSGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="max-w-sm w-full rounded-2xl bg-[#141418] border border-white/12 p-6 space-y-4">
            <h3 className="font-display text-lg font-semibold text-white">Instalar no iPhone / iPad</h3>
            <p className="text-sm text-zinc-300 leading-relaxed">
              1. Toque no botão <strong className="text-white">Compartilhar</strong> do Safari.
              <br />
              2. Role e toque em <strong className="text-white">Adicionar à Tela de Início</strong>.
            </p>
            <button
              onClick={() => setShowIOSGuide(false)}
              className="w-full py-2 rounded-lg bg-red-600 text-white text-sm font-semibold cursor-pointer"
            >
              Fechar
            </button>
          </div>
        </div>
      )}

      <audio ref={engine.audioRef} preload="metadata" />
    </div>
  );
}
