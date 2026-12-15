# Jyoti ERP performance and security review

## Measurements

These are service times from a workstation reading the production database with a warm connection. The baseline is one run. The updated figures are medians of three runs from the last pass. They exclude initial connection, authentication, browser transfer, hydration and rendering.

| Service | Baseline | Updated | Raw response bytes before → after |
| --- | ---: | ---: | ---: |
| Gateway | 3,401 ms | 75 ms | 1,662,945 → 9,952 |
| Accounts | 5,699 ms | 218 ms | 5,993,828 → 80,406 |
| Challan Management | 1,288 ms (intermediate) | 315 ms | 283,189 → 226,511 |
| Gateway challan entry | — | 155 ms | 62,532 |

Gateway and Accounts previously required 36 and 28 database calls. Each now uses one round trip for its data snapshot. Repeated company logos in historical records, full document payloads and unnecessary screens increased transfer costs. The application now requests only the active section. Historical PDFs still use saved snapshots. Gateway stock, commitments, customer count, outstanding and material value matched the full calculation.

Timing varies with network and database load. The last cold database connection took 922 ms. The full challan list still grows with history. Monitor Server-Timing on authorized requests and review pagination as volume grows. Singapore is configured for Vercel functions to match the database region.

## Security and operational changes

- Applied migration 018 and verified the client grants it targets were removed. The server retained access to both companies. Production checks used read-only business queries.
- Scope company selection to active user memberships and reduce data sent to staff. Use private responses, request-specific script nonces on authenticated pages, sanitized error references and same-origin checks.
- Unsaved challan forms now use tab session storage keyed by company and user. Old shared browser drafts are not imported or erased. Save work before closing the tab.
- Local verification covered a production build, type checking, 68 unit tests and six integration suites with disposable PostgreSQL. HTTP tests included company switching, role restrictions, nonce rotation, export access and stale tabs. A 100-line dispatch required the same 12 database calls as one line. Both invoice previews required seven calls.
- npm audit reported zero known advisories for the installed dependency tree. Browser checks used synthetic records. The review cannot rule out historical exposure or unknown defects. Authenticated production browser timings remain unmeasured.
