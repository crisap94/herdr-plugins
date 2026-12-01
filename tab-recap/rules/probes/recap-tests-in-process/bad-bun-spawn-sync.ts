declare const Bun: { spawnSync(command: readonly string[]): unknown };

export const ran = Bun.spawnSync(['true']);
