---
"@azx/ribo-cli": minor
---

`ribo schema init` gains `--max-retries <n>` (default 2; `0` removes the retry multiplier): a
failed call is retried with a repair request naming the problem, and the budget is shared — a
call's transport failures and, on a CLI backend, its non-conforming-reply shape attempts draw on
the same `1 + --max-retries` attempts rather than multiplying, so the default estimate is the one
the command priced before the flag existed. The estimate prices exactly that bound. When every
attempt fails, the message says how many attempts were made, names the last problems and, for a
large draft input, suggests fewer `--draft-from` samples. The CLI docs also state that
subscription backends report only list-rate upper bounds with no actual spend afterwards (and
what `--max-spend` therefore guards), and that one case is one job's folder of documents,
inspected with `ribo corpus text`.
