import {
  AfterViewInit,
  Component,
  ElementRef,
  inject,
  NO_ERRORS_SCHEMA,
  Renderer2,
  TemplateRef,
  ViewChild,
  ViewContainerRef,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  FrameService,
  NativeDialogRef,
  NativeDialogService,
  NativeScriptCommonModule,
  NSLocationStrategy,
} from '@nativescript/angular';
import { Frame, GridLayout, isIOS, Label, LayoutBase, Page, View } from '@nativescript/core';
import { firstValueFrom } from 'rxjs';

import { FakeFrameService } from './ns-location-strategy.spec';
import { closeRemainingModals, isPresentingModally, topRootModalView, waitUntil } from './test-utils.spec';

@Component({
  selector: 'dialog-content-comp',
  template: `<GridLayout><Label text="dialog content"></Label></GridLayout>`,
  imports: [NativeScriptCommonModule],
  schemas: [NO_ERRORS_SCHEMA],
})
export class DialogContentComponent {
  ref = inject(NativeDialogRef<DialogContentComponent>);
}

@Component({
  selector: 'modal-events-dialog-comp',
  template: `<GridLayout
    (showingModally)="events.push('showingModally')"
    (shownModally)="events.push('shownModally')"
  ></GridLayout>`,
  imports: [NativeScriptCommonModule],
  schemas: [NO_ERRORS_SCHEMA],
})
export class ModalEventsDialogComponent {
  events: string[] = [];
  host: LayoutBase = inject(ElementRef).nativeElement;
  renderer = inject(Renderer2);

  /** Swaps the content root the way Angular HMR rebuilds a component's view in place. */
  replaceRoot(): View {
    const next = new GridLayout();
    this.renderer.removeChild(this.host, this.host.getChildAt(0));
    this.renderer.appendChild(this.host, next);
    return next;
  }
}

@Component({
  selector: 'sized-dialog-comp',
  template: `<GridLayout width="200" height="300"></GridLayout>`,
  imports: [NativeScriptCommonModule],
  schemas: [NO_ERRORS_SCHEMA],
})
export class SizedDialogComponent {}

@Component({
  selector: 'frame-dialog-comp',
  template: `<Frame #frame></Frame>`,
  imports: [NativeScriptCommonModule],
  schemas: [NO_ERRORS_SCHEMA],
})
export class FrameDialogComponent implements AfterViewInit {
  @ViewChild('frame', { static: true }) frame: ElementRef<Frame>;
  label = new Label();

  ngAfterViewInit() {
    this.label.text = 'frame dialog content';
    this.frame.nativeElement.navigate({
      create: () => {
        const page = new Page();
        page.content = this.label;
        return page;
      },
      animated: false,
    });
  }
}

@Component({
  selector: 'dialog-host-comp',
  template: `<GridLayout>
    <Label text="dialog host"></Label>
    <ng-template #dialogTemplate><Label text="template dialog content"></Label></ng-template>
    <ng-template #contextTemplate let-data let-extra="extra"><Label [text]="data + ':' + extra"></Label></ng-template>
  </GridLayout>`,
  imports: [NativeScriptCommonModule],
  schemas: [NO_ERRORS_SCHEMA],
})
export class DialogHostComponent {
  dialog = inject(NativeDialogService);
  vcRef = inject(ViewContainerRef);
  @ViewChild('dialogTemplate', { static: true }) dialogTemplate: TemplateRef<unknown>;
  @ViewChild('contextTemplate', { static: true }) contextTemplate: TemplateRef<unknown>;
}

