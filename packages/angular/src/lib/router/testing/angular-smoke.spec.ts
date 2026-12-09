import {
  createEnvironmentInjector,
  EnvironmentInjector,
  inject,
  Injector,
  runInInjectionContext,
  ɵINJECTOR_SCOPE,
} from '@angular/core';
import { DefaultUrlSerializer, PRIMARY_OUTLET, UrlSerializer, UrlTree } from '@angular/router';

describe('Angular router in headless tests', () => {
  describe('DefaultUrlSerializer', () => {
    const serializer = new DefaultUrlSerializer();

    it('nests a parenthesized named outlet under the preceding primary segment', () => {
      const tree = serializer.parse('/a/(b:c)');

      expect(tree).toBeInstanceOf(UrlTree);
      expect(Object.keys(tree.root.children)).toEqual([PRIMARY_OUTLET]);
      const primary = tree.root.children[PRIMARY_OUTLET];
      expect(primary.segments.map((s) => s.path)).toEqual(['a']);
      expect(Object.keys(primary.children)).toEqual(['b']);
      expect(primary.children['b'].segments.map((s) => s.path)).toEqual(['c']);
    });

    it('places a named outlet next to primary at the root', () => {
      const tree = serializer.parse('/a(b:c)');

      expect(Object.keys(tree.root.children).sort()).toEqual(['b', PRIMARY_OUTLET]);
      expect(tree.root.children[PRIMARY_OUTLET].segments.map((s) => s.path)).toEqual(['a']);
      expect(tree.root.children['b'].segments.map((s) => s.path)).toEqual(['c']);
      expect(serializer.serialize(tree)).toBe('/a(b:c)');
    });
  });

  describe('dependency injection', () => {
    let root: EnvironmentInjector;
    let injector: EnvironmentInjector;

    beforeEach(() => {
      // `providedIn: 'root'` services are only instantiated by an injector carrying the 'root' scope.
      const created = Injector.create({ providers: [{ provide: ɵINJECTOR_SCOPE, useValue: 'root' }] });
      if (!(created instanceof EnvironmentInjector)) {
        throw new Error('Injector.create no longer returns an EnvironmentInjector');
      }
      root = created;
      injector = createEnvironmentInjector([], root);
    });

    afterEach(() => {
      injector.destroy();
      root.destroy();
    });

    it('resolves the root-provided UrlSerializer', () => {
      const serializer = injector.get(UrlSerializer);

      expect(serializer).toBeInstanceOf(DefaultUrlSerializer);
      expect(injector.get(UrlSerializer)).toBe(serializer);
      expect(root.get(UrlSerializer)).toBe(serializer);
    });

    it('supports inject() inside runInInjectionContext', () => {
      const serializer = runInInjectionContext(injector, () => inject(UrlSerializer));

      expect(serializer).toBeInstanceOf(DefaultUrlSerializer);
      expect(serializer).toBe(injector.get(UrlSerializer));
    });
  });
});
