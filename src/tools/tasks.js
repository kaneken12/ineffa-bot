import { createLogger } from '../utils/logger.js';
import { formatMentionTag } from '../utils/jid.js';

const log = createLogger('tasks');

const PRIORITY_ALIASES = new Map([
  ['basse', 'basse'],
  ['low', 'basse'],
  ['faible', 'basse'],
  ['normale', 'normale'],
  ['normal', 'normale'],
  ['moyenne', 'normale'],
  ['medium', 'normale'],
  ['haute', 'haute'],
  ['high', 'haute'],
  ['importante', 'haute'],
  ['important', 'haute'],
  ['urgente', 'urgente'],
  ['urgent', 'urgente'],
  ['critique', 'urgente'],
  ['critical', 'urgente'],
]);

const PRIORITY_ICONS = {
  basse: '🟢',
  normale: '🔵',
  haute: '🟠',
  urgente: '🔴',
};

const WEEKDAYS_FR = {
  dimanche: 0,
  lundi: 1,
  mardi: 2,
  mercredi: 3,
  jeudi: 4,
  vendredi: 5,
  samedi: 6,
};

export function normalizePriority(raw) {
  if (!raw) return 'normale';
  return PRIORITY_ALIASES.get(String(raw).trim().toLowerCase()) || 'normale';
}

function parseTimePart(str, fallbackHour = 9, fallbackMinute = 0) {
  if (!str) return { hour: fallbackHour, minute: fallbackMinute, matched: false };
  const m = String(str).match(/\b(\d{1,2})\s*(?:h|:)\s*(\d{1,2})?\b/i);
  if (!m) return { hour: fallbackHour, minute: fallbackMinute, matched: false };
  const hour = Number.parseInt(m[1], 10);
  const minute = m[2] ? Number.parseInt(m[2], 10) : 0;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return { hour: fallbackHour, minute: fallbackMinute, matched: false };
  }
  return { hour, minute, matched: true };
}

/**
 * Parse une date/échéance en français ou ISO en timestamp Unix (ms).
 * Exemples supportés :
 *  - "2026-12-25 14:30" / ISO
 *  - "25/12/2026 14h30" / "25/12 9h"
 *  - "dans 30 min" / "dans 2h" / "dans 3 jours" / "dans 1 semaine"
 *  - "demain 9h", "après-demain 14h30", "aujourd'hui 18h", "ce soir 20h"
 *  - "lundi 10h" .. "dimanche 18h"
 */
