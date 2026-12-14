# NativeScript Router — decisions taken during implementation

Choices made while implementing `docs/router-design.md` that you did not make yourself. Each entry says what was chosen, why, where it lives, and what to change to reverse it. Decisions you made are recorded in the design doc (§12), not here.

Newest entries are at the bottom of each section.

## Core (`packages/angular/src/lib/router/core`)

### D1. Internals are read from the application's root router

- **What:** the unexported classes a stack needs (`NavigationTransitions`, the state managers, `RouterConfigLoader`) are taken from the router the root injector resolves for `Router`, not from a throwaway router.
- **Why:** constructing a stock router re-binds the root-level navigation services. A throwaway one would leave a root router that is already in use unable to navigate.
- **Where:** `core/internals.ts`, `recoverRouterInternals`.
- **To reverse:** only matters if a stock root router must never be created. See D12 for the case where the root `Router` token is ours.

### D2. A page is the first route with a component on the primary chain

- **What:** a navigation is "the same page" when that route, and the component-less routes above it, keep their route config, parameters and URL segments. Anything else is a new page.
- **Why:** you decided boundaries are discovered at runtime (Q3). Until outlets report which route they render, the route tree is the only information available, and for a stack outlet at the root of its stack the two agree.
- **Where:** `core/leaving.ts`, `pagePath` and `samePage`.
- **To reverse:** have the stack outlet report the route it renders and compare that instead.
- **Consequence to know:** a shell route that hosts the stack outlet would make every child navigation an in-place step. That layout needs child stacks.

### D3. A page navigation shares nothing with the previous page, root route included

- **What:** when the page changes, the new router state reuses no `ActivatedRoute`, not even the root one. When the page stays, routes are reused as on the web.
- **Why:** it lets an entry be restored on back by pointing the router at its saved state, with no need to rewrite route objects that a later page has since changed. Reusing the root is the precondition for reusing anything below it, so it is all or nothing.
- **Where:** `core/stack-router.ts`, `StackReuseStrategy`.
- **To reverse:** reuse the root and, on back, push the saved snapshot back into the shared routes. That needs more upstream internals (the route subjects).
- **Consequence to know:** an `ActivatedRoute` injected at the application root does not follow navigations.

### D4. A reload of the URL already shown adds no back step

- **What:** `onSameUrlNavigation: 'reload'` re-runs the navigation on the page shown and replaces the current step.
- **Why:** undoing such a step would navigate to the URL already shown, which the stock pipeline skips, so `back()` would be stuck. It also matches the web, where a reload replaces the history entry.
- **Where:** `core/stack.ts`, `finish`.
- **To reverse:** make `back()` skip steps whose URL equals the one before them.

### D5. `clearHistory` always creates a new page

- **What:** a navigation with `clearHistory` is never treated as staying on the page, even when the destination is the same page.
- **Why:** otherwise it would become an in-place step and clear nothing.
- **Where:** `core/stack.ts`, `onRouterEvent` (the `RoutesRecognized` branch).
- **To reverse:** keep the page and drop only the entries underneath it.

### D6. Undoing an in-place step is an ordinary navigation

- **What:** `back()` on an entry with more than one step navigates to the previous step's URL through the stock pipeline, so guards and resolvers run and it can be refused.
- **Why:** you said an in-place navigation "is a route and should be treated as one"; nothing native is involved, so there is no reason to bypass the pipeline.
- **Where:** `core/stack.ts`, `back`.
- **To reverse:** keep a saved state per step and restore it like a page.

### D7. A navigation cut off by a native back reports `Aborted`

- **What:** the cancellation code is `NavigationCancellationCode.Aborted`, not `SupersededByNewNavigation`.
- **Why:** the stack stops it through the public `Navigation.abort()`, and that is the code upstream reports for it.
- **Where:** `core/stack.ts`, `interrupt`.
- **To reverse:** would need to cancel through upstream internals instead of the public API.

### D8. Navigations the stack performs itself take ids from the router's own counter

- **What:** going back and following a native removal emit `NavigationStart`/`NavigationEnd` with the next id of that stack's router.
- **Why:** ids stay unique and increasing within a stack, which is what listeners written for the web assume.
- **Where:** `core/internals.ts`, `nextNavigationId`.
- **Consequence to know:** ids are unique per stack only. Events of different stacks can carry the same id.

### D9. Which guards and resolvers run on a forward navigation is upstream's call

- **What:** a route the destination shares with the current entry, with unchanged parameters, is neither asked nor resolved again, although the new page gets route instances of its own.
- **Why:** it is what the stock pipeline does and what web code expects; the first sketch ("everything runs for a new entry") only existed because the vendored pipeline made it easy.
- **Where:** nothing to point at: it is the stock pipeline.
- **To reverse:** set `runGuardsAndResolvers: 'always'` on the routes concerned.

### D10. `Location.back()` goes back in the stack; nothing else on `Location` does anything

