// make sure you import mocha-config before @angular/core
import { Component, inject, NgModule, NO_ERRORS_SCHEMA, ViewContainerRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { View } from '@nativescript/core';
import { FrameService, ModalDialogParams, ModalDialogService, NativeScriptCommonModule, NSLocationStrategy, Outlet } from '@nativescript/angular';

import { FakeFrameService } from './ns-location-strategy.spec';
import { closeRemainingModals, isPresentingModally, waitUntil } from './test-utils.spec';

@Component({
  selector: 'modal-comp',
  template: `<Label text="this is modal component" (shownModally)="onShownModally()"></Label>`,
  imports: [NativeScriptCommonModule],
  schemas: [NO_ERRORS_SCHEMA],
})
export class ModalComponent {
  params = inject(ModalDialogParams);

  onShownModally() {
    const result = this.params.context;
    this.params.closeCallback(result);
  }
}

@Component({
  selector: 'fail-comp',
  providers: [ModalDialogService],
  template: `<Label text="This app is doomed"></Label>`,
  imports: [NativeScriptCommonModule],
  schemas: [NO_ERRORS_SCHEMA],
})
export class FailComponent {
  service = inject(ModalDialogService);
}

@Component({
  selector: 'sucess-comp',
  providers: [ModalDialogService],
  template: ` <GridLayout margin="20">
    <Label text="Modal dialogs"></Label>
  </GridLayout>`,
  imports: [NativeScriptCommonModule],
  schemas: [NO_ERRORS_SCHEMA],
})
export class SuccessComponent {
  service = inject(ModalDialogService);
  vcRef = inject(ViewContainerRef);
  locationStrategy = inject(NSLocationStrategy);
  fakeFrameService = inject(FrameService);
}

@NgModule({
  imports: [FailComponent, SuccessComponent, ModalComponent, NativeScriptCommonModule],
  exports: [FailComponent, SuccessComponent, ModalComponent],
  schemas: [NO_ERRORS_SCHEMA],
})
export class EntryComponentsTestModule {}

describe('modal-dialog', () => {
  // beforeEach(nsTestBedBeforeEach(
  //     [FailComponent, SuccessComponent],
  //     [{ provide: FrameService, useValue: new FakeFrameService() }, NSLocationStrategy],
  //     [],
  //     [ModalComponent]));
  beforeEach(() => {
    return TestBed.configureTestingModule({
      imports: [FailComponent, SuccessComponent, ModalComponent, NativeScriptCommonModule],
      providers: [{ provide: FrameService, useValue: new FakeFrameService() }, NSLocationStrategy],
    }).compileComponents();
  });
  //   beforeAll((done) => {
  //     // HACK: Wait for the navigations from the test runner app
  //     // Remove the setTimeout when test runner start tests on page.navigatedTo
  //     // setTimeout(() => done(), 1000);
  //     done()
  //   });

  afterEach(() => closeRemainingModals());

  async function createSuccessComponent(): Promise<SuccessComponent> {
    const fixture = TestBed.createComponent(SuccessComponent);
    await fixture.whenRenderingDone();
    const comp = fixture.componentRef.instance;
    const outlet = new Outlet('primary', null, 'primary', 0);
    outlet.frames.push(comp.vcRef.element.nativeElement.page.frame);
    comp.locationStrategy._getOutlets().push(outlet);
    comp.locationStrategy.pushState(null, 'test', '/test', null);
    return comp;
  }

  // `showModal` resolves when the modal starts closing; iOS can only present the next one once
  // the dismissal has finished.
  function whenDismissed(view: View): Promise<void> {
    return waitUntil(() => !isPresentingModally(view));
  }

  it('showModal does not throws when there is no viewContainer provided', async () => {
    const fixture = TestBed.createComponent(FailComponent);
    const service = <ModalDialogService>fixture.componentRef.instance.service;
    await fixture.whenRenderingDone();
    let result: Promise<unknown>;
    expect(() => (result = service.showModal(ModalComponent, {}))).not.toThrow();
    await result;
    await whenDismissed(fixture.nativeElement);
  });

  it('showModal succeeds when there is viewContainer provided', async () => {
    const comp = await createSuccessComponent();
    await comp.service.showModal(ModalComponent, { viewContainerRef: comp.vcRef });
    await whenDismissed(comp.vcRef.element.nativeElement);
  });

  it('showModal passes modal params and gets result when resolved', async () => {
    const context = { property: 'my context' };
    const comp = await createSuccessComponent();
    const result = await comp.service.showModal(ModalComponent, { viewContainerRef: comp.vcRef, context });
    expect(result).toEqual(context);
    await whenDismissed(comp.vcRef.element.nativeElement);
  });
});
