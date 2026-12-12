const FAMILIES = { darwin: 'macos' };
export const platformOf = (raw) => FAMILIES[raw] ?? 'linux';

const SOCKET_PATH_LIMITS = { macos: 103, linux: 107 };
export const socketPathMax = (platform = platformOf(process.platform)) => SOCKET_PATH_LIMITS[platform] ?? SOCKET_PATH_LIMITS.linux;

export function bunHost(running = process) {
    return {
        bunVersion: running.versions?.bun ?? `node ${running.version}`,
        execPath: running.execPath,
        platform: platformOf(running.platform),
        path: running.env['PATH'] ?? '',
    };
}
