# Third-party software

Puxa's own code is MIT licensed. It relies on these projects, each under its own license.

Included in the app:

- [Electron](https://github.com/electron/electron): MIT, with Chromium and Node.js notices in the app folder
- [sharp](https://github.com/lovell/sharp): Apache-2.0
- [libvips](https://github.com/libvips/libvips), used by sharp: LGPL-3.0-or-later, as replaceable library files

Not included. Puxa downloads them from their official releases when they are first needed:

- [yt-dlp](https://github.com/yt-dlp/yt-dlp): source under the Unlicense; the ready-made programs are GPL-3.0-or-later
- [FFmpeg](https://ffmpeg.org), from [yt-dlp/FFmpeg-Builds](https://github.com/yt-dlp/FFmpeg-Builds) on Windows and Linux and [ffmpeg.martin-riedl.de](https://ffmpeg.martin-riedl.de) on macOS: GPL-3.0-or-later
