# Adaptive stealth readability

Goal: make the stealth answer overlay readable and usable on both light and dark pages.

- [x] Reproduce the dark-page failure with a test of the actual stealth theme values. Acceptance: the old black-on-transparent behavior fails the test.
- [x] Sample the page under the overlay and choose a translucent light or dark palette. Acceptance: nested dark and light backgrounds produce opposite palettes, including after drag.
- [x] Apply that palette to answer text, streaming/loading states, quick settings, and controls; update the options preview copy. Acceptance: no stealth-only hard-coded black controls remain.
- [x] Run the full test suite, syntax checks, and diff checks. Acceptance: all commands pass.

The options-page design detector still reports older findings outside this stealth control. The stealth card's contrast findings were addressed. Browser rendering was unavailable in this environment.
