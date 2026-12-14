import json
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_next_round_prompt import (
    select_anti_examples, deterministic_topic_shuffle, filter_substantive_notes
)

def test_filter_excludes_short_notes():
    items = [
        {"notes": "merge: sideways step here clearly", "chain_signature": "a"},
        {"notes": "x", "chain_signature": "b"},
        {"notes": "", "chain_signature": "c"},
    ]
    out = filter_substantive_notes(items, min_chars=20)
    assert [x["chain_signature"] for x in out] == ["a"]

def test_select_uses_all_when_few():
    items = [{"notes": "merge: something quite long here indeed", "chain_signature": str(i)} for i in range(3)]
    result = select_anti_examples(items, target=10)
    assert len(result) == 3

def test_select_clusters_by_tag_prefix_proportionally():
    items = (
        [{"notes": "merge: " + "x"*30, "chain_signature": f"m{i}"} for i in range(8)]
        + [{"notes": "padding: " + "x"*30, "chain_signature": f"p{i}"} for i in range(8)]
    )
    result = select_anti_examples(items, target=10, cluster_max_per_tag=4)
    merge = sum(1 for r in result if r["notes"].startswith("merge:"))
    padding = sum(1 for r in result if r["notes"].startswith("padding:"))
    assert merge <= 4 and padding <= 4
    assert len(result) <= 10

def test_select_excludes_empty_or_short_notes_even_when_few():
    items = [
        {"notes": "x", "chain_signature": "a"},  # too short
        {"notes": "merge: substantive enough note here", "chain_signature": "b"},
    ]
    result = select_anti_examples(items, target=10)
    assert len(result) == 1
    assert result[0]["chain_signature"] == "b"

def test_deterministic_topic_shuffle_reproducible():
    topics = ["a", "b", "c", "d", "e"]
    s1 = deterministic_topic_shuffle(topics, seed_str="topics_v1")
    s2 = deterministic_topic_shuffle(topics, seed_str="topics_v1")
    assert s1 == s2

def test_deterministic_topic_shuffle_excludes_already_used():
    topics = ["a", "b", "c", "d", "e"]
    shuffled = deterministic_topic_shuffle(topics, seed_str="topics_v1", exclude={"b", "d"})
    assert "b" not in shuffled and "d" not in shuffled
    assert len(shuffled) == 3

def test_deterministic_topic_shuffle_different_seeds_differ():
    topics = list("abcdefghijklmnop")
    s1 = deterministic_topic_shuffle(topics, seed_str="seed_1")
    s2 = deterministic_topic_shuffle(topics, seed_str="seed_2")
    # Same set, different order (with very high probability for 16 items)
    assert set(s1) == set(s2)
    assert s1 != s2


# --- bad-path selection reads the v2 verdict model (and legacy v1) ---

from build_next_round_prompt import select_bad_paths, main  # noqa: E402

_SIG = "a" * 64


def _v2(sig=_SIG, ts="2026-06-01T08:00:00+00:00", linkage="good", metaphor="live",
        tags=(), notes="merge: the middle hop only works as a merged concept", **kw):
    return {"schema_version": "judgement.v2", "ts": ts, "chain_signature": sig,
            "linkage": linkage, "metaphor": metaphor, "tags": list(tags),
            "notes": notes, **kw}


def _v1(sig=_SIG, ts="2026-05-31T08:00:00+00:00", label="bad_path",
        notes="leap: no step between harbour and verdict at all"):
    return {"schema_version": "judgement.v1", "ts": ts, "chain_signature": sig,
            "label": label, "notes": notes}


def test_select_bad_paths_reads_v2_linkage_bad():
    out = select_bad_paths([_v2(linkage="bad")])
    assert [j["chain_signature"] for j in out] == [_SIG]


def test_select_bad_paths_skips_v2_good_linkage():
    assert select_bad_paths([_v2(linkage="good")]) == []


def test_select_bad_paths_still_reads_legacy_v1_bad_path():
    assert len(select_bad_paths([_v1(label="bad_path")])) == 1
    assert select_bad_paths([_v1(label="live")]) == []


def test_select_bad_paths_counts_linkage_forcing_tags():
    # merge / leap imply bad linkage even when the toggle was left on good.
    assert len(select_bad_paths([_v2(linkage="good", tags=["leap"])])) == 1
    assert len(select_bad_paths([_v2(linkage="good", tags=["merge"])])) == 1


def test_select_bad_paths_ignores_bad_head_alone():
    # bad_head is a head-extraction error, not a generator fault: no anti-example.
    assert select_bad_paths([_v2(linkage="good", tags=["bad_head"])]) == []
    # An explicit bad linkage still counts when bad_head rides along.
    assert len(select_bad_paths([_v2(linkage="bad", tags=["bad_head"])])) == 1