export function parseDueDate(rawInput, nowMs = Date.now()) {
  if (rawInput === null || rawInput === undefined) return null;
  if (typeof rawInput === 'number' && Number.isFinite(rawInput) && rawInput > 0) {
    return Math.floor(rawInput);
  }
  const s = String(rawInput).trim().toLowerCase();
  if (!s || s === 'aucune' || s === 'none') return null;

  // 1) Délai relatif : "dans X min/h/j/semaine"
  const relMatch = s.match(
    /^(?:dans|in)\s+(\d+(?:[.,]\d+)?)\s*(s|sec|seconde|secondes|m|min|mn|minute|minutes|h|hr|heure|heures|j|jour|jours|d|day|days|sem|semaine|semaines|week|weeks)\b/i
  );
  if (relMatch) {
    const qty = Number.parseFloat(relMatch[1].replace(',', '.'));
    const unit = relMatch[2].toLowerCase();
    let mult = 60_000;
    if (/^s/.test(unit)) mult = 1000;
    else if (/^(m|mn)/.test(unit)) mult = 60_000;
    else if (/^h/.test(unit)) mult = 3_600_000;
    else if (/^(j|d)/.test(unit)) mult = 86_400_000;
    else if (/^(sem|w)/.test(unit)) mult = 7 * 86_400_000;
    return Math.floor(nowMs + qty * mult);
  }

  // 2) Format court "30m", "2h", "3j"
  const shortRel = s.match(/^(\d+)\s*(min|m|h|j|d)$/i);
  if (shortRel) {
    const qty = Number.parseInt(shortRel[1], 10);
    const u = shortRel[2].toLowerCase();
    const mult = u === 'h' ? 3_600_000 : u === 'j' || u === 'd' ? 86_400_000 : 60_000;
    return Math.floor(nowMs + qty * mult);
  }

  // 3) ISO 8601 strict (ou YYYY-MM-DD HH:mm)
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ t](\d{1,2})(?::|h)(\d{2}))?/);
  if (isoMatch) {
    // Si timezone offset ou Z est présent, laisse Date.parse gérer exactement
    if (/[z]|[+-]\d{2}:?\d{2}$/i.test(s)) {
      const ts = Date.parse(rawInput);
      return Number.isNaN(ts) ? null : ts;
    }
    const y = Number.parseInt(isoMatch[1], 10);
    const mo = Number.parseInt(isoMatch[2], 10) - 1;
    const d = Number.parseInt(isoMatch[3], 10);
    const h = isoMatch[4] ? Number.parseInt(isoMatch[4], 10) : 9;
    const mi = isoMatch[5] ? Number.parseInt(isoMatch[5], 10) : 0;
    const dt = new Date(y, mo, d, h, mi, 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt.getTime();
  }

  // 4) Date française DD/MM[/YYYY] [HHhMM]
  const frDateMatch = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?:\s+(.*))?$/);
  if (frDateMatch) {
    const base = new Date(nowMs);
    const day = Number.parseInt(frDateMatch[1], 10);
    const month = Number.parseInt(frDateMatch[2], 10) - 1;
    let year = frDateMatch[3] ? Number.parseInt(frDateMatch[3], 10) : base.getFullYear();
    if (year < 100) year += 2000;
    const t = parseTimePart(frDateMatch[4], 9, 0);
    const dt = new Date(year, month, day, t.hour, t.minute, 0, 0);
    if (Number.isNaN(dt.getTime())) return null;
    if (!frDateMatch[3] && dt.getTime() < nowMs - 60_000) {
      dt.setFullYear(dt.getFullYear() + 1);
    }
    return dt.getTime();
  }

  // 5) Mots-clés relatifs français
  const base = new Date(nowMs);
  if (s.startsWith('après-demain') || s.startsWith('apres-demain') || s.startsWith('apres demain')) {
    const t = parseTimePart(s, 9, 0);
    const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 2, t.hour, t.minute, 0, 0);
    return dt.getTime();
  }
  if (s.startsWith('demain')) {
    const t = parseTimePart(s, 9, 0);
    const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1, t.hour, t.minute, 0, 0);
    return dt.getTime();
  }
  if (s.startsWith("aujourd'hui") || s.startsWith('aujourdhui')) {
    const t = parseTimePart(s, 18, 0);
    const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate(), t.hour, t.minute, 0, 0);
    return dt.getTime();
  }
  if (s.startsWith('ce soir')) {
    const t = parseTimePart(s, 20, 0);
    const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate(), t.hour, t.minute, 0, 0);
    return dt.getTime();
  }
  if (s.startsWith('ce matin')) {
    const t = parseTimePart(s, 9, 0);
    const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate(), t.hour, t.minute, 0, 0);
    return dt.getTime();
  }

  // 6) Jour de la semaine ("lundi 9h", "vendredi 15h30")
  for (const [dayName, targetDow] of Object.entries(WEEKDAYS_FR)) {
    if (s.startsWith(dayName)) {
      const currentDow = base.getDay();
      let delta = (targetDow - currentDow + 7) % 7;
      const t = parseTimePart(s, 9, 0);
      const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate() + delta, t.hour, t.minute, 0, 0);
      if (delta === 0 && dt.getTime() <= nowMs) {
        dt.setDate(dt.getDate() + 7);
      }
      return dt.getTime();
    }
  }

  // 7) Heure seule ("14h30", "09:00")
  const onlyTime = s.match(/^(?:[àa]\s+)?(\d{1,2})\s*(?:h|:)\s*(\d{1,2})?$/i);
  if (onlyTime) {
    const h = Number.parseInt(onlyTime[1], 10);
    const mi = onlyTime[2] ? Number.parseInt(onlyTime[2], 10) : 0;
    if (h >= 0 && h <= 23 && mi >= 0 && mi <= 59) {
      const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, mi, 0, 0);
      if (dt.getTime() <= nowMs) dt.setDate(dt.getDate() + 1);
      return dt.getTime();
    }
  }

  // 8) Dernier recours Date.parse
  const fallback = Date.parse(rawInput);
  return Number.isNaN(fallback) ? null : fallback;
}

