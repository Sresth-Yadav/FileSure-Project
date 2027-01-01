# Company story from filings

Turns a company's filings (JSON) into a plain-language story. No build step.

- `story.js`: cleans and checks the data (no DOM)
- `index.html`: layout and rendering
- `test.js`: run with `node test.js`

Run locally with `python3 -m http.server`, then open http://localhost:8000.
Opening `index.html` directly will not load the sample file.

## Assumptions
- The latest accounts filed for a year replace earlier ones.
- A revenue figure about 100× away from both neighbouring years is a wrong unit label. It is corrected and marked.
- Doubtful dates are flagged, never changed.
- Missing years are never estimated.
