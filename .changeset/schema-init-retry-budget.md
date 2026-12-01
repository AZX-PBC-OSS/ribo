---
"@azx/ribo-cli": minor
---

`ribo schema init` gains `--max-retries <n>` (default 2; `0` removes the retry multiplier): a
non-conforming draft reply is retried with a repair request naming the reply's problems — on a
CLI backend the shape attempts follow the same flag, where one malformed reply previously ended
the run. The estimate prices the budget the run uses, so the bound stays an upper bound. When
every attempt fails, the message says how many attempts were made, names the last problems and,
for a large draft input, suggests fewer `--draft-from` samples. The CLI docs also state that
subscription backends report only list-rate upper bounds with no actual spend afterwards (and
what `--max-spend` therefore guards), and that one case is one job's folder of documents,
inspected with `ribo corpus text`.
