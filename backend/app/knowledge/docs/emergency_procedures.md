---
title: Emergency response procedures (project guidance)
provenance: curated-synthetic
topic: procedures
---
## Road accident
A road accident needs an ambulance (safety rule R7). The ambulance approaches on the open side of a two-way road,
because the crashed vehicles block their own lane. If the accident blocks the road completely, traffic is closed on
that segment only when a detour exists in every direction (policy rule: closures need a detour). Bridges are never
closed by agents (R6).

## Building fire
A building fire needs a fire engine (R8). Before firefighters apply water, the building's electricity supply is
isolated (R1). If the building is a hospital, its backup generator must be running before its supply is isolated
(R3). Substations are never isolated by agents (R9): that would black out the whole zone.

## Choosing a unit
The Emergency Agent chooses, for each needed service, the available unit with the shortest route travel time, not
the shortest straight-line distance. A unit already assigned to another incident is never assigned twice.

## Arrival and closing
A dispatch is only counted as successful when the simulation reports that the unit arrived. When an incident is
closed, units, closures and signal holds are released and the Evaluator Agent compares predicted and observed results.

## Multiple emergencies
When several incidents are open, units are not shared between them. If no unit of a needed service is free, the
Emergency Agent reports this to the Coordinator (and asks for more units) instead of reassigning a busy unit.
