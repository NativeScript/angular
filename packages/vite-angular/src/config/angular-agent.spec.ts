import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@analogjs/vite-plugin-angular', () => ({
  default: vi.fn(() => []),
}));

vi.mock('@nativescript/vite/framework', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nativescript/vite/framework')>()),
  getCliFlags: vi.fn(() => ({ hmr: true })),
  baseConfig: vi.fn(() => ({})),
  getProjectTSConfigPath: vi.fn(() => '/app/tsconfig.app.json'),
  isDevAgentActive: vi.fn(() => false),
}));

vi.mock('./template-source-locations.js', () => ({
  templateSourceLocationsTsconfig: vi.fn(() => '/app/node_modules/.ns-vite/tsconfig.angular-source-locations.json'),
}));

vi.mock('./serve-type-check.js', () => ({
  angularServeTypeCheckPlugin: vi.fn(() => ({ name: 'ns-angular-serve-type-check' })),
}));

import angular from '@analogjs/vite-plugin-angular';
import * as framework from '@nativescript/vite/framework';
import { angularConfig } from './angular-config.js';
import { registerAngularFlavor, VIEW_HAS_ATTRIBUTE_SHIM } from '../flavor.js';
import { angularServeTypeCheckPlugin } from './serve-type-check.js';
import { templateSourceLocationsTsconfig } from './template-source-locations.js';

const WRAPPER = '/app/node_modules/.ns-vite/tsconfig.angular-source-locations.json';
const agentActive = vi.mocked(
  (framework as unknown as { isDevAgentActive: (options: object) => boolean }).isDevAgentActive,
);
const wrapper = vi.mocked(templateSourceLocationsTsconfig);

function configure(...args: Parameters<typeof angularConfig>) {
  vi.mocked(angular).mockClear();
  wrapper.mockClear();
  angularConfig(...args);
  return {
    analogTsconfig: vi.mocked(angular).mock.calls[0][0]?.tsconfig,
    boot: framework.getFrameworkFlavor('angular')?.bootImports?.({ platform: 'ios', isDevMode: true, hmrActive: true }),
  };
}

afterEach(() => {
  agentActive.mockReset().mockReturnValue(false);
  wrapper.mockReset().mockReturnValue(WRAPPER);
  registerAngularFlavor();
});

describe('angularConfig with @nativescript/vite-agent', () => {
  it('compiles with template source locations and installs hasAttribute while the agent is active', () => {
    agentActive.mockReturnValue(true);

    const { analogTsconfig, boot } = configure({ mode: 'development' });

    expect(agentActive).toHaveBeenCalledWith({ mode: 'development', setting: undefined });
    expect(wrapper).toHaveBeenCalledExactlyOnceWith('/app/tsconfig.app.json', process.cwd());
    expect(analogTsconfig).toBe(WRAPPER);
    expect(boot).toBe(VIEW_HAS_ATTRIBUTE_SHIM);
  });

  it('leaves the app tsconfig and the boot module alone without the agent', () => {
    const { analogTsconfig, boot } = configure({ mode: 'development' });

    expect(wrapper).not.toHaveBeenCalled();
    expect(analogTsconfig).toBe('/app/tsconfig.app.json');
    expect(boot).toBe('');
  });

  it('turns neither on when the tsconfig cannot be wrapped', () => {
    agentActive.mockReturnValue(true);
    wrapper.mockReturnValue(undefined);

    const { analogTsconfig, boot } = configure({ mode: 'development' });

    expect(analogTsconfig).toBe('/app/tsconfig.app.json');
    expect(boot).toBe('');
  });

  it('turns both off again when a later config has no agent', () => {
    agentActive.mockReturnValue(true);
    configure({ mode: 'development' });
    agentActive.mockReturnValue(false);

    expect(configure({ mode: 'production' }).boot).toBe('');
  });

  it('passes the agent option to @nativescript/vite', () => {
    const base = vi.mocked(framework.baseConfig);
    base.mockClear();

    configure({ mode: 'development', agent: false });

    expect(agentActive).toHaveBeenCalledWith({ mode: 'development', setting: false });
    expect(base).toHaveBeenCalledWith({ mode: 'development', flavor: 'angular', agent: false });
    configure({ mode: 'development' });
    expect(base).toHaveBeenLastCalledWith({ mode: 'development', flavor: 'angular' });
  });

  it("type-checks the app's own tsconfig", () => {
    agentActive.mockReturnValue(true);
    const serveCheck = vi.mocked(angularServeTypeCheckPlugin);
    serveCheck.mockClear();

    configure({ mode: 'development', hmrTypeCheck: 'program' });

    expect(serveCheck.mock.calls[0][0].tsconfig).toBe('/app/tsconfig.app.json');
  });
});
