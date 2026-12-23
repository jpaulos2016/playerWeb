import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { createServer as createViteServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname);
const PORT = Number(process.env.PORT || 3000);

const BUNDLE_DIRS = ['backend', 'frontend', 'data', 'deploy', 'scripts'];
const BUNDLE_ROOT_FILES = ['README-DEBIAN13.md'];

interface TreeEntry {
  path: string;
  name: string;
  dir: string;
  size: number;
}

function collectBundleFiles(): TreeEntry[] {
  const entries: TreeEntry[] = [];

  for (const relFile of BUNDLE_ROOT_FILES) {
    const abs = path.resolve(ROOT_DIR, relFile);
    if (abs.startsWith(ROOT_DIR + path.sep) && fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      entries.push({
        path: relFile,
        name: path.basename(relFile),
        dir: '.',
        size: fs.statSync(abs).size,
      });
    }
  }

  function walk(dirRel: string) {
    const absDir = path.resolve(ROOT_DIR, dirRel);
    if (!absDir.startsWith(ROOT_DIR + path.sep) || !fs.existsSync(absDir)) return;
    const items = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (item.name === '__pycache__' || item.name.endsWith('.pyc')) continue;
      const relPath = path.posix.join(dirRel.replaceAll(path.sep, '/'), item.name);
      const absPath = path.resolve(ROOT_DIR, relPath);
      if (!absPath.startsWith(ROOT_DIR + path.sep)) continue;
      if (item.isDirectory()) {
        walk(relPath);
      } else if (item.isFile()) {
        entries.push({
          path: relPath,
          name: item.name,
          dir: dirRel,
          size: fs.statSync(absPath).size,
        });
      }
    }
  }

  for (const dir of BUNDLE_DIRS) {
    walk(dir);
  }

  return entries;
}

function isAllowedBundlePath(relPath: string): string | null {
  if (!relPath || relPath.includes('\0') || relPath.includes('\\')) return null;
  const normalized = path.posix.normalize(relPath).replace(/^\/+/, '');
  const isRootAllowed = BUNDLE_ROOT_FILES.includes(normalized);
  const isDirAllowed = BUNDLE_DIRS.some((d) => normalized.startsWith(`${d}/`));
  if (!isRootAllowed && !isDirAllowed) return null;

  const abs = path.resolve(ROOT_DIR, normalized);
  if (!abs.startsWith(ROOT_DIR + path.sep)) return null;
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
  return abs;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'jp-musicplayer-preview' });
  });

  app.get('/api/project/tree', (_req: Request, res: Response) => {
    const files = collectBundleFiles();
    res.json({ files });
  });

  app.get('/api/project/file', (req: Request, res: Response) => {
    const rel = typeof req.query.path === 'string' ? req.query.path : '';
    const abs = isAllowedBundlePath(rel);
    if (!abs) {
      res.status(404).json({ detail: 'Arquivo não encontrado no pacote Debian 13.' });
      return;
    }
    const content = fs.readFileSync(abs, 'utf-8');
    res.json({ path: rel, content });
  });

  app.get('/api/project/download', async (_req: Request, res: Response) => {
    try {
      const zip = new JSZip();
      const rootFolder = zip.folder('JP-MusicPlayer');
      if (!rootFolder) {
        res.status(500).json({ detail: 'Falha ao criar arquivo ZIP.' });
        return;
      }
      const files = collectBundleFiles();
      for (const f of files) {
        const abs = isAllowedBundlePath(f.path);
        if (!abs) continue;
        const data = fs.readFileSync(abs);
        rootFolder.file(f.path, data, {
          unixPermissions: f.path.endsWith('.sh') || f.path.endsWith('generate-icons.py') ? '755' : '644',
        });
      }
      const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', platform: 'UNIX' });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="JP-MusicPlayer-Debian13.zip"');
      res.setHeader('Content-Length', String(buf.length));
      res.send(buf);
    } catch (err) {
      console.error('ZIP export error:', err);
      res.status(500).json({ detail: 'Erro ao gerar o pacote ZIP.' });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`JP-MusicPlayer preview & exporter listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
