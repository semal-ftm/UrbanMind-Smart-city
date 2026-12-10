"""SUMO / TraCI adapter (Phase D: prepared, not active).

Phase D runs its shadow simulations on the built-in model (app/shadow.py), because SUMO is not installed on the
development machine. This module holds what is ready for SUMO:

- `status()` reports whether SUMO can be used here (TraCI importable, SUMO_HOME set, netconvert found).
- `export_plain_xml(city, folder)` writes the city road graph as SUMO plain XML (`.nod.xml`, `.edg.xml`) with edge
  ids that map back to road ids (`r<id>` forward, `r<id>_rev` for the reverse direction of a two-way road). With SUMO
  installed:  netconvert --node-files city.nod.xml --edge-files city.edg.xml -o city.net.xml
- `SumoAdapter` is the place where stepping SUMO through TraCI, publishing its vehicles and signals as telemetry, and
  running isolated shadow simulations would go. It refuses to act until that is implemented, and says so.
"""
from __future__ import annotations

import importlib.util
import os
import shutil
from pathlib import Path
from typing import Any
from xml.sax.saxutils import quoteattr


def status() -> dict[str, Any]:
    traci = importlib.util.find_spec("traci") is not None
    home = os.getenv("SUMO_HOME") or None
    netconvert = shutil.which("netconvert")
    return {"traci": traci, "sumo_home": bool(home), "netconvert": bool(netconvert),
            "usable": bool(traci and home and netconvert), "active": False,
            "note": "Shadow runs use the built-in model; SUMO is prepared but not active."}


def export_plain_xml(city, folder: Path) -> dict[str, Any]:
    """Write SUMO plain XML for the road graph in `city` (a CityState). Returns the file paths and counts."""
    folder.mkdir(parents=True, exist_ok=True)
    nodes: dict[str, tuple[float, float]] = {}
    for r in city.roads.values():
        nodes.setdefault(r.a, (r.x1, r.z1))
        nodes.setdefault(r.b, (r.x2, r.z2))
    ids = {n: f"n{i}" for i, n in enumerate(sorted(nodes))}
    nod = ['<nodes>']
    for n, (x, z) in sorted(nodes.items()):
        # SUMO's y axis points north; the city's z axis points south.
        nod.append(f'  <node id="{ids[n]}" x="{x:.2f}" y="{-z:.2f}" type="priority"/>')
    nod.append('</nodes>')
    edg = ['<edges>']
    count = 0
    for r in sorted(city.roads.values(), key=lambda r: r.id):
        if (r.kind or "").startswith("parking"):
            continue
        lanes = 2 if r.w >= 14 else 1
        speed = 12.5 if r.major else 9.0
        if r.one_way in (0, 1):
            edg.append(f'  <edge id="r{r.id}" from="{ids[r.a]}" to="{ids[r.b]}" numLanes="{lanes}" speed="{speed}" length="{r.len:.2f}" '
                       f'name={quoteattr(str(r.kind or "road"))}/>')
            count += 1
        if r.one_way in (0, -1):
            edg.append(f'  <edge id="r{r.id}_rev" from="{ids[r.b]}" to="{ids[r.a]}" numLanes="{lanes}" speed="{speed}" length="{r.len:.2f}"/>')
            count += 1
    edg.append('</edges>')
    nod_path, edg_path = folder / "city.nod.xml", folder / "city.edg.xml"
    nod_path.write_text("\n".join(nod) + "\n", encoding="utf-8")
    edg_path.write_text("\n".join(edg) + "\n", encoding="utf-8")
    return {"nodes": str(nod_path), "edges": str(edg_path), "node_count": len(nodes), "edge_count": count,
            "netconvert": f"netconvert --node-files {nod_path.name} --edge-files {edg_path.name} -o city.net.xml"}


class SumoAdapter:
    name = "sumo"
    authoritative_for = ("vehicle_movement", "signal_phases", "road_closures")

    def __init__(self, config_path: str, port: int = 8813):
        self.config_path, self.port = config_path, port

    def describe(self) -> dict[str, Any]:
        return {"name": self.name, "authoritative_for": list(self.authoritative_for), **status(),
                "status": "prepared, not active (Phase D uses the built-in shadow model)"}

    async def apply(self, action: dict[str, Any]) -> dict[str, Any]:
        raise NotImplementedError("Driving SUMO through TraCI is not implemented yet; the browser simulation is authoritative.")
