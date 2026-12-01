export const alive = (pid: number): boolean => process.kill(pid, 0);
