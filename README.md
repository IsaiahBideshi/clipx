# ClipX

A Windows app for recording, trimming and sharing game clips with friends.

> [!WARNING]
> Still under development. Bugs may exist.

**[Download ClipX for Windows](https://github.com/IsaiahBideshi/clipx/releases/latest/download/ClipX-Setup.exe)** · [Website](https://clipx.bideshi.tech) · [Changelog](CHANGELOG.md)

ClipX updates itself when a new version is out.

If something goes wrong, click **Export logs** in Settings and attach the zip it saves to your Downloads folder to a [bug report](https://github.com/IsaiahBideshi/clipx/issues). Tokens and your Windows user folder are removed from the text logs, but crash dump files can still contain your Windows user name.

## Features

**Record**
- Turn on clipping on the Recording page and press your hotkey to save the last few seconds. The hotkey works while you're in a game, even in fullscreen, but not while an app running as administrator is focused, unless you turn on **Run as administrator** in Settings.
- Click **Start Recording** on the Recording page to record for as long as you like, pause and resume it, then **Stop Recording**. Recordings use the same screens, audio tracks and game detection as clips and show up with them, even when clipping is off. Like in OBS, you can't save clips while a recording is paused.
- Record all your screens at once, with the main recording following your mouse or the app you're using.
- Every app that makes sound during a clip gets its own audio track, and so does your mic if you record it.
- ClipX detects the game you're playing and names the clip after it. For apps it doesn't recognize, pick the game yourself.
- A notification with a sound shows as soon as you press the clip hotkey. If the clip then fails to save, a red notification tells you. Games in exclusive fullscreen hide the notification, but you still hear the sound.

**Edit**
- Trim clips and save them to your PC.
- Open the editor to cut parts out of the middle of a clip and move the rest around.
- Add other clips, or drop in video files, to merge several into one video.
- Slow down, speed up or mute any part.
- Make a vertical 9:16 version and pick what stays in the picture.
- Put text and subtitles on the video, with your choice of font, size, color and place.
- Turn what you say into subtitles with Auto captions, then fix any words it misheard. It runs on your PC, after a 200 MB download the first time.
- Add images and GIFs, from your own files or by searching KLIPY.
- Zoom in, blur or pixelate part of the picture, and add shakes, flashes and black and white.
- Add sound effects and music, with their own volume and fades, and keep them in My sounds for other clips.
- Turn each app's audio and your mic up, down or off.
- Clips of several screens show as one card. Save or upload any of them, or switch screens partway through.

**Share**
- Upload clips with a title, game and tags for the people in them. Each clip is public, friends only or private.
- Save a copy to your PC when you upload. ClipX asks the first time; pick Always or Never in Settings to stop it asking.
- Add friends and browse their clips in the Library. Search by tag, person or game.
- Public clips get a share link anyone can watch in their browser, no ClipX needed. Links show a playable preview in Discord.
- See how many views a clip has, and which friends watched your friends-only clips.
- React to clips with emojis, and comment on friends' clips. Pin a comment to a moment in the clip, or @mention a friend.
- Download public clips and your own uploads from the Library or a clip's share page.

You need a ClipX account to upload clips and use the Library.

## Development

ClipX is an Electron + React app with a small API on Vercel and Supabase for accounts and data. Uploaded clips are stored in Azure Blob Storage, and recording uses a portable copy of OBS Studio that ClipX downloads itself. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it fits together.

You need Windows and Node.js 22.12 or later. In PowerShell, use `npm.cmd` instead of `npm`.

```bash
npm.cmd install
```

```bash
npm.cmd run rebuild:electron
```

```bash
npm.cmd run dev
```

`rebuild:electron` rebuilds the native module `better-sqlite3` for Electron; run it again after every `npm install`. `dev` starts Vite and opens the app.

Without a `.env`, the app talks to the live API at `clipx.bideshi.tech`. To use another one, set `VITE_DATABASE_URL` in `.env`. The API's own secrets (Supabase service role, Azure, Google and IGDB keys) are set in Vercel.

| Command | What it does |
| --- | --- |
| `npm.cmd run dev` | Run the app with hot reload |
| `npm.cmd test` | Run the tests in `tests/` |
| `npm.cmd run build` | Build the installer into `dist/` |
| `npm.cmd run build:player` | Rebuild the share page player in `public/clip-player/` (committed) |
| `npm.cmd run build:obs-plugin` | Rebuild the OBS plugin in `electron/obs-plugin/` (committed; needs MSYS2's UCRT64 gcc) |

## Tech stack

| Part | Technology |
| --- | --- |
| Desktop app | Electron, React, Vite, MUI |
| Recording | OBS Studio (portable, driven over obs-websocket) |
| Video editing | FFmpeg |
| Auto captions | whisper.cpp (downloaded on first use) |
| Accounts and database | Supabase |
| Clip storage | Azure Blob Storage |
| API and website | Vercel |
| Game data | IGDB |
