---
"@azx/ribo-transcriber-ondevice": patch
---

On-device transcription works after a page reload again. A model that was already downloaded failed to
load in a fresh worker with "both local and remote models are disabled", even though `capability()`
reported `ready`; it only worked after another `prime()`. Cached models now load without one, and
transcribing still never downloads: a file missing from the cache fails with a message that says to
call `prime()`.
