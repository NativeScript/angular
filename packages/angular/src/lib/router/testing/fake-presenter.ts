import { NativeOperation, StackEntry, StackPresenter } from '../core/model';
import { NavigationStack } from '../core/stack';

/** Stands in for a native frame: records what the router asked for and can act on its own like a user would. */
export class FakePresenter implements StackPresenter {
  /** Operations in the order the router started them. */
  readonly operations: NativeOperation[] = [];
  /** Entries the native side currently holds, bottom first. */
  readonly native: StackEntry[] = [];
  /** When true an operation stays in flight until {@link release} is called. */
  manual = false;

  private readonly inFlight: Array<() => void> = [];

  perform(operation: NativeOperation): void | Promise<void> {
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

  get kinds(): string[] {
    return this.operations.map((operation) => operation.kind);
  }

  /** A back gesture or back press on a platform that lets it be refused when it starts. */
  userBack(stack: NavigationStack): boolean {
    if (!stack.canNativePop()) {
      return false;
    }
    this.forcedBack(stack);
    return true;
  }

  /** A native removal that nobody was asked about. */
  forcedBack(stack: NavigationStack): void {
    const top = this.native.pop();
    if (top) {
      stack.nativeRemoved([top]);
    }
  }
}
