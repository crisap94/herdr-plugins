module.exports = [
  {
    name: 'clients-no-db',
    severity: 'error',
    from: {
      path: '^(bin|src/setup|src/compact)/',
      pathNot: ['^bin/commands/rollback\\.ts$', '^bin/commands/import-sessions\\.ts$', '^bin/replay\\.ts$', '^bin/eval-real\\.ts$', '^bin/handoff\\.ts$'],
    },
    to: { path: '^src/adapters/db/' },
  },
];
