# ClipX architecture

How ClipX is put together. For setup and commands see the [README](../README.md); for the database tables see [SCHEMA.md](../SCHEMA.md).

## Overview

ClipX has two parts:

- **The desktop app**: a Windows Electron app. The main process is in `electron/`, the renderer (React 19 + Vite) in `src/`.
- **The website and API**: a Vercel deployment at `clipx.bideshi.tech`. It serves the marketing site (`public/landing/`), the public `/clip/<id>` share page and the serverless API (`api/` + `api-handlers/`).

Supabase is the database and auth provider. Uploaded clips are stored in Azure Blob Storage.

## Repo layout

| Path | What's in it |
| --- | --- |
| `electron/main.js` | Main process entry: window, local HTTP server, IPC registration |
| `electron/startup.js` | Runs before every other import: dev userData, run-as-administrator relaunch, single-instance lock, logging |
| `electron/preload.js` | The `window.clipx.*` bridge the renderer calls |
| `electron/ipc/` | IPC handlers, grouped by area |
| `electron/services/` | Clip index, editing/uploads, OBS recording, game detection, notifications, updates, Google auth |
| `electron/utils/` | Pure helpers (recording plan, audio mix, manifests, ffmpeg path, …) |
| `electron/obs-plugin/` | Built OBS plugin DLL and the stamp of what it was built from (committed, see [OBS plugin](#obs-plugin)) |
| `obs-plugin/` | The OBS plugin's C source |
| `src/pages/`, `src/components/`, `src/lib/` | The renderer |
| `src/sharePlayer.jsx` | Entry for the share page player bundle |
| `api/index.js` | The single Vercel function; routes `/api/*` and `/clip/*` to `api-handlers/` |
| `public/landing/` | Marketing, privacy and terms pages |
| `public/clip-player/` | Built share player (committed, see [Share page](#share-page)) |
| `scripts/` | Build script and one-off maintenance scripts |
| `tests/` | `node:test` tests |

The main process is ESM (`"type": "module"`), and so is `api/`.

## Desktop app

### Renderer and IPC

- The React app only runs inside Electron; it is never served in a browser. The one exception is `src/sharePlayer.jsx`, which bundles `VideoPlayer` for the share page.
- In dev, Electron loads the Vite dev server (`ELECTRON_RENDERER_URL`, `127.0.0.1:5173`). Packaged builds serve `dist/index.html` from a local HTTP server started in `electron/main.js`, with SPA fallback.
- Routes use `HashRouter`: `#/` (Local Files), `#/recording`, `#/library`, `#/profile`, `#/settings`, `#/signup`, `#/login`.
- The renderer talks to the main process only through the `window.clipx.*` methods exposed in `electron/preload.js`, handled in `electron/ipc/`.

### Configuration

- `electron/main.js` loads only `.env`, via `dotenv/config`. Vite loads `.env` and `.env.local` for the renderer's `VITE_*` values at build time. The main process reads `VITE_DATABASE_URL` too, so set it in `.env`: in `.env.local` it would only reach the renderer. (`vercel env pull` may create a `.env.local` for the Vercel CLI.)
- The renderer's API base is `import.meta.env.VITE_DATABASE_URL`, defaulting to `https://clipx.bideshi.tech` (see `src/lib/accountApi.js`).
- The main process fetches the Google OAuth client ID at runtime from `{API_BASE}/api/keys`. The client secret stays on the server (`GOOGLE_CLIENT_SECRET`), where `/api/google/token` uses it.
- `CLIPX_ALLOW_PRERELEASE=true` in the user's environment opts a stable install into pre-releases (see [Releases](#releases)).

### Auth

- The renderer uses Supabase auth with a custom storage adapter that persists the session through IPC (`window.clipx.authStorage*`), falling back to `localStorage` outside Electron.
- API functions use `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (service role, never exposed to the renderer). Routes that need a signed-in user authenticate callers with the user's Supabase access token as a Bearer token (`getAuthenticatedUser` in `api-handlers/auth.js`). `/api/keys`, `/api/latest-version`, `/api/users`, `/api/clips?visibility=public`, `POST /api/clips/views` and the `/clip/<id>` share page don't need one.
- Google OAuth uses a PKCE loopback flow on an OS-assigned `127.0.0.1` port (a fixed port can land in a Windows excluded port range and fail with `EACCES`). The app sends its `redirect_uri` to `/api/google/token`, which falls back to port **51723** for builds up to v1.2.5 that don't send one.

### Local clip index

- All of ClipX's own files (`options.json`, `auth-storage.json`, `taglist.json`, thumbnails, the clip index) live in userData: `%APPDATA%/ClipX` when installed, `%APPDATA%/clipx-dev` in dev, so a dev build shares no settings, login or clips with the installed app. To tell them apart, a dev build uses Electron's own logo (read from `electron.exe` at startup) for its tray and windows, and "ClipX Dev" in the tray. Always build these paths from `app.getPath("userData")`, never `appData`.
- Clip metadata lives in SQLite at `userData/clip-index.sqlite` (WAL mode, with chokidar watching the clip folders), plus a legacy `clipsData.json` in `%APPDATA%/` (in userData in dev).
- Local Files pages through the index 60 clips at a time, so its filters and sorting run in SQL. The query parts are in `electron/utils/clipFilters.js`, next to the plain JS versions the page uses to place clips from live index events, so change both together (`tests/clipFilters.test.js` checks that they agree). `local-clips:summary` returns the match count and the games and tags to suggest.
- `game_name` comes from the clip's `clip.json`. A saved clip has none, so it's the game picked when saving, without the release year the game search adds.
- The `clip_uploads` table links each uploaded clip's ID in Supabase to the local file it came from. `ClipEditor.jsx` adds the row after an upload succeeds. Local Files marks a clip as uploaded when there's a row for it or for the original it was saved from, and "Go to upload" in its menu opens the newest one (`uploadId`) in the Library. Renaming a clip or keeping one of its screens moves its rows, and deleting the clip locally or from the Library in the app removes them. A clip deleted outside the app keeps its rows in case the file comes back, and they're removed when a file with different content (`isSameFileContent`) takes its path. `moveAudioToScreen` rewrites a clip's file itself, so it runs inside `keepUploadsDuring`, which also covers a refresh that indexes the file halfway through. Nothing marks clips uploaded before this existed or from another PC.
- Uploaded clips deleted somewhere else (the Library on another PC, or straight from Supabase) are unmarked when Local Files opens or the session refreshes: it sends every `clip_uploads` ID to `findDeletedClipIds` in `src/lib/clipsApi.js`, which asks Supabase for them 100 at a time, and removes the rows it doesn't get back. The query carries the session's token itself, so an expired session fails instead of running anonymously and seeing only public clips. Clips the signed-in account can't see count as deleted, so signing in with another account unmarks the first account's private and friends-only uploads.
- `better-sqlite3` is a native module and must be rebuilt for Electron's ABI after a fresh `npm install` (`npm.cmd run rebuild:electron`).
- FFmpeg comes from `ffmpeg-static`, driven through fluent-ffmpeg. The binary must stay unpacked (`asarUnpack`); `electron/utils/ffmpeg.js` rewrites the path to `app.asar.unpacked`.

### Logging

`startLogging` in `electron/services/logService.js` is called from `electron/startup.js`, which `main.js` imports first. That module also redirects userData in dev and takes the single-instance lock, and only starts logging when it gets the lock. Because it runs before every other import, a module that fails while loading (e.g. `googleAuthService.js` when `/api/keys` can't be reached) is still logged.

- It wraps the main process's `console.log/info/warn/error`, so every existing `console.*` call (and electron-updater, whose default logger is `console`) also goes to `userData/logs/main.log`. Writes are synchronous so the last lines before a crash aren't lost. Past 5 MB the file is renamed to `main.old.log`, replacing the previous one. If the log folder can't be created, ClipX starts without the file.
- Warnings and errors from every window's console (renderer code, preload, uncaught errors, React error boundaries) arrive through `console-message` and are logged as `[renderer]`. They come in as text, so an error object logged there can lose its stack.
- Uncaught main-process exceptions are logged by an `uncaughtException` listener, which then shows the same error dialog Electron would (Electron skips its own once the app has a listener). Electron reports a module that fails while loading by emitting `uncaughtException` directly, so `uncaughtExceptionMonitor` wouldn't see it. Electron's main process only warns on unhandled rejections, so the `unhandledRejection` listener doesn't change that.
- It also logs renderer and child process exits (`render-process-gone`, `child-process-gone`), windows that stop responding, a header with versions and hardware, and a line on quit (a log that ends without one means ClipX didn't quit normally). `obsService.js` logs each recorder plan, OBS exit codes, and every clip save with how long it took.
- `crashReporter.start({ uploadToServer: false })` keeps native crash dumps in `app.getPath("crashDumps")`. Nothing is uploaded.
- Every line passes through `redactLogText` (`electron/utils/logFormat.js`), which replaces the home folder with `~` and removes JWTs, Google tokens, `Bearer` values, Azure `sig=` signatures, OAuth codes and `*_token`/`client_secret`/`password` values.

**Export logs** in Settings (`logs:export`) copies both logs, `options.json`, the newest 3 OBS logs and newest OBS crash report of each recorder (all redacted), and the newest 3 crash dumps into a temp folder, then zips it into Downloads with Windows' own `tar.exe` and shows it in Explorer. An export asked for while one is running gets that one's zip. Crash dumps are binary, so they aren't redacted.

## Recording

In-app clipping lives in `electron/services/obsService.js`, with its settings on the `#/recording` page.

### OBS

- ClipX drives portable OBS, which it downloads into `userData/obs/<version>`. The version is pinned by `OBS_VERSION` + `OBS_ZIP_SHA256` in `electron/utils/obsConfig.js`. To upgrade, bump both, and first check the new version for startup dialogs (first-run wizard, What's New, safe mode), because ClipX rewrites OBS's config on every launch.
- OBS runs in Advanced output mode, with the encoder's CBR bitrate and a keyframe every 2 seconds (`keyint_sec`) in the profile's `recordEncoder.json`. The default is 250 frames, about 4 seconds at 60 fps, which made seeking in the editor slow. Simple mode has no bitrate setting for its quality presets, and its "Same as stream" quality only gives the replay buffer one audio track.
- The replay buffer is `seconds + KEYFRAME_PADDING_SECONDS` (`obsConfig.js`), so files run a few seconds longer than the manifest's `seconds`.

### OBS plugin

`obs-plugin/clipx-process-audio.c` adds the `clipx_process_audio_capture` input: it captures one process ID and everything under it (Windows process loopback), with the ID in its `pid` setting. OBS's own app capture can only target a process that owns a visible top-level window, which misses processes like WhatsApp's WebView2 audio process. The input doesn't send its audio into OBS: it keeps it for [app tracks](#audio-tracks). The plugin only keeps the track 1 copy while at least one input exists, so with app tracks off it buffers nothing.

While ClipX is recording (see [Screen recordings](#screen-recordings)), the plugin also writes each capture's audio to disk. The `StartRecordingAudio` vendor request makes `%TEMP%/clipx-app-audio-rec-<frame>/` and starts a thread that, once a second, appends every complete second the capture buffers hold sound for to `<pid>-<n>.chunks` (records of an 8-byte second number on the QPC clock plus one second of 16-bit stereo, so silence takes no space). The file is only created once the capture has sound. A capture removed during the recording writes its last partial second and closes its file; `StopRecordingAudio` does the same for the rest, writes the track 1 copy's last buffer as `mix.wav` with an `index.json` holding its first sample, and answers with the folder, plus `failed: true` if a file couldn't be opened, written or closed (e.g. the temp drive is full), which ClipX shows as a red notification. Since the thread runs every second and the buffers hold at least 20 seconds, nothing is missed unless writing stalls for that long.

The plugin's buffers run on the recording's timeline, not the wall clock. While OBS's recording is paused (`OBS_FRONTEND_EVENT_RECORDING_PAUSED` until `RECORDING_UNPAUSED` or `RECORDING_STOPPED`) it drops all audio, and every frame number after that has the paused time taken off. So, like the paused replay buffer, the buffers keep the audio from before a pause however long it lasts, and the captures, the track 1 copy and the chunk files all line up with the replay and the recording without knowing where the pauses were.

The plugin also watches every active output device for new audio sessions (re-registering when devices are added, removed or change state) and reports each one as a `clipx-process-audio` obs-websocket vendor event, `AudioSessionCreated` with the session's `pid`. After re-registering it sends `AudioDevicesChanged`, since an app can open audio on a new device before the plugin watches it. Windows only starts session notifications once a session enumerator has been read, so registering also counts the existing sessions. ClipX subscribes to vendor events and syncs the app captures on either, so a new app's capture starts about 30-40 ms after it opens audio. `obs-plugin/obs-websocket-api.h` is obs-websocket's vendor API header, copied from the obs-websocket version bundled with `OBS_VERSION` as its docs ask; the plugin registers the vendor in `obs_module_post_load`, once obs-websocket has loaded.

- It's plain C built with MSYS2's UCRT64 gcc by `npm.cmd run build:obs-plugin` (`scripts/build-obs-plugin.js`). The script downloads the libobs and frontend API headers for `OBS_VERSION`, makes import libraries for `obs.dll` and `obs-frontend-api.dll` from `obs-plugin/obs.def` and `obs-plugin/obs-frontend-api.def`, and writes `electron/obs-plugin/clipx-process-audio.dll` plus `build.json` (the OBS version and a hash of every file in `obs-plugin/`). A new OBS function the plugin calls has to be added to the matching `.def` file.
- The DLL is committed, so releases don't build it. Rebuild and commit it after changing the source or bumping `OBS_VERSION`; `tests/obsPlugin.test.js` fails until `build.json` matches both.
- Before launching OBS, `installObsPlugin` copies the DLL to `userData/obs/<version>/plugins/clipx-process-audio/`, which OBS 33's portable mode loads plugins from (`obs-plugins/64bit` is the old layout). Recorder roots link to that folder like the rest of the install. A copy that fails (e.g. OBS still holding the old DLL) is only logged.

### Recorders

Each recording is its own OBS process:

- `main` records at primary quality, follows the mouse or focused app when auto switch is on, and owns the audio tracks.
- `screen-<displayId>` records each secondary screen. With auto switch, every screen gets one, and the Windows primary screen's uses primary quality.
- With auto switch and only one screen turned on, `main` follows across every screen (including the ones turned off) and there are no `screen-<displayId>` recorders (see `getFollowScreens`).

`planRecorders` in `electron/utils/recordingPlan.js` decides the set; the renderer imports the same file to preview it.

Each recorder runs from `userData/obs/recorders/<key>/` with junctions to the shared install, so it gets its own `config/` (portable OBS resolves `../../config` from its working folder). Recorders are spawned hidden (`windowsHide` plus `SysTrayEnabled=false` in `user.ini`, so no window or tray icon, though they still show as "OBS Studio" in Task Manager). `windowsHide` starts OBS with `SW_HIDE` in its startup info, which Windows applies to its first `ShowWindow` call, the main window. Dialogs OBS opens later would still show, which is why OBS upgrades need checking for startup dialogs. `WarnedAboutReplayBufferPausing=true` in `user.ini` stops the one OBS opens on every pause while the replay buffer runs ("Cannot save replays while paused"). Recorders are driven over obs-websocket on random ports. They aren't spawned `detached`, so Node puts them in its own kill-on-close job object and Windows ends them when ClipX exits.

When OBS crashes, its own handler writes a report to `config/obs-studio/crashes/` and then opens an "OBS has crashed!" dialog. Until that's answered, the process and its websocket stay up, and OBS can hang while exiting afterwards, so neither an exit nor a lost connection tells ClipX about the crash. `watchCrashReports` (`electron/utils/crashReports.js`) watches each recorder's folder instead: a new report counts as OBS stopping, so ClipX ends every recorder (which closes the dialog) and starts clipping again. What was in the replay buffer is lost. The plugin can't replace the dialog, because OBS only accepts the first crash handler that's set.

### Screen recordings

The Recording page's **Start Recording** button (`clipping:start-recording` / `clipping:stop-recording`) records the screen for as long as the user wants. Its dot is red when idle, yellow while starting or saving, and green and outlined while recording, with a pause/resume button next to it (`clipping:pause-recording` / `clipping:resume-recording`). The state is `recordingStatus` in the clipping state: `starting`, `on`, `paused`, `stopping`. The status pill says "Clipping" only while `clipping` (clipping is on) and no recording is going; otherwise it says "Recording", including while a recording finishes saving with clipping off.

- It doesn't start its own OBS: `startRecording` in `obsService.js` sends `StartRecord` to every running recorder, which in Advanced output mode shares the replay buffer's encoder, so a recording costs no extra encoding. Each recorder's file goes to its staging folder; `stopRecording` sends `StopRecord` and waits for each recorder's `RecordStateChanged` stopped event (up to 2 minutes), whose `outputPath` is the finished file.
- With clipping off, starting a recording sets `recordingWanted`, which makes `normalizeOptions` turn OBS on without the hotkey (`clipping` is false, `enabled` is true). When the recording is saved, `releaseRecorders` turns OBS off again.
- A recording is saved like a clip, through `finishClip`/`finalizeClip`: a `Recording <date> [<game>] <time>` folder in `ClipX Replays/` with `clip.json` (`recording: true`, `seconds` is its length), the same screen files and duplicate-screen handling (from when the recording started), the game it was tagged with over its length, and app tracks. Its time is when it was stopped, so it lands at the top of Local Files.
- App tracks come from the plugin's [recording audio](#obs-plugin). `buildAppTracks` reads an `index.json` without `captures` as a recording: it lines the files up the same way (matching the recording's last 30 seconds against `mix.wav`), then streams each app's `.chunks` files through `readChunkedTrack` (`electron/utils/appTracks.js`) one second at a time into ffmpeg, so a long recording isn't held in memory. All apps encode in parallel.
- **Pausing** works like OBS's: `PauseRecord`/`ResumeRecord` on every recorder. libobs pauses the encoder, and the replay buffer shares it, so the replay buffer pauses too; OBS disables Save Replay while paused, and ClipX's hotkey shows "Can't clip while paused" instead of saving. Stopping a paused recording resumes it first (waiting for a resume that's already running), so the encoder isn't left paused for the replay buffer. The plugin's clock skips paused time (see [OBS plugin](#obs-plugin)), so ClipX takes the same paused time off its save request time (`pausedFrames`, cleared when OBS starts) and app tracks line up as if there had been no pause. Each pause can still shift the audio before it by the few milliseconds between OBS pausing the video and the plugin's event. If any recorder fails to pause, the ones that paused are resumed and a notification says it's still recording. If one fails to resume, the recording is stopped and saved so its screens stay in step. The manifest's `seconds` leaves the paused time out.
- The screens are read when the recording starts and saved in its `clip.json` from that list, so a screen that's unplugged (which stops and saves the recording) keeps its file. Clips read them when they're saved.
- An option change that restarts OBS, a screen being added or removed, and quitting ClipX all stop and save the recording first. Quitting (`before-quit` in `main.js`) also waits for every clip and recording still being finished (`finishSaving`), since the staging folder is cleared when OBS next starts. If OBS crashes, the recording is lost and a red notification says so. If a recorder stops recording on its own (e.g. the drive is full), the whole recording is stopped and saved.

### Clip folders and `clip.json`

- Every hotkey save becomes a clip folder `ClipX Replays/<name>/` holding the primary `<name>.mp4`, `Screen <n>.mp4` files and a `clip.json` manifest (`electron/utils/clipManifest.js`: files, roles, screens, audio track names, detected game).
- `<name>` comes from `getClipName`, e.g. `Clip 2026-Oct-25 [VALORANT] 03꞉52꞉30PM`. The detected game goes in the brackets (left out when there's none), and the time uses `꞉` (U+A789) because Windows doesn't allow `:` in file names.
- Recorders write to `ClipX Replays/.recording/` first, which the index ignores.
- The index stores `group_path`/`group_role` and hides `secondary` files from the grid. `local-clips:get-group` returns a clip's whole group.
- The primary is indexed with `is_new` set, which shows a New tag on its card until the clip is opened (`local-clips:mark-seen`). Upserts without an `isNew` option keep the stored flag, and renaming passes the old path's flag to the new one.
- Grouped files are indexed with the manifest's `createdAt` instead of the file's birthtime.
- Clips without a `clip.json` (anything not recorded by ClipX) have a single audio track.

### Hotkey

The clip hotkey is polled with `GetAsyncKeyState` (`electron/utils/keyState.js`, every 25 ms) instead of Electron's `globalShortcut`, because games that read raw input (e.g. League of Legends) switch off `RegisterHotKey` hotkeys while they're focused. Polling doesn't block the key from reaching other apps. Like OBS's own hotkeys, it can't see keys while an app running as administrator is focused.

**Run as administrator** in Settings (`runAsAdmin` in `options.json`) works around that. It's only shown when the Windows account can elevate (`canElevate` in `electron/utils/admin.js`): on a standard account, UAC would run ClipX as a different user with a different `%APPDATA%`. `electron/startup.js` checks it before taking the single-instance lock. If ClipX isn't elevated, it restarts itself with `ShellExecuteW`'s `runas` verb, passing its arguments on (so `--clipx-startup-minimized` still applies at login), and quits without taking the lock. If the UAC prompt is declined, it carries on unelevated. Checking before the lock means a second launch while ClipX is in the tray is elevated before it hands off, because Windows blocks window messages from an unelevated process to an elevated one, and the single-instance handoff uses them. Child processes (OBS, ffmpeg, PowerShell) are elevated too.

### Notifications

Clip notifications are ClipX's own overlay, not Windows toasts (Focus Assist hides those in games). `electron/services/toastService.js` shows `electron/toastWindow.html` as a transparent, click-through, non-focusable, always-on-top window at a top corner of the screen being recorded, and the page synthesizes the chime with Web Audio.

- "Clip saved" fires as soon as `main` answers `SaveReplayBuffer`, not when its file is written (OBS takes seconds to write a 1 GB buffer to a hard drive). The buffer's content is fixed by then, so the chime isn't recorded into the clip. A failed save sends a second, red toast. If the first toast is still up, the page swaps its contents and restarts its countdown instead of sliding in again.
- Borderless and Windows' default fullscreen show them. True exclusive fullscreen doesn't, but the sound still plays.

### Audio tracks

- OBS records track 1, the full mix (desktop audio plus the mic), for normal playback, and with **Record my microphone** on, track 2 (the mic) and track 3 (desktop audio) on their own (`clipMic`; earlier versions turned the mic on with a mic track in `clipAudioTracks`, which `getRecordingOptions` carries over). With **Separate audio tracks** on (`clipAppTracks`, the default), every other track is added before the clip shows up: one per app that made sound during it, named after it. With it off, ClipX doesn't capture apps at all and clips keep only OBS's tracks. Track 3 is there so a clip without app tracks (the option is off, no app made sound, or making them failed) still has a mixer whose tracks add up to the full mix; turning the mic down would otherwise silence everything else. When app tracks are added, the remux drops track 3, since the apps cover the same sound.
- **Microphone.** The mic picked on the Recording page is saved as `clipMicDevice` (`{ id, name }`, `null` for the Windows default). OBS can follow the default device or stay on one device, but can't fall back from one to the other, so `syncMicrophone` in `obsService.js` does it: it sets the OBS input to the chosen mic if it's plugged in (`listMicrophones` in `electron/utils/audioSessions.js`) and to `default` if it isn't. It runs when OBS starts, when the plugin reports `AudioDevicesChanged` (any device, input or output) and every 5 seconds, so unplugging and replugging the mic switches without restarting OBS, and so does picking another one. Windows gives a mic plugged into another USB port a new ID and may number its name ("Microphone (2- Yeti)"), so `findMicrophone` matches by ID, then by the name without the number. The picker re-reads the mics every 2 seconds while the page is open, so it shows a missing mic even with clipping off.
- **Captures.** ClipX creates one [plugin](#obs-plugin) input per process that owns an audio session (`listAudioSessionPids` in `electron/utils/audioSessions.js` reads them from every active output device), routed to no OBS track. It syncs them whenever the plugin reports a new audio session, and every 5 seconds to drop processes that have exited. Apps without a window are included, and so is ClipX itself (its chime and the editor's playback are in track 1 too). A process's first sound loses about 30-40 ms (measured) before its capture starts, since its audio session only appears when it starts playing and Windows can't capture a process's audio from before that. Sessions stay until the process exits, so later sounds are complete.
- Windows doesn't always count sub-processes as part of their parent's tree: capturing WhatsApp.Root.exe misses its WebView2 audio process, even though capturing a normal parent (e.g. `cmd.exe`) gets its children. So the captures target the processes that own the sessions, not the apps. Each capture still includes the process's children, so `pickAudioProcesses` skips any session owner with another session owner under it (e.g. Steam running a game) and explorer.exe, svchost.exe and obs64.exe; otherwise the same sound would land on two tracks. An app whose own process and a sub-process both play sound only gets the sub-process, which is why League's voice chat (from RiotClientServices, the game's parent) is only in track 1.
- Tracks are named after the app, not the process: `msedgewebview2.exe` takes its name from the first ancestor that isn't WebView2 (WhatsApp.Root.exe becomes "WhatsApp"). Processes with the same name share one track. The game's process gets the detected game's name and `kind: "game"`.
- **Buffers.** The plugin keeps each capture's audio, plus a copy of track 1 from OBS's raw audio callback, in memory: 16-bit stereo at 48 kHz, in one-second chunks that are only allocated once they hold sound, for the replay buffer's length plus 10 seconds (read from the replay output when it starts). A silent app costs nothing; one that plays the whole time costs about 35 MB for a 3-minute buffer. A capture's buffer outlives its input until it's older than the buffer, so an app that played and then quit still gets its track.
- **Saving.** Right before asking OBS to save, ClipX calls the plugin's `SnapshotAudio` vendor request, which copies every buffer's chunks that hold sound. When OBS has saved the replay, the plugin writes that copy (or a fresh one if no request came) to `%TEMP%/clipx-app-audio-<frame>/` (WAV files and an `index.json` with each one's first sample on the QPC clock) on a background thread, then sends an `AudioSaved` vendor event with the replay's path. The temp folder is usually on a faster drive than the clips, and ClipX deletes leftovers when it starts recording.
- `finishClip` in `obsService.js` waits for that event (up to 30 s), then `buildAppTracks` (`electron/services/appTrackService.js`) works on the replay while it's still in the staging folder:
  - It finds where the track 1 copy starts in the clip's track 1 by cross-correlation (`findOffset` in `electron/utils/appTracks.js`, at 8 kHz, within 5 seconds of where the save request puts it). It decodes only the clip's last 30 seconds, since one match places every buffer, and decodes the whole track if that stretch doesn't match (e.g. it's silent). If nothing matches (correlation under 0.5), the save request time alone places the tracks.
  - It cuts each app's audio to the clip (`mixAppTrack`, which drops apps that never go above -60 dB in it), encodes the tracks in parallel ffmpeg processes at below-normal priority (`-aac_coder fast`: this ffmpeg encodes one stream at a time, so four 3-minute tracks took 18.7 s in one process), and copies them into a new file next to the replay with the video and OBS's tracks.
  - `finalizeClip` then moves that file into place with all the tracks already in `clip.json`, so a clip never shows up without its app tracks and its file is never rewritten while the editor has it open.
- Until then the Local Files page shows a greyed-out card ("Generating audio tracks…") from `pendingClips` in the clipping state. Only the OBS save holds the hotkey (`savingClip`), so the next clip can be saved while the last one's tracks are made. Option changes that restart OBS wait for the save and then for every `finishingClips` entry (the save adds its own when it ends), because a restart clears the staging folder.
- The buffers keep only the replay's length plus 10 seconds, and writing a long, high-bitrate replay to a slow drive can take longer than that. Copying them when the save is requested, not when OBS finishes writing, keeps the clip's opening audio from being overwritten first.
- The save request time is read with `process.hrtime`, which on Windows is QueryPerformanceCounter, the plugin's clock. The time OBS finishes writing the replay can't stand in for it: writing a 700 MB replay to a hard drive took 5 seconds, which once put every app track 3 seconds early. In testing the match landed 12-41 ms from the request time.
- Correlation is needed because OBS doesn't expose when a saved replay starts on its clock. Matching against the plugin's own copy of track 1, not the sum of the apps, keeps it working when the apps are quiet next to the mic or the game. The app tracks still land about 15-20 ms after the same sound in track 1, a fixed difference between process loopback and OBS's desktop capture timestamps; it's well under what's noticeable against video, and the editor's custom mix never plays track 1 with them.
- `clip.json` lists each track's `kind` (`mix`, `mic`, `app` or `game`; clips from earlier versions also have `desktop` and `other`), `name` and, for apps, `exe` for the icon.
- When mixing them with ffmpeg, `amix` divides by the number of inputs unless you pass `normalize=0`.

### Game detection

`electron/services/gameDetectionService.js` reads the foreground window through `koffi` (`electron/utils/foregroundWindow.js`) and treats exes from `HKCU\System\GameConfigStore` and store install folders as games.

- IGDB ids are resolved via `/api/games?steam=<appid>` (Steam installs) or name search. IGDB needs a signed-in user.
- Matches and user corrections are cached in `userData/games.json`.
- Users can assign a game to any app on the Recording page (for launchers with odd exe names, e.g. Plutonium). Those are stored by exe name (`games.json` keys without a path) and count as the game while that process is running, even when it isn't in front.
- The detected game lasts until its process exits (the Recording page clears it then). A clip is tagged with the current game, or with one that closed within the clip's length.
- On the server, `/api/games` reads `IGDB_CLIENT_ID` + `IGDB_CLIENT_SECRET`, so the app needs no IGDB keys. `api-handlers/igdb.js` gets a Twitch app token from those, keeps it in memory and gets a new one when IGDB answers 401. If game search breaks with Twitch token errors, check the secret in Vercel.

## Editing clips

Opening a clip in Local Files shows the quick editor, `src/components/ClipEditor.jsx`: trimming, the audio mixer, and Save/Upload. Saving a trim copies the video instead of re-encoding it. Its **Open Editor** button swaps it for the advanced editor, `src/components/AdvancedEditor.jsx`, which fills the window below the navigation bar. Edits that need the video re-encoded belong only in the advanced editor, so quick trims stay fast. It adds splitting a clip, deleting parts of it and moving them, a speed, sound and screen for each part (`PartOptions.jsx`), a vertical 9:16 video, and [text and subtitles](#text-and-subtitles). The quick editor shows, trims and saves a clip that was edited there, but only changes a part's screen.

### Shared parts

- `useClipPlayback` in `src/lib/clipPlayback.js` loads the clip's group, picks each part's screen file, keeps the audio in sync and converts between the video's time and the primary's. It also handles the editor keys: `I` and `O` set the start and end, and `,` and `.` pause and move one frame. With several parts, `I` and `O` trim the part at the playhead. A frame's length comes from the file's average frame rate, which `getMediaInfo` in `electron/utils/ffmpeg.js` reads with ffmpeg, and each step lands in the middle of the frame (`getFrameStep`), because landing on its edge can show the one before. A step is a normal seek, which decodes from the last keyframe (up to 2 seconds back, or 250 frames in older recordings), so while the key is held, repeats wait for the current frame to show.
- `EditorTimeline.jsx` is the timeline in both. In the quick editor it's folded away behind a button like the audio tracks, with a badge when the clip is trimmed; `I` and `O` still trim while it's closed. Its ruler picks how far apart the marks are from the zoom (`getRulerStep` in `src/lib/timeline.js`) and only renders the marks in view, so a two-hour recording can be zoomed in fully. The playhead reads the video's time every frame through `getTime`, because `timeupdate` only fires about four times a second. A dragged start or end snaps to where the playhead was when the drag began.
- Each part has its own place on the timeline (`at`), and gaps stay unless the user closes them. The math is in `src/lib/sections.js`. In the advanced editor, dragging a part moves it: it snaps to other parts and the playhead, and goes to the nearest place it fits, which can be past other parts. Clicking a part selects it, and clicking above or below the parts, or in a gap, moves the playhead. With only one part there's nothing to arrange, so clicking it moves the playhead too.
- `S` splits the part at the playhead. `Delete` removes the highlighted part (the selected one, or the one at the playhead) and moves everything after it back by its length. In a gap, `Delete` closes the gap. Trimming a part's end moves the parts joined to it (`getJoinedAfter`: touching, with no gap in between), so shortening it doesn't leave a gap, and it can be pulled back out until the next part's footage starts. A part after a gap stays where it is. A drag always works from the edit as it was when the drag began (`EditorTimeline` hands its `edit` back to `onTrim` and `onMove`), so going back undoes it exactly, and an end that bumps into the next part doesn't take it along. Trimming a start leaves the other parts where they are.
- The Edit tab changes the highlighted part, and does nothing in a gap. A part takes `(end - start) / speed` seconds on the timeline, so changing its speed changes its length, and the parts after it move by the difference: touching parts stay touching and gaps keep their length. The playhead stays on the same picture (`applyKeepingPicture`), also on undo and when a joined part moves during a trim. Changing the screen, sound or picture position of a selected part moves the playhead into it, so the change can be seen.
- With `vertical` on, the picture is cut to 9:16 from the full height, and `crop` (0 is left, 1 is right) is where, for each part. The preview does it with `object-fit: cover` and `object-position`.
- `VideoPlayer` takes the parts as `sections`, each in its own file's time, and everything it reports or seeks to is in the timeline's time. For a whole video the two are the same. A gap between parts plays as black: the video element is paused and already seeks to the next part, while a frame loop moves the time on, so the next part starts without a pause. Parts with a cut but no gap between them have no time to seek ahead, so the preview pauses there for as long as a seek takes (0.06-0.7 s measured, the slowest with 4 seconds between keyframes). The saved clip has no pause.
- Parts can have their own `src`. The player keeps one video element per file, shows the current part's and seeks the next part's while it's hidden, so switching screens at a cut has no pause. `onPartChange` tells `useTrackMix` which element to follow, how far its file is behind the primary, and whether the part is muted. `src` itself says which video this is: when it changes the player starts over, and when only the files behind it change (another screen, the original quality) it keeps the time.
- `ClipInfo.jsx` shows the game and date, from the saved clip's metadata or the clip's `clip.json`.

### Text and subtitles

- `src/lib/texts.js` has the math and the drawing. An edit's `texts` are `{ kind, text, at, length, x, y, size, font, color, look }`: `at` and `length` are in the timeline's time, `x` and `y` are the middle of the text as a share of the picture, and `size` is a share of its shorter side, so text keeps its look when the video becomes vertical.
- `kind` is `text` or `subtitle`. Subtitles share one style and place: `changeText` writes style changes to all of them, and a new one copies them. They can't be dragged over each other. Text can overlap and gets another row on the timeline (`getTextRows`).
- The preview and the saved clip are drawn by the same `drawTexts` on a canvas, always laid out for a picture whose shorter side is 1080, so lines wrap in the same places at any size. Long lines wrap at 90% of the width, and a word that's still too wide shrinks the text. Text stays inside the picture.
- `TextLayer.jsx` is that canvas, inside `VideoPlayer` so it shows in fullscreen, with a box over each text to drag in the advanced editor. The boxes sit above the player's controls, or a subtitle would be under the seek bar.
- Text follows the part it starts on (`changeParts`) when that part moves, changes speed or closes up, and gets shorter or longer with the speed. Deleting a part deletes the text on it and shortens text that runs over it (`deletePart`). Text over a gap stays where it is.
- Typing is one undo step from focusing the field to leaving it.
- For a save or upload, the renderer draws one full-size PNG for each stretch of the clip where the text stays the same (`getTextSpans`, `drawTextSpans`). `renderClip` writes them to a temp folder with an `ffconcat` list and lays them over the joined video as one input. The list sets `framerate 1000`, because images are otherwise timed in steps of 1/25 s. This adds about 10% to the encoding time. A clip with text is always re-encoded, unless none of it is inside the clip.

### Edits, undo and drafts

- Both editors keep their edits in the same shape (`createEdit` in `src/lib/clipEdit.js`): `sections`, each with a `start`, an `end` (`null` is the clip's end) a `screen` (`null` is the screen the clip opens on), and optionally `speed`, `muted` and `crop`, plus the audio `levels`, `vertical` and `texts`. `moved` is how many seconds a section was moved from where it was recorded, so it starts at `start + moved` on the timeline. Sections never overlap there, but they can be in any order, and `resolveSections` sorts them. A section that's alone always has `moved: 0`. It starts at `start / speed`, so the timeline is the whole clip at that speed. Times are in the primary's time.
- `useEditHistory` holds the advanced editor's undo steps. Every change made during one mouse press is one step, so dragging a handle or slider undoes at once.
- A clip has one draft, shared by both editors through `useClipDraft` (`src/lib/clipDraft.js`): its edits plus `details`, the publish title, game, tags and visibility. `details.game` is missing until the user changes the game, so the detected one shows. Details aren't undo steps, and "Remove all edits" keeps them.
- It's saved 0.4 s after the last change, and when the editor closes or moves to another clip, in the clip index's `clip_drafts` table (`local-clips:get-draft`, `local-clips:save-draft`). It isn't in `clip.json` because imported clips don't have one. Switching editors saves the draft in one and loads it in the other. A draft with nothing changed is deleted. Saved clips open in the viewer and have none.
- Renaming a clip moves its draft. Deleting the clip removes it, and so does a file with different content taking its path. "Keep only <screen>" keeps only its `details` when it keeps a screen file, because the new primary's time starts at a different point.

### Rendering and the audio mixer

- Saves and uploads go through `renderClip` in `electron/utils/clipRender.js` (`tests/clipRender.test.js` runs it with the bundled ffmpeg). It joins sections that follow each other both on the timeline and in the recording and have the same screen, speed, sound and crop. When one is left at normal speed, the video isn't vertical and there's no text on it (`needsEncoding`), it uses `renderClipSegment`, which never re-encodes the video. It writes at most one audio track (none when the source has no audio or the whole clip is muted): track 1 copied while the user hasn't changed a volume, otherwise the user's mix (`buildAudioOutputOptions` in `electron/utils/audioMix.js`: `amix=normalize=0` plus `alimiter`, video still copied).
- Any other clip is re-encoded (`renderSections`), because copying can only start at a keyframe and left extra frames at each cut. Each section is its own ffmpeg input, joined with `concat`, with its edges rounded down to a frame and a 5 ms audio fade on both sides of a cut so it doesn't click. Gaps between sections become black frames (`tpad`) and silence. The time before the first section and after the last isn't part of the clip. It uses x264 `veryfast` at `crf 18`, capped at the source's bitrate, at below-normal priority. A 1080p60 clip takes about 15 seconds per minute on an 8-core CPU, or as long as the clip itself when the picture is very noisy and the CPU is busy. Each input decodes with 2 threads, which keeps ten sections at about 500 MB of memory instead of 1.1 GB.
- `concat` needs every section to have the same size, so the video takes the size of the largest screen used and smaller ones are scaled up to fit with black bars. Vertical video is cut out of that size (606x1080 from 1080p) without scaling up. When speeds or frame rates differ, every section is converted to the highest frame rate and to an exact number of frames, so sound and picture stay together. Speed changes keep the pitch (`atempo`, in steps between 0.5 and 2).
- `clipService.js` checks each section's screen against the clip's group (`resolveScreens`) before anything is rendered.
- The mixer only shows when every track has a `kind`. In the advanced editor it's the Audio tab.
- Its preview extracts each track with `-c copy` to `%TEMP%/clipx/tracks/<key>/` and plays them through Web Audio gain nodes synced to the video. That's why the `clipx` scheme is `corsEnabled`; without it Web Audio gets silence. The key is a hash of the file's path, size and modified time, so a rename or rewrite extracts again. Each extraction writes to `<key>.part` and renames it when ffmpeg finishes (retrying for up to a second, since antivirus can briefly hold the new files), so a crash can't leave half-written tracks that get reused. After each extraction, the most recently used entries are kept up to 500 MB, plus the newest one and the one for the clip the editor last asked for, and the rest are deleted (`pruneTracksCache`; a failed prune is only logged). The editor's clip is recorded when the editor makes its request, not when a queued extraction starts, so an older queued extraction can't take its protection away. Nothing else cleans the folder up. Renaming or deleting a clip first waits for an extraction that's reading that file, because ffmpeg's open file blocks both on Windows. Extractions of other clips don't hold it up.
- Clips with more than one file or with app tracks are extracted in the background (`prepareClipTracks` in `obsService.js`) as soon as `finalizeClip` has moved their files, or after `moveAudioToScreen` when it runs, since that rewrites the primary and can still leave other screens. So the editor usually has the tracks from the first second. These background runs use below-normal process priority so they don't compete with the game. Extraction reads the whole primary file, but it was just written, so it's normally still in Windows' file cache: about 0.35 s, 0.5 s of CPU and 19 MB of memory for a 250 MB clip. The tracks take about 1.2 MB per minute for each track with sound (17.7 MB for a 3-minute clip with five).
- Syncing (`syncMedia` in `src/lib/trackMix.js`): the tracks pause while the video seeks or has no data (switching screens loads a new file) and seek once it lands, never start a seek while one is running, and seek ahead by how long their last seek took so they land in sync. Seeking on every step of a scrub, or again while still seeking, kept them silent or cutting in and out.
- New tracks play silently in sync until all of them can play, then replace the old ones, so switching sources doesn't leave a gap. If one fails to load, the new set is dropped and the old tracks keep playing.
- The `clipx` handler only serves requests whose referrer is the app's own loopback page, so remote frames (the Library's YouTube embeds) can't read local files through it.
- `renderStreamCopy` and the unused 4K render keep whatever audio their input has.

### Saved clips and originals

- A save is written to `<title>.mp4.part`, which the index ignores, and renamed when ffmpeg finishes, so a cancelled or failed save leaves nothing behind. A second save with the same title is refused while the first is running. Cut clips send `save-clip:progress` to the save's card, and its X cancels the save (`cancel-save`).
- Saving a trim writes it to `ClipX Videos/` inside the clip's folder and stores the original's path as `originalPath` in the saved clip's metadata (`saved_metadata_json`).
- `listLocalClips` hides any clip that a saved clip which still exists points to, so the original leaves the grid and comes back when its saved clips are deleted. The editor's "View original" button (`local-clips:get-original`) opens it again, and on the original a "View saved" button (`local-clips:get-saved`) opens its newest saved clip.
- A saved clip always opens in the viewer (game, date, rename and delete) rather than the trim editor, in either grid. Deleting the open saved clip moves to its original instead of the next clip.
- `renameClip` and `keepClipScreen` call `moveClipReferences` so the link follows the original's file. That only updates the index, so `upsertIndexedClip` reads the legacy `clipsData.json` only for a saved clip the index has no metadata for; otherwise a refresh would put the old `originalPath` back.
- Saves made before this (originals renamed to `[ORIGINAL] <name>`) have no `originalPath`, so those originals stay in the grid.

### Renaming and deleting

- `clip.json` matches files by name, so `renameClip` updates the file's entry after renaming it.
- `deleteClip` refuses a primary that still has screen files (they use its audio) and removes a deleted screen's entry.
- `deleteClipGroup` deletes every file and `clip.json`, then the folder only if it's empty.
- `getClipGroup` leaves out files that no longer exist.
- "Keep only <screen>" in the editor's Delete menu (`keepClipScreen`) deletes every other file. Keeping a screen file first writes `<primary name> (Screen <n>).mp4` with that video and all of the primary's audio tracks (stream copy, aligned by end using lengths read from both files), which becomes the primary. Before anything is deleted, `clip.json` is rewritten with the kept file as primary and every other file as a secondary, so the group stays valid whichever deletes fail; afterwards the deleted files' entries are removed. Because grouped files are indexed with the manifest's `createdAt`, the new file keeps the clip's place in the grid.

### Multi-screen clips

- The grid shows one stacked card per primary with a screen count.
- The editor (`ScreenStage.jsx`, `src/lib/screenLayout.js`) shows one screen at a time with a button per screen under it, named after the Windows `primary` monitor ("Primary screen", "Secondary screen 1", …). It swipes toward the picked screen's side using each manifest `screen`'s desktop `x`/`y` (left to right by `number` when missing).
- It starts on the fixed primary or, with auto switch, the Windows `primary` monitor's file.
- Screen files have no audio, so the primary's audio plays (and is saved) alongside them. The editor first asks for cached tracks (`clip-tracks:cached`, which doesn't wait behind running extractions). When the tracks aren't cached yet (older clips, renamed clips, or opened before the background extraction finished), it starts on an `Audio` element on the primary file itself (track 1), so the sound doesn't wait for the track extraction, which reads the whole file (about 0.4 s cached, seconds from a hard drive). It switches to the extracted tracks as soon as they're ready, because seeking the primary file takes up to ~0.6 s (it's mostly video) and an extracted track ~30 ms. Track 1 keeps playing until the extracted tracks are ready, even with a custom mix.

**Alignment.** Files from separate OBS processes end within ~0.1 s of each other but can start several seconds apart (the replay buffer starts on a keyframe), so they're aligned by their end: a file's time plus `primary duration − its duration` is the primary's time. The editor keeps the playhead and trim points in the primary's time, so swapping screens doesn't move them. Saving a screen file maps its video with the primary's audio from that shifted time (`-itsoffset` when it falls before the primary starts). During playback the primary's audio counts as started up to 80 ms before its time 0 (`syncMedia`), because a longer screen file starts at a point that rounds to just under it, and otherwise the audio would wait for the next `timeupdate`.

**Duplicate screens with auto switch.** When `main` stayed on one screen for the whole buffer (`seconds + KEYFRAME_PADDING_SECONDS`, or since recording started), `getDuplicateScreen` drops one copy and the manifest stores the clip as a fixed primary on that screen. It compares `main`'s picture of that screen (letterboxed when the shapes differ) with the screen recorder's output height, fps and bitrate:

- If `main` is at least as good on all three and isn't letterboxed, the screen's recording isn't saved.
- If the screen's file is at least as good on all three, the clip is first saved with both files so it reaches the library without waiting (the copy takes ~10 s for a 1 GB clip on a hard drive). Then `moveAudioToScreen` runs in the background: it copies `main`'s audio tracks onto the screen's video (aligned by end) into `<primary>.mp4.part`, which the index ignores, replaces the primary with it, deletes the screen's file and the primary's cached thumbnail, and rewrites `clip.json` as a fixed primary on that screen.
  - The primary keeps its path, so `LocalFiles.jsx` remounts an open editor when the index reports the same path with a new `id`; otherwise it would keep the old file's group, lengths and extracted audio.
  - If a step fails, the clip stays as it was saved, which is a valid clip.
  - ffmpeg keeps both files open while it runs, so deleting or renaming that clip fails until it's done.
- Otherwise both files are kept.

## Uploads and sharing

The `clips` and `clip-thumbnails` containers are private, so every read goes through a signed URL from the API, which checks the clip's visibility first. Only `user-avatars` allows anonymous reads. The API decides who can read a file from the clip row that names it, so the database only lets a row name files in its owner's folder (see [SCHEMA.md](../SCHEMA.md#table-clips)).

### Uploads

- `uploadClip` in `clipService.js` renders the edited clip into `%TEMP%/clipx/uploads/` and starts uploading it right away, while the thumbnail and (when needed) the stream copy render from it alongside; those two upload after the clip. The uploading is `uploadClipFiles` in `electron/utils/clipUpload.js`, which takes the API base and token getter as arguments so `tests/clipUpload.test.js` can run it against a fake Azure server. Each file goes straight to Azure Blob Storage with an upload URL from `/api/clips`, which lasts 6 hours (read URLs last 1), because Azure checks the URL on every block and a large clip on a slow connection can take over an hour. It goes through `BlockBlobClient.uploadFile` from `@azure/storage-blob` in 8 MiB blocks, 8 at a time. The SDK is imported on the first upload, not at startup, because importing it takes about 0.3 s. Each `/api/clips` request reads the access token again, since the renderer's Supabase client refreshes it during long uploads. The renderer then saves the clip row with the `create_clip_with_tags` RPC and deletes the uploaded blobs if that fails. When the user also saves a copy of a clip with cuts, `uploadClip` in `ClipEditor.jsx` waits for the save and uploads the saved file, so the clip is only re-encoded once.
- Files over 2 GB are refused: `uploadBlob` sends each file's `size` with its `/api/clips` request, which answers 413 when it's over `MAX_UPLOAD_BYTES`, so the upload fails with that message on its card. Azure upload URLs can't limit size, so this relies on the size the app reports. Requests without one (app versions before this) get a 400 telling the user to update ClipX.
- Upload progress: `uploadClipFiles` reports the bytes uploaded across the clip and its stream copy, and `uploadClip` turns that into a percent of the clip's size plus the stream copy's estimated size (8 Mbps × duration), capped at 99 until the upload finishes. The `upload-clip` handler sends each new percent as `upload-clip:progress` with the renderer's upload id, and `App.jsx` puts it on that upload's notification card, which shows a filling bar and the percent. A clip with cuts first shows "Preparing" with the render's own percent (`rendering: true`), then starts again from 0 for the upload. Until the first percent arrives the card shows the moving bar.
- Cancelling: the X on a running upload's card turns its text into "Cancel Upload?" with a check and an X, and keeps the progress bar below, so it isn't mistaken for dismissing. It also pauses the upload, since a small clip can finish uploading before the user reaches the check. The main process keeps sending (the Azure SDK can't pause a file mid-upload), but `uploadClip` in `ClipEditor.jsx` waits before saving the clip row, so the clip isn't added to the Library or shared until the user decides. The X, or closing the menu, resumes it; the check removes the card and calls the `cancel` that `uploadClip` in `ClipEditor.jsx` put on it, which sets a flag and sends `cancel-upload` with the upload id. The `upload-clip` and `save-clip` handlers keep an `AbortController` per id (`runRender`); its signal kills the ffmpeg renders (`killOnAbort` in `electron/utils/clipRender.js`, which waits for ffmpeg to start if it hasn't yet) and aborts the `/api/clips` requests and Azure uploads. After an abort, `uploadClipFiles` skips the rest and deletes every blob the upload could have made, because an abort during a commit can still leave the blob in Azure. If the cancel comes after the main process finished, the renderer deletes the blobs itself, or the whole clip (`deleteClip`, with the current session, since a long upload can outlast the one it started with) when its row was already saved. If deleting the clip fails, a failed card comes back saying it's still in the Library.
- `saveCopyOnUpload` in `options.json` (`true`, `false`, or missing to ask) decides whether Upload also runs the Save flow. The question comes from `useAskOnce` in `src/components/AskOnceDialog.jsx`: `ask(optionKey, prompt)` returns the stored boolean if there is one, otherwise shows a yes/no dialog with "Don't ask again" (which stores the answer under `optionKey`) and resolves `true`, `false`, or `null` when dismissed. While it's open, `#root` is `inert` and keydowns are stopped at `window` in the capture phase, so the page's shortcuts can't act behind it. Reuse it for other ask-once choices.
- Visibility is `public`, `friends` or `private`.
- Clips uploaded before v1.2.0 are unlisted YouTube videos (`youtube_video_id`), which the Library still plays as YouTube embeds.

### Stream copies

Uploads above ~10 Mbps also get a 1080p, ~8 Mbps stream copy stored next to the original as `<blob_name without .mp4>.stream.mp4` in the `clips` container.

- There's no DB column for it: the name is derived in both `electron/utils/streamCopy.js` and `api-handlers/clips/azure.js`, so change them together.
- `/api/clips/stream` and `/clip/<id>/video` serve the copy when it exists and fall back to the original.
- `scripts/backfill-stream-copies.js` creates copies for clips uploaded before this existed.

### Share page

Public clips have a share page at `/clip/<id>` (`api-handlers/clips/share.js`), which plays the clip in any browser. Its player is `VideoPlayer` bundled by `npm.cmd run build:player` into `public/clip-player/`. Vercel has no build step, so that output is committed and has to be rebuilt after changing `VideoPlayer.jsx`, `player.css`, `playerPrefs.js`, `clipViews.js` or `clipSocial.js`.

### Views

Public and friends-only clips show how many views they have on Library cards, in the preview and on the share page. The counts are in the `clip_views` table (see [SCHEMA.md](../SCHEMA.md#table-clip_views)).

- A view is 3 seconds of playback, or half the clip if that's shorter. `VideoPlayer` adds up the video's `played` ranges (`hasWatched` in `src/lib/clipViews.js`), so seeking and pausing don't count, and calls `onWatched` once each time the clip is opened. Replaying it without closing it never counts again. Requests for the video itself aren't counted, because thumbnails, link previews and page refreshes make them too.
- `onWatched` sends `POST /api/clips/views` with the clip's ID. The app sends the user's access token. The share page has no sign-in, so it sends a random ID it keeps in `localStorage`, and only public clips accept those. The API checks that the viewer can see the clip, ignores the owner, and calls `record_clip_view`, which counts one view per viewer per clip per hour. No IP addresses are stored.
- Someone can fake share page views by clearing their browser's storage, and an owner who opens their own share page counts like any other visitor. Clips playing inside Discord aren't counted, because Discord plays the video without the page.
- When a view counts, the Library adds it to the clip it already loaded instead of fetching the feed again.
- Owners of friends-only clips also see which friends watched, how many times, and when their last counted view was ("Seen by", `GET /api/clips/views?clipId=…`). Only current friends are listed, so people who watched while the clip was public or before being removed aren't.
- YouTube clips have no counts, since they play in an embed.

### Reactions and comments

Public and friends-only clips have reactions and comments. Private clips and YouTube clips don't. The app reads and writes them straight in Supabase, where the row policies and `add_clip_comment` decide who can do what (see [SCHEMA.md](../SCHEMA.md#table-clip_reactions)).

- The library feed (`/api/clips?scope=library`) returns each clip's `views`, `reactions`, `reaction_counts` and `comments`. `sort=views`, `reactions` or `comments` puts the highest first; otherwise it's newest first. The Library loads your own reactions for each page of clips separately, like the tags.
- `VideoPreview` loads the open clip's reactions and comments again each time it opens or the window gets focus, and when a notification arrives. `ClipReactions` and `ClipComments` report the totals back through `onClipChange`, so the card always matches the preview. Supabase returns at most 1000 rows per request, so `fetchAllRows` asks again until it has them all.
- Reactions show right away and save in the background, one after the other, so tapping an emoji twice quickly can't end up the wrong way around. Loading a clip's reactions waits for its unfinished saves, and they're loaded again after the last one, so a refresh can't bring back old ones and a failed save is undone.
- Hiding the comments keeps the panel mounted, so a half-written comment is still there when it's shown again.
- Focusing the comment box pauses the clip, so the comment can be pinned to the moment on screen (off unless you tick it). Pinned comments show as avatars above the seek bar (`pins` in `VideoPlayer`); `spreadPins` in `src/lib/clipSocial.js` moves apart the ones that would cover each other.
- Mentions are saved as user IDs next to the text. `splitMentions` finds the names in the text, both when posting and when showing a comment, so a mention loses its highlight if that person changes their name.
- Anyone signed in who can see a clip can react to it. Only the owner and their friends can comment, and the owner can limit that to friends tagged in the clip or turn comments off. Only people who can comment can read the comments or be mentioned in one. The database enforces it (`can_comment`), and `canSeeComments` in `src/lib/clipSocial.js` mirrors it in the app: everyone else gets a closed comments panel that says they aren't permitted, or none at all when comments are off.
- The share page shows views and reaction totals. It never shows comments, only that there are some.

### Downloads

Anyone can download a public clip, and owners can download their own clips whatever their visibility. Friends-only clips can be watched by friends but not downloaded by them. Downloads are always the original, never the stream copy.

- The share page's Download button links to `/clip/<id>/download`, which redirects to a signed URL for public clips only (the same `findPublicClip` check as the page).
- The app's Download button (in the ⋮ menu on Library cards and in the preview, shown only for clips the user can download) calls `/api/clips/stream?name=<blob>&download=true`, which checks the same rule and answers `{ url, fileName }`.
- Both URLs carry a `Content-Disposition: attachment` override (`rscd`) built from the clip's title, with Windows device names like `CON` prefixed with `_` (`getDownloadFileName` and `getDownloadDisposition` in `api-handlers/clips/azure.js`), so browsers save the file instead of playing it. The signature covers it, so it can't be changed.
- In the app, `pick-download-path` shows a save dialog in the Downloads folder and remembers the chosen path for that download's id and window. `download-clip` takes only the id and URL, so it can only write where the user chose. It downloads with Node's `fetch` in the main process (`downloadFile` in `electron/utils/clipDownload.js`) into a `<name>.<uuid>.part` file next to the destination, and renames it over the destination only once it's complete. A failed or cancelled download deletes only its `.part` file, so an existing file the user chose to replace is kept. Progress and cancelling work like uploads: `download-clip:progress` updates the card in the notifications menu. Its X pauses the download (`pause-download` holds the stream, so nothing more is read or written) until the user confirms (`cancel-download`) or goes back or closes the menu (`resume-download`). While it's paused, its card shows a pause icon in place of the spinner. A finished card has a "Show in folder" button.
- Signed URLs last an hour, so a link fetched before a clip was made private keeps working until it expires.

## In-app notifications

The bell in the navbar (`src/components/NotificationsMenu.jsx`) opens a MUI `Popover` with three kinds of items. They're separate from the in-game clip overlay (see [Notifications](#notifications) under Recording).

- Saves and uploads from this session, kept in `App.jsx` state and never stored. While one is running, the bell shows a ring and is raised above the clip editor's backdrop (`.is-running`, `z-index: 9`; the editor's is 8), so the ring shows while the editor is open. The ring fills to the average percent of the running saves, uploads and downloads that report one, and spins when none do (such as saving a trim). Otherwise it sits under the backdrop like the rest of the navbar.
- Recording problems, also kept in `App.jsx` state (`useRecordingProblems` in `src/lib/recordingProblems.js`), each linking to the Recording page:
  - Clipping state errors. A clipping `error` state adds one "Clipping stopped" card (or "Clipping couldn't start" when it wasn't recording yet). When clipping is ready again, a stop turns into "Clipping restarted" and a start failure is removed (`applyClippingState` in `src/lib/notificationItems.js`).
  - Failed hotkey saves. `notify` in `obsService.js` sends each failed overlay toast to every window as `clipping:problem` too, so it stays in the popup after the toast is gone. A card replaces the one with the same title.
  - A low clips drive. `checkClipsDrive` reads the clips folder's free space with `fs.statfs` when clipping starts and after each hotkey save. Under 5 GB, it sends one `clipping:problem` warning, and sends another only after the drive has gone back over 5 GB and dropped under again.
- Rows from the `notifications` table. Only database functions write them (types and the trigger are in [SCHEMA.md](../SCHEMA.md#table-notifications)). Friend notifications come from the `notify_friendship_change` trigger, so they're created however the friendship changes (Profile page, the popup, another device). Reactions, comments and mentions (`clip_reaction`, `clip_comment`, `clip_mention`) come from the `notify_clip_reaction` trigger and `add_clip_comment`. The other clip notifications (`clip_tag`, `friend_clip`) are written inside `create_clip_with_tags` and `update_clip_with_tags`, which compare the clip's visibility and tags before and after a save. A trigger on `clip_tags` can't do it, because every save deletes and reinserts the tags.

How the list stays current:

- `useNotifications` (`src/lib/notifications.js`) loads the newest 50 rows and listens to Realtime `INSERT` and `UPDATE` events on the user's rows. Realtime sends deletes without applying RLS, so it doesn't listen for them. It refetches when the window gets focus and whenever the channel (re)subscribes instead. Friend events (and every (re)subscribe) also refresh the cached friend lists (`refreshFriendQueries` in `src/lib/friendsApi.js`), so Profile and the Library's people filter match the popup instead of offering "Add Friend" to someone whose request is already waiting.
- Accepting a request changes the accepter's `friend_request` row into `friend_accepted` in the database, so the card turns into "You are now friends with …" whether the request was accepted on the Profile page or in the popup. `src/lib/friendsApi.js` holds the accept and decline calls both use.
- `clip_tag` and `friend_clip` rows from the same person are shown as one card ("Alex uploaded 4 clips", `groupNotifications`). The card has the newest row's time, links to the Library feed instead of one clip, and dismissing it deletes every row in it. The badge counts cards, not rows. Reactions to the same clip are one card too ("Maya and 3 others reacted to Ace on Haven"). Comments and mentions each get their own.
- Types the app doesn't know are skipped (`getNotificationContent` in `src/lib/notificationItems.js` returns `null`), so older versions ignore types added later. That's why `type` has no check constraint.

Seen and dismissed:

- The badge counts rows newer than the newest `created_at` the user had when they last opened or closed the popup (server time, so the PC's clock doesn't matter), saved per user as `clipx:notificationsSeenAt:<userId>` in auth storage. Finished saves and uploads count until the popup is opened.
- Dismissing deletes the row. Clicking a card that links somewhere (its second line names where, e.g. "View in Profile", or shows the reactions or comment) opens it and dismisses it. Pending friend requests have Accept and Decline instead of a dismiss button and stay until answered; "Clear all" leaves them too.
- Clip cards link to `#/library?clip=<id>`, as does "Go to upload" in Local Files. The Library removes the parameter, loads that one clip through the library feed's `clipId` filter (`/api/clips?scope=library&clipId=…`, which keeps the feed's visibility rules) and opens it in the preview. A clip the user can no longer see just doesn't open. Comment and mention cards add `&comment=<id>` to scroll to the comment, and `&t=<seconds>` to start the clip at its moment.

## CI

Pull requests to `master` run `ci.yml` on `windows-latest`: `npm ci`, a `node --check` syntax pass over `api/`, `api-handlers/`, `electron/` and `scripts/`, then `npm test` and `build:react`. Last, it rebuilds the share player and fails if `public/clip-player/` differs from what's committed.

GitHub skips `pull_request` runs when the PR's head commit message contains `[skip ci]`.

## Releases

- A push to `master` or a `v*` tag triggers `release.yml`. It builds, then creates a GitHub release from the `## vX.Y.Z` section in `CHANGELOG.md` (the workflow fails if the section is missing), so the version in `package.json` must match a `## vX.Y.Z` heading.
- Pushing a version bump alone (no tag) releases as `v{version}`. The `dist/latest.yml` artifact powers in-app auto-updates (electron-updater).
- `release.yml` stops before building when a release for that tag already exists, so `master` pushes without a version bump leave every release alone. (Before this check, those pushes rebuilt the current version's release files from whatever was on `master`.)
- To rebuild a release's files from its own tag, run the **Rebuild release** workflow (`rebuild-release.yml`) with the tag. It replaces the installer, blockmap and `latest.yml` (keeping the release's original `releaseDate`; a tag whose build makes no `latest.yml`, like v1.0.2, has it removed) and leaves the notes and dates alone.
- Release runs for the same tag share a concurrency group (`release-<tag>`, set after a small job resolves the tag), so only one runs at a time and a waiting run sees the release the one before it created. GitHub keeps at most one waiting run per group, so a newer run cancels the one already waiting. Each run builds the commit that triggered it, so if a later `master` push on the same version replaces a waiting tag run, the release is built from that later commit instead of the tagged one. Runs for different tags don't wait on each other.

### Pre-releases

A version with a pre-release part (e.g. `1.3.0-beta.1`) is published as a GitHub pre-release. Stable installs skip it unless `CLIPX_ALLOW_PRERELEASE=true` is set in the user's environment (read by the main process at launch). Installs already on a pre-release keep getting pre-releases. `/api/latest-version` ignores pre-releases, so opted-in installs find them on launch, on the hourly check or via Check for updates, not the 20 s poll.

### Announcements

To show a one-time how-to after an update, add a `# vX.Y.Z Title` section to `ANNOUNCEMENTS.md`; its body runs until the next `# vX.Y.Z` heading. It shows at the top of the post-update changelog popup for users updating from an older version to that version or later. Fresh installs don't see it. The popup only opens when the running version is newer than the last one seen (`clipx:lastSeenChangelogVersion` in `auth-storage.json`, which dev builds share with the installed app), so running an older build doesn't open it.
