import { useCallback, useEffect, useRef, useState } from 'react';
import { EQ_FREQUENCIES, IMG_COVER_DEFAULT, type AudioTrack, type RepeatMode } from '../types';

interface UseAudioEngineOptions {
  queue: AudioTrack[];
  initialGains: number[];
}

export function useAudioEngine({ queue, initialGains }: UseAudioEngineOptions) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const filtersRef = useRef<BiquadFilterNode[]>([]);
  const gainRef = useRef<GainNode | null>(null);
  const connectedRef = useRef(false);

  const [currentIndex, setCurrentIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(0.8);
  const [isMuted, setIsMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const [eqGains, setEqGains] = useState<number[]>(initialGains);

  const ensureAudioGraph = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!ctxRef.current) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      ctxRef.current = new Ctx();
    }
    if (ctxRef.current.state === 'suspended') {
      ctxRef.current.resume().catch(() => {});
    }
    if (!connectedRef.current) {
      const source = ctxRef.current.createMediaElementSource(el);
      let node: AudioNode = source;
      filtersRef.current = EQ_FREQUENCIES.map((freq, idx) => {
        const f = ctxRef.current!.createBiquadFilter();
        f.type = idx === 0 ? 'lowshelf' : idx === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
        f.frequency.value = freq;
        f.Q.value = 1.4;
        f.gain.value = eqGains[idx] ?? 0;
        node.connect(f);
        node = f;
        return f;
      });
      const gain = ctxRef.current.createGain();
      gain.gain.value = isMuted ? 0 : volume;
      node.connect(gain);
      gain.connect(ctxRef.current.destination);
      gainRef.current = gain;
      el.volume = 1;
      connectedRef.current = true;
    }
  }, [eqGains, isMuted, volume]);

  const setVolume = useCallback((v: number) => {
    const clamped = Math.max(0, Math.min(1, v));
    setVolumeState(clamped);
    setIsMuted(clamped === 0);
    if (gainRef.current) {
      gainRef.current.gain.value = clamped;
    } else if (audioRef.current) {
      audioRef.current.volume = clamped;
    }
  }, []);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      const target = next ? 0 : volume || 0.7;
      if (gainRef.current) gainRef.current.gain.value = target;
      else if (audioRef.current) audioRef.current.volume = target;
      return next;
    });
  }, [volume]);

  const applyEqBand = useCallback((index: number, value: number) => {
    const clamped = Math.max(-12, Math.min(12, value));
    setEqGains((prev) => {
      const next = [...prev];
      next[index] = clamped;
      return next;
    });
    if (filtersRef.current[index]) {
      filtersRef.current[index].gain.value = clamped;
    }
  }, []);

  const applyEqGains = useCallback((gains: number[]) => {
    const clean = EQ_FREQUENCIES.map((_, i) => Math.max(-12, Math.min(12, gains[i] ?? 0)));
    setEqGains(clean);
    clean.forEach((g, idx) => {
      if (filtersRef.current[idx]) filtersRef.current[idx].gain.value = g;
    });
  }, []);

  const playIndex = useCallback(
    (index: number) => {
      const el = audioRef.current;
      if (!el || index < 0 || index >= queue.length) return;
      ensureAudioGraph();
      const track = queue[index];
      setCurrentIndex(index);
      el.src = track.objectUrl;
      el.play().catch(() => {});

      if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title,
          artist: track.artist,
          album: track.album,
          artwork: [{ src: track.coverUrl || IMG_COVER_DEFAULT, sizes: '512x512', type: 'image/jpeg' }],
        });
      }
    },
    [ensureAudioGraph, queue]
  );

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    if (currentIndex < 0 && queue.length > 0) {
      playIndex(0);
      return;
    }
    ensureAudioGraph();
    if (el.paused) el.play().catch(() => {});
    else el.pause();
  }, [currentIndex, ensureAudioGraph, playIndex, queue.length]);

  const nextTrack = useCallback(() => {
    if (!queue.length) return;
    const el = audioRef.current;
    if (repeat === 'one' && el) {
      el.currentTime = 0;
      el.play().catch(() => {});
      return;
    }
    if (shuffle && queue.length > 1) {
      let next = Math.floor(Math.random() * queue.length);
      if (next === currentIndex) next = (next + 1) % queue.length;
      playIndex(next);
      return;
    }
    const next = currentIndex + 1;
    if (next < queue.length) playIndex(next);
    else if (repeat === 'all') playIndex(0);
  }, [currentIndex, playIndex, queue.length, repeat, shuffle]);

  const prevTrack = useCallback(() => {
    const el = audioRef.current;
    if (!queue.length) return;
    if (el && el.currentTime > 3) {
      el.currentTime = 0;
      return;
    }
    const prev = currentIndex > 0 ? currentIndex - 1 : queue.length - 1;
    playIndex(prev);
  }, [currentIndex, playIndex, queue.length]);

  const seekTo = useCallback((seconds: number) => {
    const el = audioRef.current;
    if (!el || !Number.isFinite(seconds)) return;
    el.currentTime = Math.max(0, Math.min(duration || 0, seconds));
    setCurrentTime(el.currentTime);
  }, [duration]);

  const cycleRepeat = useCallback(() => {
    setRepeat((prev) => (prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off'));
  }, []);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onTime = () => setCurrentTime(el.currentTime);
    const onMeta = () => setDuration(el.duration || 0);
    const onEnded = () => nextTrack();

    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('ended', onEnded);
    return () => {
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('ended', onEnded);
    };
  }, [nextTrack]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.setActionHandler('play', togglePlay);
    navigator.mediaSession.setActionHandler('pause', togglePlay);
    navigator.mediaSession.setActionHandler('previoustrack', prevTrack);
    navigator.mediaSession.setActionHandler('nexttrack', nextTrack);
  }, [nextTrack, prevTrack, togglePlay]);

  return {
    audioRef,
    currentTrack: currentIndex >= 0 ? queue[currentIndex] : null,
    currentIndex,
    isPlaying,
    currentTime,
    duration,
    volume,
    isMuted,
    shuffle,
    repeat,
    eqGains,
    setShuffle,
    cycleRepeat,
    setVolume,
    toggleMute,
    applyEqBand,
    applyEqGains,
    playIndex,
    togglePlay,
    nextTrack,
    prevTrack,
    seekTo,
  };
}
