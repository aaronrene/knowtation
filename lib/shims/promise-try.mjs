/**
 * PDF.js (via unpdf) uses Promise.try (ES2024). Node 24 implements it, so this shim is a no-op on current CI and the bundled runtime. It remains for any runtime that still lacks Promise.try.
 * The standard signature is `Promise.try(fn, ...args)` and invokes `fn` with `args` (e.g. worker
 * `Promise.try(handler, e.data)`). A no-arg `fn => resolve(fn())` polyfill breaks PDF import in CI.
 * @see https://github.com/tc39/proposal-promise-try
 */
if (typeof Promise.try !== 'function') {
  Promise.try = (fn, ...args) => {
    try {
      return Promise.resolve(fn.call(undefined, ...args));
    } catch (e) {
      return Promise.reject(e);
    }
  };
}
