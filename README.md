<img src="src/renderer/logo.svg" width="96" alt="">

# Puxa

The step before your video editor: download, cut the part you need and get a file that edits smoothly. No ads, no tracking, no account.

[Leia em português](#em-português)

![Puxa downloading a video and converting an image](docs/screenshot.png)

## What it does

- **Download:** drop or paste links from YouTube and the other sites [yt-dlp supports](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md). Pick a video quality, MP3, M4A or WAV. Playlists add up to 200 items.
- **Only a part:** type a start and an end, such as `2:10` to `2:45`, and Puxa downloads just that. It also works on files from your computer.
- **Ready to edit:** makes a MOV with H.264 video, a steady frame rate and uncompressed 48 kHz sound. This avoids the sound drifting out of sync in phone and screen recordings, and the codecs some editors do not open. All sound tracks are kept, and HDR becomes normal color (SDR). These files are large.
- **Extract:** a picture from any moment as PNG, the cover as JPG, or the subtitles as SRT, in the language spoken in the video when available.
- **Convert:** drop files to change their format. The original is never changed or overwritten.

| Type | From | To |
|---|---|---|
| Image | JPG, JPEG, PNG, WebP, AVIF, GIF, TIFF, SVG, BMP | JPG, JPEG, PNG, WebP, AVIF, TIFF |
| Video | MP4, MKV, WebM, MOV, AVI, WMV, FLV, MPG, TS | MP4, MKV, WebM, MOV, ready to edit, a PNG picture, or audio as MP3, M4A, WAV |
| Audio | MP3, WAV, M4A, AAC, FLAC, OGG, Opus, WMA | MP3, M4A, WAV, FLAC, OGG |

JPEG and JPG are the same format, so Puxa copies the file under the new name with no quality loss.

## Install

Get the file for your system from the [Releases page](https://github.com/joaofelipeiaa/puxa/releases):

| System | File |
|---|---|
| Windows 10 or 11, 64-bit | `Puxa-Setup` (installs) or `Puxa-Portable` (runs without installing) |
| macOS, Apple chip (M1 or later) | `Puxa-Mac-arm64` |
| macOS, Intel chip | `Puxa-Mac-x64` |
| Ubuntu, Debian, Mint, 64-bit | `Puxa-Linux-amd64`, a `.deb` |
| Other Linux, 64-bit | `Puxa-Linux-x86_64`, an `.AppImage` |

The apps are not signed with paid certificates, so the system warns you the first time:

- **Windows:** SmartScreen may appear. Choose "More info", then "Run anyway".
- **macOS:** open Puxa once, close the warning, then go to System Settings, Privacy & Security, and choose "Open Anyway".
- **Linux:** the AppImage has to be marked as executable, and some systems need the `libfuse2` package.

If you prefer, build it yourself with the steps below.

### Or run it in your browser

With [Node.js](https://nodejs.org) 22 or later and [Git](https://git-scm.com), open a terminal (the Command Prompt on Windows) and run:

```
npx --yes github:joaofelipeiaa/puxa
```

Puxa opens at `http://127.0.0.1:4747`. It runs on your computer, and no other device can reach it. Files are saved to your Downloads folder, converted ones included. Press Ctrl+C in the window to close it. To use another port, run `set PUXA_PORT=4848` first, or `export PUXA_PORT=4848` on macOS and Linux.

## What it connects to

Puxa has no server and sends no usage data. It connects to:

- the sites whose links you add, including for thumbnails
- GitHub, to download [yt-dlp](https://github.com/yt-dlp/yt-dlp) and, on Windows and Linux, [FFmpeg](https://github.com/yt-dlp/FFmpeg-Builds), and to check for a new yt-dlp at most once a day
- [ffmpeg.martin-riedl.de](https://ffmpeg.martin-riedl.de), to download FFmpeg on macOS

FFmpeg is skipped if you already have a complete one. Every download is checked by SHA-256: against the list published in the same release, or, for FFmpeg on macOS, against the hash fixed in Puxa's code.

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
| `npm run dist` | Creates the apps for your system in `dist/` |

On Windows, run `npm run dist` from a short folder path, such as `C:\dev\puxa`. The installer builder fails when paths pass 260 characters.

## Use it responsibly

Download only what you own, what is freely licensed, or what you have permission to save. Some sites forbid downloads in their terms. Puxa does not bypass DRM.

## License

[MIT](LICENSE). Other projects it uses are listed in [THIRD_PARTY.md](THIRD_PARTY.md).

---

## Em português

A etapa antes do seu editor de vídeo: baixe, corte o trecho que interessa e receba um arquivo que edita sem travar. Sem anúncios, sem rastreamento, sem conta.

- **Baixar:** solte ou cole links do YouTube e de outros sites aceitos pelo yt-dlp. Escolha a qualidade do vídeo, MP3, M4A ou WAV.
- **Só um trecho:** digite o começo e o fim, como `2:10` até `2:45`, e o Puxa baixa só essa parte. Também funciona com arquivos do computador.
- **Pronto para editar:** gera um MOV com vídeo H.264, quadros por segundo constantes e áudio 48 kHz sem compressão. Evita o áudio fora de sincronia em gravações de celular e de tela. Mantém todas as faixas de áudio e converte HDR para cor normal (SDR). O arquivo fica grande.
- **Extrair:** uma imagem de qualquer momento em PNG, a capa em JPG ou a legenda em SRT, no idioma falado no vídeo quando houver.
- **Converter:** solte imagens, vídeos ou áudios e escolha o novo formato. O original nunca é alterado.

**Instalar:** na [página de Releases](https://github.com/joaofelipeiaa/puxa/releases), baixe o arquivo do seu sistema:

- **Windows 10 ou 11:** `Puxa-Setup` (instala) ou `Puxa-Portable` (abre direto)
- **macOS:** `Puxa-Mac-arm64` (chip Apple, M1 ou mais novo) ou `Puxa-Mac-x64` (Intel)
- **Linux:** `Puxa-Linux-amd64`, um `.deb` (Ubuntu, Debian, Mint) ou o `.AppImage` (outros)

O app não tem certificado pago, então o sistema avisa na primeira vez. No Windows, escolha "Mais informações" e "Executar assim mesmo". No macOS, abra o Puxa uma vez, feche o aviso e vá em Ajustes do Sistema, Privacidade e Segurança, "Abrir Mesmo Assim". No Linux, marque o AppImage como executável; alguns sistemas pedem o pacote `libfuse2`.

**Usar no navegador:** com o [Node.js](https://nodejs.org) 22 ou mais novo e o [Git](https://git-scm.com), abra o terminal (no Windows, o cmd) e rode `npx --yes github:joaofelipeiaa/puxa`. O Puxa abre em `http://127.0.0.1:4747`, só no seu computador. Para fechar, aperte Ctrl+C.

**Primeiro uso:** o Puxa baixa o yt-dlp e, se você ainda não tiver, o FFmpeg. No macOS, o FFmpeg vem de [ffmpeg.martin-riedl.de](https://ffmpeg.martin-riedl.de); o resto vem do GitHub. Todo download é conferido por SHA-256.

**Use com responsabilidade:** baixe só o que é seu, tem licença livre ou você tem permissão para salvar. O Puxa não quebra proteção DRM.
