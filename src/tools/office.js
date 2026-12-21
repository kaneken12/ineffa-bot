/**
 * Outils de bureautique (zéro dépendance native, compatible Termux) :
 *  - Génération de fichiers téléchargeables (.csv compatible Excel français avec BOM UTF-8, .md, .txt)
 *  - Détection & lecture sécurisée de documents entrants (texte, CSV, JSON, Markdown, PDF multimodal)
 *  - Analyse statistique rapide de données tabulaires CSV/TSV
 */

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log', 'xml', 'html', 'htm', 'ini', 'yaml', 'yml', 'sql', 'js', 'py',
]);

const MIME_BY_FORMAT = {
  csv: 'text/csv; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
};

export function sanitizeFileName(rawName, ext = 'txt') {
  const cleanExt = String(ext || 'txt').toLowerCase().replace(/[^a-z0-9]/g, '') || 'txt';
  let base = String(rawName || 'document_ineffa')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\.[a-z0-9]{1,6}$/i, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50);
  if (!base) base = 'document_ineffa';
  return `${base}.${cleanExt}`;
}

/**
 * Construit un document prêt à envoyer sur WhatsApp (buffer + mimetype + fileName).
 * Pour CSV : ajoute le BOM UTF-8 (\uFEFF) afin que Microsoft Excel affiche correctement les accents.
 */
export function buildDocumentAttachment({ fileName, format = 'txt', content = '' }) {
  const fmt = ['csv', 'md', 'txt', 'json'].includes(String(format).toLowerCase())
    ? String(format).toLowerCase()
    : 'txt';
  const safeName = sanitizeFileName(fileName, fmt);
  let body = String(content ?? '').replace(/\r?\n/g, '\r\n');

  if (fmt === 'csv') {
    if (!body.startsWith('\uFEFF')) {
      body = `\uFEFF${body}`;
    }
  }

  return {
    fileName: safeName,
    mimetype: MIME_BY_FORMAT[fmt] || 'text/plain; charset=utf-8',
    buffer: Buffer.from(body, 'utf-8'),
    format: fmt,
  };
}

/**
 * Détermine si un document WhatsApp est exploitable en texte ou en PDF multimodal.
 */
export function classifyIncomingDocument(docMsg) {
  if (!docMsg) return { kind: 'unsupported', ext: '', mime: '' };
  const fileName = String(docMsg.fileName || '').toLowerCase();
  const mime = String(docMsg.mimetype || '').toLowerCase();
  const extMatch = fileName.match(/\.([a-z0-9]+)$/);
  const ext = extMatch ? extMatch[1] : '';

  if (mime === 'application/pdf' || ext === 'pdf') {
    return { kind: 'pdf', ext: 'pdf', mime: 'application/pdf', fileName: docMsg.fileName || 'document.pdf' };
  }
  if (
    TEXT_EXTENSIONS.has(ext) ||
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/csv'
  ) {
    return {
      kind: 'text',
      ext: ext || 'txt',
      mime: mime || 'text/plain',
      fileName: docMsg.fileName || 'document.txt',
    };
  }
  return { kind: 'unsupported', ext, mime, fileName: docMsg.fileName || 'document' };
}

/**
 * Extrait le texte d'un Buffer UTF-8 avec troncature propre.
 */
export function extractUtf8Text(buffer, maxBytes = 30_000) {
  if (!buffer || buffer.length === 0) return { text: '', truncated: false };
  const truncated = buffer.length > maxBytes;
  const slice = truncated ? buffer.subarray(0, maxBytes) : buffer;
  return {
    text: slice.toString('utf-8').replace(/^\uFEFF/, '').trim(),
    truncated,
  };
}

/**
 * Parse une ligne CSV en tenant compte des guillemets doubles.
 */
function parseCsvLine(line, delimiter = ';') {
  const cells = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * Analyse déterministe d'un contenu CSV/TSV : colonnes, nombre de lignes, sommes et moyennes numériques.
 */
export function analyzeCsvText(rawCsv) {
  const cleaned = String(rawCsv || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    return { ok: false, error: 'Contenu CSV vide.' };
  }

  const lines = cleaned.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    return { ok: false, error: 'Le CSV doit contenir au moins un en-tête et une ligne de données.' };
  }

  const first = lines[0];
  const counts = {
    ';': (first.match(/;/g) || []).length,
    ',': (first.match(/,/g) || []).length,
    '\t': (first.match(/\t/g) || []).length,
  };
  const delimiter = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0] || ';';

  const headers = parseCsvLine(first, delimiter);
  const rows = lines.slice(1).map((l) => parseCsvLine(l, delimiter));

  const numericColumns = {};
  for (let col = 0; col < headers.length; col++) {
    const vals = [];
    for (const row of rows) {
      const rawCell = (row[col] ?? '').replace(/\s/g, '').replace(',', '.');
      if (rawCell === '') continue;
      const num = Number(rawCell);
      if (Number.isFinite(num)) vals.push(num);
    }
    // Considère la colonne numérique si au moins 70% des lignes non vides sont des nombres
    const nonEmptyCount = rows.filter((r) => (r[col] ?? '').trim() !== '').length;
    if (vals.length > 0 && nonEmptyCount > 0 && vals.length / nonEmptyCount >= 0.7) {
      const sum = vals.reduce((a, b) => a + b, 0);
      numericColumns[headers[col] || `col_${col + 1}`] = {
        count: vals.length,
        sum: Number(sum.toFixed(4)),
        mean: Number((sum / vals.length).toFixed(4)),
        min: Math.min(...vals),
        max: Math.max(...vals),
      };
    }
  }

  return {
    ok: true,
    delimiter: delimiter === '\t' ? 'TAB' : delimiter,
    rowCount: rows.length,
    columnCount: headers.length,
    headers,
    numericColumns,
    preview: rows.slice(0, 5),
  };
}
