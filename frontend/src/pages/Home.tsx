import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  CircleHelp,
  Clock3,
  Download,
  ExternalLink,
  FileAudio,
  FileVideo,
  Film,
  History,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { apiDelete, apiGet, apiPost, apiPostBlob, ApiError } from "@/lib/api";

interface VideoMetadata {
  id: string;
  source_url: string;
  source_kind: string;
  title: string;
  thumbnail: string | null;
  channel: string | null;
  duration: string | null;
  video_id: string | null;
  embed_url: string | null;
  content_type: string | null;
  filename: string | null;
  metadata_source: string;
  notice: string | null;
}

interface HistoryRecord {
  id: string;
  source_url: string;
  filename: string;
  content_type: string;
  bytes_downloaded: number;
  created_at: string;
}

interface HealthResponse {
  status: string;
  metadata_mode: string;
  authorized_media_hosts: string[];
}

interface HistoryClearResponse {
  cleared: number;
}

interface YouTubePlayerOptions {
  videoId: string;
  host?: string;
  playerVars?: Record<string, number | string>;
  events: {
    onReady: () => void;
    onError: (event: { data: number }) => void;
  };
}

interface YouTubePlayerInstance {
  getDuration: () => number;
  destroy: () => void;
}

interface YouTubeNamespace {
  Player: new (element: HTMLElement, options: YouTubePlayerOptions) => YouTubePlayerInstance;
}

declare global {
  interface Window {
    YT?: YouTubeNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

type PlayerStatus = "retrieving" | "available" | "unavailable";

interface PlayerState {
  status: PlayerStatus;
  seconds: number | null;
  error: string | null;
}

const YOUTUBE_SAMPLE = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const MP4_SAMPLE = "https://filesamples.com/samples/video/mp4/sample_640x360.mp4";

function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError && typeof error.body === "object" && error.body !== null) {
    const detail = (error.body as { detail?: unknown }).detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) return "Please check the URL and try again.";
  }
  return "The request could not be completed. Please try again.";
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(value));
}

function isAudio(metadata: VideoMetadata): boolean {
  return Boolean(metadata.content_type?.startsWith("audio/"));
}

function formatDuration(seconds: number): string {
  const wholeSeconds = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor((wholeSeconds % 3600) / 60);
  const remainder = wholeSeconds % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

let youtubeApiPromise: Promise<YouTubeNamespace> | null = null;

function loadYouTubeIframeApi(): Promise<YouTubeNamespace> {
  const loadedApi = window.YT;
  if (loadedApi?.Player) return Promise.resolve(loadedApi);
  if (youtubeApiPromise) return youtubeApiPromise;
  youtubeApiPromise = new Promise<YouTubeNamespace>((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error("YouTube player API timed out")), 12_000);
    const previousReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previousReady?.();
      window.clearTimeout(timeout);
      if (window.YT?.Player) resolve(window.YT);
      else reject(new Error("YouTube player API unavailable"));
    };
    const existingScript = document.querySelector<HTMLScriptElement>('script[src="https://www.youtube.com/iframe_api"]');
    if (!existingScript) {
      const script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error("YouTube player API failed to load"));
      };
      document.head.appendChild(script);
    }
  });
  return youtubeApiPromise;
}

function YouTubePlayer({ videoId, title, onStateChange }: { videoId: string; title: string; onStateChange: (state: PlayerState) => void }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    let player: YouTubePlayerInstance | undefined;
    let durationTimer: number | undefined;
    onStateChange({ status: "retrieving", seconds: null, error: null });

    loadYouTubeIframeApi().then((youtube) => {
      if (cancelled || !containerRef.current) return;
      player = new youtube.Player(containerRef.current, {
        videoId,
        host: "https://www.youtube-nocookie.com",
        playerVars: { enablejsapi: 1, origin: window.location.origin, rel: 0, modestbranding: 1 },
        events: {
          onReady: () => {
            let attempts = 0;
            const readDuration = () => {
              const seconds = player?.getDuration() ?? 0;
              if (seconds > 0) {
                onStateChange({ status: "available", seconds, error: null });
                if (durationTimer) window.clearInterval(durationTimer);
              } else if (attempts >= 12) {
                onStateChange({ status: "unavailable", seconds: null, error: "Playback is ready, but this video does not expose a duration." });
                if (durationTimer) window.clearInterval(durationTimer);
              }
              attempts += 1;
            };
            readDuration();
            durationTimer = window.setInterval(readDuration, 500);
          },
          onError: (event) => {
            if (durationTimer) window.clearInterval(durationTimer);
            const restricted = [101, 150, 153].includes(event.data);
            onStateChange({ status: "unavailable", seconds: null, error: restricted ? "Playback is restricted for this video." : "This video is unavailable, private, or deleted." });
          },
        },
      });
    }).catch(() => {
      if (!cancelled) onStateChange({ status: "unavailable", seconds: null, error: "The YouTube player could not be loaded." });
    });

    return () => {
      cancelled = true;
      if (durationTimer) window.clearInterval(durationTimer);
      player?.destroy();
    };
  }, [videoId, onStateChange]);

  return <div ref={containerRef} title={title} className="aspect-video w-full" data-testid="video-player-embed" />;
}

