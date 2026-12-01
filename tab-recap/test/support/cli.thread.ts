import { runCommand } from '../../bin/run-command.ts';
import { environmentOf } from '#src/daemon/config.ts';
import { configOf } from '#src/daemon/config-of.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { fakeCliDeps } from './cli-in-process.ts';
import { swapStreams } from './streams.ts';
import { answerThread, threadData } from './threads.ts';

const sink = { out: '', err: '' };
const io = { out: (line: string): void => { sink.out += `${line}\n`; }, err: (line: string): void => { sink.err += `${line}\n`; } };
const env = Object.freeze({ ...process.env }) as Readonly<Record<string, string>>;
swapStreams('', sink);
const status = await runCommand(threadData() as readonly string[], env, io, fakeCliDeps(), configOf(environmentOf(env), fsPathOf(env['HOME'] ?? '')));
answerThread({ status, stdout: sink.out, stderr: sink.err });