- **What:** each stack has its own `Location`. `path()` answers with the stack's URL, `back()` calls the stack's `back()`, and `go`, `replaceState`, `forward` and `historyGo` are ignored.
- **Why:** the stock pipeline asks `Location` what is shown to decide whether a navigation changes the URL, and application code commonly calls `location.back()`. The stack's entries are the history, so there is nothing to write.
- **Where:** `core/stack-router.ts`, `StackLocationStrategy`.
- **To reverse:** implement `historyGo` on top of `back()` if code relies on it.

### D11. A rejected first navigation of a stack that cannot be empty is an error event, not a rejected promise

- **What:** the navigation resolves `false` like any guard rejection; afterwards the stack logs an error and emits `NavigationError`.
- **Why:** applications and `initialNavigation()` call the stock router directly, and the stock router has already resolved the promise. You said this case should "likely throw or leave a white screen"; an event plus a console error is the closest that does not require replacing the router's promise.
- **Where:** `core/stack.ts`, `reportEmpty`.
- **To reverse:** wrap `navigateByUrl`/`navigate` in `StackRouter` and reject there.

### D12. With the new provider, the root `Router` is the root stack's router, and internals come from a throwaway router

- **What:** `inject(Router)` at the root returns the router of the root stack (created on first use from the root route config). Because that token is now ours, the unexported classes are read from a stock router built in a scratch injector and destroyed straight away.
- **Why:** it makes everything `provideRouter` wires to `Router` (initial navigation, features, the root `ActivatedRoute`) apply to the root stack without reimplementing it. Reading the internals from the `Router` token (D1) would recurse into creating the root stack.
- **Where:** `core/provide.ts`; `core/internals.ts`, `probeRouterInternals`.
- **Consequence to know:** this is not the full aggregate router of the design (§4.2): it navigates the root stack (and, through named outlets, the stacks it shows, D42). Since D53 its `events` carry every stack's events.

### D13. Native operations describe a state to reach

- **What:** a presenter must treat an operation whose result the native side already shows as done.
- **Why:** after `back()` commits, the pop waits in the queue behind operations still animating. If the user swipes back first, performing the queued pop literally would remove a second page.
- **Where:** `core/model.ts`, `StackPresenter`.

### D14. A failed activation is undone completely

- **What:** if creating the new page throws, whatever it got to create is destroyed and the previous page is shown again: re-attached if it was only covered, created again if the navigation (a replace or a reset) had already destroyed it.
- **Why:** the stock router goes back to the previous state on its own; without this the outlet would be left showing nothing, or a half-built page.
- **Where:** `core/stack.ts`, `undoCommit` and `show`.
- **Consequence to know:** after a failed reset, entries underneath the previous page that the reset had already destroyed are recreated lazily, when returned to.

### D15. An entry with no live page gets one when it is returned to

- **What:** an entry that was covered before the stack had an outlet has nothing to re-attach, so its page is created at that point.
- **Why:** navigations can commit before the outlet exists (initial navigation during bootstrap).
- **Where:** `core/stack.ts`, `show` and `activate`.

### D16. A stack's outlet is its primary outlet

- **What:** inside a stack, routes are primary. The stack's name selects which route set it gets; it is not an outlet name inside the stack's own router.
- **Why:** each stack has its own router and outlet tree, so there is nothing for the name to disambiguate there.
- **Where:** `core/stack.ts`, `attachOutlet`.

### D25. Where a named stack gets its routes

- **What:** a stack named `x` shows the routes registered with `provideRouteSet('x', routes)`; if there are none, the top-level routes of the root config declared with `outlet: 'x'`. Inside the stack those routes are primary.
- **Why:** you said route sets should come from both places (Q7). Registered sets win so that a set can be moved out of the root config without the two adding up.
- **Where:** `core/manager.ts`, `routesFor`; `core/provide.ts`, `provideRouteSet`.
- **Consequence to know:** routes declared with `outlet: 'x'` in the root config are still seen by the root stack's own router as named-outlet routes. Nothing renders them there.

### D26. Layers, the active stack, and selection

- **What (yours, design §3):** layers are ordered and the active stack is found by position.
- **What I chose within that:**
  - a stack created without a hosting entry is a layer and goes on top of the others; `bringToFront` and `sendToBack` are the only things that reorder;
  - when a page shows several embedded stacks and none was selected with `manager.select`, the one created first counts as selected;
  - `manager.find(name)` returns the stack of that name that navigated or got an outlet most recently, on screen or not (your Q2 answer), for code that has to reach a stack it is not inside of, such as scenario C8.
- **Where:** `core/manager.ts` (`layers`, `active`, `select`, `bringToFront`, `sendToBack`, `find`).
- **Wired since (D49, D50):** tab views drive `select`; nothing calls the reordering methods yet (root-layout overlays have to).

### D36. A back that names no stack bubbles

- **What:** `manager.back()` starts at the active stack and, if it has nothing to undo, goes to the stack hosting it, and so on. A stack's own `back()` does not bubble.
- **Why:** design §7.5. Bubbling out of a tab pops the page that hosts the tabs, which destroys them; code that holds a specific stack should not trigger that by accident.
- **Where:** `core/manager.ts`, `back`. `RouterExtensions.back()` without `relativeTo`, outside a page, uses it.
- **Since D51:** it stops at the root of the top layer; it never closes a dialog or reaches the layers under it. Leaving the app from the window's root is the platform's job.

