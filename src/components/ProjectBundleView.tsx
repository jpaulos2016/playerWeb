import React, { useEffect, useState } from 'react';
import { Check, Copy, Download, FileCode2, Folder, Terminal } from 'lucide-react';
import { formatBytes, type BundleFileEntry } from '../types';

export const ProjectBundleView: React.FC = () => {
  const [files, setFiles] = useState<BundleFileEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('README-DEBIAN13.md');
  const [fileContent, setFileContent] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/project/tree')
      .then((r) => r.json())
      .then((data) => {
        const list: BundleFileEntry[] = data.files || [];
        setFiles(list);
        if (list.length && !list.some((f) => f.path === selectedPath)) {
          setSelectedPath(list[0].path);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedPath) return;
    setLoading(true);
    fetch(`/api/project/file?path=${encodeURIComponent(selectedPath)}`)
      .then((r) => r.json())
      .then((data) => setFileContent(data.content || ''))
      .catch(() => setFileContent('Não foi possível carregar este arquivo.'))
      .finally(() => setLoading(false));
  }, [selectedPath]);

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      /* ignore */
    }
  };

  const installCmd = 'unzip JP-MusicPlayer-Debian13.zip && cd JP-MusicPlayer && sudo bash scripts/install-debian13.sh';

  const grouped = files.reduce<Record<string, BundleFileEntry[]>>((acc, file) => {
    const k = file.dir === '.' ? 'Raiz' : file.dir;
    acc[k] = acc[k] || [];
    acc[k].push(file);
    return acc;
  }, {});

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-white/10">
        <div>
          <h3 className="font-display text-xl font-semibold text-white">
            Pacote completo para Debian 13 (Trixie)
          </h3>
          <p className="mt-1 text-sm text-zinc-400">
            Backend FastAPI + PAM, frontend SPA puro, unidade systemd e script de instalação na porta 3007.
          </p>
        </div>

        <a
          href="/api/project/download"
          download="JP-MusicPlayer-Debian13.zip"
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-4 h-4" />
          Baixar projeto (.zip)
        </a>
      </div>

      {/* Quick install command */}
      <div className="rounded-xl bg-[#121216]/90 border border-white/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Terminal className="w-4 h-4 text-red-500 shrink-0" />
          <code className="font-mono text-xs sm:text-sm text-zinc-200 truncate">{installCmd}</code>
        </div>
        <button
          onClick={() => handleCopy(installCmd, 'cmd')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 hover:border-red-500/60 text-xs font-medium text-zinc-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {copiedKey === 'cmd' ? <Check className="w-3.5 h-3.5 text-red-400" /> : <Copy className="w-3.5 h-3.5" />}
          {copiedKey === 'cmd' ? 'Copiado' : 'Copiar comando'}
        </button>
      </div>

      {/* Split tree & viewer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div className="lg:col-span-4 rounded-xl bg-[#121216]/90 border border-white/10 p-3 max-h-[540px] overflow-y-auto">
          {Object.entries(grouped).map(([dirName, entries]) => (
            <div key={dirName} className="mb-3 last:mb-0">
              <div className="flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-zinc-400">
                <Folder className="w-3.5 h-3.5 text-red-500/80" />
                <span>{dirName}</span>
              </div>
              <div className="space-y-0.5 mt-0.5">
                {entries.map((entry) => {
                  const active = entry.path === selectedPath;
                  return (
                    <button
                      key={entry.path}
                      onClick={() => setSelectedPath(entry.path)}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs transition-colors cursor-pointer ${
                        active ? 'bg-red-600/20 text-white' : 'text-zinc-300 hover:bg-white/5'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <FileCode2 className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-red-400' : 'text-zinc-500'}`} />
                        <span className="font-mono truncate">{entry.name}</span>
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500 shrink-0">{formatBytes(entry.size)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="lg:col-span-8 rounded-xl bg-[#0d0d10] border border-white/10 flex flex-col overflow-hidden max-h-[540px]">
          <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-white/8 bg-[#121216]">
            <span className="font-mono text-xs text-zinc-200 truncate">{selectedPath}</span>
            <button
              onClick={() => handleCopy(fileContent, 'file')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-white/12 hover:border-red-500/60 text-xs text-zinc-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {copiedKey === 'file' ? <Check className="w-3.5 h-3.5 text-red-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === 'file' ? 'Copiado' : 'Copiar código'}
            </button>
          </div>
          <pre className="p-4 text-xs font-mono text-zinc-300 overflow-auto leading-relaxed flex-1">
            <code>{loading ? 'Carregando...' : fileContent}</code>
          </pre>
        </div>
      </div>
    </div>
  );
};
