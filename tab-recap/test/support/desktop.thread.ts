import { systemDeps } from '../../bin/cli-ports.ts';
import { DESKTOP_ROOTS } from '../../bin/desktop-env.ts';
import { runDesktopCommand } from '../../bin/run-desktop.ts';
import { swapStreams } from './streams.ts';
import { answerThread, threadData } from './threads.ts';

const sink = { out: '', err: '' };
const io = { out: (line: string): void => { sink.out += `${line}\n`; }, err: (line: string): void => { sink.err += `${line}\n`; } };
swapStreams('', sink);
const status = await runDesktopCommand(threadData() as readonly string[], { roots: DESKTOP_ROOTS, env: process.env, io, deps: systemDeps });
answerThread({ status, stdout: sink.out, stderr: sink.err });
