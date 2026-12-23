// Turns the logo into the PNG that electron-builder uses for the app icon.
const path = require('node:path');
const sharp = require('sharp');
sharp(path.join(__dirname, '..', 'src', 'renderer', 'logo.svg'), { density: 144 })
  .resize(512, 512).png().toFile(path.join(__dirname, 'icon.png'));
