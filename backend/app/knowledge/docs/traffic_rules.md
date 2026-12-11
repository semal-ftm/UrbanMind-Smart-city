---
title: Traffic and signal rules (project guidance)
provenance: curated-synthetic
topic: traffic
---
## Signal cycle
Each research junction runs a 46-second fixed cycle: north-south green, yellow, all-red, east-west green, yellow,
all-red. A vehicle never sees green on both axes at the same time. Changes to green splits keep both yellow and
all-red clearance intervals unchanged.

## Signal priority for emergency units
A green hold for an emergency unit is proposed only when its utility is positive: the unit's priority multiplied by
the expected red wait saved, minus the cross-traffic vehicles held multiplied by the hold time and a weight.
A dark (unpowered) junction works as an all-way stop and cannot give priority (R5).

## Congestion
A road is treated as congested when its density is above the threshold (vehicles per 100 m) and its mean speed is
clearly below the road's learned normal speed. Congestion seen at the same road and hour in most past observations
is remembered as a recurrent pattern.

## Local adaptive control (swarm)
Neighbouring signal controllers may shift green time between the two axes within safe bounds (10 to 26 seconds of
green per axis) based on local queues and the pressure reported by neighbours. They never touch a junction that is
under emergency priority, manual control or without power.

## Road closures
A road is closed only when it is blocked and the Routing Agent confirms a detour exists. Closed roads are removed
from every route (deductive rule: a blocked road is never part of a route).
