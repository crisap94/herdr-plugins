declare const Bun: { spawn(command: readonly string[]): unknown };

export const child = Bun.spawn(['true']);
