# UrbanMind X · Lahore City V31

## Start the city

Extract the whole ZIP. With Node.js installed, double-click **START-WINDOWS.bat** on Windows. On macOS or Linux run `node server.mjs` and open http://127.0.0.1:8080. The renderer and its MIT license are included. The authored city works offline. Optional live map import needs internet. For the offline compatibility view, open **index.html**.

## V44 agent types, reasoning, knowledge and swarm (Phase E)

Each of the eight agents now has a course type:

- Vision and Energy: model-based reflex
- Traffic: utility-based
- Emergency and Routing: goal-based
- Knowledge: KEA
- Coordinator: hierarchical
- Evaluator: learning

Only the agents an incident needs are activated.

The **AI Agents** monitor has four new tabs:

- **Reasoning:** deductive rule traces, plus **Explain symptoms** for abduction.
- **Beliefs:** per-agent facts, beliefs, rules and revision history.
- **Knowledge:** ask the KEA, see the live knowledge graph, the OWL-RL inferences and the MCP call log.
- **Swarm:** local signal controllers and the queue line.

The backend now has:

- an OWL ontology with OWL-RL inference
- RAG with FAISS and provenance labels
- a real MCP server with 10 tools at `/mcp/`

See [docs/](docs/) for the proposal, agent contracts, ontology, requirements and use cases, and a viva guide.

**Simulation speed.** The **⏩ 1×** button in the bottom bar runs the simulation at 1×, 2×, 4× or 0.5×. The **Simulation speed** slider in the left panel is the same setting, and goes from 0 to 4×. Traffic, signals, people and emergency units all speed up together, so an ambulance reaches the scene sooner in real time.

Travel times and timeouts are still measured in simulation seconds, so a sped-up run does not disturb the ETA learning.

**Traffic jams and emergency units.**
- A **Traffic jam** now adds a queue of real vehicles on every road leading into it, and traffic near it moves stop-and-go. The Traffic Agent sees these vehicles in telemetry. When the jam is closed, the queue drives away and the extra vehicles leave the simulation.
- A crash also has a short queue waiting behind it.
- Emergency units with siren pass stopped queues on the last roads before the scene.
- A unit that moves while its plan waits for approval is re-planned from where it is, up to three times, instead of failing the `route_start` safety check.

## V39 smooth start and camera controls

**Start screen.** While the 3D view loads, a **Preparing the city…** screen builds the parts of the city the opening flight will show. It also compiles their shaders in the background, so the descent to the LED billboard no longer stutters. When it reads **City ready**, press **Enter city** to start the intro, or **Skip intro** to go straight to the usual view.

**Intro sound.** A soft synthesized pad opens up as the camera descends, a gentle bell rings when the billboard lights, and the sound fades as the camera pulls back. Untick **Intro sound** on the start screen to turn it off. The setting is remembered. Browsers only allow sound after a click, which is why the intro waits for **Enter city**.

**Moving the camera.**

| Input | Action |
|---|---|
| **W / S** or **↑ / ↓** | Move forward or back in the direction you are looking |
| **A / D** or **← / →** | Move left or right |
| **Q / E** | Turn left or right (up and down in drone view) |
| **R / F** | Tilt up or down |
| **Shift** | Move faster |
| Mouse drag | Rotate (it keeps gliding briefly after you let go) |
| Right-drag or Shift-drag | Pan |
| Wheel, **+ / −** | Zoom, eased over a few frames |

The on-screen arrow pad, next to the left panel, does the same as the keys: hold an arrow to move. **Speed** on the pad and **Camera speed** in the panel are the same setting. Movement eases in and glides to a stop instead of starting and stopping abruptly.

**Performance.** New city tiles are built within a few milliseconds per frame, and the shadow map is redrawn a few times a second rather than every frame while tiles stream in. Parsed colours are cached. The look of the city is unchanged.

## V43 night mode button and safer traffic signals

