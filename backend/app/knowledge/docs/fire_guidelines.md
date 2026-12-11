---
title: Fire response guidelines (project guidance)
provenance: curated-synthetic
topic: fire
---
## Evidence for a fire
Smoke and heat are the strongest cues for a building fire. Stopped or slow traffic near a building can be caused by
a fire, but also by an accident or congestion, so it is weak evidence on its own. A fire hypothesis is confirmed
before dispatch: if the cues are ambiguous the Vision Agent asks for more information (for example a camera check
for smoke) instead of dispatching.

## Power and water
Isolate the burning building's electricity before water is applied (R1). A hospital is isolated only after its
backup generator runs (R3). Isolating the building does not affect the rest of its power zone.

## Access
Keep the fire engine's access road clear: the Traffic Agent may hold signals along the route and may close the
access road to general traffic when a detour exists.

## Cascading risk
A fire in a power zone can put the zone's supply at risk. Critical facilities supplied by that zone (hospitals,
fire stations) are flagged as at risk by the ontology reasoner so their backup can be prepared.
