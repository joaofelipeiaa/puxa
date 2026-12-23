<img src="src/renderer/logo.svg" width="96" alt="">

# Puxa

Download videos and convert files in one window. No ads, no tracking, no account.

[Leia em português](#em-português)

![Puxa downloading a video and converting an image](docs/screenshot.png)

## What it does

- **Download:** drop or paste links from YouTube and the other sites [yt-dlp supports](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md). Pick a video quality, MP3 or M4A. Playlists add up to 200 items.
- **Convert:** drop files to change their format. The original is never changed or overwritten.

| Type | From | To |
|---|---|---|
| Image | JPG, JPEG, PNG, WebP, AVIF, GIF, TIFF, SVG, BMP | JPG, JPEG, PNG, WebP, AVIF, TIFF |
| Video | MP4, MKV, WebM, MOV, AVI, WMV, FLV, MPG, TS | MP4, MKV, WebM, MOV, or audio as MP3, M4A, WAV |
| Audio | MP3, WAV, M4A, AAC, FLAC, OGG, Opus, WMA | MP3, M4A, WAV, FLAC, OGG |

JPEG and JPG are the same format, so Puxa copies the file under the new name with no quality loss.

## Install

For 64-bit Windows 10 or 11. Get one of these from the [Releases page](https://github.com/joaofelipeiaa/puxa/releases):

- `Puxa-Setup`: installs the app
- `Puxa-Portable`: runs without installing

Windows may show a SmartScreen warning because the app is not signed with a paid certificate. If you prefer, build it yourself with the steps below.

### Or run it in your browser

With [Node.js](https://nodejs.org) 22 or later and [Git](https://git-scm.com), open the Command Prompt and run:

```
npx --yes github:joaofelipeiaa/puxa
```

Puxa opens at `http://127.0.0.1:4747`. It runs on your computer, and no other device can reach it. Files are saved to your Downloads folder, converted ones included. Press Ctrl+C in the window to close it. To use another port, run `set PUXA_PORT=4848` first.

## What it connects to

Puxa has no server and sends no usage data. It connects to:

- the sites whose links you add, including for thumbnails
- GitHub, to download [yt-dlp](https://github.com/yt-dlp/yt-dlp) (about 24 MB) and [FFmpeg](https://github.com/yt-dlp/FFmpeg-Builds) (about 93 MB, skipped if you already have it), and to check for a new yt-dlp at most once a day

Both downloads are checked against the SHA-256 published in the same release.

## Build it

You need [Node.js](https://nodejs.org) 22 or later.

```
npm install
npm start
```

| Command | Purpose |
|---|---|
| `npm run web` | Runs the browser version from this folder |
| `npm test` | Tests conversions and rules. Needs FFmpeg on the PATH, or downloads it |
| `npm run smoke` | Opens the app, downloads a Creative Commons video and takes screenshots |
| `npm run dist` | Creates the installer and portable app in `dist/` |

Run `npm run dist` from a short folder path, such as `C:\dev\puxa`. The installer builder fails when paths pass 260 characters.

## Use it responsibly

Download only what you own, what is freely licensed, or what you have permission to save. Some sites forbid downloads in their terms. Puxa does not bypass DRM.

## License

[MIT](LICENSE). Other projects it uses are listed in [THIRD_PARTY.md](THIRD_PARTY.md).

---

## Em português

Baixe vídeos e converta arquivos na mesma janela. Sem anúncios, sem rastreamento, sem conta.

- **Baixar:** solte ou cole links do YouTube e de outros sites aceitos pelo yt-dlp. Escolha a qualidade do vídeo, MP3 ou M4A.
- **Converter:** solte imagens, vídeos ou áudios e escolha o novo formato. O original nunca é alterado.

**Instalar:** na [página de Releases](https://github.com/joaofelipeiaa/puxa/releases), baixe o `Puxa-Setup` (instala) ou o `Puxa-Portable` (abre direto). O Windows pode mostrar um aviso do SmartScreen, porque o app não tem certificado pago.

**Usar no navegador:** com o [Node.js](https://nodejs.org) 22 ou mais novo e o [Git](https://git-scm.com), abra o cmd e rode `npx --yes github:joaofelipeiaa/puxa`. O Puxa abre em `http://127.0.0.1:4747`, só no seu computador. Para fechar, aperte Ctrl+C.

**Primeiro uso:** o Puxa baixa o yt-dlp e, se você ainda não tiver, o FFmpeg, direto do GitHub oficial.

**Use com responsabilidade:** baixe só o que é seu, tem licença livre ou você tem permissão para salvar. O Puxa não quebra proteção DRM.
