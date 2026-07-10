"""Judge-harvest edges -> judgement-shaped JSONL for the feature extractor.

Lets the learning-curve harness consume JUDGE labels through the same
grading_io path as operator gold, without touching that path. Records are
judge-attributed (judged_by="judge_<model>_<persona>") and live in the harness
output tree — they must NEVER be appended to the operator gold file.

vec: vehicles (no synset) are skipped with a logged count: cascade features
are synset-keyed, and fabricating a synset would corrupt the measurement.
"""
from __future__ import annotations

import json
import logging

log = logging.getLogger(__name__)


def convert(edges_path: str, out_path: str) -> int:
    """Write judgement-shaped rows for each synset-resolved edge; return count."""
    n = skipped_vec = 0
    with open(edges_path, encoding="utf-8") as fin, \
         open(out_path, "w", encoding="utf-8") as fout:
        for i, line in enumerate(fin):
            line = line.strip()
            if not line:
                continue
            e = json.loads(line)
            if not e.get("vehicle_synset_id") or not e.get("topic_synset_id"):
                skipped_vec += 1
                log.info("skipping vec:/unresolved edge %s -> %s",
                         e.get("topic"), e.get("vehicle"))
                continue
            fout.write(json.dumps({
                "schema_version": "judgement.v2",
                # synthetic monotonic ts: latest-wins resolution stays a no-op
                "ts": f"2026-07-10T00:00:00.{i:06d}+00:00",
                "judged_by": f"judge_{e['judge_model'].split('/')[-1]}_{e['persona_version']}",
                "round": 1,
                "topic": e["topic"],
                "topic_synset_id": e["topic_synset_id"],
                "vehicle": e["vehicle"],
                "vehicle_synset_id": e["vehicle_synset_id"],
                "proposer": "sonnet_v1",
                "chain_signature": e["chain_signature"],
                "linkage": "good",
                "metaphor": e["judge_verdict"],
                "tiers": [], "tags": [],
                "confidence": "med",
                "notes": f"judge-harvest {e['scored_at_run']}",
            }) + "\n")
            n += 1
    log.info("edges_to_verdicts: %d written, %d vec/unresolved skipped", n, skipped_vec)
    return n


if __name__ == "__main__":
    import sys
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    raise SystemExit(0 if convert(sys.argv[1], sys.argv[2]) >= 0 else 1)