- **Night mode:** the bottom toolbar has a **🌙 Night** button. It switches the city to night, and the same button (now **☀ Day**) switches back. The Sunlight list and City time slider still give finer control.
- **Signals glow at night:** the red, amber or green lamp that is on now glows, so signals are easy to read in the dark.
- **No leg without a signal:** a junction leg that is slightly skewed or comes in at an angle now gets its own signal head, so no traffic enters a signalised junction unchecked.
- **A real night sky:** the sky follows the time of day again. Before, three.js kept the first daytime sky it converted, so nights showed a pale band. Nights are now deep blue with stars, a larger moon with a soft glow, and a cool moonlight.
- **City lights:** glass towers show separate lit windows with frames, in warm, neutral and cool light and at different brightness. Fewer windows are lit after midnight. Ordinary buildings get small warm windows. Street lamps cast warm pools of light on the road, and headlights, tail lights and signal lamps glow. All of these switch off inside a power cut.
- **Story on the side:** the "How the agents solved it" caption now sits on the left side instead of the middle of the screen, so you can watch the units move. The City Explorer panel hides while a story plays.
- **Simpler header:** the Compatibility mode button is hidden.
- **Easier map picking:** clicks are forgiving at any zoom, and dragging the map shows a hint instead of silently doing nothing.
- **Clear the junction first:** when a signal turns green, vehicles wait while cross traffic is still inside the junction, for up to 12 seconds. Vehicles from the two directions no longer cross the junction at the same time.

## V42 plans are tested first (Phase D)

**Plan check.** Before the agents ask you to approve anything, the Coordinator tries up to **3 plans** in a copy of the city (the *shadow* city) and picks the one with the best result and the lowest risk. Your city is never changed by these tries. The plans are:
- **Agents' plan:** everything the agents suggested.
- **One change:** for example power from a different area, keeping the road open, or no green-light holds.
- **Safe minimum:** only the essentials (send vehicles, hospital generators, required power cuts).

Each plan runs 5 times with the same random starts. The score adds up how late help arrives, the extra traffic delay, the time without power, the risk of a new problem somewhere else (for example an overloaded substation that trips), and the number of steps. The agents' own plan is kept unless another plan is clearly better. A plan that leaves a hospital without power for more than 60 s is not allowed. If no plan is good enough or time runs out, the safe minimum is chosen and marked **check carefully**.

**Where to see it:**
- **Problems:** the purple **Plan check** line on each problem. Open it to see every plan, its score and why it won or lost.
- **How solved:** a step that lists the plans that were tried.
- **Results:** turn **Test plans before acting** on or off, and see the **Test results**: four ways of working compared on the same practice problems. **Run test** repeats it (about 2 minutes).

The test results come from the simple test model, not from the real world. They are in `backend/data/bench/latest.md`.

**Busier streets.** 300 more vehicles and 300 more people walk and drive in the city (460 vehicles and 380 people by default).

## V41 how the agents solved it, and simpler words

**Sections at the top.** The AI Agents panel now shows one section at a time. Pick it from the buttons at the top:

| Section | What it shows |
|---|---|
| **New problem** | Start a practice problem: what happened, where, and how serious. |
| **Problems** | Open problems, the agents' suggested steps with **Approve** / **Reject**, and closed problems. A number shows how many steps wait for you. |
| **How solved** | The story of one problem, step by step. |
| **Agents** | What each agent does and what it is doing now. |
| **Results** | The Evaluator Agent's checks. |
| Messages, Log, Tools, Memory | The details, for experts. |

**How the agents solved it.** Open it from:
- **How the agents are solving it** on a problem;
- **How solved** next to a closed problem;
- **How the agents solved it** in the box that opens when you click a problem's marker on the map.

It shows every step in order:
- who found the problem;
- who the Coordinator chose to help;
- which safety rules apply;
- what each agent suggested, and why;
- what the safety check said;
- what you approved;
- what the city did;
- when a vehicle arrived;
- the final result.

**Play on map** replays it. The camera visits each place, a coloured light and a "Step N" label mark it, and a caption at the bottom says what happened. The caption also shows a chain of the agents, with the current one lit. Use **Back**, **Pause**, **Next** and **Close**, or click any step in the list. The story uses only what the backend recorded for that problem.

**Simpler words.** The panel uses plain English, for example:

| Before | Now |
|---|---|
| Power outage | Power cut |
| Policy gate | Safety check |
| Trigger incident | Start the problem |
| Back-feed zone | Send power to area … from area … through cable … |

Each suggested step also says **why** in a short sentence.

## V40 power and learning (Phase C)

