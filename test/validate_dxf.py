"""Independent structural validation of the plugin's DXF output.

This deliberately shares no code with the writer: it reads the raw group-code
pairs, rebuilds the section/entity nesting, and checks the R12 invariants a CAD
reader relies on. It is not a CAD kernel; it catches malformed output early.
"""

from __future__ import annotations

import sys
from pathlib import Path

ENTITY_TYPES = {
    "LINE", "POLYLINE", "VERTEX", "SEQEND", "CIRCLE", "ARC", "TEXT", "SOLID", "POINT",
}
CONTAINER_TYPES = {"POLYLINE", "INSERT"}


def parse_pairs(text: str) -> list[tuple[int, str]]:
    lines = text.split("\r\n")
    if lines and lines[-1] == "":
        lines.pop()
    if len(lines) % 2 != 0:
        raise SystemExit(f"odd group-code line count: {len(lines)}")
    pairs: list[tuple[int, str]] = []
    for index in range(0, len(lines), 2):
        code = int(lines[index].strip())
        pairs.append((code, lines[index + 1]))
    return pairs


def validate(path: Path) -> None:
    raw = path.read_bytes()
    if raw.startswith(b"\xef\xbb\xbf"):
        raise SystemExit("DXF starts with a UTF-8 BOM")
    text = raw.decode("utf-8")
    if "\n" in text.replace("\r\n", ""):
        raise SystemExit("bare LF line ending found")
    pairs = parse_pairs(text)

    sections: list[str] = []
    current: str | None = None
    entities: list[tuple[str, dict[int, list[str]]]] = []
    current_entity: tuple[str, dict[int, list[str]]] | None = None
    polyline_depth = 0
    vertex_count = 0
    index = 0
    while index < len(pairs):
        code, value = pairs[index]
        if code == 0:
            if value == "SECTION":
                if current is not None:
                    raise SystemExit("nested SECTION")
                if pairs[index + 1] != (2, "HEADER") and pairs[index + 1][0] != 2:
                    raise SystemExit("SECTION without a name")
                current = pairs[index + 1][1]
                sections.append(current)
                index += 2
                continue
            if value == "ENDSEC":
                if current is None:
                    raise SystemExit("ENDSEC outside a section")
                if current == "ENTITIES" and polyline_depth:
                    raise SystemExit("POLYLINE left open at ENDSEC")
                current = None
                index += 1
                continue
        if current == "ENTITIES" and code == 0 and value in ENTITY_TYPES:
            if current_entity is not None:
                entities.append(current_entity)
            current_entity = (value, {})
            if value == "VERTEX":
                vertex_count += 1
                if polyline_depth == 0:
                    raise SystemExit("VERTEX outside a POLYLINE")
            if value == "POLYLINE":
                polyline_depth += 1
            if value == "SEQEND":
                if polyline_depth == 0:
                    raise SystemExit("SEQEND outside a POLYLINE")
                polyline_depth -= 1
            index += 1
            continue
        if current_entity is not None:
            current_entity[1].setdefault(code, []).append(value)
        index += 1
    if current_entity is not None:
        entities.append(current_entity)
    if polyline_depth:
        raise SystemExit("unterminated POLYLINE")
    if sections != ["HEADER", "TABLES", "BLOCKS", "ENTITIES"]:
        raise SystemExit(f"unexpected sections: {sections}")

    layers = set()
    in_layers = False
    for code, value in pairs:
        if code == 2 and value == "LAYER":
            in_layers = True
        elif code == 0 and value == "ENDTAB":
            in_layers = False
        elif in_layers and code == 2:
            layers.add(value)
    if not {"OUTLINE", "CENTER", "HIDDEN", "DIM", "TEXT", "HATCH"} <= layers:
        raise SystemExit(f"base layers missing: {sorted(layers)}")

    top_level = [entity for entity in entities if entity[0] in {"LINE", "POLYLINE", "CIRCLE", "ARC", "TEXT", "SOLID", "POINT"}]
    if len(top_level) < 10:
        raise SystemExit(f"too few entities: {len(top_level)}")
    for kind, groups in top_level:
        if 8 not in groups:
            raise SystemExit(f"{kind} has no layer (group 8)")
        if groups[8][0] not in layers:
            raise SystemExit(f"{kind} references unknown layer {groups[8][0]!r}")
        if kind in {"CIRCLE", "ARC"} and float(groups[40][0]) <= 0:
            raise SystemExit(f"{kind} has a non-positive radius")
        if kind == "TEXT" and not groups.get(1, [""])[0].strip():
            raise SystemExit("TEXT with empty content")
        for code, values in groups.items():
            if code in {10, 20, 30, 11, 21, 31, 40, 50, 51}:
                for value in values:
                    if value and any(token in value.lower() for token in ("nan", "inf", "undefined")):
                        raise SystemExit(f"non-finite number in {kind}: {value!r}")
    if any(kind == "POLYLINE" for kind, _ in top_level) and vertex_count == 0:
        raise SystemExit("POLYLINE without VERTEX rows")

    header = "\r\n".join(line for pair in pairs for line in (str(pair[0]), pair[1]))
    if "$ACADVER" not in header or "AC1009" not in header:
        raise SystemExit("missing R12 version header")
    print(f"OK: {path.name}")
    print(f"  pairs={len(pairs)} sections={sections} layers={len(layers)} entities={len(top_level)} vertices={vertex_count}")


if __name__ == "__main__":
    target = Path(sys.argv[1] if len(sys.argv) > 1 else "../../cad/法兰盘.dxf")
    validate(target.resolve())
