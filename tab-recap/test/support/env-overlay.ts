export type Env = Readonly<Record<string, string>>;

const SCRUBBED = ['HERDR_', 'TAB_RECAP_', 'HC_'];
const TEST_ZONE = 'UTC';

interface Layer { readonly env: Env }

const open: Layer[] = [];
let base: Env | null = null;

function replaceWith(next: Env): void {
    Object.keys(process.env).filter((key) => !(key in next)).forEach((key) => { Reflect.deleteProperty(process.env, key); });
    Object.assign(process.env, next);
}

function layered(env: Env): Env {
    const kept = Object.entries(base ?? {}).filter(([key]) => !SCRUBBED.some((prefix) => key.startsWith(prefix)));
    return { ...Object.fromEntries(kept), ...env };
}

export function overlay(env: Env): () => void {
    if (open.length === 0) {
        base = { TZ: TEST_ZONE, ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)) };
    }
    const layer: Layer = { env };
    open.push(layer);
    replaceWith(layered(env));
    return (): void => {
        const at = open.indexOf(layer);
        if (at < 0) {
            return;
        }
        open.splice(at, 1);
        const top = open.at(-1);
        replaceWith(top === undefined ? base ?? {} : layered(top.env));
        if (top === undefined) {
            base = null;
        }
    };
}
