const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

export function maskSecret(key) {
  if (!key || typeof key !== 'string') return '(vide)';
  if (key.length <= 8) return `${key.slice(0, 2)}***`;
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

export function createLogger(scope = 'ineffa', level = process.env.LOG_LEVEL || 'info') {
  const threshold = LEVELS[level] ?? LEVELS.info;

  const fmt = (lvl, msg) => {
    const ts = new Date().toISOString().slice(11, 19);
    return `[${ts}] [${lvl.toUpperCase()}] [${scope}] ${msg}`;
  };

  return {
    debug: (...args) => {
      if (threshold <= LEVELS.debug) console.debug(fmt('debug', args.shift() ?? ''), ...args);
    },
    info: (...args) => {
      if (threshold <= LEVELS.info) console.log(fmt('info', args.shift() ?? ''), ...args);
    },
    warn: (...args) => {
      if (threshold <= LEVELS.warn) console.warn(fmt('warn', args.shift() ?? ''), ...args);
    },
    error: (...args) => {
      if (threshold <= LEVELS.error) console.error(fmt('error', args.shift() ?? ''), ...args);
    },
  };
}
