# DEPRECATED (grade mode retired 2026-12): feeds grade mode, whose views were deleted. Replaced by: nothing; grade mode was retired by the user.
"""Build the next-round Sonnet prompt with bad_path anti-examples + topic selection.

A bad path is a resolved verdict whose effective linkage is bad: v2 `linkage: bad`,
a linkage-forcing tag (merge / leap), or a legacy v1 `label: bad_path`. A row
that is bad only through `bad_head` is skipped, since a mis-extracted head is a
data-prep error rather than a generator fault.

Per spec section "Bootstrap loop → Anti-example selection algorithm":
- ≤target bad_paths → use all (after substantive-notes filter)
- >target → cluster by tag (merge/padding/leap/other; the structured `tags` field
  first, else the leading notes chip), proportional, max cluster_max_per_tag/cluster
- Exclude empty/short notes (< min_chars by default)

Topic selection: deterministic shuffle of remaining-topic IDs via fixed seed (SHA256 of seed string).
Already-enriched topics (collected from the grading cohorts' chain files, the
same globs the sidecar reads) are excluded.

CLI: --judgements <path> --topics-input <path> --output <path> --target 10
"""
from __future__ import annotations
import argparse
import hashlib
import json
import random
import re
import sys
from pathlib import Path
from typing import Iterable

# Allow running directly or importing from tests without installing the package.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "grading_sidecar"))

from models import effective_linkage, normalise_judgement  # noqa: E402
from paths import CHAIN_COHORTS, GRADING_COHORTS  # noqa: E402

CLUSTER_TAGS = ("merge", "padding", "leap", "other")
TAG_RE = re.compile(r"^(merge|padding|leap|other)[:\s]", re.IGNORECASE)


def filter_substantive_notes(items: list[dict], min_chars: int = 20) -> list[dict]:
    return [x for x in items if len(x.get("notes", "")) >= min_chars]


def _tag_of(item: dict) -> str:
    for tag in item.get("tags") or []:
        if tag in CLUSTER_TAGS:
            return tag
    m = TAG_RE.match(item.get("notes", ""))
    return m.group(1).lower() if m else "other"


def resolve_verdicts(judgements: list[dict]) -> list[dict]:
    """Drop any verdict named by a supersedes_ts, then latest ts wins per
    chain_signature. Mirrors grading_sidecar/signal_report.resolve_verdicts."""
    superseded = {j["supersedes_ts"] for j in judgements if j.get("supersedes_ts")}
    by_sig: dict[str, dict] = {}
    for j in sorted(judgements, key=lambda r: r.get("ts", "")):
        if j.get("ts") not in superseded:
            by_sig[j["chain_signature"]] = j
    return list(by_sig.values())


def _is_generator_bad_path(norm: dict) -> bool:
    # bad_head forces bad linkage on read, but it marks a head-extraction error,
    # so it only counts here when something else also says the path is bad.
    without_bad_head = [t for t in norm["tags"] if t != "bad_head"]
    return effective_linkage({**norm, "tags": without_bad_head}) == "bad"


def select_bad_paths(judgements: list[dict]) -> list[dict]:
    """Resolved verdicts (v1 or v2) whose path the generator got wrong."""
    resolved = [normalise_judgement(j) for j in resolve_verdicts(judgements)]
    return [n for n in resolved if _is_generator_bad_path(n)]


def select_anti_examples(items: list[dict], target: int = 10,
                          cluster_max_per_tag: int = 4,
                          min_note_chars: int = 20) -> list[dict]:
    items = filter_substantive_notes(items, min_chars=min_note_chars)
    if len(items) <= target:
        return items
    by_tag: dict[str, list[dict]] = {}
    for it in items:
        by_tag.setdefault(_tag_of(it), []).append(it)
    out: list[dict] = []
    for _tag, group in by_tag.items():
        out.extend(group[:cluster_max_per_tag])
        if len(out) >= target:
            break
    return out[:target]


def deterministic_topic_shuffle(topics: list[str], seed_str: str,
                                 exclude: Iterable[str] = ()) -> list[str]:
    exclude_set = set(exclude)
    pool = [t for t in topics if t not in exclude_set]
    seed = int.from_bytes(hashlib.sha256(seed_str.encode()).digest()[:8], "big")
    rng = random.Random(seed)
    rng.shuffle(pool)
    return pool


def enriched_chain_files(rounds_dir: Path) -> list[Path]:
    """Chain files of the grading cohorts (spike + curated, current and legacy
    names), deduplicated. The stock cohort is not round output, so it is left out."""
    files = {f for cohort in GRADING_COHORTS
             for pattern in CHAIN_COHORTS[cohort]
             for f in rounds_dir.glob(pattern)}
    return sorted(files)


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--judgements", default="data-pipeline/grading/judgements_provisional.jsonl")
    p.add_argument("--topics-input", default="data-pipeline/scripts/spike_2_topics.json")
    p.add_argument("--rounds-dir", default="data-pipeline/grading/")
    p.add_argument("--batch-size", type=int, default=20)
    p.add_argument("--seed-str", default="topics_v1")
    p.add_argument("--target-anti-examples", type=int, default=10)
    args = p.parse_args()

    # Collect bad paths from the resolved verdicts (v1 and v2 records alike)
    judgements_path = Path(args.judgements)
    judgements = []
    if judgements_path.exists():
        judgements = [json.loads(l) for l in judgements_path.read_text().splitlines() if l.strip()]
    else:
        print(f"WARNING: no judgements file at {judgements_path}; no anti-examples",
              file=sys.stderr)
    bad_paths = select_bad_paths(judgements)
    print(f"Found {len(bad_paths)} bad-path verdicts (resolved, v1 + v2)", file=sys.stderr)
    anti_examples = select_anti_examples(bad_paths, target=args.target_anti_examples)
    print(f"Selected {len(anti_examples)} anti-examples", file=sys.stderr)

    # Determine already-enriched topics from prior round files
    rounds_dir = Path(args.rounds_dir)
    enriched_topics: set[str] = set()
    for p_file in enriched_chain_files(rounds_dir):
        for line in p_file.read_text().splitlines():
            if line.strip():
                enriched_topics.add(json.loads(line)["topic"])
    print(f"Already enriched: {len(enriched_topics)} topics", file=sys.stderr)

    # Deterministic shuffle and pick the next batch
    topics_data = json.loads(Path(args.topics_input).read_text())
    all_topic_words = [t["word"] for t in topics_data.get("topics", topics_data)]
    shuffled = deterministic_topic_shuffle(all_topic_words, seed_str=args.seed_str,
                                            exclude=enriched_topics)
    next_batch = shuffled[:args.batch_size]
    print(f"Next batch ({len(next_batch)} topics): {next_batch}", file=sys.stderr)

    print(json.dumps({
        "next_batch": next_batch,
        "anti_examples": [
            {"chain": [], "notes": ae.get("notes", "")}  # actual chain phrase list left to caller
            for ae in anti_examples
        ],
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
