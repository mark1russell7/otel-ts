/**
 * The setup of each test file of this package. It holds two rules of the UI tests in happy-dom:
 *
 * - An icon of @grafana/ui does not load over the network. The answer of its fetch came at a random time, and it
 *   started new React work.
 * - A test file unmounts each of its React roots. A root that stays can start work after vitest removed happy-dom, and
 *   the run then fails with "window is not defined", with all tests green.
 *
 * React gives each commit of a root to the hook of its developer tools, so this file sees each root of a test.
 */
import { afterAll } from "vitest";

/** The part of a React root that tells if the root still has a tree */
interface FiberRoot {
  readonly containerInfo: unknown;
  readonly current: { readonly child: unknown };
}

/** The hook that react-dom looks for when it loads */
interface DevToolsHook {
  readonly supportsFiber: true;
  readonly inject: () => number;
  readonly onCommitFiberRoot: (id: number, root: FiberRoot) => void;
  readonly onCommitFiberUnmount: () => void;
}

const roots = new Set<FiberRoot>();

/** This function gives the count of the React roots of this test file that still have a tree. */
export const openRoots = (): number => [...roots].filter((root) => root.current.child !== null).length;

/** This function gives an answer 404 to the fetch of an icon, and sends each other fetch to `real`. */
export const withoutIcons =
  (real: typeof fetch): typeof fetch =>
  (input, init) =>
    /\.svg(\?|$)/.test(input instanceof Request ? input.url : String(input)) ? Promise.resolve(new Response("", { status: 404 })) : real(input, init);

if (typeof window !== "undefined") {
  const hook: DevToolsHook = { supportsFiber: true, inject: () => 1, onCommitFiberRoot: (_, root) => void roots.add(root), onCommitFiberUnmount: () => {} };
  Object.assign(globalThis, { __REACT_DEVTOOLS_GLOBAL_HOOK__: hook });
  globalThis.fetch = withoutIcons(globalThis.fetch);
  afterAll(() => {
    const open = openRoots();
    if (open > 0) throw new Error(`The test file ends with ${open} open React root(s). Unmount each root at the end of its test, inside act().`);
  });
}
