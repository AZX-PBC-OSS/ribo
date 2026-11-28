---
"@azx/ribo-cli": minor
---

`ribo corpus propose` accepts `--max-retries <n>`, the transport retry budget per call: the
estimate prices what the run uses, so the bound stays an upper bound (default unchanged at 2, so
the default estimate is identical; `--max-retries 0` removes the retry multiplier, and an
over-ceiling refusal names that setting with the bound it would give). The spend docs state
plainly that `--max-spend` is a ceiling per invocation, so a budget across several commands is
the sum of their printed bounds.