### D37. An entry owns the stacks embedded in its page

- **What:** when an entry leaves its stack by any path (back, replace, reset, native removal of one or several pages, the stack being destroyed), the stacks embedded in its page are destroyed by the core itself.
- **Why:** your rule that the router must never be out of sync with native. It no longer depends on Angular getting around to destroying the page's components.
- **Where:** `core/stack.ts`, `discard`.
- **Related:** an entry knows its stack from the moment it is created (`StackEntry.stack`), because a page's template creates its nested outlets while the page is still being activated, before the entry is part of the history.

### D39. `isActive` follows the stack when it goes back

- **What:** the stack's router overrides the public `lastSuccessfulNavigation` signal so that it reflects navigations the stack performed itself.
- **Why:** upstream's `isActive`, and with it `routerLinkActive`, reads the current URL from there. Without it a link stayed inactive after going back to its page.
- **Where:** `core/stack-router.ts`.

### D27. An outlet can detach from a stack that lives on

- **What:** `stack.detachOutlet(outlet)` makes operations queue up again; the next outlet that attaches is asked to create the current page anew.
- **Why:** the root outlet can be destroyed and recreated (root view reset) while the stack, its history and its router stay.
- **Where:** `core/stack.ts`, `detachOutlet`.
- **Consequence to know:** pages of covered entries held by the old outlet are gone with it; they are created again when returned to (D15).

### D42. A parent routes its child stacks through named outlets

- **What (your rule, 2026-11-18):** a stack's router only ever sees the primary outlets of a URL. Named outlets are cut out before its pipeline runs and handed to the stacks they name; the parent never holds their state, and outlets a URL leaves out keep whatever they show. So, with `feed` and `side` shown in the page, `/home/(feed:post/3)` navigates `feed` and leaves `side` alone, and the composite URL afterwards is `/home/(feed~s2:post/3//side~s3:…)`.
- **What I chose within that:**
  - a part written below a segment goes to the stacks embedded in the page; a part written at the root of the root stack's URL can also go to a named layer (outlets in the app component, as the tabs template has them);
  - `name~id` picks one instance; a bare name, or an id that no longer exists, picks the most recently used stack of that name (your Q2);
  - a navigation that stays on the current page fails, and moves nothing, if a part names a stack the page does not show (your rule);
  - a navigation to a new page leaves its parts with that page, and each stack takes its part instead of its `initialUrl` when its outlet appears. A part naming a stack that never appears is left unused, silently;
  - query parameters and the fragment stay with the stack that navigates.
- **Where:** `core/outlets.ts` (split and compose), `core/stack-router.ts` (`StackUrlHandlingStrategy`, `navigateByUrl`, `url`), `core/stack.ts` (`start`, `forwardNow`, `forwardPending`, `targetOf`), `core/manager.ts` (`takeRootPart`).

### D43. A configured redirect that adds named outlets is recognized by the parent, then trimmed

- **What:** a `redirectTo` such as `/(homeTab:home//browseTab:browse)` (the legacy tabs template) produces named outlets inside the parent's own recognition. Their routes are removed from the recognized state before guards run, and the parts are handed on like any other.
- **Consequence to know:** for those routes, `canMatch` guards and lazy loading run during the parent's recognition as well; `canActivate`, resolvers and activation run only in the child. Their routes also have to be in the parent's config, which is where legacy apps already have them.
- **Where:** `core/stack.ts` (`RoutesRecognized`), `core/internals.ts` (`dropNamedOutlets`).

### D44. Where a named child stack finds its routes

- **What:** first the routes declared with `outlet: name` among the children (or lazily loaded children) of the routes of the page it is shown in, deepest first — where Angular, and legacy apps, put them; then `provideRouteSet(name, …)`; then top-level routes of the root config with `outlet: name` (D25). Angular's and legacy's empty-outlet stand-in components are dropped from those routes, so no extra page or frame is created for a component-less outlet route.
- **Where:** `core/manager.ts` (`routesFor`, `routesInPage`), `core/outlets.ts` (`outletRoutes`), `page-stack-outlet.ts` (`withoutEmptyOutlets`).

### D45. The composite URL

- **What:** `router.url` of a stack includes, as named outlets keyed `name~id`, the stacks embedded in its current page; the root stack's also includes the named layers. Unnamed layers (a modal whose outlet has `[routes]`) are not included.
- **Consequence to know:** stack ids are a counter (`s1`, `s2`, …), unique for the run but not stable across launches. A URL saved from one run addresses stacks by name only in the next.
- **Where:** `core/stack.ts` (`urlTree`), `core/stack-router.ts` (`url`).

## NativeScript layer (`packages/angular/src/lib/router`, outside `core/`)

Proven on an iOS simulator by `apps/nativescript-demo-ng/src/tests/experimental-router.spec.ts` unless an entry says otherwise.

### D17. Names and where things are exported

