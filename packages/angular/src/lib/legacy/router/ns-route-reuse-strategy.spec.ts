const outlets = vi.hoisted(() => ({ destroyed: [] as unknown[] }));

vi.mock('../../trace', () => ({
  NativeScriptDebug: { isLogEnabled: () => false, routeReuseStrategyLog: () => undefined },
}));
vi.mock('./ns-location-strategy', () => ({ NSLocationStrategy: class {} }));
vi.mock('./page-router-outlet-utils', () => ({
  destroyComponentRef: (ref: unknown) => outlets.destroyed.push(ref),
  findTopActivatedRouteNodeForOutlet: (route: unknown) => route,
  pageRouterActivatedSymbol: Symbol('pageRouterActivated'),
}));

import type { ActivatedRouteSnapshot } from '@angular/router';
import type { NSLocationStrategy } from './ns-location-strategy';
import { NSRouteReuseStrategy } from './ns-route-reuse-strategy';

function route(outletKey: string, path: string) {
  return { outletKey, pathFromRoot: [outletKey, path], parent: null } as unknown as ActivatedRouteSnapshot;
}

describe('NSRouteReuseStrategy', () => {
  beforeEach(() => (outlets.destroyed = []));

  it('destroys every stored page when it is destroyed', () => {
    const location = {
      _modalNavigationDepth: 0,
      getRouteFullPath: (r: { outletKey: string }) => r.outletKey,
      findOutlet: (key: string) => ({ outletKeys: [key] }),
    } as unknown as NSLocationStrategy;
    const strategy = new NSRouteReuseStrategy(location);
    const home = { name: 'home' };
    const list = { name: 'list' };
    const tab = { name: 'tab' };
    strategy.store(route('primary', 'home'), { componentRef: home });
    strategy.store(route('primary', 'list'), { componentRef: list });
    strategy.store(route('primary/tabs', 'tab'), { componentRef: tab });

    strategy.ngOnDestroy();

    expect(outlets.destroyed).toEqual([tab, list, home]);
    expect(strategy.retrieve(route('primary', 'list'))).toBeNull();
  });
});
