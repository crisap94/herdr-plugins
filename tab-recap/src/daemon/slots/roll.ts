import type { Line, Mode, Processes, Running, SlotContext, SlotModule } from '../slots.ts';
import type { Activity, Successor } from '../view/roll.ts';
import type { FsPath } from '#src/recap/domain/fs-path.ts';

export const defaultOn: Mode = 'on';

export const slot: SlotModule = {
    start: async (context: SlotContext): Promise<Running> => {
        const children = await import('node:child_process');
        const host = await import('#src/host/install.mjs');
        const plugin = await import('#src/adapters/os/plugin-version.ts');
        const installs = await import('#src/adapters/herdr/active-install.ts');
        const stops = await import('#src/adapters/os/stop-request.ts');
        const ledger = await import('@stateforge-labs/session-ledger');
        const pids = await import('#src/recap/domain/pid.ts');
        const slots = await import('../slots.ts');
        const waiters = await import('#src/adapters/os/roll-waiter.ts');
        const view = await import('../view/roll.ts');
        const own = host.launcherOf(host.installOf());
        const herdr = context.installs ?? new installs.HerdrActiveInstalls();
        const processes: Processes = context.processes ?? {
            spawnDetached: (launcher, failed): void => {
                const waiter = waiters.waiterSpawn(host.handOverLine(launcher, 'ensure'), ledger.must(pids.parsePid(process.pid)), ledger.must(ledger.parseDirectory(context.root)));
                const child = children.spawn(waiter.line.command, waiter.line.args, waiter.options);
                child.on('error', (error: Error): void => {
                    failed(slots.parseMessage(error));
                });
                child.unref();
            },
            terminateSelf: (): void => {
                stops.markStopping(ledger.must(ledger.parseDirectory(context.root)), ledger.must(pids.parsePid(process.pid)));
                process.kill(process.pid, 'SIGTERM');
            },
        };
        const report = (line: Line): void => {
            context.log(line);
        };
        return view.startRoll({
            started: context.version,
            active: () => herdr.active(),
            local: (): Successor => {
                const version = plugin.codeVersion();
                return { version: version === null ? null : slots.parseVersion(version), launcher: own };
            },
            activity(): Activity {
                return context.store.compactions.autoInProgress() === 'auto-in-progress' ? 'compacting' : 'idle';
            },
            spawnWaiter: (launcher: FsPath): void => {
                report(slots.parseLine(`roll: handing over to ${launcher}`));
                processes.spawnDetached(launcher, (message): void => {
                    report(slots.parseLine(`roll: waiter ${message}`));
                });
            },
            terminate: (): void => {
                processes.terminateSelf();
            },
            log: report,
        });
    },
};