describe('native-dialog', () => {
  beforeEach(() => {
    return TestBed.configureTestingModule({
      imports: [
        DialogHostComponent,
        DialogContentComponent,
        ModalEventsDialogComponent,
        SizedDialogComponent,
        FrameDialogComponent,
        NativeScriptCommonModule,
      ],
      providers: [{ provide: FrameService, useValue: new FakeFrameService() }, NSLocationStrategy],
    }).compileComponents();
  });

  afterEach(() => closeRemainingModals());

  async function createHost(): Promise<DialogHostComponent> {
    const fixture = TestBed.createComponent(DialogHostComponent);
    fixture.detectChanges();
    await fixture.whenRenderingDone();
    return fixture.componentRef.instance;
  }

  it('afterOpened emits once the modal is fully presented', async () => {
    const host = await createHost();
    const ref = host.dialog.open(DialogContentComponent, { viewContainerRef: host.vcRef });
    await firstValueFrom(ref.afterOpened());
    const closed = firstValueFrom(ref.afterClosed());
    ref.close();
    await closed;
  }, 10000);

  it('afterClosed emits only after the native dismissal completes, so a new dialog can open immediately', async () => {
    const host = await createHost();
    const hostView: View = host.vcRef.element.nativeElement;

    const firstRef = host.dialog.open(DialogContentComponent, { viewContainerRef: host.vcRef });
    await firstValueFrom(firstRef.afterOpened());

    const events: string[] = [];
    firstRef.beforeClosed().subscribe(() => events.push('beforeClosed'));
    firstRef.afterClosed().subscribe(() => events.push('afterClosed'));

    const closed = firstValueFrom(firstRef.afterClosed());
    firstRef.close('first result');
    expect(await closed).toEqual('first result');
    expect(events).toEqual(['beforeClosed', 'afterClosed']);
    // On iOS a premature afterClosed would leave the parent still presenting the old
    // view controller, which is what makes the next showModal fail.
    expect(isPresentingModally(hostView)).toBe(false);

    const secondRef = host.dialog.open(DialogContentComponent, { viewContainerRef: host.vcRef });
    await firstValueFrom(secondRef.afterOpened());
    const secondClosed = firstValueFrom(secondRef.afterClosed());
    secondRef.close();
    await secondClosed;
  }, 15000);

  it('afterClosed emits when a component dialog is dismissed natively', async () => {
    const host = await createHost();
    const ref = host.dialog.open(DialogContentComponent, { viewContainerRef: host.vcRef });
    await firstValueFrom(ref.afterOpened());

    const closed = firstValueFrom(ref.afterClosed());
    // Dismiss through core, like the user swiping down or pressing back.
    topRootModalView().closeModal();
    await closed;
  }, 10000);

  it('afterClosed emits when a template dialog is dismissed natively', async () => {
    const host = await createHost();
    const ref = host.dialog.open(host.dialogTemplate, { viewContainerRef: host.vcRef });
    await firstValueFrom(ref.afterOpened());

    const closed = firstValueFrom(ref.afterClosed());
    topRootModalView().closeModal();
    await closed;
  }, 10000);

  it('raises showingModally and shownModally on the content root', async () => {
    const host = await createHost();
    const ref = host.dialog.open(ModalEventsDialogComponent, { viewContainerRef: host.vcRef });
    await firstValueFrom(ref.afterOpened());
    expect(ref.componentInstance.events).toEqual(['showingModally', 'shownModally']);

    const closed = firstValueFrom(ref.afterClosed());
    ref.close();
    await closed;
  }, 10000);

  it('stays presented and closable after the content root is replaced', async () => {
    const host = await createHost();
    const ref = host.dialog.open(ModalEventsDialogComponent, { viewContainerRef: host.vcRef });
    await firstValueFrom(ref.afterOpened());
    const presented = topRootModalView();

    const next = ref.componentInstance.replaceRoot();
    expect(next.isLoaded).toBe(true);
    expect(topRootModalView()).toBe(presented);
    expect(ref['_nativeModalRef'].modalViewRef.firstNativeLikeView).toBe(next);

    const closed = firstValueFrom(ref.afterClosed());
    ref.close();
    await closed;
  }, 10000);

  it('sizes the presented view from the content root', async () => {
    const host = await createHost();
    const ref = host.dialog.open(SizedDialogComponent, { viewContainerRef: host.vcRef });
    await firstValueFrom(ref.afterOpened());
    const presented = topRootModalView();
    expect(presented.width).toBe(200);
    expect(presented.height).toBe(300);
    if (isIOS) {
      const size = presented.viewController.preferredContentSize;
      expect([size.width, size.height]).toEqual([200, 300]);
    }

    const closed = firstValueFrom(ref.afterClosed());
    ref.close();
    await closed;
  }, 10000);

  it('lays out a dialog whose content root is a Frame', async () => {
    const host = await createHost();
    const ref = host.dialog.open(FrameDialogComponent, { viewContainerRef: host.vcRef });
    await firstValueFrom(ref.afterOpened());
    const label = ref.componentInstance.label;
    await waitUntil(() => label.isLoaded && label.getActualSize().height > 0);

    const closed = firstValueFrom(ref.afterClosed());
    ref.close();
    await closed;
  }, 10000);

  it('presents the view returned by the host option', async () => {
    const host = await createHost();
    const page = new Page();
    const ref = host.dialog.open(ModalEventsDialogComponent, { viewContainerRef: host.vcRef, host: () => page });
    await firstValueFrom(ref.afterOpened());
    expect(topRootModalView()).toBe(page);
    expect(ref.componentInstance.events).toEqual(['showingModally', 'shownModally']);

    const closed = firstValueFrom(ref.afterClosed());
    ref.close();
    await closed;
  }, 10000);

  it('keeps the size of a host that sets its own', async () => {
    const host = await createHost();
    const ref = host.dialog.open(SizedDialogComponent, {
      viewContainerRef: host.vcRef,
      host: () => {
        const layout = new GridLayout();
        layout.width = 250;
        layout.height = 250;
        return layout;
      },
    });
    await firstValueFrom(ref.afterOpened());
    const presented = topRootModalView();
    expect([presented.width, presented.height]).toEqual([250, 250]);
    if (isIOS) {
      const size = presented.viewController.preferredContentSize;
      expect([size.width, size.height]).toEqual([250, 250]);
    }

    const closed = firstValueFrom(ref.afterClosed());
    ref.close();
    await closed;
  }, 10000);

  it('exposes componentRef for component dialogs and null for template dialogs', async () => {
    const host = await createHost();
    const componentDialog = host.dialog.open(DialogContentComponent, { viewContainerRef: host.vcRef });
    await firstValueFrom(componentDialog.afterOpened());
    expect(componentDialog.componentRef.instance).toBe(componentDialog.componentInstance);
    let closed = firstValueFrom(componentDialog.afterClosed());
    componentDialog.close();
    await closed;

    const templateDialog = host.dialog.open(host.dialogTemplate, { viewContainerRef: host.vcRef });
    await firstValueFrom(templateDialog.afterOpened());
    expect(templateDialog.componentRef).toBeNull();
    closed = firstValueFrom(templateDialog.afterClosed());
    templateDialog.close();
    await closed;
  }, 15000);

  it('exposes the config the dialog was opened with', async () => {
    const host = await createHost();
    const data = { id: 1 };
    const ref = host.dialog.open(DialogContentComponent, { viewContainerRef: host.vcRef, data });
    await firstValueFrom(ref.afterOpened());
    expect(ref.config.data).toBe(data);
    expect(ref.config.viewContainerRef).toBe(host.vcRef);
    const closed = firstValueFrom(ref.afterClosed());
    ref.close();
    await closed;
  }, 10000);

  it('merges templateContext into the template context', async () => {
    const host = await createHost();
    const ref = host.dialog.open(host.contextTemplate, {
      viewContainerRef: host.vcRef,
      data: 'data',
      templateContext: () => ({ extra: 'extra' }),
    });
    await firstValueFrom(ref.afterOpened());
    const label = (topRootModalView() as LayoutBase).getChildAt(0) as Label;
    expect(label.text).toBe('data:extra');

    const closed = firstValueFrom(ref.afterClosed());
    ref.close();
    await closed;
  }, 10000);
});
