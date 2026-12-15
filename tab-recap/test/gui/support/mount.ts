import type { Role } from './api.ts';
import { makeCx, type FakeCx } from './cx.ts';
import { world } from './herdr.ts';
import { isEl, renderView, type El } from './kit.ts';
import { loadGui, settle } from './register.ts';
import type { ModuleOf } from './api.ts';

export interface Mounted {
    readonly mod: Role;
    readonly cx: FakeCx;
    render(): El;
    close(): Promise<void>;
}

export function renderElement(mod: Role, cx: FakeCx): El {
    const element = renderView(() => mod.render(cx));
    if (!isEl(element)) throw new TypeError('render(cx) must return an element');
    return element;
}

export async function mount(props: Record<string, unknown> | null): Promise<Mounted> {
    world.props = props;
    const loaded = await loadGui<ModuleOf<Role>>('main.js');
    const mod = new loaded.default();
    const cx = makeCx();
    mod.init(null, cx);
    await settle();
    return { mod, cx, render: () => renderElement(mod, cx), close: () => mod.close(cx) };
}
