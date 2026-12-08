# ADR-0007: Where per-recipient messages are rendered

- Status: accepted — option B (ticket D10, 2026-12-08); option A re-measured in the phase 14 load test
- Date: 2026-12-02

## Context

Each message has per-recipient parts: unsubscribe URL + `List-Unsubscribe` header, open-pixel URL, click-tracking URLs, `X-EMS-ID`, `Message-ID`, optional first-name personalization. Kumo's inject API can render these itself (builder content + per-recipient `substitutions`, Jinja-style templating) or accept a fully built RFC 822 message per request.

## Options

- **A — Kumo renders.** One inject request per batch (≤100 recipients): shared `html_body`/`text_body` with placeholders, per-recipient `substitutions`.
  - Fewer, larger HTTP requests; less CPU on the app host.
  - Mailcraft HTML must be escaped so any literal `{{ … }}` / `{% … %}` in it is not executed by Kumo's template engine. Header rendering and MIME structure are controlled by Kumo, so header tests (phase 9 of EMS-PLAN) test Kumo's output.
- **B — EMS renders.** The EMS builds each full MIME message; one inject request per recipient, many in parallel over keep-alive.
  - All message logic in one testable place; no template-injection surface; MTA-agnostic.
  - About 100× more HTTP requests (300k/day ≈ 21/s over 4 h; 83/s for the 1 h target), well within Kumo's injection rate but more app-host CPU.

## Proposal

B for v1, with the injector designed so A can be swapped in if phase 14 load tests show the app host CPU is the bottleneck.
