import { answerThread } from '#test/support/threads.ts';

const isRuntime = (path: string): boolean => path.endsWith('harness-adapters/dist/src/runtime/index.js');
const loaded = (): boolean => Object.keys(require.cache).some(isRuntime);
const seen: boolean[] = [];
await import('#src/daemon/backends.ts');
await import('#src/daemon/deciders.ts');
const library = await import('#src/adapters/harness/library.ts');
seen.push(loaded());
library.lazyRuntime();
seen.push(loaded());
library.libraryRuntime();
seen.push(loaded());
answerThread(seen);
