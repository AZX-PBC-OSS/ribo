---
"@azx/ribo-chat-openai": minor
---

`openAiChat`'s `apiKey` is now optional: when it is absent (or empty) the transport sends no
`Authorization` header at all — for a keyless endpoint such as a local loopback model server —
while a configured key keeps the bearer header exactly as before.
