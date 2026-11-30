import { bunHost } from './bun-host.mjs';
import { renderRefusal, supportOf } from './policy.mjs';

async function refusalText(refusal, path) {
    try {
        const { messagesOf } = await import('../daemon/config.ts');
        return messagesOf().cli.hostRefusal(refusal, path);
    } catch {
        return renderRefusal(refusal, path);
    }
}

function portsOf(seams) {
    return {
        exit: seams.exit ?? ((code) => process.exit(code)),
        signals: seams.signals ?? process,
        stdout: seams.stdout ?? process.stdout,
        stderr: seams.stderr ?? process.stderr,
    };
}

async function stay(message, ports) {
    ports.stdout.write(`\u001b[2J\u001b[H${message.replaceAll('\n', '\r\n')}\r\n`);
    ports.signals.on('SIGTERM', () => { ports.exit(0); });
    setInterval(() => undefined, 1 << 30);
    await new Promise(() => undefined);
}

async function refuse(kind, refusal, execPath, ports) {
    const message = await refusalText(refusal, execPath);
    if (kind === 'pane') {
        await stay(message, ports);
    }
    ports.stderr.write(`${kind === 'daemon' ? `${new Date().toISOString()} ` : ''}${message}\n`);
    ports.exit(1);
}

export async function launch(kind, entry, seams = {}) {
    const host = seams.host ?? bunHost();
    const ports = portsOf(seams);
    const refusal = supportOf(host);
    if (refusal.ok) {
        await import(entry);
        return;
    }
    if (kind === 'command' && (seams.argv ?? process.argv.slice(2))[0] === 'status') {
        try {
            await import(entry);
        } catch {
            await refuse(kind, refusal, host.execPath, ports);
        }
        return;
    }
    await refuse(kind, refusal, host.execPath, ports);
}
