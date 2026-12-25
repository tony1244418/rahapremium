'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Volume2,
  Volume1,
  VolumeX,
  Maximize,
  Minimize,
  Loader,
} from 'lucide-react';

interface DirectVideoPlayerProps {
  src: string;
  poster?: string;
  title?: string;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onReady?: () => void;
  onError?: () => void;
  onControlsVisibilityChange?: (visible: boolean) => void;
}

const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5, 2];

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

export const DirectVideoPlayer: React.FC<DirectVideoPlayerProps> = ({
  src,
  poster,
  isFullscreen,
  onToggleFullscreen,
  onReady,
  onError,
  onControlsVisibilityChange,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hideTimerRef = useRef<NodeJS.Timeout | null>(null);
  const seekFeedbackTimerRef = useRef<NodeJS.Timeout | null>(null);
  const readyFiredRef = useRef(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [showControls, setShowControls] = useState(true);
  const [seekFeedback, setSeekFeedback] = useState<'back' | 'forward' | null>(null);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const revealControls = useCallback(
    (autoHide = true) => {
      setShowControls(true);
      onControlsVisibilityChange?.(true);
      clearHideTimer();
      if (autoHide) {
        hideTimerRef.current = setTimeout(() => {
          const video = videoRef.current;
          if (video && !video.paused) {
            setShowControls(false);
            onControlsVisibilityChange?.(false);
          }
        }, 3500);
      }
    },
    [clearHideTimer, onControlsVisibilityChange]
  );

  useEffect(() => {
    readyFiredRef.current = false;
    setIsBuffering(true);
    setCurrentTime(0);
    setDuration(0);
    setBufferedEnd(0);
    revealControls(false);
  }, [src, revealControls]);

  useEffect(() => {
    return () => {
      clearHideTimer();
      if (seekFeedbackTimerRef.current) {
        clearTimeout(seekFeedbackTimerRef.current);
      }
    };
  }, [clearHideTimer]);

  const triggerReadyOnce = useCallback(() => {
    setIsBuffering(false);
    if (!readyFiredRef.current) {
      readyFiredRef.current = true;
      onReady?.();
    }
  }, [onReady]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      video.play().catch(() => {
        // Browser blocked autoplay — keep controls visible so user can tap Play
        revealControls(false);
      });
    } else {
      video.pause();
    }
    revealControls(true);
  }, [revealControls]);

  const seekBy = useCallback(
    (deltaSeconds: number) => {
      const video = videoRef.current;
      if (!video) return;
      const maxDuration = Number.isFinite(video.duration) ? video.duration : duration;
      const nextTime = Math.max(0, Math.min(maxDuration || Infinity, video.currentTime + deltaSeconds));
      video.currentTime = nextTime;
      setCurrentTime(nextTime);

      setSeekFeedback(deltaSeconds < 0 ? 'back' : 'forward');
      if (seekFeedbackTimerRef.current) {
        clearTimeout(seekFeedbackTimerRef.current);
      }
      seekFeedbackTimerRef.current = setTimeout(() => {
        setSeekFeedback(null);
      }, 650);

      revealControls(true);
    },
    [duration, revealControls]
  );

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.muted || video.volume === 0) {
      video.muted = false;
      const restored = volume > 0 ? volume : 1;
      video.volume = restored;
      setVolume(restored);
      setIsMuted(false);
    } else {
      video.muted = true;
      setIsMuted(true);
    }
    revealControls(true);
  }, [volume, revealControls]);

  const handleVolumeChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const video = videoRef.current;
      if (!video) return;
      const nextVol = parseFloat(e.target.value);
      video.volume = nextVol;
      video.muted = nextVol === 0;
      setVolume(nextVol);
      setIsMuted(nextVol === 0);
      revealControls(true);
    },
    [revealControls]
  );

  const handleSeekBarChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const video = videoRef.current;
      if (!video) return;
      const nextTime = parseFloat(e.target.value);
      video.currentTime = nextTime;
      setCurrentTime(nextTime);
      revealControls(true);
    },
    [revealControls]
  );

  const cyclePlaybackSpeed = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const idx = PLAYBACK_SPEEDS.indexOf(playbackRate);
    const nextSpeed = PLAYBACK_SPEEDS[(idx + 1) % PLAYBACK_SPEEDS.length];
    video.playbackRate = nextSpeed;
    setPlaybackRate(nextSpeed);
    revealControls(true);
  }, [playbackRate, revealControls]);

  const handleFullscreenClick = useCallback(async () => {
    const video = videoRef.current as
      | (HTMLVideoElement & {
          webkitEnterFullscreen?: () => void;
          webkitExitFullscreen?: () => void;
          webkitDisplayingFullscreen?: boolean;
        })
      | null;

    // On iOS Safari, only <video>.webkitEnterFullscreen() works for fullscreen
    const canContainerFullscreen =
      typeof document !== 'undefined' &&
      (document.fullscreenEnabled ||
        (document as any).webkitFullscreenEnabled ||
        (document as any).mozFullScreenEnabled);

    if (!canContainerFullscreen && video?.webkitEnterFullscreen) {
      try {
        if (video.webkitDisplayingFullscreen && video.webkitExitFullscreen) {
          video.webkitExitFullscreen();
        } else {
          video.webkitEnterFullscreen();
        }
        revealControls(true);
        return;
      } catch {
        // Fall through to container fullscreen
      }
    }

    try {
      await Promise.resolve(onToggleFullscreen());
    } catch {
      // Fallback to iOS video native fullscreen if container fullscreen was rejected
      if (video?.webkitEnterFullscreen) {
        try {
          video.webkitEnterFullscreen();
        } catch {
          // Ignore
        }
      }
    }
    revealControls(true);
  }, [onToggleFullscreen, revealControls]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (e.code === 'Space' || e.code === 'KeyK') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowLeft' || e.code === 'KeyJ') {
        e.preventDefault();
        seekBy(-10);
      } else if (e.code === 'ArrowRight' || e.code === 'KeyL') {
        e.preventDefault();
        seekBy(10);
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        toggleMute();
      } else if (e.code === 'KeyF') {
        e.preventDefault();
        handleFullscreenClick();
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        const video = videoRef.current;
        if (video) {
          const next = Math.min(1, (video.muted ? 0 : video.volume) + 0.1);
          video.volume = next;
          video.muted = next === 0;
          setVolume(next);
          setIsMuted(next === 0);
          revealControls(true);
        }
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        const video = videoRef.current;
        if (video) {
          const next = Math.max(0, video.volume - 0.1);
          video.volume = next;
          video.muted = next === 0;
          setVolume(next);
          setIsMuted(next === 0);
          revealControls(true);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [togglePlay, seekBy, toggleMute, handleFullscreenClick, revealControls]);

  const progressPercent = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedPercent = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;

  return (
    <div
      className="relative w-full h-full bg-black select-none overflow-hidden"
      onMouseMove={() => revealControls(true)}
      onTouchStart={() => revealControls(true)}
    >
      {/* Native video element (controls driven by custom UI below) */}
      <video
        ref={videoRef}
        src={src}
        poster={poster || undefined}
        className="w-full h-full object-contain bg-black cursor-pointer"
        autoPlay
        playsInline
        preload="metadata"
        crossOrigin="anonymous"
        onClick={() => {
          if (showControls) {
            togglePlay();
          } else {
            revealControls(true);
          }
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          handleFullscreenClick();
        }}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          if (Number.isFinite(v.duration)) setDuration(v.duration);
          triggerReadyOnce();
        }}
        onCanPlay={triggerReadyOnce}
        onLoadedData={triggerReadyOnce}
        onPlay={() => {
          setIsPlaying(true);
          setIsBuffering(false);
          revealControls(true);
        }}
        onPause={() => {
          setIsPlaying(false);
          revealControls(false);
        }}
        onWaiting={() => setIsBuffering(true)}
        onPlaying={() => {
          setIsPlaying(true);
          setIsBuffering(false);
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          setCurrentTime(v.currentTime);
          if (Number.isFinite(v.duration) && v.duration > 0) {
            setDuration(v.duration);
          }
          if (v.buffered.length > 0) {
            setBufferedEnd(v.buffered.end(v.buffered.length - 1));
          }
        }}
        onProgress={(e) => {
          const v = e.currentTarget;
          if (v.buffered.length > 0) {
            setBufferedEnd(v.buffered.end(v.buffered.length - 1));
          }
        }}
        onVolumeChange={(e) => {
          const v = e.currentTarget;
          setIsMuted(v.muted || v.volume === 0);
          setVolume(v.volume);
        }}
        onEnded={() => {
          setIsPlaying(false);
          revealControls(false);
        }}
        onError={() => {
          setIsBuffering(false);
          onError?.();
        }}
        style={{
          touchAction: 'manipulation',
          WebkitTouchCallout: 'none',
        }}
      >
        Your browser does not support the video tag.
      </video>

      {/* Buffering Indicator */}
      {isBuffering && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
          <div className="p-4 rounded-full bg-black/60 backdrop-blur-sm">
            <Loader className="w-10 h-10 text-primary-400 animate-spin" />
          </div>
        </div>
      )}

      {/* Brief -10s / +10s Seek Toast */}
      {seekFeedback && (
        <div
          className={`absolute top-1/2 -translate-y-1/2 z-20 pointer-events-none px-4 py-2 rounded-full bg-black/75 text-white font-bold text-sm flex items-center gap-1.5 backdrop-blur-sm border border-white/15 ${
            seekFeedback === 'back' ? 'left-6 sm:left-16' : 'right-6 sm:right-16'
          }`}
        >
          {seekFeedback === 'back' ? (
            <>
              <RotateCcw className="w-4 h-4 text-primary-400" />
              <span>-10s</span>
            </>
          ) : (
            <>
              <span>+10s</span>
              <RotateCw className="w-4 h-4 text-primary-400" />
            </>
          )}
        </div>
      )}

      {/* Center Overlay Controls: Back 10s • Play/Pause • Forward 10s */}
      <div
        className={`absolute inset-0 flex items-center justify-center gap-6 sm:gap-12 pointer-events-none z-10 transition-opacity duration-200 ${
          showControls || !isPlaying ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            seekBy(-10);
          }}
          className="pointer-events-auto relative w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-black/60 hover:bg-black/80 active:scale-95 text-white flex flex-col items-center justify-center backdrop-blur-sm border border-white/15 transition-all touch-manipulation"
          title="Back 10 seconds (Left Arrow)"
          aria-label="Back 10 seconds"
        >
          <RotateCcw className="w-6 h-6 sm:w-7 sm:h-7" />
          <span className="text-[10px] font-bold leading-none mt-0.5">10s</span>
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            togglePlay();
          }}
          className="pointer-events-auto w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-primary-600/90 hover:bg-primary-500 active:scale-95 text-white flex items-center justify-center shadow-xl shadow-primary-600/40 backdrop-blur-sm border border-white/20 transition-all touch-manipulation"
          title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
          aria-label={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? (
            <Pause className="w-8 h-8 sm:w-9 sm:h-9 fill-white" />
          ) : (
            <Play className="w-8 h-8 sm:w-9 sm:h-9 fill-white ml-1" />
          )}
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            seekBy(10);
          }}
          className="pointer-events-auto relative w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-black/60 hover:bg-black/80 active:scale-95 text-white flex flex-col items-center justify-center backdrop-blur-sm border border-white/15 transition-all touch-manipulation"
          title="Forward 10 seconds (Right Arrow)"
          aria-label="Forward 10 seconds"
        >
          <RotateCw className="w-6 h-6 sm:w-7 sm:h-7" />
          <span className="text-[10px] font-bold leading-none mt-0.5">10s</span>
        </button>
      </div>

      {/* Bottom Control Bar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`absolute bottom-0 left-0 right-0 z-20 bg-gradient-to-t from-black/95 via-black/80 to-transparent pt-8 pb-[max(0.85rem,env(safe-area-inset-bottom))] sm:pb-4 px-3 sm:px-5 transition-opacity duration-200 ${
          showControls || !isPlaying ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Seek / Progress Slider */}
        <div className="relative flex items-center h-5 mb-2 group">
          <div className="w-full h-1.5 group-hover:h-2 bg-white/25 rounded-full overflow-hidden transition-all">
            <div
              className="h-full bg-white/40 transition-all"
              style={{ width: `${bufferedPercent}%` }}
            />
          </div>
          <div
            className="absolute left-0 h-1.5 group-hover:h-2 bg-primary-500 rounded-full pointer-events-none transition-all"
            style={{ width: `${progressPercent}%` }}
          />
          <input
            type="range"
            min={0}
            max={duration || 0}
            step={0.1}
            value={Math.min(currentTime, duration || 0)}
            onChange={handleSeekBarChange}
            aria-label="Seek video"
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          />
        </div>

        {/* Control Buttons Row */}
        <div className="flex items-center justify-between gap-2">
          {/* Left: Play/Pause, Back 10s, Forward 10s, Sound On/Off + Volume, Time */}
          <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={togglePlay}
              className="p-2 rounded-lg text-white hover:bg-white/15 active:scale-95 transition-all touch-manipulation"
              title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5" />}
            </button>

            <button
              type="button"
              onClick={() => seekBy(-10)}
              className="px-2 py-1.5 rounded-lg text-white hover:bg-white/15 active:scale-95 transition-all flex items-center gap-1 text-xs font-semibold touch-manipulation"
              title="Back 10s (Left Arrow)"
              aria-label="Back 10 seconds"
            >
              <RotateCcw className="w-4 h-4 sm:w-5 sm:h-5" />
              <span className="hidden xs:inline sm:inline">10s</span>
            </button>

            <button
              type="button"
              onClick={() => seekBy(10)}
              className="px-2 py-1.5 rounded-lg text-white hover:bg-white/15 active:scale-95 transition-all flex items-center gap-1 text-xs font-semibold touch-manipulation"
              title="Forward 10s (Right Arrow)"
              aria-label="Forward 10 seconds"
            >
              <RotateCw className="w-4 h-4 sm:w-5 sm:h-5" />
              <span className="hidden xs:inline sm:inline">10s</span>
            </button>

            {/* Sound Off / On (Mute) + Volume Slider */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={toggleMute}
                className={`p-2 rounded-lg active:scale-95 transition-all touch-manipulation ${
                  isMuted
                    ? 'bg-red-500/25 text-red-400 hover:bg-red-500/35'
                    : 'text-white hover:bg-white/15'
                }`}
                title={isMuted ? 'Sound On / Unmute (M)' : 'Sound Off / Mute (M)'}
                aria-label={isMuted ? 'Unmute' : 'Mute'}
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="w-5 h-5" />
                ) : volume < 0.5 ? (
                  <Volume1 className="w-5 h-5" />
                ) : (
                  <Volume2 className="w-5 h-5" />
                )}
              </button>

              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={handleVolumeChange}
                aria-label="Volume"
                className="hidden sm:block w-20 accent-primary-500 cursor-pointer h-1.5"
              />
            </div>

            {/* Time */}
            <div className="text-xs sm:text-sm text-white/90 font-mono tabular-nums whitespace-nowrap pl-1">
              {formatTime(currentTime)} <span className="text-white/40">/</span> {formatTime(duration)}
            </div>
          </div>

          {/* Right: Speed & Fullscreen */}
          <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
            <button
              type="button"
              onClick={cyclePlaybackSpeed}
              className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition-all touch-manipulation"
              title="Playback Speed"
              aria-label="Playback Speed"
            >
              {playbackRate}x
            </button>

            <button
              type="button"
              onClick={handleFullscreenClick}
              className="px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white active:scale-95 transition-all flex items-center gap-1.5 text-xs font-semibold touch-manipulation"
              title={isFullscreen ? 'Exit Fullscreen (F)' : 'Fullscreen (F)'}
              aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            >
              {isFullscreen ? <Minimize className="w-4 h-4 sm:w-5 sm:h-5" /> : <Maximize className="w-4 h-4 sm:w-5 sm:h-5" />}
              <span className="hidden sm:inline">{isFullscreen ? 'Exit' : 'Full Screen'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
