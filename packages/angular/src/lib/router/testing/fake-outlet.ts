import { ComponentRef } from '@angular/core';
import { ActivatedRoute, Data, RouterOutletContract } from '@angular/router';

export interface FakeComponentRef {
  readonly label: string;
  readonly instance: object;
  destroyed: boolean;
  destroy(): void;
}

/**
 * An outlet that keeps no views: it records what the router asked of it, in order, so specs can
 * tell a component that was kept alive from one that was destroyed and created again.
 */
export class FakeOutlet implements RouterOutletContract {
  readonly log: string[] = [];
  /** Makes the next activation throw, as a component constructor that fails would. */
  failNextActivation = false;

  private ref: FakeComponentRef | null = null;
  private route: ActivatedRoute | null = null;

  get isActivated(): boolean {
    return this.ref !== null;
  }

  get component(): object | null {
    return this.ref?.instance ?? null;
  }

  get activatedRoute(): ActivatedRoute | null {
    return this.route;
  }

  get activatedRouteData(): Data {
    return this.route?.snapshot.data ?? {};
  }

  get current(): FakeComponentRef | null {
    return this.ref;
  }

  activateWith(route: ActivatedRoute): void {
    if (this.failNextActivation) {
      this.failNextActivation = false;
      throw new Error('activation failed');
    }
    const label = route.snapshot.url.map((segment) => segment.path).join('/');
    const log = this.log;
    this.route = route;
    this.ref = {
      label,
      instance: {},
      destroyed: false,
      destroy() {
        this.destroyed = true;
        log.push(`destroy:${label}`);
      },
    };
    this.log.push(`create:${label}`);
  }

  deactivate(): void {
    const ref = this.ref;
    this.ref = null;
    this.route = null;
    ref?.destroy();
  }

  detach(): ComponentRef<unknown> {
    const ref = this.ref;
    if (!ref) {
      throw new Error('Nothing to detach');
    }
    this.ref = null;
    this.route = null;
    this.log.push(`detach:${ref.label}`);
    return ref as unknown as ComponentRef<unknown>;
  }

  attach(ref: ComponentRef<unknown>, route: ActivatedRoute): void {
    this.ref = ref as unknown as FakeComponentRef;
    this.route = route;
    this.log.push(`attach:${this.ref.label}`);
  }
}
