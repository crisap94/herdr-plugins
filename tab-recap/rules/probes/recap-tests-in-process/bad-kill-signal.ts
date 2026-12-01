export const stop = (pid: number): boolean => process.kill(pid, 'SIGTERM');
