# documents/

The public feature catalogue (`docs/`) and brand, README and screenshot
assets (`assets/`). Product documentation is small on purpose.

## Commands

```bash
make verify-docs   # after any documentation, README or Markdown-link change
```

## Never

- Write behaviour, implementation detail, configuration or operations here:
  code, tests, CLI help and the UI hold them, and non-obvious rationale goes
  beside the code. Installation and the product overview are `../README.md`.
- Remove an asset before checking what references it (README or app source).
