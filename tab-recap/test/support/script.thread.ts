import { threadData } from './threads.ts';

const entry = String(threadData());
const loaded: unknown = await import(entry);
const run: unknown = typeof loaded === 'object' && loaded !== null ? Reflect.get(loaded, 'runScript') : undefined;
if (typeof run === 'function') {
    await Reflect.apply(run, undefined, [process.argv]);
}
