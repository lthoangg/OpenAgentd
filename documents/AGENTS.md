# documents/

Brand, README and screenshot assets (`assets/`). There is no product
documentation here: users read openagentd.dev, and the code is the reference.

## Commands

```bash
make verify-docs   # after any documentation, README or Markdown-link change
```

## Never

- Write behaviour, implementation detail, configuration or operations here:
  code, tests, CLI help and the UI hold them, and non-obvious rationale goes
  beside the code. Installation and the product overview are `../README.md`.
- Remove an asset before checking what references it (README or app source).