- **What:** the provider is `provideExperimentalNativeScriptRouter(routes, ...features)`. The outlet directive is `PageStackOutlet`, with the same selector as legacy (`page-router-outlet`), so a template does not change; a component imports one directive or the other. Both, plus `NavigationManager`, `NavigationStack`, `StackEntry` and a few types, are exported from the main entry point and marked `@experimental`.
- **Why:** you asked for an experimental provider next to the legacy one. Distinct class names avoid colliding with legacy's exports in the same entry point.
- **Where:** `router/index.ts`, `router/provide.ts`, `router/page-stack-outlet.ts`.
- **To reverse:** rename, or move to a secondary entry point (`@nativescript/angular/router`) where the legacy names could be reused.

### D18. A native back is detected by comparing the frame with the stack after every transition

- **What:** after each `navigatedTo` of the frame, entries whose page the frame once held and no longer holds are reported to the stack as removed natively.
- **Why:** it needs no "is this pop mine" flag (a pop the router asked for finds nothing to report, because the stack has already dropped the entry), it also covers iOS's long-press "pop several pages", and the frame's back stack is not yet updated when a page's own `navigatedFrom` fires.
- **Where:** `page-stack-outlet.ts`, `onFrameNavigatedTo`.

### D19. A page is destroyed when the frame no longer holds it, not when the router lets go of it

- **What:** on a router-initiated back the stack deactivates the page before the native pop runs. The outlet keeps the component alive until the transition is over. If the navigation that deactivated it then fails, the same component is put back instead of a new one being created.
- **Why:** destroying immediately blanks the page while it animates away.
- **Where:** `page-stack-outlet.ts`, `deactivate`, `activateWith` (the `leaving` set).
- **Consequence to know:** `<router-outlet>`s nested inside a page are still emptied immediately by the stock code, and a page whose destruction is deferred outlives the injector of route-level `providers`.

### D20. How replace, reset and pop map to the frame

- **What:** reset is `navigate` with `clearHistory`. Replace uses `frame.replacePage` only when the page the frame shows belongs to an entry that has left the stack; otherwise it navigates. Pop is `frame.goBack(entry)`; when the destination page was never in the frame (see D15) it is put in place with `replacePage`.
- **Why:** with quick successive navigations the entry being replaced may never have reached the frame, and replacing blindly would remove a page that has to stay.
- **Where:** `page-stack-outlet.ts`, `navigateTo`, `goBackTo`, `showsRemovedEntry`.

### D21. Operations for entries that have no page, or have already left the stack, do nothing

- **What:** such a push, replace or reset resolves without touching the frame.
- **Why:** they are entries committed before the outlet existed, or dropped again before their turn in the queue.
- **Consequence to know:** pages committed before the outlet existed and then covered are not in the frame's back stack, so there is no native back gesture to them until they are returned to through the router.

### D22. A page's transition comes from the navigation that created it

- **What:** `animated` and `transition` are read from the first step of the entry, not its latest one.
- **Why:** later navigations that stay on the page should not change how the page itself animates.
- **Where:** `page-stack-outlet.ts`, `navigationEntry`.

### D23. What a page can inject

- **What:** `Page`, `Frame`, `ActivatedRoute`, legacy's `PageRoute`, `ChildrenOutletContexts`, `PageService`, and new: `Router` (the stack's router), `NavigationStack` and `StackEntry`.
- **Where:** `page-stack-outlet.ts`, `activateWith`.

### D24. Android back press asks the stack; iOS has no equivalent yet

