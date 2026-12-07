# Lahore City V17 rendering and verification

## Scope and architecture

The V16 baseline uses Three.js 0.160.1, instanced primitives grouped into 250-metre tiles, a progressively populated scene, a forward PBR renderer, a procedural sky probe, and a separate Canvas compatibility painter. Work proceeded in three phases: baseline replay, presentation changes, then regression checks and matched captures. V17 introduces no external art assets. Surface and illumination textures are generated locally. The launcher installs the project's existing Three.js dependency.

## Implemented

- The new graphics module composites linear HDR color and depth on capable WebGL2 devices. It applies depth-relative contact darkening, edge filtering and optional vignette. High and Ultra can spread bright highlights before the final ACES and color-space conversion.
- High and Ultra support a shared local cubemap for near-camera glass and water. The probe captures six directions after nearby tile uploads settle, filters the result and caps updates to one per four seconds. Larger views use the existing atmospheric probe. Ultra also traces up to 16 depth samples for wet, dark, nearly horizontal ground close to the camera. This screen-space reflection uses a surface approximation and fades at the screen edge.
- The procedural surface atlas grew from 256 × 256 to 512 × 512. Its channels encode surface value and two local height slopes. Materials now vary wet-road roughness spatially, weather exposed lower façades, vary warm and cool room lighting, and filter rain ripples at distance.
- Camera-relative shadow coverage tightens at street level. Visibility thresholds use hysteresis. Rendering preferences include resolution, visibility distance, canopy density, shadow resolution, texture filtering, local reflections, atmospheric visibility, particles, exposure, ambient occlusion and highlighting. Each renderer enables its applicable post-processing controls.
- The compatibility painter includes orientation-dependent sky fill, ground bounce and a view-dependent glazing tint. The selected exposure and camera field of view work in both renderers.

## Measurements

All 13 camera pairs use the same view, time and weather across releases. The gallery rasterizes actual compatibility painter draw commands through an SVG adapter and Cairo at 900 × 576. The three-run median CPU times below measure only rasterization of an already recorded scene. They exclude projection, simulation, browser scheduling and UI.

| View | V16 | V17 |
| --- | ---: | ---: |
| Aerial | 1120 ms | 1086 ms |
| Market walk | 235 ms | 242 ms |
| Park | 61 ms | 77 ms |

The field and trees read more distinctly in the daytime park. The overall aerial plan looks very similar in both releases. The market retains visibly simplified geometry and the night plaza has limited shadow detail. Rasterization improved slightly on the aerial sample and took longer on the two closer samples. Three short runs do not establish a general speedup.

## Verification

- Run **npm test**. The suite covers the deterministic network fingerprint, six experimental junctions, 18 facilities, 560 fleet identities, pedestrian crossing behavior, OSM import fixture, sound routing, and environment replay. V17 additionally exercises Low, Medium, High and Ultra through the compatibility renderer and checks benchmark state restoration.
- The HDR composite vertex and fragment code compiled and linked against Mesa llvmpipe GLES in isolation. This check excluded Three.js output shader chunks. A complete browser WebGL render, hardware frame rate, GPU memory use and visual checks for local reflections and HDR remain unverified.
- In a supported browser, run the built-in benchmark once per preset at the same window size and record the renderer and resolution alongside each result. Its frame intervals include browser presentation and any compatibility frame caching. GPU timer queries are asynchronous and depend on extension support. CPU submission timing measures the render submission section.
- GPU effects have practical limits. The local probe approximates the neighborhood from one capture point. Transparent interiors, per-building probes and cascaded shadow maps are outside this implementation. Depth contact shading can miss occluders outside the frame. Tile batches are retained after upload. Long-session memory growth and shadow artifacts still require a hardware run.
- The authored city is schematic and geographically inspired by Lahore. Survey accuracy, photographic façade detail and sustained 30–60 FPS have not been established.
