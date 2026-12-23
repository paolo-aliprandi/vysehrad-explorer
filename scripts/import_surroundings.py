"""Import what the bounded OSM API extract cannot contain: the whole river, railways and the map edges.

Usage: python3 scripts/import_surroundings.py [saved-overpass-response.json]
"""

import json
import pathlib
import sys
import urllib.parse
import urllib.request

from import_osm import ROOT, contains, join_rings, project

ENDPOINT = "https://overpass-api.de/api/interpreter"
AREA = "50.05770,14.40850,50.07130,14.43250"
RIVER_AREA = "50.0380,14.3850,50.0960,14.4400"
# Local metres covered by the distant ground, wider than the terrain grid.
RIVER_BOX = (-2600, -3000, 2400, 2400)
ROADS = {
    "motorway": 14, "motorway_link": 7, "trunk": 12, "trunk_link": 7,
    "primary": 11, "primary_link": 7, "secondary": 10, "secondary_link": 7,
    "tertiary": 8, "residential": 7, "unclassified": 6, "living_street": 6,
    "pedestrian": 6,
}
QUERY = f"""[out:json][timeout:180];
(
  way["building"]({AREA});
  way["highway"]({AREA});
  way["railway"="rail"]({AREA});
  way["natural"~"^(wood|scrub)$"]({AREA});
  way["landuse"~"^(forest|grass)$"]({AREA});
  way["leisure"~"^(park|garden)$"]({AREA});
);
out tags geom;
(
  relation["natural"="water"]["water"="river"]({RIVER_AREA});
  way["natural"="water"]["water"="river"]({RIVER_AREA});
);
out geom;
"""


def local(geometry):
    return [project(p["lat"], p["lon"]) for p in geometry]


def clip(ring, box):
    """Sutherland-Hodgman clip of a closed ring to an axis-aligned box."""
    points = ring[:-1]
    for axis, limit, sign in ((0, box[0], 1), (0, box[2], -1), (1, box[1], 1), (1, box[3], -1)):
        output = []
        for index, b in enumerate(points):
            a = points[index - 1]
            da, db = (a[axis] - limit) * sign, (b[axis] - limit) * sign
            if (da < 0) != (db < 0):
                t = da / (da - db)
                output.append([round(a[i] + (b[i] - a[i]) * t, 2) for i in (0, 1)])
            if db >= 0:
                output.append(b)
        points = output
        if not points:
            return []
    return points + [points[0]]


def area(ring):
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:]))) / 2


def river_polygons(element):
    if element["type"] == "way":
        outers, inners = [local(element["geometry"])], []
    else:
        sides = {"outer": [], "inner": []}
        for member in element["members"]:
            if member["type"] == "way" and member["role"] in sides:
                sides[member["role"]].append(local(member["geometry"]))
        outers, inners = join_rings(sides["outer"]), join_rings(sides["inner"])
    for index, outer in enumerate(outers):
        points = clip(outer, RIVER_BOX)
        if len(points) < 4 or area(points) < 400:
            continue
        # Lock walls and piers under 400 square metres are too fine for the bank mesh.
        holes = [clip(hole, RIVER_BOX) for hole in inners if contains(hole[0], outer)]
        yield {
            "id": element["id"] if element["type"] == "way" else -element["id"] * 10 - index,
            "points": points,
            "holes": [hole for hole in holes if len(hole) >= 4 and area(hole) >= 400],
        }


def convert(response, known):
    result = {"river": [], "rails": [], "buildings": [], "roads": [], "greens": []}
    seen = set(known)
    for element in response["elements"]:
        tags = element.get("tags", {})
        if tags.get("water") == "river":
            result["river"].extend(
                polygon for polygon in river_polygons(element) if polygon["id"] not in known
            )
            continue
        if element["type"] != "way" or element["id"] in seen:
            continue
        seen.add(element["id"])
        points = local(element["geometry"])
        closed = len(points) >= 4 and points[0] == points[-1]
        item = {"id": element["id"], "points": points}
        if tags.get("railway") == "rail":
            result["rails"].append({**item, "bridge": tags.get("bridge") == "yes", "name": tags.get("name", "")})
        elif "building" in tags and closed:
            result["buildings"].append({
                **item,
                "tags": {k: tags[k] for k in ("height", "building:levels", "roof:shape", "building:colour") if k in tags},
            })
        elif tags.get("highway") in ROADS and "tunnel" not in tags and tags.get("area") != "yes":
            result["roads"].append({**item, "width": ROADS[tags["highway"]], "bridge": "bridge" in tags})
        elif closed and "highway" not in tags and any(k in tags for k in ("natural", "landuse", "leisure")):
            wooded = "natural" in tags or tags.get("landuse") == "forest"
            result["greens"].append({**item, "wooded": wooded})
    return result


def main():
    if len(sys.argv) > 1:
        response = json.loads(pathlib.Path(sys.argv[1]).read_text())
    else:
        request = urllib.request.Request(
            ENDPOINT,
            data=urllib.parse.urlencode({"data": QUERY}).encode(),
            headers={"User-Agent": "vysehrad-explorer/1.0"},
        )
        with urllib.request.urlopen(request, timeout=200) as reply:
            response = json.load(reply)
    world = json.loads((ROOT / "src/data/world.json").read_text())
    data = convert(response, {feature["id"] for feature in world["features"]})
    if not data["river"]:
        raise SystemExit("The surrounding river is missing from the response.")
    data = {
        "meta": {
            "source": "OpenStreetMap via Overpass",
            "sourceUrl": "https://www.openstreetmap.org/relation/19221",
            "timestamp": response["osm3s"]["timestamp_osm_base"],
            "license": "ODbL-1.0",
            "attribution": "© OpenStreetMap contributors",
        },
        **data,
    }
    (ROOT / "src/data/surroundings.json").write_text(
        json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n"
    )
    print({key: len(value) for key, value in data.items() if key != "meta"})


if __name__ == "__main__":
    main()
