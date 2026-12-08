# VideoFetch

VideoFetch is a self-hosted FastAPI + React utility for public metadata inspection and authorized direct-media downloads. It deliberately keeps YouTube embed-only: it does not extract protected streams, bypass paywalls, or circumvent DRM.

## What works without credentials

- YouTube metadata uses the public `oEmbed` endpoint, so no Google Cloud project or API key is required. It returns title, creator, thumbnail, video ID, and a privacy-friendly YouTube embed URL. Duration is intentionally marked unavailable because the official YouTube Data API is not configured.
- Direct media inspection and downloads require HTTPS URLs on `AUTHORIZED_MEDIA_HOSTS`. The backend resolves the hostname and rejects local/private networks, redirects, unsupported content types, and files over 50 MB.
- Download history is stored in the template's MongoDB database and can be cleared from the UI.

## Windows 11 setup

1. Install Python 3.11+, Node.js 20+, FFmpeg if you plan to add local media processing, and MongoDB Community Edition.
2. Copy `backend/.env.example` to `backend/.env` and set `MONGO_URL`, `DB_NAME`, `CORS_ORIGINS`, and the HTTPS media hosts you explicitly authorize.
3. In PowerShell, install backend dependencies and run the API:

   ```powershell
   cd backend
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r requirements.txt
   uvicorn server:app --reload --port 8001
   ```

4. In a second PowerShell window, run the frontend:

   ```powershell
   cd frontend
   corepack enable
   yarn install
   yarn dev
   ```

5. Open `http://localhost:3000`.

The Emergent template environment runs the same frontend/backend split under supervisor with MongoDB already available. The frontend always calls relative `/api` paths through Vite's proxy.