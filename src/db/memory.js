import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Mémoire persistante SQLite (module natif node:sqlite — zéro compilation native sur Termux).
 * Stocke :
 *  - historique des conversations
 *  - résumés compressés long-terme
 *  - profils et faits appris sur les utilisateurs
 *  - contexte, culture, normes sociales et notes critiques appris par groupe
 *  - glossaire adaptatif (argot, nouvelles langues, expressions locales)
 *  - tâches mémorisées & rappels programmés persistants
 *  - métadonnées des stickers de réaction
 */
export class MemoryStore {
  constructor(dbPath) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    this._initSchema();
  }

  _initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL DEFAULT 'Membre',
        role TEXT NOT NULL CHECK(role IN ('user', 'model', 'system')),
        content TEXT NOT NULL,
        timestamp INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_chat_id ON messages(chat_id, id DESC);

      CREATE TABLE IF NOT EXISTS chat_summaries (
        chat_id TEXT PRIMARY KEY,
        summary TEXT NOT NULL DEFAULT '',
        last_summarized_msg_id INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_profiles (
        chat_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        preferred_lang TEXT NOT NULL DEFAULT '',
        facts TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (chat_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS group_context (
        chat_id TEXT PRIMARY KEY,
        summary TEXT NOT NULL DEFAULT '',
        culture TEXT NOT NULL DEFAULT '',
        dominant_lang TEXT NOT NULL DEFAULT '',
        rules TEXT NOT NULL DEFAULT '',
        social_norms TEXT NOT NULL DEFAULT '',
        critical_notes TEXT NOT NULL DEFAULT '',
        msg_since_learn INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS glossary (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id TEXT NOT NULL,
        term TEXT NOT NULL,
        meaning TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT '',
        example TEXT NOT NULL DEFAULT '',
        confidence INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        UNIQUE(chat_id, term)
      );
      CREATE INDEX IF NOT EXISTS idx_glossary_chat ON glossary(chat_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        owner_name TEXT NOT NULL DEFAULT 'Membre',
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        priority TEXT NOT NULL DEFAULT 'normale' CHECK(priority IN ('basse', 'normale', 'haute', 'urgente')),
        category TEXT NOT NULL DEFAULT 'general',
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'done', 'cancelled')),
        due_at INTEGER DEFAULT NULL,
        reminded_at INTEGER DEFAULT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_chat_status ON tasks(chat_id, status, due_at);
      CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(status, reminded_at, due_at);

      CREATE TABLE IF NOT EXISTS stickers_meta (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mood TEXT NOT NULL,
        file_path TEXT NOT NULL UNIQUE,
        usage_count INTEGER NOT NULL DEFAULT 0,
        added_by TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_stickers_mood ON stickers_meta(mood);
    `);

    // Migration douce si une base SQLite antérieure existe déjà
    this._ensureColumn('group_context', 'social_norms', "TEXT NOT NULL DEFAULT ''");
    this._ensureColumn('group_context', 'critical_notes', "TEXT NOT NULL DEFAULT ''");
  }

  _ensureColumn(table, column, definition) {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
    }
  }

  close() {
    this.db.close();
  }

  // ---------- Messages ----------

  saveMessage({ chatId, senderId, senderName = 'Membre', role = 'user', content, timestamp = Date.now() }) {
    if (!chatId || !content) return null;
    const stmt = this.db.prepare(`
      INSERT INTO messages (chat_id, sender_id, sender_name, role, content, timestamp)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const info = stmt.run(chatId, senderId || 'unknown', senderName, role, String(content).slice(0, 4000), timestamp);

    if (role === 'user') {
      this.db
        .prepare(`
          INSERT INTO group_context (chat_id, msg_since_learn, updated_at)
          VALUES (?, 1, ?)
          ON CONFLICT(chat_id) DO UPDATE SET
            msg_since_learn = msg_since_learn + 1,
            updated_at = excluded.updated_at
        `)
        .run(chatId, timestamp);
    }

    return Number(info.lastInsertRowid);
  }

  getRecentMessages(chatId, limit = 25) {
    const rows = this.db
      .prepare(`
        SELECT id, chat_id, sender_id, sender_name, role, content, timestamp
        FROM messages
        WHERE chat_id = ?
        ORDER BY id DESC
        LIMIT ?
      `)
      .all(chatId, limit);
    return rows.reverse();
  }

  countMessages(chatId) {
    const row = this.db.prepare(`SELECT COUNT(*) AS cnt FROM messages WHERE chat_id = ?`).get(chatId);
    return Number(row?.cnt ?? 0);
  }

  getUnsummarizedMessages(chatId, keepRecent = 18) {
    const sumRow = this.getChatSummaryRow(chatId);
    const lastId = sumRow?.last_summarized_msg_id ?? 0;
    const allNew = this.db
      .prepare(`
        SELECT id, sender_id, sender_name, role, content, timestamp
        FROM messages
        WHERE chat_id = ? AND id > ?
        ORDER BY id ASC
      `)
      .all(chatId, lastId);

    if (allNew.length <= keepRecent) return [];
    return allNew.slice(0, allNew.length - keepRecent);
  }

  clearChatMessages(chatId) {
    this.db.prepare(`DELETE FROM messages WHERE chat_id = ?`).run(chatId);
    this.db.prepare(`DELETE FROM chat_summaries WHERE chat_id = ?`).run(chatId);
  }

  // ---------- Résumés ----------

  getChatSummaryRow(chatId) {
    return (
      this.db
        .prepare(`SELECT chat_id, summary, last_summarized_msg_id, updated_at FROM chat_summaries WHERE chat_id = ?`)
        .get(chatId) || null
    );
  }

  saveChatSummary(chatId, summary, lastSummarizedMsgId) {
    this.db
      .prepare(`
        INSERT INTO chat_summaries (chat_id, summary, last_summarized_msg_id, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(chat_id) DO UPDATE SET
          summary = excluded.summary,
          last_summarized_msg_id = excluded.last_summarized_msg_id,
          updated_at = excluded.updated_at
      `)
      .run(chatId, String(summary || '').slice(0, 3000), lastSummarizedMsgId, Date.now());
  }

  // ---------- Contexte de groupe ----------

  getGroupContext(chatId) {
    return (
      this.db
        .prepare(`
          SELECT chat_id, summary, culture, dominant_lang, rules, social_norms, critical_notes, msg_since_learn, updated_at
          FROM group_context WHERE chat_id = ?
        `)
        .get(chatId) || null
    );
  }

  updateGroupContext(chatId, patch = {}) {
    const existing = this.getGroupContext(chatId) || {
      summary: '',
      culture: '',
      dominant_lang: '',
      rules: '',
      social_norms: '',
      critical_notes: '',
      msg_since_learn: 0,
    };
    this.db
      .prepare(`
        INSERT INTO group_context (chat_id, summary, culture, dominant_lang, rules, social_norms, critical_notes, msg_since_learn, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chat_id) DO UPDATE SET
          summary = excluded.summary,
          culture = excluded.culture,
          dominant_lang = excluded.dominant_lang,
          rules = excluded.rules,
          social_norms = excluded.social_norms,
          critical_notes = excluded.critical_notes,
          msg_since_learn = excluded.msg_since_learn,
          updated_at = excluded.updated_at
      `)
      .run(
        chatId,
        (patch.summary ?? existing.summary).slice(0, 1200),
        (patch.culture ?? existing.culture).slice(0, 1200),
        (patch.dominant_lang ?? existing.dominant_lang).slice(0, 200),
        (patch.rules ?? existing.rules).slice(0, 1000),
        (patch.social_norms ?? existing.social_norms).slice(0, 1000),
        (patch.critical_notes ?? existing.critical_notes).slice(0, 1000),
        patch.resetCounter ? 0 : (patch.msg_since_learn ?? existing.msg_since_learn),
        Date.now()
      );
  }

  resetLearnCounter(chatId) {
    this.db
      .prepare(`UPDATE group_context SET msg_since_learn = 0, updated_at = ? WHERE chat_id = ?`)
      .run(Date.now(), chatId);
  }

  // ---------- Profils utilisateurs ----------

  upsertUserProfile(chatId, userId, { displayName, preferredLang, newFact } = {}) {
    if (!chatId || !userId) return;
    const existing = this.db
      .prepare(`SELECT display_name, preferred_lang, facts FROM user_profiles WHERE chat_id = ? AND user_id = ?`)
      .get(chatId, userId);

    const name = displayName || existing?.display_name || '';
    const lang = preferredLang || existing?.preferred_lang || '';
    let facts = existing?.facts || '';

    if (newFact && String(newFact).trim()) {
      const cleanFact = String(newFact).trim();
      const factList = facts
        ? facts.split(' ; ').map((s) => s.trim()).filter(Boolean)
        : [];
      const existsAlready = factList.some((f) => f.toLowerCase() === cleanFact.toLowerCase());
      if (!existsAlready) {
        factList.push(cleanFact);
        // Garde les 10 faits les plus récents par utilisateur
        facts = factList.slice(-10).join(' ; ').slice(0, 900);
      }
    }

    this.db
      .prepare(`
        INSERT INTO user_profiles (chat_id, user_id, display_name, preferred_lang, facts, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(chat_id, user_id) DO UPDATE SET
          display_name = excluded.display_name,
          preferred_lang = excluded.preferred_lang,
          facts = excluded.facts,
          updated_at = excluded.updated_at
      `)
      .run(chatId, userId, name.slice(0, 80), lang.slice(0, 60), facts, Date.now());
  }

  getUserProfiles(chatId, limit = 12) {
    return this.db
      .prepare(`
        SELECT user_id, display_name, preferred_lang, facts, updated_at
        FROM user_profiles
        WHERE chat_id = ?
        ORDER BY updated_at DESC
        LIMIT ?
      `)
      .all(chatId, limit);
  }

  // ---------- Glossaire (argot / langues / expressions) ----------

  upsertGlossaryTerm(chatId, { term, meaning, language = '', example = '' }) {
    const cleanTerm = String(term || '').trim().toLowerCase();
    const cleanMeaning = String(meaning || '').trim();
    if (!chatId || !cleanTerm || !cleanMeaning) return false;

    this.db
      .prepare(`
        INSERT INTO glossary (chat_id, term, meaning, language, example, confidence, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT(chat_id, term) DO UPDATE SET
          meaning = excluded.meaning,
          language = CASE WHEN excluded.language != '' THEN excluded.language ELSE glossary.language END,
          example = CASE WHEN excluded.example != '' THEN excluded.example ELSE glossary.example END,
          confidence = glossary.confidence + 1,
          updated_at = excluded.updated_at
      `)
      .run(
        chatId,
        cleanTerm.slice(0, 80),
        cleanMeaning.slice(0, 300),
        String(language || '').slice(0, 50),
        String(example || '').slice(0, 200),
        Date.now()
      );
    return true;
  }

  getGlossary(chatId, limit = 30) {
    return this.db
      .prepare(`
        SELECT term, meaning, language, example, confidence, updated_at
        FROM glossary
        WHERE chat_id = ? OR chat_id = 'global'
        ORDER BY (chat_id = ?) DESC, confidence DESC, updated_at DESC
        LIMIT ?
      `)
      .all(chatId, chatId, limit);
  }

  // ---------- Tâches & Rappels ----------

  createTask({
    chatId,
    ownerId,
    ownerName = 'Membre',
    title,
    notes = '',
    priority = 'normale',
    category = 'general',
    dueAt = null,
  }) {
    const cleanTitle = String(title || '').trim().slice(0, 240);
    if (!chatId || !cleanTitle) return null;

    const validPriorities = new Set(['basse', 'normale', 'haute', 'urgente']);
    const normPriority = validPriorities.has(String(priority || '').toLowerCase())
      ? String(priority).toLowerCase()
      : 'normale';
    const normCategory = String(category || 'general').trim().toLowerCase().slice(0, 40) || 'general';
    const cleanDueAt = Number.isFinite(dueAt) && dueAt > 0 ? Math.floor(dueAt) : null;
    const now = Date.now();

    const info = this.db
      .prepare(`
        INSERT INTO tasks (chat_id, owner_id, owner_name, title, notes, priority, category, status, due_at, reminded_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL, ?, ?)
      `)
      .run(
        chatId,
        ownerId || 'unknown',
        String(ownerName || 'Membre').slice(0, 80),
        cleanTitle,
        String(notes || '').trim().slice(0, 1000),
        normPriority,
        normCategory,
        cleanDueAt,
        now,
        now
      );

    return this.getTaskById(Number(info.lastInsertRowid));
  }

  getTaskById(id) {
    return (
      this.db
        .prepare(`
          SELECT id, chat_id, owner_id, owner_name, title, notes, priority, category, status, due_at, reminded_at, created_at, updated_at
          FROM tasks WHERE id = ?
        `)
        .get(id) || null
    );
  }

  listTasks(chatId, { status = 'pending', ownerId = null, category = null, limit = 30 } = {}) {
    const where = ['chat_id = ?'];
    const params = [chatId];

    if (status && status !== 'all') {
      where.push('status = ?');
      params.push(status);
    }
    if (ownerId) {
      where.push('owner_id = ?');
      params.push(ownerId);
    }
    if (category) {
      where.push('category = ?');
      params.push(String(category).trim().toLowerCase());
    }

    params.push(Math.min(Math.max(Number(limit) || 30, 1), 100));

    return this.db
      .prepare(`
        SELECT id, chat_id, owner_id, owner_name, title, notes, priority, category, status, due_at, reminded_at, created_at, updated_at
        FROM tasks
        WHERE ${where.join(' AND ')}
        ORDER BY
          CASE status WHEN 'pending' THEN 0 WHEN 'done' THEN 1 ELSE 2 END,
          CASE WHEN due_at IS NULL THEN 1 ELSE 0 END,
          due_at ASC,
          CASE priority WHEN 'urgente' THEN 0 WHEN 'haute' THEN 1 WHEN 'normale' THEN 2 ELSE 3 END,
          id DESC
        LIMIT ?
      `)
      .all(...params);
  }

  updateTaskStatus(chatId, taskId, status) {
    const valid = new Set(['pending', 'done', 'cancelled']);
    if (!valid.has(status)) return null;
    const res = this.db
      .prepare(`UPDATE tasks SET status = ?, updated_at = ? WHERE id = ? AND chat_id = ?`)
      .run(status, Date.now(), Number(taskId), chatId);
    if (!res.changes) return null;
    return this.getTaskById(Number(taskId));
  }

  completeTaskByTitle(chatId, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return null;
    const pending = this.listTasks(chatId, { status: 'pending', limit: 50 });
    const match = pending.find((t) => t.title.toLowerCase().includes(q));
    if (!match) return null;
    return this.updateTaskStatus(chatId, match.id, 'done');
  }

  deleteTask(chatId, taskId) {
    const res = this.db
      .prepare(`DELETE FROM tasks WHERE id = ? AND chat_id = ?`)
      .run(Number(taskId), chatId);
    return Number(res.changes) > 0;
  }

  clearDoneTasks(chatId) {
    const res = this.db
      .prepare(`DELETE FROM tasks WHERE chat_id = ? AND status IN ('done', 'cancelled')`)
      .run(chatId);
    return Number(res.changes);
  }

  getDueTasks(now = Date.now(), limit = 20) {
    return this.db
      .prepare(`
        SELECT id, chat_id, owner_id, owner_name, title, notes, priority, category, status, due_at, reminded_at
        FROM tasks
        WHERE status = 'pending' AND due_at IS NOT NULL AND due_at <= ? AND reminded_at IS NULL
        ORDER BY due_at ASC
        LIMIT ?
      `)
      .all(now, limit);
  }

  markTaskReminded(taskId, now = Date.now()) {
    this.db
      .prepare(`UPDATE tasks SET reminded_at = ?, updated_at = ? WHERE id = ?`)
      .run(now, now, Number(taskId));
  }

  // ---------- Stickers ----------

  registerSticker({ mood, filePath, addedBy = '' }) {
    const cleanMood = String(mood || 'default').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'default';
    this.db
      .prepare(`
        INSERT INTO stickers_meta (mood, file_path, usage_count, added_by, created_at)
        VALUES (?, ?, 0, ?, ?)
        ON CONFLICT(file_path) DO UPDATE SET mood = excluded.mood
      `)
      .run(cleanMood, filePath, addedBy, Date.now());
  }

  getStickersByMood(mood) {
    const cleanMood = String(mood || '').trim().toLowerCase();
    return this.db
      .prepare(`SELECT id, mood, file_path, usage_count FROM stickers_meta WHERE mood = ? ORDER BY usage_count ASC`)
      .all(cleanMood);
  }

  getStickerMoodCounts() {
    return this.db
      .prepare(`SELECT mood, COUNT(*) AS count FROM stickers_meta GROUP BY mood ORDER BY mood ASC`)
      .all();
  }

  incrementStickerUsage(id) {
    this.db.prepare(`UPDATE stickers_meta SET usage_count = usage_count + 1 WHERE id = ?`).run(id);
  }

  removeStickerRecord(filePath) {
    this.db.prepare(`DELETE FROM stickers_meta WHERE file_path = ?`).run(filePath);
  }

  // ---------- Statistiques globales ----------

  getStats() {
    const messages = Number(this.db.prepare(`SELECT COUNT(*) AS c FROM messages`).get()?.c ?? 0);
    const chats = Number(this.db.prepare(`SELECT COUNT(DISTINCT chat_id) AS c FROM messages`).get()?.c ?? 0);
    const profiles = Number(this.db.prepare(`SELECT COUNT(*) AS c FROM user_profiles`).get()?.c ?? 0);
    const glossary = Number(this.db.prepare(`SELECT COUNT(*) AS c FROM glossary`).get()?.c ?? 0);
    const tasksPending = Number(this.db.prepare(`SELECT COUNT(*) AS c FROM tasks WHERE status = 'pending'`).get()?.c ?? 0);
    const stickers = Number(this.db.prepare(`SELECT COUNT(*) AS c FROM stickers_meta`).get()?.c ?? 0);
    return { messages, chats, profiles, glossary, tasksPending, stickers };
  }
}
