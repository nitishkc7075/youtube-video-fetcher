# VideoFetch living spec

## Purpose
VideoFetch inspects public YouTube metadata without credentials and verifies/downloads authorized direct media only from configured HTTPS hosts.

## Data model
- `download_history`: `id`, `source_url`, `filename`, `content_type`, `bytes_downloaded`, `created_at`.
- `VideoMetadata`: source kind, title, thumbnail, channel, optional duration/video ID/embed URL, content type/filename, metadata source, and a safety notice.

## Key flows
1. Paste a YouTube URL and fetch public oEmbed metadata; preview uses the official YouTube IFrame Player API with `youtube-nocookie.com`, retrieves duration when exposed by the player, and keeps downloads disabled.
2. Paste an authorized direct media URL or use the safe MP4 preset; inspect headers, preview with HTML5 media, then stream-download it.
3. Completed downloads appear in history; the explicit Clear history action deletes those records.

## Security
HTTPS only, no embedded credentials, host allowlist, DNS/private-network SSRF checks, no redirects, audio/video content types only, 50 MB limit, timeouts, safe filenames, and in-memory rate limits. No auth or login is required.

## Integration status
YouTube Data API is intentionally not configured because the user requested no Google/API key requirement. Public oEmbed provides title/channel/thumbnail while the official no-key IFrame Player API provides duration after player readiness. Restricted, deleted, private, and no-duration videos show explicit unavailable states.