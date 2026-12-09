import {
  copyModalHostProps,
  ModalHostView,
  setStableModalHost,
  shareModalHostProps,
  useStableModalHost,
} from './stable-modal-host';

class FakeView implements ModalHostView {
  _dialogFragment?: unknown;
  viewController?: unknown;
  children: FakeView[] = [];
  fragmentsAtAdd: unknown[] = [];

  eachChildView(callback: (child: ModalHostView) => boolean): void {
    this.children.every((child) => callback(child) !== false);
  }

  _addView(view: ModalHostView): void {
    this.fragmentsAtAdd.push(view._dialogFragment);
    this.children.push(view as FakeView);
  }
}

function tree() {
  const outlet = new FakeView();
  const host = new FakeView();
  const label = new FakeView();
  outlet.children = [host];
  host.children = [label];
  return { outlet, host, label };
}

describe('stable modal host', () => {
  afterEach(() => setStableModalHost(false));

  it('is off until enabled', () => {
    expect(useStableModalHost()).toBe(false);
    setStableModalHost(true);
    expect(useStableModalHost()).toBe(true);
  });

  it('copies the outlet props onto every descendant', () => {
    const { outlet, host, label } = tree();
    outlet._dialogFragment = { kind: 'fragment' };
    outlet.viewController = { kind: 'controller' };

    copyModalHostProps(outlet, outlet);

    for (const view of [host, label]) {
      expect(view._dialogFragment).toBe(outlet._dialogFragment);
      expect(view.viewController).toBe(outlet.viewController);
    }
  });

  it('leaves descendants alone when the outlet has no host props', () => {
    const { outlet, label } = tree();
    const own = { kind: 'own' };
    label._dialogFragment = own;

    copyModalHostProps(outlet, outlet);

    expect(label._dialogFragment).toBe(own);
  });

  it('stamps views the component host gains later, before they are added', () => {
    const { outlet, host } = tree();
    outlet._dialogFragment = { kind: 'fragment' };
    shareModalHostProps(outlet, host);

    const replacement = new FakeView();
    host._addView(replacement);

    expect(host.fragmentsAtAdd).toEqual([outlet._dialogFragment]);
    expect(host.children).toContain(replacement);
  });

  it('patches a host only once', () => {
    const { outlet, host } = tree();
    shareModalHostProps(outlet, host);
    const patched = host._addView;
    shareModalHostProps(outlet, host);
    expect(host._addView).toBe(patched);
  });
});
