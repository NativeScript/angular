import { EnvironmentInjector } from '@angular/core';
import { Routes } from '@angular/router';
import { FakeHost } from '../testing/fake-host';
import { createRootInjector } from '../testing/harness';
import { Layer, NavigationManager } from './manager';
import { StackEntry } from './model';
import { NavigationStack } from './stack';

class Page {}

const routes: Routes = ['a', 'b', 'c', 'tabs'].map((path) => ({ path, component: Page }));

/**
 * The scenarios of docs/router-scenarios.md that are about more than one stack. Ids in the spec
 * names refer to that document.
 */
describe('stacks together', () => {
  let injector: EnvironmentInjector;
  let manager: NavigationManager;
  let hosts: Map<NavigationStack, FakeHost>;

  /** A stack with an outlet: embedded in the page of `host`, in `layer`, or in a layer of its own. */
  function open(options: { host?: StackEntry; name?: string; layer?: Layer } = {}): NavigationStack {
    const stack = manager.createStack({ routes, ...options });
    const host = new FakeHost();
    host.stack = stack;
    stack.attachOutlet(host);
    hosts.set(stack, host);
    return stack;
  }

  /** Ids of the stacks of each layer, bottom first; ids keep failures readable. */
  const layerIds = () => manager.layers.map((layer) => layer.stacks.map((stack) => stack.id));
  const urls = (stack: NavigationStack) => stack.entries.map((entry) => manager.urlSerializer.serialize(entry.url));
  const destroyedPages = (stack: NavigationStack) =>
    [...hosts.get(stack)!.pages.values()].map((page) => page.destroyed);

  async function at(stack: NavigationStack, ...paths: string[]): Promise<NavigationStack> {
    for (const path of paths) {
      await stack.navigateByUrl(path);
    }
    return stack;
  }

  beforeEach(() => {
    injector = createRootInjector();
    manager = new NavigationManager(injector);
    hosts = new Map();
  });

  afterEach(() => {
    for (const stack of manager.stacks) {
      manager.destroyStack(stack);
    }
    injector.destroy();
  });

  describe('modals', () => {
    it('B1: a modal has its own stack and router, and closing it discards only that', async () => {
      const root = await at(open(), '/a', '/b');
      const modal = await at(open(), '/a', '/b');

      expect(modal.router).not.toBe(root.router);
      await expect(manager.back()).resolves.toBe(true);
      expect(urls(modal)).toEqual(['/a']);
      expect(urls(root)).toEqual(['/a', '/b']);

      manager.destroyStack(modal);

      expect(manager.stacks.has(modal)).toBe(false);
      expect(destroyedPages(modal)).toEqual([true, true]);
      expect(urls(root)).toEqual(['/a', '/b']);
      expect(root.router.url).toBe('/b');
      expect(manager.active).toBe(root);
    });

    it('B2: navigating the root underneath a modal leaves the modal active and untouched', async () => {
      const root = await at(open(), '/a');
      const modal = await at(open(), '/a');

      await root.navigateByUrl('/b');

      expect(urls(root)).toEqual(['/a', '/b']);
      expect(urls(modal)).toEqual(['/a']);
      expect(manager.active).toBe(modal);
    });

    it('B3: a back that names no stack goes to the modal on top', async () => {
      const root = await at(open(), '/a', '/b');
      const first = await at(open(), '/a', '/b');
      const second = await at(open(), '/a', '/b');

      await manager.back();

      expect(urls(second)).toEqual(['/a']);
      expect(urls(first)).toEqual(['/a', '/b']);
      expect(urls(root)).toEqual(['/a', '/b']);
    });

    it('B4: modals can be closed in any order', async () => {
      const root = await at(open(), '/a');
      const first = await at(open(), '/a');
      const second = await at(open(), '/a', '/b');

      manager.destroyStack(first);

      expect(layerIds()).toEqual([[root.id], [second.id]]);
      expect(manager.active).toBe(second);
      expect(urls(second)).toEqual(['/a', '/b']);
      expect(destroyedPages(second)).toEqual([false, false]);

      manager.destroyStack(second);
      expect(manager.active).toBe(root);
    });

    it('B5: the same route set can be shown in two modals at once', async () => {
      await at(open(), '/a');
      const first = await at(open({ name: 'picker' }), '/a');
      const second = await at(open({ name: 'picker' }), '/a');

      await first.navigateByUrl('/b');

      expect(urls(first)).toEqual(['/a', '/b']);
      expect(urls(second)).toEqual(['/a']);
      expect(manager.find('picker')).toBe(first);
      await second.navigateByUrl('/c');
      expect(manager.find('picker')).toBe(second);
    });
  });

  describe('tabs and other embedded stacks', () => {
    async function tabs() {
      const root = await at(open(), '/a', '/tabs');
      const page = root.top!;
      const [one, two, three] = [open({ host: page }), open({ host: page }), open({ host: page })];
      await at(one, '/a');
      await at(two, '/a');
      await at(three, '/a');
      return { root, page, one, two, three };
    }

    it('C1: the selected tab is the active stack', async () => {
      const { one, two } = await tabs();
      expect(manager.active).toBe(one);

      manager.select(two);
      expect(manager.active).toBe(two);
    });

    it('C2: navigating another tab does not select it', async () => {
      const { one, two } = await tabs();
      manager.select(two);

      await one.navigateByUrl('/b');

      expect(urls(one)).toEqual(['/a', '/b']);
      expect(manager.active).toBe(two);
    });

    it('C3: a tab selected underneath a modal does not come to the top', async () => {
      const { two, three } = await tabs();
      manager.select(two);
      const modal = await at(open(), '/a');

      manager.select(three);
      expect(manager.active).toBe(modal);

      manager.destroyStack(modal);
      expect(manager.active).toBe(three);
    });

    it('C4: a back at the root of a tab bubbles to the stack hosting it', async () => {
      const { root, one, two } = await tabs();
      manager.select(two);
      await two.navigateByUrl('/b');

      await manager.back();
      expect(urls(two)).toEqual(['/a']);
      expect(urls(root)).toEqual(['/a', '/tabs']);

      await manager.back();
      expect(urls(root)).toEqual(['/a']);
      expect(manager.stacks.has(one)).toBe(false);
      expect(manager.stacks.has(two)).toBe(false);
    });

    it('C4: bubbles out of a tab that its page created while it was being activated', async () => {
      const root = await at(open(), '/a');
      let tab: NavigationStack | undefined;
      hosts.get(root)!.created = (entry) => {
        tab = open({ host: entry });
      };
      await root.navigateByUrl('/tabs');
      hosts.get(root)!.created = null;
      await tab!.navigateByUrl('/a');

      expect(tab!.host).toBe(root.top);
      expect(tab!.parent).toBe(root);
      expect(manager.active).toBe(tab);

      await manager.back();
      expect(urls(root)).toEqual(['/a']);
      expect(manager.stacks.has(tab!)).toBe(false);
    });

    it('C5: tabs under a covered page are unreachable and come back as they were', async () => {
      const { root, two } = await tabs();
      manager.select(two);
      await two.navigateByUrl('/b');

      await root.navigateByUrl('/c');
      expect(manager.active).toBe(root);
      expect(manager.stacks.has(two)).toBe(true);

      await root.back();
      expect(manager.active).toBe(two);
      expect(urls(two)).toEqual(['/a', '/b']);
    });

    it('C7: the innermost stack is the active one, and back unwinds it first', async () => {
      const { one } = await tabs();
      const inner = await at(open({ host: one.top! }), '/a', '/b');
      expect(manager.active).toBe(inner);

      await manager.back();
      expect(urls(inner)).toEqual(['/a']);
      expect(urls(one)).toEqual(['/a']);
    });

    it('C8: a stack that is not reachable can still be navigated', async () => {
      const { root, two } = await tabs();
      manager.select(two);
      await root.navigateByUrl('/c');

      await expect(two.navigateByUrl('/b')).resolves.toBe(true);
      expect(two.router.url).toBe('/b');

      await root.back();
      expect(manager.active).toBe(two);
      expect(urls(two)).toEqual(['/a', '/b']);
    });

    it('C9: a native back over several pages destroys the stacks embedded in the removed pages', async () => {
      const { root, page, one, two, three } = await tabs();
      await two.navigateByUrl('/b');
      await root.navigateByUrl('/c');
      const top = root.top!;

      root.nativeRemoved([top, page]);

      expect(urls(root)).toEqual(['/a']);
      expect(root.router.url).toBe('/a');
      for (const tab of [one, two, three]) {
        expect(manager.stacks.has(tab)).toBe(false);
        expect(destroyedPages(tab).every(Boolean)).toBe(true);
      }
      expect(manager.active).toBe(root);
      await expect(root.navigateByUrl('/b')).resolves.toBe(true);
    });

    it('destroys embedded stacks when their page is replaced or the history is cleared', async () => {
      const { root, one } = await tabs();

      await root.navigateByUrl('/b', { replaceUrl: true });
      expect(manager.stacks.has(one)).toBe(false);

      const again = open({ host: root.top! });
      await root.navigateByUrl('/c', { clearHistory: true });
      expect(manager.stacks.has(again)).toBe(false);
    });
  });

  describe('layers that reorder', () => {
    it('D1: bringing an overlay to the front makes it active without touching any history', async () => {
      const root = await at(open(), '/a');
      const x = await at(open(), '/a', '/b');
      const y = await at(open(), '/a');
      expect(manager.active).toBe(y);

      manager.bringToFront(x);

      expect(layerIds()).toEqual([[root.id], [y.id], [x.id]]);
      expect(manager.active).toBe(x);
      expect(urls(x)).toEqual(['/a', '/b']);
      expect(urls(y)).toEqual(['/a']);
    });

    it('D2: navigating an overlay does not bring it to the front', async () => {
      await at(open(), '/a');
      const x = await at(open(), '/a');
      const y = await at(open(), '/a');
      manager.bringToFront(x);

      await y.navigateByUrl('/b');

      expect(manager.active).toBe(x);
    });

    it('D3: a layer can leave from the middle of the order', async () => {
      const root = await at(open(), '/a');
      const x = await at(open(), '/a');
      const y = await at(open(), '/a');
      const z = await at(open(), '/a');

      manager.destroyStack(y);

      expect(layerIds()).toEqual([[root.id], [x.id], [z.id]]);
      manager.sendToBack(z);
      expect(layerIds()).toEqual([[z.id], [root.id], [x.id]]);
      expect(manager.active).toBe(x);
    });
  });

  describe('layers that show several stacks', () => {
    it('C10: tabs in the window content are one layer, and the selected tab is the active stack', async () => {
      const first = await at(open(), '/a');
      const window = first.layer!;
      const second = await at(open({ layer: window }), '/a');

      expect(layerIds()).toEqual([[first.id, second.id]]);
      expect(manager.active).toBe(first);

      manager.select(second);
      expect(manager.active).toBe(second);
      await first.navigateByUrl('/b');
      expect(manager.active).toBe(second);
    });

    it('C11: a tab selected in the window content under a modal does not come to the top', async () => {
      const first = await at(open(), '/a');
      const second = await at(open({ layer: first.layer! }), '/a');
      const modal = await at(open(), '/a');

      manager.select(second);
      expect(manager.active).toBe(modal);
      expect(manager.isCovered(second)).toBe(true);

      manager.destroyStack(modal);
      expect(manager.active).toBe(second);
      expect(manager.isCovered(second)).toBe(false);
    });

    it('C12: tabs in a modal are one layer with the modal', async () => {
      const root = await at(open(), '/a');
      const sheet = manager.createLayer();
      const one = await at(open({ layer: sheet }), '/a');
      const two = await at(open({ layer: sheet }), '/a', '/b');
      manager.select(two);

      expect(layerIds()).toEqual([[root.id], [one.id, two.id]]);
      expect(manager.active).toBe(two);
      await manager.back();
      expect(urls(two)).toEqual(['/a']);

      manager.destroyStack(one);
      manager.destroyStack(two);
      manager.removeLayer(sheet);
      expect(layerIds()).toEqual([[root.id]]);
      expect(manager.active).toBe(root);
    });

    it('C13: the current stack of a layer defaults to the first one shown in an outlet', async () => {
      const unshown = manager.createStack({ routes });
      await unshown.navigateByUrl('/a');
      const tab = await at(open({ layer: unshown.layer! }), '/a');

      expect(manager.active).toBe(tab);
    });

    it('B8: a back that names no stack at the root of a modal does nothing, and never reaches the stacks under it', async () => {
      const root = await at(open(), '/a', '/b');
      const sheet = manager.createLayer();
      const modal = await at(open({ layer: sheet }), '/a', '/b');

      await expect(manager.back()).resolves.toBe(true);
      expect(urls(modal)).toEqual(['/a']);

      await expect(manager.back()).resolves.toBe(false);
      expect(urls(modal)).toEqual(['/a']);
      expect(urls(root)).toEqual(['/a', '/b']);
    });

    it('B10: a modal without navigation covers the stacks under it while it is open', async () => {
      const root = await at(open(), '/a', '/b');
      const modal = manager.createLayer();

      expect(manager.active).toBeUndefined();
      expect(manager.isCovered(root)).toBe(true);
      await expect(manager.back()).resolves.toBe(false);
      expect(urls(root)).toEqual(['/a', '/b']);

      manager.removeLayer(modal);
      expect(manager.active).toBe(root);
      expect(manager.isCovered(root)).toBe(false);
    });

    it('B11: the layer of a modal outlives its stacks until the modal closes', async () => {
      const root = await at(open(), '/a');
      const sheet = manager.createLayer();
      const modal = await at(open({ layer: sheet }), '/a');

      manager.destroyStack(modal);
      expect(manager.layers).toContain(sheet);
      expect(manager.isCovered(root)).toBe(true);

      manager.removeLayer(sheet);
      expect(manager.layers).not.toContain(sheet);
    });

    it('B9: a back that names no stack at the root of a tab inside a modal bubbles to the modal page', async () => {
      await at(open(), '/a');
      const sheet = manager.createLayer();
      const modal = await at(open({ layer: sheet }), '/a', '/tabs');
      const tab = await at(open({ host: modal.top! }), '/a');

      expect(manager.active).toBe(tab);
      await manager.back();
      expect(urls(modal)).toEqual(['/a']);
      expect(manager.stacks.has(tab)).toBe(false);

      await expect(manager.back()).resolves.toBe(false);
    });
  });
});
