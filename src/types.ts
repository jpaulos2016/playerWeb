export type TabId = 'player' | 'folders' | 'playlists' | 'eq' | 'sources' | 'debian';

export type RepeatMode = 'off' | 'all' | 'one';

export interface AudioTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  format: string;
  duration: number;
  size: number;
  folderName: string;
  objectUrl: string;
  coverUrl?: string;
}

export interface PlaylistRecord {
  id: string;
  name: string;
  trackNames: string[];
  createdAt: number;
}

export interface EqProfile {
  id: string;
  name: string;
  gains: number[];
}

export interface FavoriteFolder {
  id: string;
  path: string;
  label: string;
}

export interface NetworkSourceConfig {
  id: string;
  name: string;
  type: 'subsonic' | 'jellyfin' | 'webdav' | 'dlna';
  url: string;
  user: string;
  createdAt: number;
}

export interface BundleFileEntry {
  path: string;
  name: string;
  dir: string;
  size: number;
}

export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export const EQ_PRESETS: Record<string, number[]> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  Rock: [4, 3, 2, 0, -1, 0, 2, 3, 4, 4],
  'Bass Boost': [7, 6, 4, 2, 0, 0, 0, 0, 1, 1],
  Vocal: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1],
};

export const IMG_BACKDROP = '/src/assets/images/music_backdrop_dark_1798046894032.jpg';
export const IMG_COVER_DEFAULT = '/src/assets/images/album_cover_default_1798046893704.jpg';
export const IMG_LOGIN_SIDE = '/src/assets/images/login_studio_side_1798046895047.jpg';

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
