import { Component, Directive, inject, NO_ERRORS_SCHEMA, ViewContainerRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  FrameService,
  ModalDialogParams,
  ModalDialogService,
  NativeDialogService,
  NativeScriptCommonModule,
  NSLocationStrategy,
  Outlet,
} from '@nativescript/angular';
import { firstValueFrom } from 'rxjs';

import { FakeFrameService } from './ns-location-strategy.spec';
import { closeRemainingModals, isPresentingModally, waitUntil } from './test-utils.spec';

interface ForestNode {
  children: ForestNode[];
  component: { instance: object; name: string } | null;
  directives: { instance: object; name: string }[];
  tagName: string;
}

function forest(): ForestNode[] {
  return (globalThis as unknown as { ng: { getComponentForest(): ForestNode[] } }).ng.getComponentForest();
}

function find(nodes: ForestNode[], instance: object): ForestNode | undefined {
  for (const node of nodes) {
    if (node.component?.instance === instance) {
      return node;
    }
    const found = find(node.children, instance);
    if (found) {
      return found;
    }
  }
  return undefined;
}

@Directive({ selector: '[forestMarker]' })
class ForestMarkerDirective {}

@Component({
  selector: 'forest-child',
  template: `<Label text="child"></Label>`,
  schemas: [NO_ERRORS_SCHEMA],
})
class ForestChildComponent {}

@Component({
  selector: 'forest-modal',
  template: `<GridLayout (shownModally)="shown()"><Label text="modal"></Label></GridLayout>`,
  schemas: [NO_ERRORS_SCHEMA],
})
class ForestModalComponent {
  params = inject(ModalDialogParams);
  static shown: (instance: ForestModalComponent) => void;
  shown() {
    ForestModalComponent.shown(this);
  }
}

@Component({
  template: `<StackLayout>
    <Label forestMarker text="marked"></Label>
    @if (true) {
      <forest-child></forest-child>
    }
  </StackLayout>`,
  imports: [ForestChildComponent, ForestMarkerDirective],
  providers: [ModalDialogService],
  schemas: [NO_ERRORS_SCHEMA],
})
class ForestParentComponent {
  dialog = inject(NativeDialogService);
  modal = inject(ModalDialogService);
  locationStrategy = inject(NSLocationStrategy);
  vcRef = inject(ViewContainerRef);
}

describe('ng.getComponentForest', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      imports: [ForestParentComponent, NativeScriptCommonModule],
      providers: [{ provide: FrameService, useValue: new FakeFrameService() }, NSLocationStrategy],
    }).compileComponents(),
  );

  afterEach(() => closeRemainingModals());

  it('lists components with their directives and child components', () => {
    const fixture = TestBed.createComponent(ForestParentComponent);
    fixture.detectChanges();

    const node = find(forest(), fixture.componentInstance);
    expect(node.component.name).toBe('ForestParentComponent');

    const marker = node.children.find((child) => !child.component);
    expect(marker.tagName).toBe('Label');
    expect(marker.directives.map((d) => d.name)).toEqual(['ForestMarkerDirective']);

    const child = node.children.find((c) => c.component);
    expect(child.component.name).toBe('ForestChildComponent');
    expect(child.children).toEqual([]);
  });

  it('lists components shown in a dialog', async () => {
    const fixture = TestBed.createComponent(ForestParentComponent);
    fixture.detectChanges();
    const host = fixture.componentInstance;

    const ref = host.dialog.open(ForestChildComponent, { viewContainerRef: host.vcRef });
    await firstValueFrom(ref.afterOpened());

    expect(find(forest(), ref.componentInstance)?.component.name).toBe('ForestChildComponent');

    const closed = firstValueFrom(ref.afterClosed());
    ref.close();
    await closed;
  }, 10000);

  it('lists the component of a modal presenting its first native view', async () => {
    const fixture = TestBed.createComponent(ForestParentComponent);
    fixture.detectChanges();
    await fixture.whenRenderingDone();
    const host = fixture.componentInstance;

    const outlet = new Outlet('primary', null, 'primary', 0);
    outlet.frames.push(host.vcRef.element.nativeElement.page.frame);
    host.locationStrategy._getOutlets().push(outlet);
    host.locationStrategy.pushState(null, 'test', '/test', null);

    const shown = new Promise<ForestModalComponent>((resolve) => (ForestModalComponent.shown = resolve));
    const result = host.modal.showModal(ForestModalComponent, { viewContainerRef: host.vcRef });
    const instance = await shown;

    const modal = find(forest(), instance);
    expect(modal.children.length).toBe(0);
    expect(modal.tagName).not.toBe('GridLayout');

    instance.params.closeCallback();
    await result;
    await waitUntil(() => !isPresentingModally(host.vcRef.element.nativeElement));
  }, 10000);
});
