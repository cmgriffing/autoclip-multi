# Autoclip Multi

Autoclip is a local macOS editor for turning synchronized webcam and desktop recordings into captioned, 9:16 YouTube Shorts. A draft can open with a later payoff, jump back to an explanation, and switch among webcam, desktop, and stacked layouts.

## Run locally

Install Node.js 22.12 or later, FFmpeg with ffprobe, and Python 3.12 or 3.13 on an Apple Silicon Mac. The desktop editor opens in its own window. MP4 export uses Chrome from its standard macOS install path when available.

```sh
npm ci
python3.13 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
npm run dev
```

To run the production build, use `npm run build` followed by `npm start`. For browser-only development with pasted paths, run `npm run dev:web` and open `http://127.0.0.1:4319`. Run the automated checks with `npm test`.

## Make a Short

1. Drop a recording into each source area, drop both together, use **Choose file**, or paste absolute paths. The editor supports MP4, MOV, MKV, WebM, and M4V and opens the original recordings at their selected paths. Check both recordings, pick the master audio track, and create the project. If you leave the project name blank, it uses the webcam filename.
2. Transcribe the project. The first run downloads the MLX Whisper large-v3-turbo checkpoint, approximately 1.6 GB. Audio analysis and transcription run on the Mac.
3. In **Settings**, check the Codex connection, authenticate if requested, then choose a model or use the harness default. Save an app-wide default or set a project override. Scans send timed transcript excerpts to the configured harness, and draft generation may also send a small set of still frames when the harness supports images.
4. Find moments and review their Helpful, Emotional spark, and Relatable scores. Generate a draft from one of the suggestions, or start a manual draft from the project sidebar.
5. Trim, repeat, or reorder cuts in the inspector. Scrub the preview to add a framing point, then select its layout and adjust crop and zoom. **Drag in preview** moves the selected source's crop. **Smooth crop** interpolates between compatible points.
6. Save the draft and export an MP4. Download it from **Exports**. The source coverage lanes reflect candidate ranges, current drafts, and the exact ranges preserved with successful exports.

Source times are recording-relative milliseconds. The app accounts for stream offsets within each file and assumes the two recordings were synchronized before import.

## Local configuration

The app stores project documents, caches, and exports in `.autoclip/`. Use `AUTOCLIP_DATA_DIR` to point to another folder and `AUTOCLIP_PORT` to change the local port. Export uses `AUTOCLIP_CHROME` when supplied. `AUTOCLIP_PYTHON` overrides the Python executable, while `AUTOCLIP_WHISPER_MODEL` accepts a locally downloaded MLX model folder or a Hugging Face model ID with an optional `@revision`.

Codex is the built-in ACP harness. Additional trusted ACP v1 executables can be registered in `harnesses.json` inside the data directory. Entries use an executable and argument list, with optional environment overrides.

```json
[
  {
    "id": "local-editorial-agent",
    "label": "Local editorial agent",
    "command": "/absolute/path/to/acp-agent",
    "args": ["--stdio"],
    "env": {}
  }
]
```

Reload the harness list in Settings after editing that file. Each job opens a new harness session with the project's resolved model and uses the same editorial schemas across adapters.
