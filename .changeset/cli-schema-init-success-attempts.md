---
"@azx/ribo-cli": minor
---

`ribo schema init` prints one stderr diagnostic on success stating how many transport attempts the draft used and how many replies were rejected along the way — shape rejections and semantic repairs alike — and, with one attempt and nothing rejected, says the draft conformed on the first attempt. Rejected replies are still saved verbatim only when the run fails.
