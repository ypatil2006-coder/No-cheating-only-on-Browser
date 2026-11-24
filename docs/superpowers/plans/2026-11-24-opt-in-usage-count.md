# Opt-in usage count plan

Goal: let the owner see approximate distinct installations that used snipping during the last 5 minutes, 24 hours, and 30 days.

Assumptions: participation is off by default; the owner will supply a hosted HTTPS URL before distribution; no screenshot, question, page URL, or Groq key is sent.

- [x] Add service tests and implement an event endpoint, opt-out deletion, and protected counts for all three windows. Acceptance: unique IDs count once, old IDs expire, deletion works, and stats require an admin token.
- [x] Add extension tests and wire consent, anonymous ID, and snip event. Acceptance: no request without explicit consent, one local ID per install, and disabling consent deletes it remotely.
- [x] Document setup and privacy accurately. Acceptance: README explains deployment, URL configuration, stats command, and counting limits.
- [x] Run all tests, syntax checks, and diff check. Acceptance: every command exits successfully.

The service URL remains blank until a host is chosen. The local test environment forbids opening a listening socket, so route behavior was exercised in memory. No Chrome renderer was available for a popup screenshot.
