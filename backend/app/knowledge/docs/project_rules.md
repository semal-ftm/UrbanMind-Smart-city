---
title: UrbanMind-X project rules
provenance: curated-synthetic
topic: project
---
## Agents propose, the executor acts
Agents only propose actions. Every proposal passes the policy gate (at proposal time and again at execution), then
operator approval (or auto-approval mode), and only the executor applies it to the simulation through the adapter.

## RCCA plan check
Before the operator sees a plan, the Coordinator builds up to three candidate joint plans, runs each in an isolated
shadow copy of the city from the same frozen snapshot with the same random seeds, rejects plans that violate a hard
constraint, and chooses the plan with the lowest risk-aware loss. After execution the Evaluator compares the
predicted and the observed result.

## The language model
The language model only explains. It never chooses actions, never replaces the ontology reasoner or the safety
rules, and is only allowed to use the facts and retrieved passages it is given. Without a configured API key all
explanations are deterministic templates.

## Data
The city is simulated. No real person, vehicle or customer data is used.
