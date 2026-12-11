---
title: Power grid policies (project guidance)
provenance: curated-synthetic
topic: power
---
## Outage response
When a zone loses power: every hospital in the zone runs on its backup generator (R2); signal junctions in the zone
become all-way stops (R5); the zone is restored through a tie line from a healthy neighbouring substation (R4).

## Back-feeding limits
A substation back-feeds at most one other zone at a time, and never a zone while it is itself back-fed (R4). The
Energy Agent chooses the shortest tie line to a powered zone that satisfies these limits.

## Protected loads
A protected load (a hospital) is never isolated while it has no backup supply. A plan that would do so is rejected
by the policy gate and by the RCCA hard constraints.

## Isolation
Isolation cuts the supply to one building. Agents never isolate a substation (R9).