Phase C adds three agents: **Knowledge**, **Energy** and **Evaluator**.

- **Knowledge Agent** keeps an RDF knowledge graph of the city: facilities, power zones, tie lines between substations, junctions and incidents, plus 10 safety rules (ontology in `backend/app/knowledge/urbanmind.ttl`). Other agents ask it which rules apply and which critical facilities are affected.
- **Energy Agent**, for a **power outage**: the zone really goes dark in the city (lights off, its signals turn into all-way stops). The agent proposes backup generators for its hospitals, then back-feeding the zone from a neighbouring substation through a tie line. The tie line glows, and the zone lights up again.
- **Energy Agent**, for a **building fire**: the supply to the building is isolated before water is used (yellow-black hazard ring). A hospital gets its backup generator first.
- **Evaluator Agent** compares predictions with what the simulation reported: unit arrival time, timeouts, failed actions, and a verdict when the incident is closed. It also tunes the Routing Agent's travel-time estimates from real arrivals. See the new **Evaluations** tab in the AI Agent Monitor.

All of these still pass the policy gate and your approval, like Phase B. **Close** repairs the fault and undoes every power action.

## V38 agent response (Phase B)

Phase B adds the Emergency, Routing and Traffic agents. Agents **only propose** actions. Every proposal passes the backend's rule-based policy gate, and then waits for the operator's **Approve** or **Reject** in the AI Agent Monitor. Approved actions are applied to the browser simulation by **response.js**:

- the dispatched ambulance or police car turns on its lights and siren, and drives the Routing Agent's route, which is drawn on the road;
- signal junctions on the route turn green for the unit as it approaches;
- the accident road is closed to new traffic, with barriers at both ends;
- the unit reports when it arrives, and the incident becomes **on scene**.

**Close** on the incident releases everything. The header toggle **Approval: operator / automatic** lets actions that pass the rules run without asking, for demos. See **backend/README.md**.

## V37 AI agent backend (Phase A)

