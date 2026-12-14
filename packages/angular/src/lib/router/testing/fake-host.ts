import { ComponentRef } from '@angular/core';
import { ActivatedRoute, Data } from '@angular/router';
import { NativeOperation, StackEntry, StackOutletHost } from '../core/model';
import { NavigationStack } from '../core/stack';

export interface FakeComponentRef {
  readonly label: string;
  readonly instance: object;
  destroyed: boolean;
  destroy(): void;
}

/**
 * Stands in for a stack outlet on a native frame. It keeps no views: it records what the router
 * asked of it, in order, so specs can tell a page that was kept alive from one that was destroyed
 * and created again, and it can act on its own like a user would.
 */
export class FakeHost implements StackOutletHost {
  stack!: NavigationStack;

  /** What the router asked of the outlet. */
  readonly log: string[] = [];
  /** Operations that changed the native side, in the order the router started them. */
  readonly operations: NativeOperation[] = [];
  /** Operations that found the native side already where they wanted it. */
  readonly skipped: NativeOperation[] = [];
  /** Entries the native side currently holds, bottom first. */
  readonly native: StackEntry[] = [];
  /** The component created for each entry. */
  readonly pages = new Map<StackEntry, FakeComponentRef>();
  /** When true an operation stays in flight until {@link release} is called. */
  manual = false;
  /** Called when a page has been created, the way a page's own template would create nested outlets. */
  created: ((entry: StackEntry) => void) | null = null;
  /** Makes the next activation throw, before or after the component exists. */
  failNextActivation: false | 'before-create' | 'after-create' = false;

  private ref: FakeComponentRef | null = null;
  private route: ActivatedRoute | null = null;
  private readonly inFlight: Array<() => void> = [];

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

  get kinds(): string[] {
    return this.operations.map((operation) => operation.kind);
  }

  activateWith(route: ActivatedRoute): void {
    const failure = this.failNextActivation;
    this.failNextActivation = false;
    if (failure === 'before-create') {
      throw new Error('activation failed');
    }
    const entry = this.stack.activatingIn(this);
    if (!entry) {
      throw new Error('The stack did not say which entry is being activated');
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
    this.pages.set(entry, this.ref);
    this.log.push(`create:${label}`);
    this.created?.(entry);
    if (failure === 'after-create') {
      throw new Error('activation failed');
    }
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

  perform(operation: NativeOperation): void | Promise<void> {
    if (operation.kind === 'pop' && this.native[this.native.length - 1] === operation.to) {
      this.skipped.push(operation);
      return;
    }
    this.operations.push(operation);
    if (operation.kind !== 'push') {
      for (const entry of operation.removed) {
        const index = this.native.indexOf(entry);
        if (index >= 0) {
          this.native.splice(index, 1);
        }
      }
    }
    if (operation.kind !== 'pop') {
      this.native.push(operation.entry);
    }
    if (this.manual) {
      return new Promise<void>((resolve) => this.inFlight.push(resolve));
    }
  }

  /** Finishes the oldest operation that is still in flight. */
  release(): void {
    this.inFlight.shift()?.();
  }

  /** A back gesture or back press on a platform that lets it be refused when it starts. */
  userBack(): boolean {
    if (!this.stack.canNativePop(this)) {
      return false;
    }
    this.forcedBack();
    return true;
  }

  /** A native removal that nobody was asked about. */
  forcedBack(): void {
    const top = this.native.pop();
    if (top) {
      this.stack.nativeRemoved([top]);
    }
  }
}
