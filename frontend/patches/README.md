# Patches

`patch-package` applies these to `node_modules` after every install (`postinstall`).

| Patch | What | Upstream |
|---|---|---|
| `comark+0.10.1.patch` | `security()` option `dataImageTypes`, so `parseComark` keeps SVG data images (OKB-263, OKB-833) | [comarkdown/comark#714](https://github.com/comarkdown/comark/issues/714), PR [#715](https://github.com/comarkdown/comark/pull/715); drop the patch when a comark release has the option |
