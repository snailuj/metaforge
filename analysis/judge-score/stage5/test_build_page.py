"""Guards for the marking page's data: it shows what the grading tool showed
and nothing a model or a label produced, in a fixed shuffled order."""
import json
import re
from pathlib import Path

import build_page as bp

HERE = Path(__file__).resolve().parent
PAGE = HERE / "marking.html"
PAIRS = [json.loads(l) for l in (HERE.parent / "data" / "stage5_pairs.jsonl").read_text().splitlines()]


def _pair(pid, head="step"):
    return {"pair_id": pid, "chain_signature": "ab" * 32, "source": "spike_r2_v2",
            "topic": {"word": "grief", "id": "1", "kind": "noun", "meaning": "sorrow"},
            "vehicle": {"word": "ocean", "id": "2", "kind": None, "meaning": "sea"},
            "chain": [{"phrase": "grief", "head": "grief", "id": "1", "meaning": "sorrow"},
                      {"phrase": "a step", "head": head, "id": None, "meaning": None},
                      {"phrase": "ocean", "head": "ocean", "id": "2", "meaning": "sea"}],
            "families": {"Path-Geometry": True}}


def test_payload_keeps_only_what_the_grader_saw():
    shown = bp.payload([_pair("p1")], seed=1)[0]
    assert set(shown) == {"pair_id", "topic", "vehicle", "chain"}
    assert shown["topic"] == {"word": "grief", "kind": "noun", "meaning": "sorrow"}
    assert shown["chain"][1] == {"phrase": "a step", "head": "step", "meaning": None}
    assert "head" not in shown["chain"][0]  # same as the phrase, so not repeated
    text = json.dumps(shown)
    assert "ab" * 32 not in text and "spike" not in text and "Path-Geometry" not in text


def test_order_is_a_seeded_shuffle_not_the_file_order():
    pairs = [_pair(f"p{i:02d}") for i in range(30)]
    a = [p["pair_id"] for p in bp.payload(pairs, seed=7)]
    assert a == [p["pair_id"] for p in bp.payload(pairs, seed=7)]
    assert sorted(a) == [p["pair_id"] for p in pairs]
    assert a != [p["pair_id"] for p in pairs]
    assert a != [p["pair_id"] for p in bp.payload(pairs, seed=8)]


def test_page_embeds_exactly_the_built_payload():
    block = bp.read_block(PAGE.read_text())
    assert block == bp.encode(bp.payload(PAIRS, bp.PAGE_SEED))
    assert "<" not in block  # every < is written as \u003c inside the script
    assert len(json.loads(block)) == 60


def test_page_carries_no_label_model_output_or_ids():
    page = PAGE.read_text()
    outside = page.replace(bp.read_block(page), "")
    for word in ("verdict", "judge", "score", "model", "gold", "synset", "lemma", "gloss",
                 "chain_signature", "curated", "spike", "families"):
        assert word not in outside.lower(), word
    for p in PAIRS:
        assert p["chain_signature"] not in page
        assert f'"{p["topic"]["id"]}"' not in bp.read_block(page)
    # values reach the page through textContent only
    assert not re.search(r"innerHTML|outerHTML|insertAdjacentHTML|document\.write", page)
