# Web frontend

The Bun/Vite React app shared by browsers and both Tauri shells: strict
TypeScript, Tailwind, TanStack Router/Query and Zustand, with Bun, Happy DOM
and Testing Library for tests. Source rules: `src/AGENTS.md`; which folder
owns what: `src/ARCHITECTURE.md`.

## Commands

From `web/`:

```bash
bun install --frozen-lockfile
bun dev
bun run lint
bun run typecheck
bunx tsc -p tsconfig.test.json --noEmit
bun test --parallel
bun test --parallel src/__tests__/path/to/file.test.tsx
bun run build        # tsc build, Vite bundle, chunk-cycle guard
```

Before finishing, run `make verify-web` from the root; the root Makefile owns
the pre-merge contract, not `web/Makefile`.

## Never

- Add a file to the `fetch` exemption list in `.oxlintrc.json`: move the
  backend call into `src/api/`.
- Attach native access tokens to arbitrary remote URLs, or break same-origin
  `/api` desktop-token injection or the auth and base-URL behaviour of
  browser, desktop and remote mobile connections.
- Add a colour, spacing, type, radius, elevation or motion value before
  checking `src/styles/tokens.css` (palette, motion), `src/index.css` (theme,
  radius, spacing) and the existing primitives.
- Cite a design rule except by its heading, as `DESIGN.md → Motion`;
  `make verify-docs` fails on a name no chapter has.
- Bring shadcn, Base UI, CVA, clsx or tailwind-merge into the dependency-free
  primitives of `src/components/ui/`.
- Give a mobile drawer component-local touch handlers: gestures go through
  the shared edge-swipe controller.

## Gotchas

- `bun test` needs `--parallel` because `mock.module()` patches one registry
  for the whole process.
- Gate platform behaviour with `useIsMobile()` / `usePlatform()`. Build
  mobile-first, account for safe areas and desktop chrome, and give hover and
  right-click a touch equivalent.
- Use static ESM imports and the `@/` alias. Import a module directly when a
  barrel would close an import cycle.