- **What:** on Android the outlet listens to `activityBackPressed` and cancels it when `stack.canNativePop(outlet)` says no for the frame it shows. Nothing is hooked on iOS.
- **Why:** it is the only place either platform currently offers to refuse a back before it happens (design §7.4, §11).
- **Where:** `android-back-press.ts` (D60; was the outlet's `onBackPressed`).
- **Proven:** on an Android 15 (API 35) emulator, with real back key presses: a press pops the stack and the router follows; a synchronous `canDeactivate` returning false refuses it and nothing native happens.

### D38. How an outlet knows whether its stack is embedded or a layer

- **What:** an outlet inside a page creates a stack embedded in that page's entry. If a dialog sits between the outlet and that page, the stack is the dialog's own layer instead. The outlet tells by comparing the dialog it can inject (`NativeDialogRef` or legacy's `ModalDialogParams`) with the one its hosting stack was created under.
- **Why:** a dialog opened from a page still sees that page's injector, so "is there a hosting page" alone would make every modal look like a tab.
- **Where:** `page-stack-outlet.ts`, `ngOnInit` (`presentedBy`).
- **Consequence to know:** an overlay shown by other means (a root layout) from inside a page is classified as embedded in that page. It needs an explicit input, which does not exist yet. Outlets that are in neither a page nor a dialog join the window's layer (D50).

### D46. A stack under another layer counts as off screen

- **What:** operations on a stack whose layer is covered by another layer (a modal) are handed to the frame without animation and not waited for, as for a frame that is not loaded (D34).
- **Why:** on iOS a frame under a modal does not finish a transition until the modal is gone, so the stack's queue waited out the ten-second watchdog (D33) for every such navigation.
- **Where:** `page-stack-outlet.ts`, `offScreen`; `core/manager.ts`, `isCovered`.

### D40. Android back inside a dialog goes back in the dialog's stack first

- **What:** when a back press comes from a dialog and the stack shown in it can go back, the outlet cancels the press and pops that stack. Only at the stack's root does the press close the dialog.
- **Why:** on Android 13 and later `@nativescript/core` dismisses the whole dialog on back without asking the frames inside it. Popping first is design §7.5.
- **Where:** `android-back-press.ts`: the dialog's layer is the top one, so its stacks are the target (D60).
- **Proven:** API 35. Read, not run, for APIs below 33.
- **Not done:** a `canDeactivate` refusal at the dialog stack's root does not stop the dialog from closing.

### D41. Android back never goes to a frame that is not on screen

- **What:** `@nativescript/core` picks the "topmost" frame for a back press, and a frame becomes topmost when it is navigated, even while its page is covered (scenario C8). When core's pick is a frame that is not loaded, the outlet cancels the press and sends the back to the innermost frame on screen that can go back, asking that frame's stack first.
- **Why:** without it the press did nothing visible after navigating a covered stack.
- **Where:** replaced by D60: the target comes from the router's position, so a covered frame is never picked.
- **Proven:** API 35.

### D28. Every `page-router-outlet` is one stack

- **What:** an outlet shows the root stack when it is not inside a page of another stack, the root stack has no outlet yet, and it has neither `[routes]` nor a name. Any other outlet creates a stack of its own, from `[routes]` or, for a named outlet, from `provideRouteSet(name, …)` / root routes declared with `outlet: name` (D25), and navigates it to `[initialUrl]` (default `''`). That stack is destroyed with the outlet; the root stack is only detached. The exception is an unnamed outlet without routes inside a page, which is a frame of the page's stack (D56).
- **Why:** it makes modals, tabs and nested frames the same thing — an independent stack with its own router — which is what the design asks for, without the URL partitioning that has not been designed in detail yet.
- **Where:** `page-stack-outlet.ts`, `ngOnInit` and `ngOnDestroy`.
- **Proven:** modal with its own stack, navigating the root underneath it, a named child outlet (device).

### D29. A parent router does not route its child stacks

- **What:** legacy URLs such as `/home/(feed:x)` and `navigate([{ outlets: { feed: […] } }])` issued on the parent do not move a child stack. A child is navigated through its own router: `inject(Router)` or `inject(RouterExtensions)` inside one of its pages, or `relativeTo` one of its routes.
- **Why:** forwarding from the parent is the "partitioning" of design §5, which is not built.
- **What a legacy app has to change:** a nested outlet needs a name (with routes declared as `outlet: 'name'` at the top level of the root config, or registered with `provideRouteSet`) or `[routes]`, plus an `initialUrl`; navigations aimed at it have to go through the child's router.
- **To reverse:** implement the forwarding (design §5, "Recognition across stack boundaries").

### D30. `RouterExtensions` keeps its token and its API, on stacks

- **What:** under the experimental provider the legacy `RouterExtensions` token resolves to a replacement. Inside a page it is bound to that page's stack. `navigate` goes to the stack of `relativeTo`, else the bound stack, else the root. `back`, `canGoBack`, `backToPreviousPage` and `canGoBackToPreviousPage` apply to the stack of `relativeTo`, else the bound stack, else the active one (D26). The `outlets` option of `back()` is ignored with a development warning. `back()` and `backToPreviousPage()` return the promise of the navigation. `locationStrategy` is an inert stand-in (D31).
- **Why:** existing application code and legacy's `nsRouterLink` inject this class; keeping the token means they work unchanged.
- **Where:** `router-extensions.ts`; provided in `provide.ts` and per page in `page-stack-outlet.ts`.
- **Proven:** `navigate` with `clearHistory`, `back`, `canGoBack`, back from inside a modal page, `nsRouterLink` (device).

### D31. The legacy location strategy is replaced by a stand-in that does nothing

- **What:** `NSLocationStrategy` is injected by the dialog services, which call its modal-depth methods. Under the experimental provider that token resolves to an object whose `_beginModalNavigation` and `_closeModalNavigation` are no-ops.
- **Why:** those services cannot be changed without affecting the legacy router, and the depth bookkeeping has no meaning when a modal's outlet simply has its own stack.
- **Where:** `inert-location-strategy.ts`.
- **Consequence to know:** application code that reaches into `NSLocationStrategy` for anything else gets `undefined`.

### D32. Component input binding reuses legacy's binder; its options are not taken over

- **What:** `withComponentInputBinding()` is detected the way legacy detects it and legacy's binder is provided with default options.
- **Where:** `provide.ts`; the outlet binds in `activateWith`/`attach` and unbinds in `deactivate`/`detach`.
- **To reverse:** use `provideComponentInputBinding(options)` next to the provider when options are needed.

### D33. A native transition gets ten seconds

- **What:** if a page the frame was asked to show has not reported `navigatedTo` after 10 s **while the frame is on screen**, the outlet logs a development warning and lets the stack's queue continue. The clock is stopped while the frame is not loaded. A transition that lands late is still recognised.
- **Why:** nothing else recovers a queue whose transition never completes. Ten seconds is roughly thirty times a stock transition and above any custom one.
- **Where:** `page-stack-outlet.ts`, `TRANSITION_TIMEOUT_MS`.

### D34. Operations on a stack that is not on screen are applied later, without animation

- **What:** when the outlet's frame is not loaded (its page is covered), a push, replace or pop is handed to the frame without animation and counted as done at once; the frame applies it, in order, when it is loaded again.
- **Why:** it is what makes scenario C8 work ("accept and go to user"), and `@nativescript/core` already holds navigations requested on an unloaded frame.
- **Where:** `page-stack-outlet.ts` (`behind` and the navigation entry it builds).
- **Consequence to know:** `stack.whenSettled()` for such a stack resolves before the frame has applied anything.
- **Proven:** one navigation, push-push-back, and push-then-replace while covered (device, iOS).

### D35. Child stacks may stay empty

- **What:** a child stack is created without the "cannot be empty" rule (D11), so a rejected first navigation is an ordinary cancellation.
- **To reverse:** pass `required` when the outlet creates the stack.

### D47. On Android, an outlet runs its frame's pending page transaction before it goes away

- **What:** in `ngOnDestroy`, if the page the frame is navigating to has not been added yet, the outlet runs the pending fragment transaction through the manager the fragment is in.
- **Why:** works around the core crash listed under known gaps, for frames the router owns.
- **Where:** `page-stack-outlet.ts`, `runPendingFragmentTransaction`. Touches core's private `_executingContext`.
- **To reverse:** delete it once core fixes `Frame._tearDownUI`.

## Your answers still to act on

- **Undoing an in-place step (D6) still runs the stock pipeline.** The frame plan proposed restoring steps from their saved state as pages are. I kept D6 because it rests on your earlier call that an in-place navigation "is a route and should be treated as one", and steps involve nothing native. Native back in a frame pops pages, which are restored synchronously. Say if you want steps restored without the pipeline too.

- **`clearHistory` (2026-11-18):** to be decided later; your expectation is "fully navigate, then drop the history of the frame; if the navigation fails, the stack is not cleared". That is what happens today (D14), except that the page shown before is destroyed during activation and recreated if activation fails.

### D49. A layer can show several stacks; a dialog is one layer

- **What:** a layer is an object (`Layer`) holding the stacks shown directly in it, not inside a page. All the outlets of one dialog share its layer (tabs in a modal), and outlets in neither a page nor a dialog join the window's layer next to the root stack (tabs in the app component, as the legacy tabs template has them). A layer's current stack is its selected one, else the first that has an outlet.
- **Why:** with one layer per stack, three tabs in the app component were three layers, and the last one created was always "on top".
- **Where:** `core/manager.ts` (`Layer`, `createLayer`, `layerOf`, `layers`, `active`); `page-stack-outlet.ts` (`layer`).
- **API change:** `manager.layers` now returns `Layer` objects; `bringToFront`/`sendToBack` take a layer or a stack.

### D50. Tab views select the stack of their selected item

- **What:** an outlet inside an item of a tab view calls `manager.select` for its stack whenever that item is selected. "Tab view" is anything with a numeric `selectedIndex`, an `items` array whose entry (or its `view`/`content`) contains the outlet, and a `selectedIndexChanged` event: core's `TabView` and the community bottom navigation and tabs.
- **Why:** you said the app or plugins decide what is selected (Q9); this covers the containers apps already use without asking each to integrate. Anything else calls `NavigationManager.select` itself.
- **Where:** `page-stack-outlet.ts`, `followSelection`.
- **Consequence to know:** the container is found when the outlet's frame is first loaded, so a tab whose content never loads is never selected through it.

### D51. Every open dialog is a layer; a back never closes one

- **What (your answers, 2026-11-18):** a back that names no stack does nothing once the modal on top has nothing to go back to: closing stays the app's and the platform's job (not every modal can be closed, not every modal has navigation). Every dialog opened through `NativeDialogService` or the legacy `ModalDialogService` is a layer for as long as it is open, with or without outlets, so a back never reaches the stacks under it and those stacks count as covered (D46).
- **What I chose within that:** the services create the layer when the dialog opens and remove it when it closes or fails to open, and give it to the dialog's outlets through `DIALOG_LAYER`. A layer created this way stays until it is removed, even with no stacks; one a stack creates for itself goes with its last stack. A dialog opened by other means (core `showModal` directly) is unknown to the router, unless it contains an outlet, which then gives it a layer that lives as long as its stacks.
- **Where:** `core/manager.ts` (`createLayer`, `removeLayer`, `DIALOG_LAYER`, `back`); `cdk/dialog/dialog-services.ts`; `legacy/directives/dialogs.ts`; `page-stack-outlet.ts` (`layer`).
- **Replaces:** the first version closed a dialog at the root of its stacks.

### D52. The navigation context guards can inject

- **What (your Q6 answer, shape mine):** `inject(NavigationContext).current` inside a guard gives the stack, a trigger (`forward` for navigations through the router, `back` for the router going back, including undoing a step that stayed on the page, `native-back` for the platform asking at the start of a back press or gesture) and whether only a synchronous answer counts. Outside a guard run it is `null`.
- **Where:** `core/context.ts`; set by `core/stack.ts` around the stock pipeline, `leaveTop` and `canNativePop`.
- **Consequence to know:** the stock pipeline's other guards (`canActivate`, resolvers) of a forward navigation see `forward` too; there is no distinction per guard kind.

### D53. The root `Router` reports the events of every stack

- **What (your Q1 answer):** `Router.events` at the root of the application emits the events of every stack, as they happen; a stack's own router (inside its pages) emits only its own.
- **Consequence to know:** navigation ids are per stack (D8), so two events with the same id can come from different stacks. Stock code that waits for "the next navigation to end" on the root router (`afterNextNavigation`, used for the pending-task tracking behind `ApplicationRef.whenStable`) can be released by another stack's navigation.
- **Where:** `core/stack-router.ts` (`everything`, `ownEvents`), `core/manager.ts` (`root`).

### D54. A component can provide the routes of the outlets in its template

- **What (your call, 2026-12-09):** `provideStackRoutes(routes)` in a component's `providers` (a modal, a page that hosts tabs), or in the injector a dialog is opened with, gives the outlets below it their routes. An outlet's routes come from, in order: `[routes]`, the nearest `provideStackRoutes`, then the name-based lookup (D44). Each outlet hides the token from the injectors of the pages it shows, so an outlet inside one of those pages does not inherit them.
- **Opening a routed modal without writing a host component** is not a separate API: open a component that only contains a `page-router-outlet`, with a custom injector that provides the routes.
- **Where:** `core/provide.ts` (`STACK_ROUTES`, `provideStackRoutes`); `page-stack-outlet.ts`.
- **Consequence to know:** these route sets have no name unless the outlet has one, so a parent cannot address them through the URL (D42). They are navigated by their own router, `RouterExtensions` in their pages, or `relativeTo` one of their routes.

### D55. Per-outlet options for the stacks a URL addresses

- **What (from your example, 2026-12-09):** `navigate(['/home', { outlets: { tab1: ['welcome'] } }])` is one call: the parent navigates to the page, and on a new page `tab1` starts directly at `welcome`, each stack running its own guards once. Options for an addressed stack go in `outletExtras`, keyed by the outlet as written or by stack name: `{ outletExtras: { tab1: { clearHistory: true } } }`.
- **Where:** `core/model.ts` (`StackNavigationExtras.outletExtras`), `core/outlets.ts` (`withOutletExtras`), `core/stack.ts`.
- **Consequence to know:** named outlets stay separate stacks with their own routers, so the events show one navigation per stack.

### D56. A frame inside a page belongs to the page's stack

- **What (your call, 2026-12-09):** an unnamed `page-router-outlet` in a page's template is a frame of the same stack, not a stack of its own. One router navigates every frame of a stack: a navigation changes the page of the shallowest frame whose page differs (same routes, same URL and parameters), and only that frame gets a native operation. A change below the page of a frame that shows no frame inside it (a plain `router-outlet`) stays an in-place step of that page, with no second navigation: the plain outlet registers with the router like any outlet.
- **Going back:** `back()` undoes the last step of the innermost page, else pops the innermost frame that has a page to go back to, asking that page's `canDeactivate` guards. A native back in a frame is followed synchronously, as in the stack's own frame. A page that leaves its frame takes the frames inside it, their pages and the stacks they declare with it.
- **What I chose within that:**
  - Absolute URLs from a page inside a frame resolve from the root of the stack (your answer): `navigateByUrl('/other')` from `/shell/b/1` pushes `/other` on the stack's own frame.
  - A frame cannot show nothing: a navigation that leaves a frame without a page (`/shell/b/1` to `/shell`) replaces the page that shows the frame.
  - A frame that is created again while its page stays (an `*ngIf` around the outlet) starts from the page it showed last; the pages it held before are dropped, since the native frame they were in is gone.
  - Stacks declared by a page inside a frame take the parts of the URL that name them, like stacks of any page (D42); the part may be left with the page whose frame changed or with one around it.
- **Where:** `core/stack.ts` (`planFor`, `attachChildFrame`, `detachChildFrame`, `chain`, `activatingIn`, `entriesIn`, `canNativePop(outlet)`), `core/model.ts` (`StackEntry.children`, `frameHost`, `depth`, `leaf`), `core/leaving.ts` (`pagePaths`); `page-stack-outlet.ts` (`ngOnInit`: an unnamed outlet without routes in a page, with no dialog in between, attaches as a frame of the page's stack).
- **API change:** `StackEntry.url`/`state`/`snapshot` are those of the page the user sees below the entry (its `leaf`), which is the state of the whole stack while the entry is current. `stack.entries` is still the stack's own frame; `entry.children` is the frame inside an entry's page.

### D57. A route is kept only when its URL and parameters are the same

- **What:** a navigation keeps a component only when its route matches the same URL with the same parameters, and is not part of the page being replaced. Every other route gets a new component.
- **Why:** pages that share route instances cannot both be shown again later from their saved state. With frames, two pages of a frame would otherwise share the routes around them in a way the restore could not undo.
- **Consequence to know:** a parameter change below a page in a plain `router-outlet` (`/shell/item/1` to `/shell/item/2`) creates a new component instead of emitting on `paramMap`, unlike the stock default. Query parameter and fragment changes still keep the component.
- **Where:** `core/stack-router.ts` (`StackReuseStrategy`).

### D58. `clearHistory` resets the frame the navigation lands in

- **What:** with frames, `clearHistory` makes the destination the only page of the frame whose page the navigation changes. When nothing changes, it is the innermost frame. With `[login, shell(a, b)]`, `navigate(['/shell/a'], { clearHistory: true })` leaves `[login, shell(a)]`; `navigate(['/other'], { clearHistory: true })` leaves `[other]`.
- **Open:** you deferred `clearHistory` semantics (see "Your answers still to act on"). This is the reading that keeps it per frame, like `outletExtras` keeps it per stack (D55); clearing every frame from the stack's own down is the alternative.
- **Where:** `core/stack.ts` (`planFor`, `onCommitted`).

### D59. Showing a saved state again restores the routes it shares

- **What:** the stock router moves a route it keeps for a new state to that state: `parent`, `children`, `pathFromRoot`, `snapshot`. When the stack shows a saved state again without the pipeline (going back), it moves those routes back and tells their observers (`queryParams`, `fragment`, `params`, `url`, `data`) of what changed, as the stock router does when it commits.
- **Where:** `core/internals.ts` (`linkRouterState`), called by `core/stack.ts` (`show`).
- **Consequence to know:** this relies on `_routerState`, `_futureSnapshot` and `_root`; a version that changes them fails loudly when a state is restored.
- **Also fixed with it:** stored subtrees are re-attached outermost first. The stock code stores a page's descendants separately before the page itself, and re-attaching them first left a nested component detached after going back, with or without frames.

### D60. The router decides where Android's back button goes

- **What (your call, 2026-12-14):** one handler, installed by `provideExperimentalNativeScriptRouter`, takes `activityBackPressed` from core. The press goes to the innermost frame with a page to go back to, from the active stack (top layer, selected tab, frames inside pages) outwards through the stacks hosting it, never past the top layer. It asks that stack's `canDeactivate` guards synchronously, then goes back natively, so the transition and the stack follow the same path as any native back. With nothing to go back to in the top layer, the press is left to the platform: a dialog closes, the app goes to the background.
- **Why:** core picks `Frame.topmost()`, the frame that navigated last. It knows nothing of tabs, layers or frames inside pages: after going back to a page with a frame inside it, the press went to the outer frame, and after navigating a covered stack, to a hidden one (D41).
- **Where:** `android-back-press.ts`; `core/manager.ts` (`nativeBackTarget`), `core/stack.ts` (`nativeBackFrame`).
- **Consequence to know:** a press in a dialog the router does not show (core's `showModal` used directly) is still core's to handle.

## Known gaps

- **iOS: going back to a page that is presenting a modal, while the modal is open, leaves the root frame stuck.** A bug in `@nativescript/core` (`ui/page/index.ios`), still present on core `main`. `viewWillDisappear` records `_presentedViewController` whenever the page has a presented controller, meant for "this page disappears because it presented something". When the page instead disappears because the frame pushes another page over it while its modal is up, the flag is recorded anyway; when the frame later goes back to it, `viewDidAppear` sees the flag and skips `setCurrent` and the frame's queue, so the back never completes and every later navigation of that frame queues behind it. Fix proposed upstream in NativeScript/NativeScript#11648. The outlet has no clean way around it; the device spec for it is pending on iOS until that is released.
- **A named child stack cannot be routed with the parent's absolute URLs from inside one of its own pages.** `inject(Router)` there is the child's router, which does not know `/home`. Use the parent's router (`stack.parent.router`) or `relativeTo` a route of the parent. Frames inside pages (D56) share the stack's router, so this does not apply to them.
- **In-place steps a page takes before the frame inside it registers** cannot be undone by `back()` once the frame exists; the frame starts from the state shown then. An outlet registers during the first change detection of its page, so this only happens if something navigates in between.
- **`Frame.topmost()` can be a hidden frame.** `@nativescript/core` moves a frame to the top of its frame stack when it is navigated, even while unloaded, so after navigating a covered child stack (C8) the "topmost" frame is that hidden one. The router's Android back press does not use it (D60); anything else that falls back to `Frame.topmost()` is affected, including the dialog services.
- **Android: a frame removed from the view tree before its first page's fragment transaction runs crashes the app** (`No view found for id … for fragment …`). A bug in `@nativescript/core`: `Frame._navigateCore` commits the page fragment asynchronously into the frame's own view, and teardown detaches that view without running or cancelling the pending transaction. It shows when a dialog containing a frame is closed right after it opened, router or not. The outlet works around it for its own frames by running the pending transaction in `ngOnDestroy` (D47); a plain `<Frame>` in a dialog still crashes. Fix proposed upstream in NativeScript/NativeScript#11649; D47 can go once it is released.
- **Android below API 33, predictive back, and activity recreation** (rotation, process death) have not been run.
- **An outlet re-attached to a stack that outlived its previous outlet** recreates pages whose components the old outlet destroyed; untested.
- **Legacy test flake, not caused by this work:** the first UI spec to run after launch can fail because the test runner's root frame is still navigating (`testingRootView()` does not wait for it). The new specs wait for the frame's navigation queue themselves.
