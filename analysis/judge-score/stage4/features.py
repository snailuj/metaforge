"""Stage 4 feature builders (SPEC4.md). Pure functions; build.py feeds them files."""
from __future__ import annotations

PATH_FEATURES = ["max_hop_cos", "mean_hop_cos", "min_hop_cos", "std_hop_cos",
                 "n_hops", "detour_ratio"]


def path_features(geometry: dict | None) -> dict:
    """Features of one chain's path; every one missing when the chain has no geometry."""
    if geometry is None:
        return dict.fromkeys(PATH_FEATURES)
    total, endpoint = geometry["path_total_cos"], geometry["endpoint_cos_dist"]
    # same rule as detour_ratio in metaphor_graph_features.py
    detour = total / endpoint if total and endpoint else None
    return {**{name: geometry[name] for name in PATH_FEATURES[:-1]}, "detour_ratio": detour}


def geometry_lookup(geometry_rows: list[dict], chain_rows: list[dict]):
    """find(signature, topic_id, vehicle_id) -> (row or None, how it joined).

    The geometry file has no synset ids, so the pair fallback reads them from the
    chain files and takes the first chain of the pair in geometry file order.
    """
    by_signature = {row["chain_signature"]: row for row in geometry_rows}
    pair_of = {c["chain_signature"]: (str(c.get("topic_synset_id") or ""),
                                      str(c.get("vehicle_synset_id") or ""))
               for c in chain_rows}
    by_pair: dict[tuple[str, str], dict] = {}
    for row in geometry_rows:
        pair = pair_of.get(row["chain_signature"])
        if pair and all(pair):
            by_pair.setdefault(pair, row)

    def find(signature: str, topic_id: str, vehicle_id: str):
        if signature in by_signature:
            return by_signature[signature], "signature"
        row = by_pair.get((str(topic_id), str(vehicle_id)))
        return (row, "pair") if row else (None, "none")

    return find
