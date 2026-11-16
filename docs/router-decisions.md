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
- **Consequence to know:** this is not the aggregate router of the design (§4.2): the root router knows only the root stack. Composite URLs and events of other stacks are available on `NavigationManager.events`, not on the root router.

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

### D26. "The active stack" is the one that navigated or got an outlet most recently

> **Superseded by your 2026-11-16 decision** (design §3, "Layers and the active stack"): the active stack must be found by position, because navigating a background stack or tab must not make it active. This entry describes what the code does until that change lands.

- **What:** `NavigationManager.active` is that stack; when it is destroyed, the one before it becomes active again.
- **Why:** a `back()` that names no stack (the root-level `RouterExtensions.back()`, as in legacy) needs a target. You said applications and plugins should set the active tree themselves (Q9); this is only the default until that API exists.
- **Where:** `core/manager.ts`, `active` and `activated`.
- **To reverse:** replace the bookkeeping with an explicit `setActive` driven by tab views and presenters.

### D27. An outlet can detach from a stack that lives on

- **What:** `stack.detachOutlet(outlet)` makes operations queue up again; the next outlet that attaches is asked to create the current page anew.
- **Why:** the root outlet can be destroyed and recreated (root view reset) while the stack, its history and its router stay.
- **Where:** `core/stack.ts`, `detachOutlet`.
- **Consequence to know:** pages of covered entries held by the old outlet are gone with it; they are created again when returned to (D15).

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

- **What:** on Android the outlet listens to `activityBackPressed` and cancels it when `stack.canNativePop()` says no. Nothing is hooked on iOS.
- **Why:** it is the only place either platform currently offers to refuse a back before it happens (design §7.4, §11).
- **Where:** `page-stack-outlet.ts`, `onBackPressed`.
- **Not proven:** nothing has run on Android.

## Known gaps

- **A native transition that never completes stalls the stack's operation queue.** Nothing times out. Seen in tests when the frame was taken off screen mid-push.
- **`withComponentInputBinding` has no effect** with `PageStackOutlet` yet.
- **Legacy test flake, not caused by this work:** the first UI spec to run after launch can fail because the test runner's root frame is still navigating (`testingRootView()` does not wait for it). The new spec waits for the frame's navigation queue itself.
