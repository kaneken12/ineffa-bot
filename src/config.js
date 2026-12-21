import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(ROOT_DIR, '.env') });

function parseBool(value, defaultValue = false) {
  if (value === undefined || value === null || value === '') return defaultValue;
  return ['1', 'true', 'yes', 'oui', 'on'].includes(String(value).trim().toLowerCase());
}

function parseIntSafe(value, defaultValue, min = 0) {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n) || n < min) return defaultValue;
  return n;
}

function parseList(value, lower = false) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((s) => (lower ? s.trim().toLowerCase() : s.trim()))
    .filter(Boolean);
}

function loadGeminiKeys() {
  const numbered = [];
  for (let i = 1; i <= 5; i++) {
    numbered.push(process.env[`GEMINI_API_KEY_${i}`]);
  }
  // Supporte aussi d'éventuelles clés GEMINI_API_KEY_6+ si ajoutées
  for (const [k, v] of Object.entries(process.env)) {
    if (/^GEMINI_API_KEY_([6-9]|\d{2,})$/.test(k) && v) {
      numbered.push(v);
    }
  }
  const csv = parseList(process.env.GEMINI_API_KEYS);
  const combined = [...numbered, ...csv]
    .map((k) => (k || '').trim())
    .filter((k) => k.length > 0 && !k.startsWith('VOTRE_CLE_GEMINI'));
  return [...new Set(combined)];
}

export function loadConfig(overrides = {}) {
  const resolveDir = (envVal, fallback) =>
    path.isAbsolute(envVal || '') ? envVal : path.resolve(ROOT_DIR, envVal || fallback);

  const authModeFlag = process.argv.includes('--pairing')
    ? 'pairing'
    : process.argv.includes('--qr')
      ? 'qr'
      : null;

  return {
    rootDir: ROOT_DIR,
    geminiKeys: overrides.geminiKeys ?? loadGeminiKeys(),
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    geminiLearnerModel: process.env.GEMINI_LEARNER_MODEL || process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    botName: process.env.BOT_NAME || 'Ineffa',
    prefix: process.env.BOT_PREFIX || '!',
    authMode: authModeFlag || (process.env.AUTH_MODE || 'pairing').toLowerCase(),
    pairingPhoneNumber: (process.env.PAIRING_PHONE_NUMBER || '').replace(/\D/g, ''),
    ownerNumbers: parseList(process.env.OWNER_NUMBERS).map((n) => n.replace(/\D/g, '')).filter(Boolean),
    allowDm: parseBool(process.env.ALLOW_DM, true),
    passiveListen: parseBool(process.env.PASSIVE_LISTEN, true),
    triggerNames: parseList(process.env.TRIGGER_NAMES || 'ineffa,inéffa', true),
    contextMessageLimit: parseIntSafe(process.env.CONTEXT_MESSAGE_LIMIT, 25, 4),
    learnEveryNMessages: parseIntSafe(process.env.LEARN_EVERY_N_MESSAGES, 12, 3),
    summarizeThreshold: parseIntSafe(process.env.SUMMARIZE_THRESHOLD, 40, 15),
    stickerPack: process.env.STICKER_PACK || 'Ineffa • Atelier Krumkake',
    stickerAuthor: process.env.STICKER_AUTHOR || 'Ineffa Bot',
    autoStickers: parseBool(process.env.AUTO_STICKERS, true),
    keyRateLimitCooldownMs: parseIntSafe(process.env.KEY_RATE_LIMIT_COOLDOWN_SEC, 65, 5) * 1000,
    keyErrorCooldownMs: parseIntSafe(process.env.KEY_ERROR_COOLDOWN_SEC, 15, 2) * 1000,
    keyInvalidCooldownMs: parseIntSafe(process.env.KEY_INVALID_COOLDOWN_SEC, 3600, 60) * 1000,
    timezone: process.env.TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    reminderCheckIntervalMs: parseIntSafe(process.env.REMINDER_CHECK_INTERVAL_SEC, 30, 5) * 1000,
    maxDocTextBytes: parseIntSafe(process.env.MAX_DOC_TEXT_BYTES, 30_000, 1000),
    maxPdfBytes: parseIntSafe(process.env.MAX_PDF_BYTES, 8 * 1024 * 1024, 100_000),
    dataDir: resolveDir(process.env.DATA_DIR, './data'),
    authDir: resolveDir(process.env.AUTH_DIR, './auth_info'),
    stickersDir: resolveDir(process.env.STICKERS_DIR, './stickers'),
    logLevel: (process.env.LOG_LEVEL || 'info').toLowerCase(),
    ...overrides,
  };
}

export const config = loadConfig();
