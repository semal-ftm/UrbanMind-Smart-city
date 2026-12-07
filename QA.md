# V16 environmental and research verification

## Audit and development sequence

V15 already had procedural architecture, outer field parcels and villages, two renderers, canal strips, a pond, four quality presets, vehicle routing and a high-street crossing controller. Lighting used discrete presets. Decorative street figures were mostly static. Weather affected several systems through separate conditionals. There was no spatial sound mix or replayable environmental-effects API.

1. Extended V15's shared lighting state into a continuous 24-hour curve with ten sun anchors, nine weather targets, exposure and visibility controls.
2. Added activity paths, a tea stand, residential details, recreational equipment, bank vegetation and a construction-yard dressing pass. Used a post-generation trunk audit to preserve the generator's operational sequence.
3. Added opt-in procedural sound, camera-local actor rendering and replayable visual effects. The same environment state feeds both renderers. GPU shaders handle additional water, sky and lighting effects.
4. Compared the same camera poses, tested restoration and control boundaries, then refined the park surface layering and tea-stall lighting.

## Tested on the default city

| Check | Result |
|---|---|
| Research network | Default SHA-256 matched V14/V15 for ordered road indices and endpoints, widths, directions and elevations, six junction IDs/coordinates, facility records, accesses and power zones. Digest: `bc5212a4d257e02989a7c6ddcb53e7bb88b8bdfc1dc81fea51e3a7279ee6bdf6`. |
| Existing city | 10,264 buildings, 6,564 operational segments, 18 service sites, five residential drops, 560 vehicle IDs. Parking, apartment clearance, imported OSM fixture and vehicle model tests passed. |
| New activity | 77 authored or procedurally validated activity zones. Moving routes were sampled at approximately one-metre intervals against indexed walls, terrain-level road envelopes, watersides and low obstacle footprints. Bench occupants use designated seat anchors. |
| Controlled crossing | Three inherited test pedestrians completed the 398.8 m walk. They waited for permission; the clearance phase held while the crossing was occupied. Minimum sampled distance to a tree-trunk center was 4.27 m. |
| Vegetation | Culled 1,285 V15 tree groups whose trunks intersected a tested road or indexed building, or lay too near an indexed pole. The final core tree count was 5,808. The check is trunk-level and does not model every cable or canopy. |
| Weather and clock | Midnight rollover, fractional rain transition, restoration from a mid-transition snapshot, fixed-time freeze and 90 time/weather combinations passed. |
| Events | Tested interval activation, exclusive end, updates, removal, reset and rejection of malformed events. Restoring the same time and seed reproduced the decorative actor geometry in the test scene. |
| Audio | Muted on startup. A test audio context verified eleven finite, panned signal paths, master mute, source reuse and cleanup. Physical stereo playback and perceived balance need a listening check. |

## Render review

The comparison uses the application's compatibility painter at 900 × 576 with Cairo raster output. Ten V15/V16 camera pairs cover satellite, downtown, residential, morning market, park, canal at golden hour, construction, night, rain, and the same worksite with a controlled effect enabled in V16. The final V16-only capture shows the evening tea stand. The rainfall overlay was included in the rainy capture. Browser controls and GPU-specific shading are outside these images.

The first park capture showed paths disappearing under the grass slab. The painter now orders low surfaces by their top elevation around the terrain pass. The first tea-stall night capture showed poor separation between the counter and seating. Local warm illumination now affects nearby surfaces and respects outage state. The final scene contains 428,025 static primitive records, compared with 440,400 for V15. Regional scenery and close-up actor geometry have separate budgets.

## Measured performance

Node.js 24.22.3 on an AMD EPYC 7763 host. Across 600 timed 0.1-second simulation steps after a 50-step warm-up, traffic logic took **0.65 ms median and 1.53 ms p95**. This excludes rendering.

Median CPU time in milliseconds to rasterize the already-captured 900 × 576 compatibility scene three times on the same host:

| Camera | V15 | V16 |
|---|---:|---:|
| Satellite | 1,056 | 1,145 |
| Morning market | 227 | 247 |
| Public park | 58 | 63 |

All three full repaints cost more in this comparison. The painter caches the static image between camera or lighting changes. Peak Node capture-process resident memory was **641 MiB for V15 and 725 MiB for V16**. This includes the recording harness, retained SVG output and an additional V16 tea-stall capture. These are process-level measurements, not browser memory or interactive frame rates.

## Remaining limits

- Terrain and species are artistic representations of Lahore. Field strips, soil transitions and drains are procedural. The core retains its inherited street plan and the surrounding terrain has finite extent. Real satellite imagery and measured hydrology are outside this release.
- Pedestrian clusters use tagged routes, timed pauses, seating and hourly attendance. Entry into building interiors, citywide pedestrian pathfinding and pairwise physical crowd collision are partial. Decorative figures and props can still intersect in untested views. Traffic and the crossing controller maintain their existing authority.
- GPU water uses the existing sky probe, roughness and animated normal distortion. The pond shares the water material. The compatibility painter uses water coloration and near-camera canal ripples. Real-time planar reflections, physically simulated flooding, volumetric smoke and foliage self-collision are outside the implementation.
- Outdoor banners, street animals and ambient sounds have limited variety. Emergency vehicle sirens play only from supplied siren events. Outages target visual lighting and signals in a radius. The power graph and traffic phase controller remain operationally independent.
- Browser WebGL shader execution, actual hardware FPS, GPU memory pressure and physical speaker output were unavailable on the build host. The in-app metrics accessor reports real draw calls, triangles, resource counts and frame time after a successful Three.js launch. Verify Low and Medium on the target laptop. CPU fallback uses projected geometry and can show painter-order artifacts or expensive repaints.