The **AI Agents** header button opens the AI Agent Monitor (**agents.js**), which connects to the Python backend in **backend/**. Start the backend with **backend/START-BACKEND.bat**, next to the usual START-WINDOWS.bat. Choose a scenario, pick a real building, road or power zone on the map (or from the list), and trigger a *simulated* incident. A red incident marker appears and the camera flies to it.

The backend's Vision Agent validates and de-duplicates the incident, and the Coordinator Agent (LangGraph) decides which specialists are needed. The monitor shows their real status, messages, tool calls, timeline and memory. Specialist agents arrive in later phases, and no response actions are proposed or executed yet. The browser simulation stays authoritative for traffic and signals. See **backend/README.md**.

## V36 rooftop billboard intro

When the 3D city opens, the camera glides down to an LED billboard on the tallest tower near the opening view (**billboard.js**). The board flickers on and wipes in **URBANMIND X · Smart City · Live Digital Twin**. It shows live counts of vehicles, pedestrians, signal junctions and bus stops, then the camera pulls back to the usual view. **Skip intro**, a drag, the mouse wheel or a key hands control back at once. The side panels and markers fade out during the intro. The board stays lit in the city afterwards, brighter at night. It does not run in the compatibility view or in `?preview`.

## V35 living city

**Location markers (markers.js).** Each place has a glass marker with a category icon and colour. Categories are hospital, fire, rescue, police, power, school, transport, shopping, park, landmark, residential and district. Far away, a marker shows only its icon. Up close or on hover it shows the full name. Higher-priority markers win when markers overlap. Clicking a marker still flies to the place and opens its info panel.

**Traffic and people (activity.js).** The engine runs 80–300 ambient vehicles alongside the 40 research vehicles: cars, taxis, motorcycles, bicycles, rickshaws, vans, buses and trucks. They use mobility.js's left-hand lanes, signals, queues and the bazaar closure. Buses stop at 18 bus stops. Vehicles show headlights at night, brake lights when slowing and indicators before turns. Vehicles that drift far from the camera are moved to streets near the view.

Pedestrians walk in groups on footways. They pause and idle, and wait at zebra crossings for a gap. Approaching vehicles give way to anyone already crossing.

**Street life (ambience.js).** Zebra crossings at junctions, planted medians on divided boulevards, bus shelters and animated park fountains. These load in tiles near the camera.

**City activity panel.** Open it from the header. It has:
- vehicle and pedestrian counters
- Low/Medium/High/Rush hour traffic modes
- traffic, pedestrian and simulation-speed sliders
- pause/resume
- traffic, pedestrian and marker toggles
- graphics quality
- location filter chips

Activity is switched off in `?preview` and in the compatibility view, so test fingerprints and the canvas renderer are unchanged.

## V34 full orbit

Drag with the left mouse button to circle the focus point. Dragging one screen height turns the view a full 360°. A drag can start on a label too, and a label click still flies to its place. Released drags glide briefly to a stop. Right-drag or Shift-drag pans. The toolbar's ⟲ and ⟳ buttons rotate 45°. **180°** (or **B**) swings around to the opposite side. In 3D City mode, Q/E or ←/→ rotate, ↑/↓ or R/F tilt and WASD moves the focus point.

## V33 click-to-focus labels

Click any location label, or press Enter while it is focused, and the camera flies to that place. The flight takes about two seconds and picks a viewing angle with a clear line of sight. A pulsing ring and a faint outline mark the selected building. A panel shows its name, type, ID and power zone with the current supply state. Click another label at any time to change course. Escape, the × button, **Reset camera** and **Fit city** clear the selection. Places come from the existing labels and facility records in **focus.js**. Scripts can call `window.city.focusPlace('H-01')` or `window.city.focusPlace({x, z, name, type})`, list targets with `window.city.places()`, and change `window.city.focusSettings.duration` between 1.5 and 2.5 seconds.

## V32 visual polish

Choose **Heritage skyline** for a low, cinematic view across the mosque, fort and Minar. The Three.js view adds a sun glare, a moon and stars at night, a horizon haze band and soft bounce light on shaded façades. Main roads have painted yellow and black kerbs. Bazaar lanes carry festive bunting on bamboo poles, with overhead service wires. Old-city and bazaar roofs gain water tanks, dish antennas and laundry lines. Paper kites fly over the rooftops, cheels circle on thermals and pigeons wheel over the heritage precinct. Camera trips ease in and out with a gentle arc, and the city opens with a short descent. All of this lives in **ambience.js**. It follows the decorative clock, so Fixed replay freezes it and Off hides it. The Canvas compatibility view and the simulation are unchanged. `window.__cityAmbience.stats()` reports what has loaded.

## V31 rooftop charpais

Select **Old-city rooftop charpai** for a close view of the timber frame, woven rope and exposed tension cords.

## V30 sound update

Listen for the rickshaw exhaust and bus diesel pulses as they accelerate, cups clinking near the tea stall, and crickets near gardens and water after dusk. City audio starts with the toolbar sound button and responds more quickly to movement.

## V29 city sound

Click **Sound off** in the map toolbar to turn on the offline soundscape. Locate a moving vehicle to hear its engine change pitch, or visit a market, canal, or garden. Buses release an air-brake hiss after slowing to a stop. Master, Environment, and Traffic sliders are in City Explorer.

## V28 citywide roadside boards

Green Urdu and English boards identify nearby destinations across the authored street network. The compass suffix gives the bearing from the board to the destination. Choose **Visit a roadside place board** to see any listed destination at street level.

## V27 place boards and traffic

Look for two-sided Urdu and English boards at the heritage landmarks, Bazaar Chowk, residential entrances and public service sites. The vehicle locator lists 40 live units. Each original model has twice its previous count.

## V26 Minar-e-Pakistan

Choose **Minar-e-Pakistan** in City explorer to visit the rebuilt landmark. Orbit above the garden to see the star platform and its two crescent pools.

## V25 city fleet

The authored city has 20 vehicles throughout the day, including three city buses, two ambulances, two police cars and two fire engines. Use **Locate a vehicle** to jump directly to its current street position. Emergency vehicles follow ordinary traffic signals.

## V24 vehicle and signal behavior

Open **Signal junction** to watch a research intersection with approaching traffic when available. Signal heads face the lanes they control. Automatic cycles give each axis 18 seconds green, 3 seconds amber and 2 seconds of all-red clearance. Vehicles use their front bumper to stop before the painted bar. On amber a vehicle that is too close to brake comfortably continues through. At a dark signal, approaching traffic stops and takes turns. The separate underpass bypasses the surface signals.

The pedestrian crossing waits for committed vehicles to clear. The simulation uses short traffic steps even at increased speed. Existing manual signal commands still take effect immediately.

## V23 street life

Visit **Bazaar rickshaw stand** to see the marked waiting area and passengers. The Three.js renderer uses shaped bodywork, tyres and hubs across the existing fleet, plus articulated human figures and locally bundled, AI-generated fictional adult face textures. The original, unbranded fleet now includes city taxis and motorcycle rickshaws. Asphalt has subtle wheel paths and dusty edges, and the bazaar stand has marked bays and a pedestrian-scale Urdu sign. The Canvas mode offers simplified geometry.

## V22 heritage and roofscape

Select **Heritage monuments** for the mosque and fort together. The mosque courtyard has shaded arcades and a taller prayer-hall entrance. Inside the fort walls, four gardens surround intersecting water channels, a central basin and pillared pavilions. Domed rooftop pavilions, warm plaster and pale stone borders give the western precinct a Mughal-inspired silhouette. The gardens and ornament are an artistic interpretation. Across the city, the existing buildings have varied roof finishes and inset parapets.

## V21 visual treatment

The existing trees use a locally bundled foliage cutout in the Three.js view. Clear afternoon light is warmer, with softer plaster grain, more subdued canal water and contact shading around the existing buildings. Use the launcher for the full visual treatment.

## Find the V20 places

Select **Exchange shaded arcade** to walk beneath the slatted pergola at Canal Exchange. **Neighborhood flower garden** opens a garden with planted beds. In residential neighborhoods, look for open gates, paved approaches to doors and block-edge footways. Visit the freight district to see raised loading docks, shutter ribs and stacked pallets. These changes apply to the authored city.

## Explore the citywide visual upgrade

Use the local launcher and the Three.js renderer to see the full materials. Start at **Canal Exchange towers**, then visit **Villa courtyard architecture**, **Chowk market walk**, **Community gardens** and **Satellite overview**. Walk or orbit to inspect the street-facing geometry and the textured side and rear elevations. The lightweight Canvas view retains simplified shading.

V19 includes locally bundled, AI-generated material imagery for plaster, brick, asphalt, grass and four Lahore-inspired building elevations. It also adds changing cloud cover, layered tree crowns, arterial drainage strips and a distant building layer. The city represents an authored interpretation of Lahore.

## Try the bazaar

Use **Walk the bazaar** at the top of the explorer to see the produce sellers, booksellers and textile displays along the footway. **Close road** moves the camera to the roadworks and places striped barriers on the approaches. Traffic chooses other legal turns and vehicles already on the segment can leave. **Reopen road** restores entry. The control applies to the authored city. Imported maps keep their own layout.

Run `npm test` for the regression suite. The roadworks control operates independently of the visual effects API described below.

## Prior release notes

# UrbanMind-X · Lahore City V17

V17 upgrades the existing renderer and preserves the authored Lahore interpretation and UrbanMind-X simulation. The city contains 10,264 buildings. The graphics pass focuses on how the existing geometry reads at different distances and under different lighting.

## V17 exploration

Open **Graphics and diagnostics**. Use **Exchange** to compare tower façades, **Walk to the shops** for street scale, and the canal terrace at golden hour for water. On supported WebGL2 devices, High and Ultra add nearby building reflections to glazing and water after local geometry finishes loading. Medium enables the depth-aware HDR pass. Low draws the scene directly.

Set the field of view, save a viewpoint, recall it after a reload, or export a scene-only PNG. The image export temporarily raises the rendering resolution to twice the current dimensions with a 3840-pixel long-edge limit. Fullscreen requires browser permission. Preferences use local browser storage.

**Fixed research view** selects Exchange, clear weather, 14:00, and decorative time 25 seconds. It suppresses decorative street activity and rain particles. Traffic and operational scenario controls remain independent. Use the existing clock, decorative activity, and graphics controls to resume live presentation.

**Benchmark views** visits the aerial, exchange, and pedestrian cameras. Allow 45 settling frames and 90 sample frames per view. Keep the tab visible and avoid user input while it runs. The result prints median and 95th-percentile frame intervals. The diagnostics show actual renderer counters when available. Retrieve the per-view results from `window.__cityBenchmark` in the browser console. The benchmark restores the original camera, climate and traffic pause state.

See **V17-QA.md** for tested paths, timing results, and limits. The included comparison JPEG shows the compatibility painter.

## City exploration

- Visit **Community gardens** in the morning. Look for walkers, exercise equipment, the playground and branches along the paths. Choose **Walk to the shops** to follow the existing signal-controlled pedestrian crossing.
- Visit **Tea stall** around 20:00, then at 02:00. Shops around it close at different times, the serving light goes out, and market attendance drops. **Construction yard** shows machinery and material storage. **Shaded canal terrace** gives a closer view of water and wildlife.
- Set a specific hour with the time slider. **Cycle daylight** starts or pauses the sun clock. The speed selector sets simulated seconds per real second. Weather selection starts an eight-second transition. Clear, partly cloudy, overcast, light rain, heavy rain, fog, haze, smog and wind are available.
- **Enable sound** starts local synthesis after a click. The same button mutes it. Master, environment and traffic gains are independent. Follow the canal or approach the market to hear the mix change.
- **Decorative activity** selects Live, Fixed replay or Off. Fixed freezes decorative time and weather transition progress. Off suppresses ambient actors and weather animation while preserving operational traffic, the controlled crossing and active research effects. Traffic has its own pause control.
- Orbit, pan, zoom, map, drone, walking, inspection, search, OSM import, and Low through Ultra quality settings retain their V15 controls. The FPS counter reports the current browser's rate.

## Research interface

The existing `window.city.getState()`, `getFleet()`, and `setSignalPhase(id, phase)` remain available. `window.city.environment` controls presentation. No emergencies trigger on their own. Times below are environmental seconds, independently of the vehicle network.

```js
const scene = window.city.environment;
const original = scene.state();
scene.configure({ mode: 'fixed', seconds: 0, hour: 19.2, weather: 'drizzle', seed: 42 });
scene.setEffects([
  { id: 'j3-blackout', type: 'signal', junction: 'J-03', start: 10, end: 50 },
  { id: 'j3-outline', type: 'area', junction: 'J-03', radius: 24, start: 10, end: 50 }
]);
scene.seek(20);                         // Display the scenario at t = 20.
scene.upsert({ id: 'j3-outline', radius: 36 });
scene.remove('j3-outline');
scene.seek(51);                         // The timed signal effect has ended.
scene.reset();                          // Clear all effect records.
scene.configure(original);              // Restore environment and prior events.
```

Effect types are `fire`, `smoke`, `collision`, `closure`, `warning`, `siren`, `outage`, `signal` and `area`. Use world coordinates `x,z` in metres or a junction ID. Optional `y` is the emitter elevation, `intensity` ranges from zero to one, and `end` is exclusive. Fire and smoke rise from the supplied elevation. An outage suppresses local window and streetlamp illumination. A signal effect darkens the displayed signal. Visual closure and collision effects remain decorative. A darkened signal uses stop-and-yield behavior. The Bazaar roadworks control blocks entry to its road. The client supports up to 64 effect records including eight outage areas. `configure({weather:'rain', duration:8})` requests a transition. `seek(seconds,hour)` can specify both the replay time and sun position. `metrics()` returns renderer mode, latest frame time, available GPU counters and JS heap data where exposed.

## Development and assets

Run `npm test` for generation, research compatibility, crossing, routes, replay, weather and audio-routing checks. The audio test uses a simulated audio context. **QA.md** records the release measurements and verification limits. **comparison.jpg** contains the comparative captures.

**climate.js** provides the environmental clock, interpolation and event API. **life.js** handles placement, activity zones and camera-local visual assets. **sound.js** owns the Web Audio graph. **environment.js** implements the renderer-specific light, rain and water programs. **mobility.js** remains the operational traffic controller. Districts, buildings, navigation and fleet identities retain their V15 modules.

New models, field textures, ripples and sounds are procedurally generated by the project. No third-party audio, imagery, models or paid asset packs are required. Three.js is the existing MIT-licensed dependency. The optional map import uses OpenStreetMap data and retains its contributor attribution.
