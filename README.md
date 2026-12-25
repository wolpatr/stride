# Stride

Self-hosted, Strava-style activity tracker for running and cycling, built around an
interactive route map that shows your progress as you move.

## Status

Foundation phase. The web app is the first deliverable; a mobile app is the immediate
next milestone once the foundation is solid.

## Intent

- Record and import runs and rides (GPX files, phone GPS, watch exports).
- Show activities on an interactive map: route trace, progress/replay, splits, elevation.
- Personal stats and history comparable to Strava's core experience.
- Run comfortably on a small server (2 vCPU / 4 GB) — the map stack must not put a
  heavy tile server on the box.

## Open decisions

- Open-source base project (to be chosen by the foundation research task).
- Map stack and tile source.
- Mobile approach (shared API, then native or cross-platform app).
