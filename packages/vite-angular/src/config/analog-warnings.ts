/**
 * Analog warnings that carry nothing actionable for a NativeScript app.
 * Matched with `includes`: Vite may wrap the text in ANSI colors.
 */
export function isAnalogNoise(message: string): boolean {
  // Analog's optimizer and router plugins never emit sourcemaps.
  if (
    message.includes('Sourcemap is likely to be incorrect') &&
    (message.includes('analogjs-router-optimization') || message.includes('@analogjs/vite-plugin-angular-optimizer'))
  ) {
    return true;
  }
  // Angular's HMR loader for each component (`<Component>_HmrLoad`) imports a URL built at runtime;
  // the device fetches it through the dev server, so Vite's import analysis has nothing to rewrite.
  if (message.includes('cannot be analyzed by Vite') && message.includes('ɵɵgetReplaceMetadataURL')) {
    return true;
  }
  // A decorated file outside Angular's TypeScript program (dynamically imported, or outside the
  // tsconfig `include`) is type-stripped by the TS fallback transform, so it still loads. Analog
  // warns once per such file on every cold start; a file that really needs to be in the program
  // shows up as Angular's own runtime errors, which are never suppressed.
  return (
    message.includes('@analogjs/vite-plugin-angular') &&
    message.includes('contains Angular decorators but is not in the TypeScript program')
  );
}
