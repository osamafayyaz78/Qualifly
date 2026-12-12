# Prototypes

Early working code, kept small until the real packages exist in week 1 of the build.

| File | What it is |
|---|---|
| `it-filter.js` | Title-based IT-only filter. `itTrack(title)` returns `{ track, core }` or `null`; `isIt(title, { includeAdjacent })` returns a boolean. Tested on 456 real job titles |
| `seed-companies.js` | First 35 company job boards with a confirmed public API, plus watch, skip and staffing lists |

Try the filter (Node 18+):

```bash
node --input-type=module -e "import { itTrack } from './prototypes/it-filter.js'; console.log(itTrack('Senior SRE, Managed Gateways'))"
# → { track: 'devops_sre', core: true }
```
