import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../src/db/memory.js';
import { parseDueDate, TaskReminderScheduler, formatTaskList } from '../src/tools/tasks.js';
import {
  analyzeCsvText,
  buildDocumentAttachment,
  classifyIncomingDocument,
  sanitizeFileName,
} from '../src/tools/office.js';

describe('Tâches, rappels et bureautique', () => {
  it('parse correctement les délais et dates en français', () => {
    const base = new Date(2026, 11, 21, 10, 0, 0, 0).getTime(); // 21/12/2026 10:00

    assert.equal(parseDueDate('dans 30 min', base), base + 30 * 60_000);
    assert.equal(parseDueDate('dans 2h', base), base + 2 * 3_600_000);
    assert.equal(parseDueDate('3j', base), base + 3 * 86_400_000);

    const tomorrow = new Date(parseDueDate('demain 9h30', base));
    assert.equal(tomorrow.getDate(), 22);
    assert.equal(tomorrow.getHours(), 9);
    assert.equal(tomorrow.getMinutes(), 30);

    const frDate = new Date(parseDueDate('25/12/2026 14h15', base));
    assert.equal(frDate.getFullYear(), 2026);
    assert.equal(frDate.getMonth(), 11);
    assert.equal(frDate.getDate(), 25);
    assert.equal(frDate.getHours(), 14);
    assert.equal(frDate.getMinutes(), 15);
  });

  it('mémorise, rappelle, termine, supprime et déclenche les rappels programmés', async () => {
    const memory = new MemoryStore(':memory:');
    const chatId = 'group-1@g.us';
    const now = 1_700_000_000_000;

    const t1 = memory.createTask({
      chatId,
      ownerId: '237600000001@s.whatsapp.net',
      ownerName: 'Aino',
      title: 'Préparer le rapport trimestriel',
      priority: 'haute',
      category: 'bureau',
      dueAt: now - 1000, // déjà due
    });
    const t2 = memory.createTask({
      chatId,
      ownerId: '237600000001@s.whatsapp.net',
      ownerName: 'Aino',
      title: 'Envoyer les invitations',
      priority: 'normale',
      dueAt: now + 60_000, // future
    });

    const list = memory.listTasks(chatId, { status: 'pending' });
    assert.equal(list.length, 2);
    assert.ok(formatTaskList(list, { nowMs: now }).includes('rapport trimestriel'));

    // Déclenchement automatique du rappel
    const sentMessages = [];
    const scheduler = new TaskReminderScheduler({
      memory,
      getSocket: () => ({
        sendMessage: async (jid, payload) => {
          sentMessages.push({ jid, payload });
        },
      }),
      timezone: 'UTC',
    });

    const sentCount = await scheduler.checkAndDispatch(now);
    assert.equal(sentCount, 1);
    assert.equal(sentMessages.length, 1);
    assert.ok(sentMessages[0].payload.text.includes('rapport trimestriel'));
    // Ne doit pas renvoyer en double
    assert.equal(await scheduler.checkAndDispatch(now), 0);

    // Clôture par titre et suppression
    const done = memory.completeTaskByTitle(chatId, 'invitations');
    assert.equal(done.id, t2.id);
    assert.equal(done.status, 'done');

    assert.equal(memory.deleteTask(chatId, t1.id), true);
    assert.equal(memory.listTasks(chatId, { status: 'all' }).length, 1);
    assert.equal(memory.clearDoneTasks(chatId), 1);

    memory.close();
  });

  it('génère des CSV compatibles Excel (BOM UTF-8) et analyse les colonnes numériques', () => {
    assert.equal(sanitizeFileName('Rapport Été 2026!', 'csv'), 'Rapport_Ete_2026.csv');

    const doc = buildDocumentAttachment({
      fileName: 'budget',
      format: 'csv',
      content: 'Poste;Montant\nLoyer;500\nInternet;50\nÉlectricité;100',
    });
    assert.equal(doc.fileName, 'budget.csv');
    assert.equal(doc.buffer.toString('utf-8').startsWith('\uFEFF'), true);

    const analysis = analyzeCsvText(doc.buffer.toString('utf-8'));
    assert.equal(analysis.ok, true);
    assert.equal(analysis.delimiter, ';');
    assert.equal(analysis.rowCount, 3);
    assert.equal(analysis.numericColumns.Montant.sum, 650);
    assert.equal(analysis.numericColumns.Montant.max, 500);

    assert.equal(classifyIncomingDocument({ fileName: 'devis.pdf', mimetype: 'application/pdf' }).kind, 'pdf');
    assert.equal(classifyIncomingDocument({ fileName: 'notes.md', mimetype: 'text/markdown' }).kind, 'text');
    assert.equal(classifyIncomingDocument({ fileName: 'archive.zip', mimetype: 'application/zip' }).kind, 'unsupported');
  });
});