export function formatDueDate(dueAt, timezone = 'UTC') {
  if (!dueAt) return '';
  try {
    return new Date(dueAt).toLocaleString('fr-FR', {
      timeZone: timezone,
      weekday: 'short',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return new Date(dueAt).toLocaleString('fr-FR');
  }
}

export function formatTaskLine(task, { timezone = 'UTC', nowMs = Date.now(), showOwner = false } = {}) {
  const statusMark = task.status === 'done' ? '✅' : task.status === 'cancelled' ? '🚫' : PRIORITY_ICONS[task.priority] || '🔵';
  const overdue = task.status === 'pending' && task.due_at && task.due_at < nowMs ? ' ⚠️ _en retard_' : '';
  const due = task.due_at ? ` — 📅 ${formatDueDate(task.due_at, timezone)}${overdue}` : '';
  const cat = task.category && task.category !== 'general' ? ` [${task.category}]` : '';
  const owner = showOwner && task.owner_name ? ` (${task.owner_name})` : '';
  return `${statusMark} *#${task.id}* ${task.title}${cat}${owner}${due}`;
}

export function formatTaskList(tasks, { timezone = 'UTC', title = 'Journal des tâches', showOwner = false, nowMs = Date.now() } = {}) {
  if (!tasks || tasks.length === 0) {
    return `📋 *${title}*\nAucune tâche enregistrée pour le moment. Paramètres au repos.`;
  }
  const lines = [`📋 *${title}* (${tasks.length})`];
  for (const t of tasks) {
    lines.push(formatTaskLine(t, { timezone, nowMs, showOwner }));
    if (t.notes) {
      lines.push(`   ↳ _${t.notes.slice(0, 120)}_`);
    }
  }
  return lines.join('\n');
}

/**
 * Planificateur persistant de rappels programmés (survit aux redémarrages grâce à SQLite).
 */
export class TaskReminderScheduler {
  constructor({ memory, getSocket, intervalMs = 30_000, timezone = 'UTC' }) {
    this.memory = memory;
    this.getSocket = getSocket;
    this.intervalMs = intervalMs;
    this.timezone = timezone;
    this.timer = null;
    this.running = false;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.checkAndDispatch().catch((err) => log.warn(`Erreur vérification rappels: ${err.message}`));
    }, this.intervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    log.info(`Planificateur de rappels actif (intervalle ${Math.round(this.intervalMs / 1000)}s, TZ=${this.timezone}).`);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async checkAndDispatch(nowMs = Date.now()) {
    if (this.running) return 0;
    const sock = this.getSocket?.();
    if (!sock) return 0;

    this.running = true;
    let sent = 0;
    try {
      const dueTasks = this.memory.getDueTasks(nowMs, 15);
      for (const task of dueTasks) {
        try {
          const isGroup = String(task.chat_id).endsWith('@g.us');
          const mentionTag = isGroup && task.owner_id ? `${formatMentionTag(task.owner_id)} ` : '';
          const mentions = isGroup && task.owner_id && task.owner_id.includes('@') ? [task.owner_id] : [];
          const icon = PRIORITY_ICONS[task.priority] || '⏰';

          const text = [
            `⏰ *Rappel programmé — Ineffa*`,
            `${mentionTag}${icon} *#${task.id}* : *${task.title}*`,
            ...(task.notes ? [`_Note : ${task.notes}_`] : []),
            `Échéance : ${formatDueDate(task.due_at, this.timezone)}`,
            `_(Tape \`!done ${task.id}\` ou dis-moi que c’est terminé.)_`,
          ].join('\n');

          await sock.sendMessage(task.chat_id, {
            text,
            ...(mentions.length ? { mentions } : {}),
          });

          this.memory.markTaskReminded(task.id, nowMs);
          sent += 1;
        } catch (err) {
          log.warn(`Échec envoi rappel tâche #${task.id}: ${err.message}`);
        }
      }
    } finally {
      this.running = false;
    }
    return sent;
  }
}
