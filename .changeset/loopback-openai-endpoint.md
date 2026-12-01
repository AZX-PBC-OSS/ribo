---
"@azx/ribo-cli": minor
---

The `openai-compatible` backend runs against a loopback endpoint without a credential: when the
resolved `OPENAI_BASE_URL` host is loopback (`localhost`, `127.0.0.0/8` or `::1`), a missing
`OPENAI_API_KEY` is no longer a refusal, and the client sends no `Authorization` header at all;
any other host still requires the key as before. One shared endpoint resolution serves both the
eval command and the authoring commands, so the two cannot drift. A loopback run's spend
estimate keeps its upper bound (still priced on the backend's reference row, so `--max-spend`
behaves as before) but states that the endpoint is local, that the price stands in for an
unmetered server, and that the real fee is likely zero. The CLI docs gain a Local endpoint
section (also shipped in the tarball).
