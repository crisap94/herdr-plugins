import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fleet, patchDoc, type Json } from './support/fixture.ts';
import { DARK, reset } from './support/herdr.ts';
import { mount } from './support/mount.ts';
import { storage } from './support/register.ts';
import { byId, callsOf, hasId, text } from './support/tree.ts';

const SHOP = 'w1:t1';

const lanesOf = (doc: Json): Json[] => (Array.isArray(doc['lanes']) ? doc['lanes'].filter((lane): lane is Json => typeof lane === 'object' && lane !== null) : []);

test.beforeEach(() => { reset(); storage.map.clear(); fleet(); });

test('a lane on another machine carries a small tag with the machine name, and a local lane carries none', async () => {
    patchDoc(SHOP, (doc) => { const [first] = lanesOf(doc); if (first !== undefined) { first['machine'] = 'homelab-lxc'; first['pane'] = 'homelab-lxc/t22'; } });
    const view = await mount({ role: 'brief', tab: SHOP });
    const tree = view.render();
    assert.ok(hasId(tree, 'lane-machine-0'));
    assert.ok(!hasId(tree, 'lane-machine-1'));
    assert.match(text(byId(tree, 'lane-machine-0')), /homelab-lxc/);
    assert.deepEqual(callsOf(byId(tree, 'lane-machine-0'), 'border_color').map((args) => args[0]), [DARK['border']]);
    assert.deepEqual(callsOf(byId(tree, 'lane-machine-0'), 'bg').map((args) => args[0]), [DARK['surface']]);
});

test('a document without the machine field draws no tag', async () => {
    const view = await mount({ role: 'brief', tab: SHOP });
    const tree = view.render();
    assert.ok(!hasId(tree, 'lane-machine-0'));
    assert.ok(!hasId(tree, 'lane-machine-1'));
});