export default function Home() {
  const queryClient = useQueryClient();
  const [url, setUrl] = useState("");
  const [playerState, setPlayerState] = useState<PlayerState>({ status: "retrieving", seconds: null, error: null });
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);

  const healthQuery = useQuery({
    queryKey: ["health"],
    queryFn: () => apiGet<HealthResponse>("/health"),
    retry: false,
    refetchInterval: 30_000,
  });
  const historyQuery = useQuery({
    queryKey: ["download-history"],
    queryFn: () => apiGet<HistoryRecord[]>("/history"),
    retry: false,
  });
  const fetchMutation = useMutation({
    mutationFn: (sourceUrl: string) => apiPost<VideoMetadata>("/fetch", { url: sourceUrl }),
    onSuccess: (metadata) => {
      toast.success(metadata.source_kind === "youtube" ? "Public metadata loaded" : "Authorized media source verified");
    },
  });
  const downloadMutation = useMutation({
    mutationFn: (metadata: VideoMetadata) => apiPostBlob("/download", { url: metadata.source_url, filename: metadata.filename }, (received, total) => {
      setDownloadProgress(total ? Math.min(99, Math.round((received / total) * 100)) : null);
    }),
    onSuccess: ({ blob, filename }) => {
      setDownloadProgress(100);
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename || "videofetch-media";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
      void queryClient.invalidateQueries({ queryKey: ["download-history"] });
      toast.success("Authorized media saved to your device");
    },
  });
  const clearHistoryMutation = useMutation({
    mutationFn: () => apiDelete<HistoryClearResponse>("/history"),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["download-history"] });
      toast.success(`${result.cleared} history ${result.cleared === 1 ? "record" : "records"} cleared`);
    },
  });

  const metadata = fetchMutation.data;
  const currentError = fetchMutation.error || downloadMutation.error;
  const history = historyQuery.data ?? [];
  const totalBytes = useMemo(() => history.reduce((total, record) => total + record.bytes_downloaded, 0), [history]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const sourceUrl = url.trim();
    if (!sourceUrl) {
      toast.error("Paste a video or authorized media URL first");
      return;
    }
    downloadMutation.reset();
    setDownloadProgress(null);
    fetchMutation.mutate(sourceUrl);
  }

  function usePreset(sourceUrl: string) {
    setUrl(sourceUrl);
    fetchMutation.reset();
    downloadMutation.reset();
    setDownloadProgress(null);
  }

  const isBusy = fetchMutation.isPending || downloadMutation.isPending;
  const healthOnline = healthQuery.data?.status === "ok";
  const durationLabel = metadata?.source_kind === "youtube"
    ? playerState.status === "retrieving"
      ? "Duration: Retrieving..."
      : playerState.status === "available" && playerState.seconds !== null
        ? `Duration: ${formatDuration(playerState.seconds)}`
        : "Duration: Unavailable for this video."
    : "Duration: Not provided by source.";
  const directDownloadStatus = downloadMutation.isPending
    ? downloadProgress === null ? "Preparing secure stream..." : `Downloading · ${downloadProgress}%`
    : downloadMutation.isSuccess ? "Download complete" : "Download: Available for authorized media.";

  return (
    <main className="min-h-screen overflow-hidden bg-[#090A0F] text-white" data-testid="videofetch-app-shell">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(900px_circle_at_72%_-10%,rgba(255,56,92,0.16),transparent_60%),radial-gradient(700px_circle_at_-10%_42%,rgba(6,182,212,0.08),transparent_58%)]" />
      <div className="pointer-events-none fixed inset-0 opacity-[0.04] [background-image:linear-gradient(rgba(255,255,255,.5)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,.5)_1px,transparent_1px)] [background-size:64px_64px]" />

      <nav className="relative z-10 mx-auto flex max-w-7xl items-center justify-between px-5 py-5 sm:px-8" data-testid="top-navigation-bar">
        <div className="flex items-center gap-3" data-testid="brand-lockup">
          <div className="grid size-9 place-items-center rounded-xl bg-[#FF385C] shadow-[0_0_28px_rgba(255,56,92,0.32)]" data-testid="brand-icon"><Film className="size-4" /></div>
          <div>
            <p className="font-heading text-sm font-bold tracking-tight" data-testid="brand-name">VideoFetch</p>
            <p className="font-mono text-[9px] uppercase tracking-[0.22em] text-zinc-500" data-testid="brand-tagline">authorized media utility</p>
          </div>
        </div>
        <div className="flex items-center gap-3" data-testid="navigation-status-group">
          <span className="hidden font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500 sm:inline" data-testid="navigation-security-label">No keys · no bypass</span>
          <Badge variant="outline" className="gap-2 border-white/10 bg-white/[0.03] px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-zinc-300" data-testid="backend-health-badge">
            <span className={`size-1.5 rounded-full ${healthOnline ? "bg-[#22C55E] shadow-[0_0_8px_#22C55E]" : "bg-amber-400"}`} />
            {healthQuery.isPending ? "checking" : healthOnline ? "backend online" : "standby"}
          </Badge>
        </div>
      </nav>

      <section className="relative z-10 mx-auto max-w-7xl px-5 pb-12 pt-12 sm:px-8 sm:pb-20 sm:pt-20" data-testid="hero-section">
        <div className="max-w-3xl" data-testid="hero-copy-block">
          <p className="mb-5 flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.24em] text-[#FF5978]" data-testid="hero-eyebrow"><Zap className="size-3" /> inspect · preview · save</p>
          <h1 className="font-heading text-4xl font-extrabold leading-[0.98] tracking-[-0.055em] text-white sm:text-6xl lg:text-7xl" data-testid="hero-heading">A cleaner way to<br /><span className="text-zinc-500">move media.</span></h1>
          <p className="mt-6 max-w-xl text-base leading-7 text-zinc-400 sm:text-lg" data-testid="hero-description">Inspect public video metadata, preview YouTube safely, and download media only from sources you explicitly authorize.</p>
        </div>

        <form onSubmit={submit} className="mt-10 max-w-5xl" data-testid="metadata-fetch-form">
          <div className="relative flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#11131B]/85 p-2 shadow-2xl shadow-black/40 backdrop-blur-xl sm:flex-row" data-testid="url-command-bar">
            <div className="flex min-w-0 flex-1 items-center gap-3 px-3">
              <span className="font-mono text-xs text-[#FF385C]" data-testid="url-command-prefix">URL</span>
              <Input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="Paste a YouTube or authorized media URL" className="h-12 border-0 bg-transparent px-0 text-sm text-white shadow-none placeholder:text-zinc-600 focus-visible:ring-0" data-testid="video-url-input" aria-label="Video or media URL" />
            </div>
            <Button type="submit" disabled={isBusy} className="h-12 shrink-0 gap-2 rounded-xl bg-[#FF385C] px-6 font-semibold text-white hover:bg-[#E02E4F] hover:shadow-[0_0_28px_rgba(255,56,92,0.28)]" data-testid="fetch-metadata-button">
              {fetchMutation.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
              {fetchMutation.isPending ? "Inspecting" : "Fetch metadata"}
            </Button>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2" data-testid="preset-links-group">
            <span className="mr-1 font-mono text-[10px] uppercase tracking-[0.16em] text-zinc-600" data-testid="preset-label">Try a safe sample</span>
            <button type="button" onClick={() => usePreset(YOUTUBE_SAMPLE)} className="rounded-full border border-white/10 px-3 py-1.5 text-xs text-zinc-400 transition-colors hover:border-[#FF385C]/50 hover:text-white" data-testid="youtube-preset-button">YouTube preview</button>
            <button type="button" onClick={() => usePreset(MP4_SAMPLE)} className="rounded-full border border-white/10 px-3 py-1.5 text-xs text-zinc-400 transition-colors hover:border-[#22C55E]/50 hover:text-white" data-testid="authorized-mp4-preset-button">Authorized MP4</button>
          </div>
        </form>

        {currentError ? <div className="mt-6 flex max-w-5xl items-start gap-3 rounded-xl border border-red-500/25 bg-red-500/[0.08] px-4 py-3 text-sm text-red-200" data-testid="error-message-banner"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-400" /><span data-testid="error-message-text">{getErrorMessage(currentError)}</span></div> : null}

        <div className="mt-14 grid grid-cols-1 gap-5 lg:grid-cols-12" data-testid="workspace-grid">
          <Card className="overflow-hidden border-white/10 bg-[#11131B]/80 shadow-2xl shadow-black/25 backdrop-blur-xl lg:col-span-8" data-testid="video-info-card">
            <CardHeader className="border-b border-white/[0.07] px-5 py-5 sm:px-7">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-500" data-testid="result-section-label">Output / metadata</p>
                  <CardTitle className="mt-2 text-lg text-white" data-testid="result-section-title">{metadata ? "Source inspection complete" : "Your result will land here"}</CardTitle>
                </div>
                <Badge variant="outline" className="border-white/10 bg-white/[0.03] font-mono text-[10px] uppercase text-zinc-400" data-testid="metadata-mode-badge">{metadata?.metadata_source || "ready"}</Badge>
              </div>
            </CardHeader>
            <CardContent className="p-5 sm:p-7">
              {metadata ? (
                <div className="grid gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(270px,.9fr)]" data-testid="metadata-result-layout">
                  <div className="overflow-hidden rounded-xl border border-white/10 bg-black" data-testid="media-preview-frame">
                    {metadata.embed_url && metadata.video_id ? <div className="relative"><YouTubePlayer videoId={metadata.video_id} title={metadata.title} onStateChange={setPlayerState} />{playerState.error ? <div className="absolute inset-x-3 bottom-3 rounded-lg border border-amber-400/20 bg-black/75 px-3 py-2 text-xs text-amber-100/80" data-testid="youtube-player-status">{playerState.error}</div> : null}</div> : isAudio(metadata) ? <div className="flex aspect-video flex-col items-center justify-center gap-4 bg-[radial-gradient(circle_at_50%_30%,rgba(6,182,212,.16),transparent_50%)]"><FileAudio className="size-12 text-[#06B6D4]" /><audio className="w-[80%]" controls src={metadata.source_url} data-testid="audio-player-preview" /></div> : <video className="aspect-video w-full object-contain" controls poster={metadata.thumbnail || undefined} src={metadata.source_url} data-testid="video-player-preview" />}
                  </div>
                  <div className="flex min-w-0 flex-col justify-between" data-testid="metadata-details-panel">
                    <div>
                      {metadata.thumbnail && !metadata.embed_url ? <img src={metadata.thumbnail} alt="Video thumbnail" className="mb-4 aspect-video w-full rounded-lg object-cover" data-testid="video-thumbnail-preview" /> : null}
                      <div className="mb-3 flex items-center gap-2" data-testid="source-kind-row"><Badge className="border-0 bg-[#FF385C]/10 font-mono text-[10px] uppercase text-[#FF5978]" data-testid="source-kind-badge">{metadata.source_kind === "youtube" ? "YouTube" : "Authorized direct"}</Badge>{metadata.content_type ? <span className="font-mono text-[10px] text-zinc-600" data-testid="content-type-label">{metadata.content_type}</span> : null}</div>
                      <h2 className="line-clamp-3 text-xl font-semibold leading-tight tracking-tight text-white" data-testid="video-title">{metadata.title}</h2>
                      <p className="mt-3 flex items-center gap-2 text-sm text-zinc-400" data-testid="video-channel"><span className="grid size-6 place-items-center rounded-full bg-white/10 text-[10px] font-bold text-zinc-300">{(metadata.channel || "V").slice(0, 1).toUpperCase()}</span>{metadata.channel || "Unknown channel"}</p>
                      <div className="mt-5 flex flex-wrap gap-2" data-testid="video-facts-row"><span className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.03] px-2.5 py-1.5 font-mono text-[10px] text-zinc-400" data-testid="video-duration"><Clock3 className="size-3 text-zinc-600" />{durationLabel}</span>{metadata.video_id ? <span className="rounded-md border border-white/10 bg-white/[0.03] px-2.5 py-1.5 font-mono text-[10px] text-zinc-500">ID {metadata.video_id}</span> : null}</div>
                    </div>
                    <div className="mt-7 border-t border-white/[0.07] pt-5" data-testid="metadata-action-area">
                      {metadata.source_kind === "youtube" ? <div className="flex items-start gap-2 text-xs leading-5 text-zinc-500" data-testid="youtube-embed-notice"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-[#22C55E]" /><span><strong className="font-medium text-zinc-300">Download: Not supported for this source.</strong><br />YouTube stays embed-only. No protected streams are extracted.</span></div> : <div className="space-y-3" data-testid="authorized-download-section"><div className="flex items-start gap-2 text-xs leading-5 text-zinc-400"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-[#22C55E]" /><span><strong className="font-medium text-zinc-200">Download: Available for authorized media.</strong><br />The server validates this source before streaming the MP4.</span></div><Button onClick={() => downloadMutation.mutate(metadata)} disabled={downloadMutation.isPending} className="w-full gap-2 bg-[#22C55E] font-semibold text-[#06140B] hover:bg-[#34D46C]" data-testid="download-media-button">{downloadMutation.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <Download className="size-4" />}{downloadMutation.isPending ? "Streaming securely" : "Download MP4"}</Button>{downloadMutation.isPending || downloadMutation.isSuccess ? <div className="space-y-2" data-testid="download-progress-status"><div className="h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-[#22C55E] transition-[width] duration-300" style={{ width: `${downloadProgress ?? 8}%` }} role="progressbar" aria-valuenow={downloadProgress ?? 0} aria-valuemin={0} aria-valuemax={100} data-testid="download-progress-bar" /></div><p className="font-mono text-[10px] uppercase tracking-[0.12em] text-zinc-500" data-testid="download-completion-status">{directDownloadStatus}</p></div> : null}</div>}
                    </div>
                  </div>
                </div>
              ) : <div className="flex min-h-[320px] flex-col items-center justify-center px-6 text-center" data-testid="empty-result-state"><div className="mb-5 grid size-14 place-items-center rounded-2xl border border-white/10 bg-white/[0.03] text-zinc-600"><Film className="size-6" /></div><p className="text-base font-medium text-zinc-300" data-testid="empty-result-title">Paste a source to begin</p><p className="mt-2 max-w-sm text-sm leading-6 text-zinc-600" data-testid="empty-result-description">Fetch public metadata or verify an authorized direct media URL. The app will never bypass platform protections.</p></div>}
              {metadata?.notice ? <div className="mt-6 flex items-start gap-2 rounded-lg border border-[#06B6D4]/15 bg-[#06B6D4]/[0.05] px-3 py-3 text-xs leading-5 text-cyan-100/70" data-testid="metadata-notice"><CircleHelp className="mt-0.5 size-3.5 shrink-0 text-[#06B6D4]" />{metadata.notice}</div> : null}
            </CardContent>
          </Card>

          <div className="space-y-5 lg:col-span-4">
            <Card className="border-white/10 bg-[#11131B]/80 shadow-2xl shadow-black/25 backdrop-blur-xl" data-testid="security-status-card">
              <CardHeader className="px-5 pb-3 pt-5"><div className="flex items-center gap-3"><div className="grid size-9 place-items-center rounded-lg bg-[#22C55E]/10 text-[#22C55E]"><ShieldCheck className="size-4" /></div><div><p className="font-mono text-[10px] uppercase tracking-[0.16em] text-zinc-500" data-testid="security-card-label">Guardrails</p><CardTitle className="mt-1 text-base" data-testid="security-card-title">Safe by default</CardTitle></div></div></CardHeader>
              <CardContent className="space-y-3 px-5 pb-5" data-testid="security-check-list">
                {["YouTube protected streams blocked", "Private-network URLs rejected", "50 MB stream ceiling", "Short-lived in-memory rate limit"].map((item) => <div className="flex items-center gap-2 text-xs text-zinc-400" key={item} data-testid={`security-check-${item.toLowerCase().replaceAll(" ", "-")}`}><Check className="size-3.5 text-[#22C55E]" />{item}</div>)}
              </CardContent>
            </Card>
            <Card className="border-white/10 bg-[#11131B]/80 shadow-2xl shadow-black/25 backdrop-blur-xl" data-testid="authorized-hosts-card">
              <CardHeader className="px-5 pb-3 pt-5"><p className="font-mono text-[10px] uppercase tracking-[0.16em] text-zinc-500" data-testid="authorized-hosts-label">Authorized network</p><CardTitle className="mt-1 text-base" data-testid="authorized-hosts-title">Allowed media hosts</CardTitle></CardHeader>
              <CardContent className="px-5 pb-5"><div className="flex flex-wrap gap-2" data-testid="authorized-host-list">{(healthQuery.data?.authorized_media_hosts || ["loading allowlist"]).map((host) => <span key={host} className="rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 font-mono text-[10px] text-zinc-500" data-testid={`authorized-host-${host.replaceAll(".", "-")}`}>{host}</span>)}</div><p className="mt-4 text-xs leading-5 text-zinc-600" data-testid="authorized-hosts-description">Downloads are limited to direct media URLs on this server-configured list.</p></CardContent>
            </Card>
          </div>
        </div>
      </section>

      <section className="relative z-10 border-t border-white/[0.06] bg-[#0D0F15]/80" data-testid="history-section">
        <div className="mx-auto max-w-7xl px-5 py-12 sm:px-8 sm:py-16">
          <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-end" data-testid="history-header">
            <div><p className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-500" data-testid="history-eyebrow"><History className="size-3" /> local activity</p><h2 className="mt-3 text-2xl font-bold tracking-tight text-white" data-testid="history-title">Download history</h2><p className="mt-2 text-sm text-zinc-500" data-testid="history-description">A lightweight audit trail for your authorized streams.</p></div>
            <div className="flex items-center gap-3" data-testid="history-actions"><span className="font-mono text-xs text-zinc-600" data-testid="history-total-size">{formatBytes(totalBytes)} saved</span><Button variant="outline" size="sm" onClick={() => clearHistoryMutation.mutate()} disabled={history.length === 0 || clearHistoryMutation.isPending} className="gap-2 border-white/10 bg-transparent text-zinc-400 hover:bg-white/5 hover:text-white" data-testid="clear-history-button"><Trash2 className="size-3.5" />Clear history</Button></div>
          </div>
          <div className="mt-8 overflow-hidden rounded-xl border border-white/10 bg-[#11131B]/70" data-testid="download-history-list">
            {history.length > 0 ? history.map((record) => <div className="flex flex-col gap-3 border-b border-white/[0.06] px-4 py-4 last:border-0 sm:flex-row sm:items-center sm:justify-between sm:px-5" key={record.id} data-testid="download-history-item"><div className="flex min-w-0 items-center gap-3"><div className="grid size-9 shrink-0 place-items-center rounded-lg bg-white/[0.04] text-[#06B6D4]">{record.content_type.startsWith("audio/") ? <FileAudio className="size-4" /> : <FileVideo className="size-4" />}</div><div className="min-w-0"><p className="truncate text-sm font-medium text-zinc-300" data-testid="history-filename">{record.filename}</p><p className="mt-1 flex items-center gap-2 font-mono text-[10px] text-zinc-600" data-testid="history-record-meta"><span>{formatBytes(record.bytes_downloaded)}</span><span>·</span><span>{formatDate(record.created_at)}</span></p></div></div><a href={record.source_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs text-zinc-500 transition-colors hover:text-white" data-testid="history-source-link">Source <ExternalLink className="size-3" /></a></div>) : <div className="flex min-h-32 flex-col items-center justify-center px-5 text-center" data-testid="empty-history-state"><History className="size-5 text-zinc-700" /><p className="mt-3 text-sm text-zinc-500" data-testid="empty-history-title">No authorized downloads yet</p><p className="mt-1 text-xs text-zinc-700" data-testid="empty-history-description">Completed direct media streams will appear here.</p></div>}
          </div>
        </div>
      </section>

      <footer className="relative z-10 border-t border-white/[0.06] px-5 py-6 sm:px-8" data-testid="app-footer"><div className="mx-auto flex max-w-7xl flex-col gap-2 text-[10px] font-mono uppercase tracking-[0.14em] text-zinc-700 sm:flex-row sm:items-center sm:justify-between"><span data-testid="footer-disclaimer">VideoFetch · authorized media only</span><span className="flex items-center gap-1.5" data-testid="footer-compliance"><ShieldCheck className="size-3" /> no DRM circumvention · no paywall bypass</span></div></footer>
    </main>
  );
}