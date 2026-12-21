import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import webp from 'node-webpmux';
import { createLogger } from '../utils/logger.js';

const execFileAsync = promisify(execFile);
const log = createLogger('stickers');

export const DEFAULT_MOODS = ['happy', 'thinking', 'laugh', 'angry', 'ok', 'shy', 'error', 'default'];

/**
 * Construit un bloc EXIF WhatsApp valide (nom du pack + auteur).
 */
function buildStickerExif(packName, authorName) {
  const json = {
    'sticker-pack-id': `ineffa-${crypto.randomBytes(8).toString('hex')}`,
    'sticker-pack-name': packName || 'Ineffa • Atelier Krumkake',
    'sticker-pack-publisher': authorName || 'Ineffa Bot',
    emojis: ['⚡', '🤖'],
  };
  const exifAttr = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);
  const jsonBuf = Buffer.from(JSON.stringify(json), 'utf-8');
  const exif = Buffer.concat([exifAttr, jsonBuf]);
  exif.writeUIntLE(jsonBuf.length, 14, 4);
  return exif;
}

/**
 * Injecte les métadonnées pack/auteur dans un Buffer WebP.
 * Si l'injection échoue, retourne le WebP original intact.
 */
export async function attachStickerExif(webpBuffer, packName, authorName) {
  try {
    const img = new webp.Image();
    await img.load(webpBuffer);
    img.exif = buildStickerExif(packName, authorName);
    return await img.save(null);
  } catch (err) {
    log.warn(`Injection EXIF ignorée: ${err.message}`);
    return webpBuffer;
  }
}

/**
 * Convertit une image, un GIF ou une courte vidéo en sticker WhatsApp 512x512 WebP via ffmpeg.
 */
export async function mediaToSticker(
  inputBuffer,
  {
    isAnimated = false,
    inputExt = isAnimated ? 'mp4' : 'png',
    packName = 'Ineffa • Atelier Krumkake',
    authorName = 'Ineffa Bot',
    tmpDir = './data/tmp',
    cropSquare = false,
  } = {}
) {
  fs.mkdirSync(tmpDir, { recursive: true });
  const id = crypto.randomBytes(6).toString('hex');
  const inputPath = path.join(tmpDir, `in_${id}.${inputExt}`);
  const outputPath = path.join(tmpDir, `out_${id}.webp`);

  fs.writeFileSync(inputPath, inputBuffer);

  const scaleFilter = cropSquare
    ? 'scale=512:512:force_original_aspect_ratio=increase,crop=512:512'
    : 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000';

  const args = isAnimated
    ? [
        '-y',
        '-i', inputPath,
        '-t', '7',
        '-vf', `${scaleFilter},fps=12`,
        '-vcodec', 'libwebp',
        '-lossless', '0',
        '-qscale', '55',
        '-loop', '0',
        '-preset', 'default',
        '-an',
        '-vsync', '0',
        outputPath,
      ]
    : [
        '-y',
        '-i', inputPath,
        '-vf', scaleFilter,
        '-vcodec', 'libwebp',
        '-lossless', '0',
        '-qscale', '80',
        '-preset', 'default',
        outputPath,
      ];

  try {
    await execFileAsync('ffmpeg', args, { timeout: 30_000 });
    const rawWebp = fs.readFileSync(outputPath);
    return await attachStickerExif(rawWebp, packName, authorName);
  } finally {
    for (const f of [inputPath, outputPath]) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // nettoyage best-effort
      }
    }
  }
}

/**
 * Gestionnaire de la bibliothèque locale de stickers de réaction d'Ineffa.
 */
export class StickerLibrary {
  constructor({ stickersDir, memory, packName, authorName, tmpDir }) {
    this.stickersDir = stickersDir;
    this.memory = memory;
    this.packName = packName;
    this.authorName = authorName;
    this.tmpDir = tmpDir;
    this.initFolders();
    this.syncFromDisk();
  }

  initFolders() {
    for (const mood of DEFAULT_MOODS) {
      fs.mkdirSync(path.join(this.stickersDir, mood), { recursive: true });
    }
  }

  /**
   * Synchronise les fichiers .webp présents dans ./stickers/<mood>/ avec SQLite.
   */
  syncFromDisk() {
    if (!fs.existsSync(this.stickersDir)) return;
    const entries = fs.readdirSync(this.stickersDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const mood = entry.name.toLowerCase();
      const moodDir = path.join(this.stickersDir, entry.name);
      const files = fs.readdirSync(moodDir);
      for (const file of files) {
        if (file.toLowerCase().endsWith('.webp')) {
          this.memory.registerSticker({
            mood,
            filePath: path.join(moodDir, file),
            addedBy: 'disk',
          });
        }
      }
    }
  }

  getAvailableMoods() {
    return this.memory.getStickerMoodCounts().filter((r) => r.count > 0).map((r) => r.mood);
  }

  getMoodSummary() {
    return this.memory.getStickerMoodCounts();
  }

  /**
   * Sauvegarde un sticker WebP (ou convertit une image/vidéo) dans une catégorie d'humeur.
   */
  async saveSticker(buffer, { mood = 'default', isWebp = false, isAnimated = false, inputExt = 'png', addedBy = '' } = {}) {
    const cleanMood = String(mood || 'default').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'default';
    const moodDir = path.join(this.stickersDir, cleanMood);
    fs.mkdirSync(moodDir, { recursive: true });

    const finalWebp = isWebp
      ? await attachStickerExif(buffer, this.packName, this.authorName)
      : await mediaToSticker(buffer, {
          isAnimated,
          inputExt,
          packName: this.packName,
          authorName: this.authorName,
          tmpDir: this.tmpDir,
        });

    const filename = `sticker_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.webp`;
    const filePath = path.join(moodDir, filename);
    fs.writeFileSync(filePath, finalWebp);
    this.memory.registerSticker({ mood: cleanMood, filePath, addedBy });

    return { mood: cleanMood, filePath, size: finalWebp.length };
  }

  /**
   * Choisit un sticker de réaction (en privilégiant les moins utilisés récemment).
   */
  pickStickerBuffer(mood) {
    let rows = this.memory.getStickersByMood(mood);
    if (rows.length === 0 && mood !== 'default') {
      rows = this.memory.getStickersByMood('default');
    }
    // Filtre les fichiers encore présents sur disque
    const valid = rows.filter((r) => {
      if (fs.existsSync(r.file_path)) return true;
      this.memory.removeStickerRecord(r.file_path);
      return false;
    });
    if (valid.length === 0) return null;

    // Prend aléatoirement parmi les moins utilisés
    const pool = valid.slice(0, Math.min(3, valid.length));
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    this.memory.incrementStickerUsage(chosen.id);
    return {
      mood: chosen.mood,
      buffer: fs.readFileSync(chosen.file_path),
    };
  }
}
