import {
  APP_BOOTSTRAP_LISTENER,
  ApplicationRef,
  Component,
  inject,
  Injectable,
  InjectionToken,
  NO_ERRORS_SCHEMA,
  Provider,
} from '@angular/core';
import {
  APP_ROOT_VIEW,
  AppHostView,
  bootstrapApplication,
  bootstrapComponent,
  COMMON_PROVIDERS,
  createApplication,
  getWindowOfView,
  NATIVE_WINDOW,
  NativeScriptAngularDevApi,
  NativeScriptWindow,
  NativeWindowHost,
  ɵbindHostToWindow,
} from '@nativescript/angular';
import { Color, StackLayout } from '@nativescript/core';

function fakeWindow(id: string): NativeScriptWindow {
  return {
    id,
    isPrimary: false,
    state: 'attached',
    rootView: null,
    setContent: () => undefined,
    close: () => undefined,
  };
}

@Injectable({ providedIn: 'root' })
class RootService {
  readonly window = inject(NATIVE_WINDOW);
}

@Component({
  selector: 'window-child',
  template: `<Label text="child"></Label>`,
  schemas: [NO_ERRORS_SCHEMA],
})
class WindowChildComponent {
  static last: WindowChildComponent | undefined;
  readonly window = inject(NATIVE_WINDOW);
  constructor() {
    WindowChildComponent.last = this;
  }
}

@Component({
  selector: 'window-root',
  template: `<StackLayout><window-child></window-child></StackLayout>`,
  imports: [WindowChildComponent],
  schemas: [NO_ERRORS_SCHEMA],
})
class WindowRootComponent {
  readonly window = inject(NATIVE_WINDOW);
}

const CARRIED = new InjectionToken<string>('carried');

// The test runner's platform is the browser testing platform: give the applications the
// providers the NativeScript platform has.
const config = (...providers: Provider[]) => ({ providers: [...COMMON_PROVIDERS, ...providers] });

function devApi(): NativeScriptAngularDevApi {
  return (global as any).nsng;
}

describe('NativeWindow integration', () => {
  let apps: ApplicationRef[];

  beforeEach(() => {
    apps = [];
    WindowChildComponent.last = undefined;
  });

  afterEach(() => {
    apps.filter((app) => !app.destroyed).forEach((app) => app.destroy());
  });

  it('bootstraps a component on a NativeScript host with the same result as appRef.bootstrap()', async () => {
    const app = await createApplication(config());
    apps.push(app);
    const host = new AppHostView(new Color('white'));

    const ref = bootstrapComponent(app, WindowRootComponent, { hostElement: host });

    expect(ref.location.nativeElement).toBe(host);
    expect(host.content).toBeTruthy();
    expect(ref.instance.window).toBeNull();
  });

  it('publishes the dev API and the legacy webpack globals', () => {
    const g = global as any;
    expect(devApi().apiVersion).toBe(1);
    expect(typeof g.__cleanup_ng_hot__).toBe('function');
    expect(typeof g.__reboot_ng_modules__).toBe('function');
    expect(typeof g.__dispose_app_ng_modules__).toBe('function');
    expect(typeof g.__dispose_app_ng_platform__).toBe('function');
    expect(typeof g.__bootstrap_app_ng_modules__).toBe('function');
  });

  it('resolves NATIVE_WINDOW to null outside a window', () => {
    expect(getWindowOfView(new StackLayout())).toBeNull();
  });

  it('gives an application bootstrapped with a window context its window, everywhere', async () => {
    const window = fakeWindow('per-app');
    const host = new AppHostView(new Color('white'));
    const app = await bootstrapApplication(WindowRootComponent, config(), {
      window,
      host,
      directives: [NativeWindowHost],
    });
    apps.push(app);

    expect(app.components[0].location.nativeElement).toBe(host);
    expect(app.injector.get(APP_ROOT_VIEW)).toBe(host);
    expect(app.components[0].instance.window).toBe(window);
    expect(WindowChildComponent.last?.window).toBe(window);
    expect(app.injector.get(RootService).window).toBe(window);
  });

  it('gives a component bootstrapped through NativeWindowHost its window, child constructors included', async () => {
    const app = await createApplication(config());
    apps.push(app);
    const window = fakeWindow('shared');
    const host = new AppHostView(new Color('white'));
    ɵbindHostToWindow(host, window);

    const ref = bootstrapComponent(app, WindowRootComponent, { hostElement: host, directives: [NativeWindowHost] });

    expect(app.components).toContain(ref);
    expect(app.componentTypes).toContain(WindowRootComponent);

    expect(ref.location.nativeElement).toBe(host);
    expect(ref.instance.window).toBe(window);
    expect(WindowChildComponent.last?.window).toBe(window);
    // The shared application spans every window, so its root services see none.
    expect(app.injector.get(RootService).window).toBeNull();

    ref.destroy();
    expect(app.components).not.toContain(ref);
  });

  it('runs APP_BOOTSTRAP_LISTENER for components bootstrapped with bootstrapComponent', async () => {
    const seen: unknown[] = [];
    const app = await createApplication(
      config({ provide: APP_BOOTSTRAP_LISTENER, multi: true, useValue: (ref: unknown) => seen.push(ref) }),
    );
    apps.push(app);

    const ref = bootstrapComponent(app, WindowRootComponent, { hostElement: new AppHostView(new Color('white')) });

    expect(seen).toEqual([ref]);
  });

  it('adds the providers handed to dispose() to the next applications', async () => {
    devApi().dispose({ providers: [{ provide: CARRIED, useValue: 'carried' }] });
    try {
      const app = await createApplication(config());
      apps.push(app);
      expect(app.injector.get(CARRIED)).toBe('carried');
    } finally {
      devApi().dispose();
    }
    const next = await createApplication(config());
    apps.push(next);
    expect(next.injector.get(CARRIED, null)).toBeNull();
  });
});