def test_select_bad_paths_latest_verdict_wins_across_versions():
    old_v1 = _v1(ts="2026-05-31T08:00:00+00:00", label="bad_path")
    new_v2 = _v2(ts="2026-06-01T08:00:00+00:00", linkage="good")
    assert select_bad_paths([new_v2, old_v1]) == []
    regraded_bad = _v2(ts="2026-06-02T08:00:00+00:00", linkage="bad")
    assert len(select_bad_paths([old_v1, new_v2, regraded_bad])) == 1


def test_select_bad_paths_drops_superseded_verdict():
    bad = _v2(ts="2026-06-02T08:00:00+00:00", linkage="bad")
    correction = _v2(sig="b" * 64, ts="2026-06-01T08:00:00+00:00", linkage="good",
                     supersedes_ts="2026-06-02T08:00:00+00:00")
    assert select_bad_paths([bad, correction]) == []


def test_select_clusters_by_structured_tag_before_notes_chip():
    # v2 rows carry the tag in `tags`; notes need not start with a chip.
    items = (
        [_v2(sig=f"{i:064x}", linkage="bad", tags=["leap"],
             notes="no step between these two at all, " + "x" * 10) for i in range(8)]
        + [_v2(sig=f"{i + 100:064x}", linkage="bad", tags=["padding"],
               notes="three hops say the same thing, " + "x" * 10) for i in range(8)]
    )
    result = select_anti_examples(items, target=10, cluster_max_per_tag=4)
    leap = sum(1 for r in result if r["tags"] == ["leap"])
    padding = sum(1 for r in result if r["tags"] == ["padding"])
    assert leap == 4 and padding == 4


def test_main_runs_on_mixed_v1_v2_judgements(tmp_path, monkeypatch, capsys):
    judgements = tmp_path / "judgements.jsonl"
    judgements.write_text("\n".join(json.dumps(j) for j in [
        _v1(sig="c" * 64, label="live"),
        _v2(sig=_SIG, linkage="bad"),
    ]) + "\n")
    topics = tmp_path / "topics.json"
    topics.write_text(json.dumps({"topics": [{"word": "anchor"}, {"word": "tide"}]}))
    monkeypatch.setattr(sys, "argv", [
        "build_next_round_prompt.py", "--judgements", str(judgements),
        "--topics-input", str(topics), "--rounds-dir", str(tmp_path),
    ])
    assert main() == 0
    out = json.loads(capsys.readouterr().out)
    assert [ae["notes"] for ae in out["anti_examples"]] == [
        "merge: the middle hop only works as a merged concept"
    ]


# --- already-enriched topics are read from the current round-file names ---

def _chain_line(topic):
    return json.dumps({"schema_version": "chain.v1", "topic": topic, "vehicle": "x"})


def _run_main(tmp_path, monkeypatch, capsys):
    topics = tmp_path / "topics.json"
    topics.write_text(json.dumps({"topics": [{"word": w} for w in
                                             ("anchor", "tide", "verdict", "harbour")]}))
    monkeypatch.setattr(sys, "argv", [
        "build_next_round_prompt.py", "--judgements", str(tmp_path / "none.jsonl"),
        "--topics-input", str(topics), "--rounds-dir", str(tmp_path),
    ])
    assert main() == 0
    return set(json.loads(capsys.readouterr().out)["next_batch"])


def test_main_excludes_topics_in_chain_topics_round_files(tmp_path, monkeypatch, capsys):
    (tmp_path / "chain-topics_spike_r1.jsonl").write_text(_chain_line("anchor") + "\n")
    (tmp_path / "chain-topics_curated.jsonl").write_text(_chain_line("tide") + "\n")
    assert _run_main(tmp_path, monkeypatch, capsys) == {"verdict", "harbour"}


def test_main_still_excludes_legacy_round_file_names(tmp_path, monkeypatch, capsys):
    (tmp_path / "sonnet_chains_provisional_r1.jsonl").write_text(_chain_line("anchor") + "\n")
    assert _run_main(tmp_path, monkeypatch, capsys) == {"tide", "verdict", "harbour"}


def test_main_ignores_stock_cohort(tmp_path, monkeypatch, capsys):
    (tmp_path / "stock").mkdir()
    (tmp_path / "stock" / "chain-topics_stock.jsonl").write_text(_chain_line("anchor") + "\n")
    assert "anchor" in _run_main(tmp_path, monkeypatch, capsys)
