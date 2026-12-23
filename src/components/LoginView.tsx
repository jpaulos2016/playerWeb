import React, { useState } from 'react';
import { Disc3, Lock, ShieldCheck } from 'lucide-react';
import { IMG_LOGIN_SIDE } from '../types';

interface LoginViewProps {
  onSignIn: (username: string) => void;
}

export const LoginView: React.FC<LoginViewProps> = ({ onSignIn }) => {
  const [username, setUsername] = useState('joao');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = username.trim();
    if (!clean) {
      setError('Informe um nome de usuário Linux.');
      return;
    }
    if (!password) {
      setError('Informe a senha do sistema.');
      return;
    }
    setError('');
    onSignIn(clean);
  };

  return (
    <div className="relative min-h-screen w-full flex items-center justify-center p-4 sm:p-8 bg-[#0b0b0d]">
      <div className="w-full max-w-4xl grid grid-cols-1 md:grid-cols-2 rounded-2xl overflow-hidden bg-[#121216]/95 border border-white/10 shadow-2xl">
        {/* Visual Editorial Panel */}
        <div className="relative hidden md:flex flex-col justify-between p-8 bg-black min-h-[520px]">
          <img
            src={IMG_LOGIN_SIDE}
            alt="Console de áudio analógico escuro"
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover opacity-70"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/45 to-black/30" />

          <div className="relative z-10 flex items-center gap-2.5">
            <Disc3 className="w-6 h-6 text-red-500" />
            <span className="font-display font-semibold tracking-tight text-white text-lg">
              JP-MusicPlayer
            </span>
          </div>

          <div className="relative z-10 space-y-2.5">
            <h2 className="font-display text-2xl font-semibold text-white leading-snug text-balance">
              Sua biblioteca local com controle total de áudio
            </h2>
            <p className="text-sm text-zinc-300/90 leading-relaxed">
              Debian 13 (Trixie) · Porta 3007 · Equalizador 10 bandas · Seleção manual de pastas
            </p>
          </div>
        </div>

        {/* PAM Login Form */}
        <div className="flex flex-col justify-center p-8 sm:p-10">
          <div className="flex items-center gap-2.5 mb-2 md:hidden">
            <Disc3 className="w-5 h-5 text-red-500" />
            <span className="font-display font-semibold text-white">JP-MusicPlayer</span>
          </div>

          <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
            Entrar no servidor
          </h1>
          <p className="mt-1.5 text-sm text-zinc-400">
            Autenticação de usuário Linux via PAM (`HttpOnly` + `SameSite=Lax`).
          </p>

          <form onSubmit={handleSubmit} className="mt-7 space-y-4">
            <div>
              <label htmlFor="pam-user" className="block text-xs font-medium text-zinc-300 mb-1.5">
                Usuário Linux
              </label>
              <input
                id="pam-user"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="ex.: joao"
                className="w-full rounded-lg bg-[#0b0b0d] border border-white/12 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500 transition-colors"
              />
            </div>

            <div>
              <label htmlFor="pam-pass" className="block text-xs font-medium text-zinc-300 mb-1.5">
                Senha do sistema
              </label>
              <input
                id="pam-pass"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-lg bg-[#0b0b0d] border border-white/12 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500 transition-colors"
              />
            </div>

            {error && (
              <p className="text-xs text-red-400 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 shrink-0" />
                {error}
              </p>
            )}

            <button
              type="submit"
              className="w-full mt-2 py-2.5 px-4 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              Entrar
            </button>

            <button
              type="button"
              onClick={() => onSignIn(username.trim() || 'preview')}
              className="w-full py-2.5 px-4 rounded-lg border border-white/12 hover:border-white/25 hover:bg-white/5 text-zinc-200 text-sm font-medium transition-colors cursor-pointer"
            >
              Abrir visualização interativa
            </button>
          </form>

          <div className="mt-7 pt-5 border-t border-white/8 flex items-start gap-2.5 text-xs text-zinc-400 leading-relaxed">
            <ShieldCheck className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
            <span>
              No servidor Debian 13 real, <span className="font-mono text-zinc-300">backend/auth.py</span> valida
              credenciais via <span className="font-mono text-zinc-300">libpam</span> /{' '}
              <span className="font-mono text-zinc-300">unix_chkpwd</span> com proteção contra força bruta.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
