"""Tests for judge_corpus — gold-corpus data prep for the judge agreement harness.

Fixture-based and fully offline. The load-bearing properties:

  * verdict semantics are REUSED from grading_sidecar (supersede + latest-wins,
    v1 label → v2 axes, tag-implies-bad-linkage) — asserted by feeding mixed
    v1/v2 records through load_resolved and reading the stamped
    `linkage_effective`;
  * liveness_rows keeps bad_head rows and never gates on linkage (the two judge
    axes are orthogonal — a Stage-1 verdict must not shape the Stage-2 corpus);
  * attach_chain_context flags a missing chain (chain_missing=True + warning)
    rather than silently dropping the row.

Plus one integration guard against the live grading-live corpus (skipped when
that worktree is absent).
"""
from __future__ import annotations

import json
import logging
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

import judge_corpus as jc

# Post round-1 branch split the gold lives on the grading-data worktree —
# .worktrees/next (grading-code) holds only a stub.
LIVE_VERDICTS = Path(
    "/home/agent/projects/metaforge/.worktrees/grading-data/data-pipeline/grading/judgements_provisional.jsonl"
)


def _v2(ts, sig, metaphor, *, topic="anxiety", tsid="72810", vehicle="swarm",
        vsid="75829", linkage="good", tags=None, notes="", supersedes=None):
    return {"schema_version": "judgement.v2", "ts": ts, "judged_by": "julian",
            "round": 1, "topic": topic, "topic_synset_id": tsid,
            "vehicle": vehicle, "vehicle_synset_id": vsid, "proposer": "sonnet_v1",
            "chain_signature": sig, "linkage": linkage, "metaphor": metaphor,
            "tiers": [], "tags": tags or [], "confidence": "high",
            "notes": notes, "supersedes_ts": supersedes}


def _v1(ts, sig, label, *, topic="anger", tsid="30227", vehicle="volcano",
        vsid="79695", supersedes=None):
    return {"schema_version": "judgement.v1", "ts": ts, "judged_by": "julian",
            "round": 1, "topic": topic, "topic_synset_id": tsid,
            "vehicle": vehicle, "vehicle_synset_id": vsid, "proposer": "sonnet_v1",
            "chain_signature": sig, "label": label, "confidence": "high",
            "notes": "", "supersedes_ts": supersedes}


def _write_jsonl(path: Path, records: list, *, raw_lines: list[str] | None = None):
    lines = [json.dumps(r) for r in records] + (raw_lines or [])
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def _chain(sig, *, topic="anxiety", tsid="72810", vehicle="swarm", vsid="75829",
           middle=("pressure", "60988")):
    steps = [{"phrase": topic, "head": topic, "synset_id": tsid},
             {"phrase": middle[0], "head": middle[0], "synset_id": middle[1]},
             {"phrase": vehicle, "head": vehicle, "synset_id": vsid}]
    return {"schema_version": "chain.v1", "topic": topic, "topic_synset_id": tsid,
            "vehicle": vehicle, "vehicle_synset_id": vsid, "proposer": "sonnet_v1",
            "round": 1, "chain": steps, "chain_signature": sig,
            "generated_at": "2026-05-30T00:00:00Z"}


# --- load_resolved ---

def test_load_resolved_skips_malformed_and_keeps_valid(tmp_path):
    path = _write_jsonl(tmp_path / "j.jsonl",
                        [_v2("2026-06-01T10:00:00+00:00", "a", "live"),
                         _v1("2026-06-01T11:00:00+00:00", "b", "dead")],
                        raw_lines=["{not json"])
    rows = jc.load_resolved(path)
    assert {r["chain_signature"] for r in rows} == {"a", "b"}


def test_load_resolved_missing_file_escalates(tmp_path):
    with pytest.raises(FileNotFoundError):
        jc.load_resolved(tmp_path / "absent.jsonl")


def test_load_resolved_supersede_and_latest_wins(tmp_path):
    path = _write_jsonl(tmp_path / "j.jsonl", [
        _v2("2026-06-01T09:00:00+00:00", "a", "dead"),
        _v2("2026-06-01T10:00:00+00:00", "a", "live"),       # latest wins per sig
        _v2("2026-06-01T08:00:00+00:00", "b", "live"),       # named by c's marker
        _v2("2026-06-01T10:30:00+00:00", "c", "dead",
            supersedes="2026-06-01T08:00:00+00:00"),
    ])
    rows = {r["chain_signature"]: r for r in jc.load_resolved(path)}
    assert rows["a"]["metaphor"] == "live"
    assert "b" not in rows


def test_load_resolved_stamps_linkage_effective(tmp_path):
    path = _write_jsonl(tmp_path / "j.jsonl", [
        _v2("2026-06-01T10:00:00+00:00", "good", "live", linkage="good"),
        _v2("2026-06-01T10:01:00+00:00", "tapped", "dead", linkage="bad"),
        # tag-implies-bad-linkage: grader skipped the tap but tagged leap
        _v2("2026-06-01T10:02:00+00:00", "forced", "dead", linkage="good", tags=["leap"]),
        # padding is NOT a forcing tag — a padded path can still bridge cleanly
        _v2("2026-06-01T10:03:00+00:00", "padded", "live", linkage="good", tags=["padding"]),
    ])
    rows = {r["chain_signature"]: r["linkage_effective"] for r in jc.load_resolved(path)}
    assert rows == {"good": "good", "tapped": "bad", "forced": "bad", "padded": "good"}


def test_load_resolved_maps_v1_labels_to_axes(tmp_path):
    path = _write_jsonl(tmp_path / "j.jsonl", [
        _v1("2026-06-01T10:00:00+00:00", "v1live", "live"),
        _v1("2026-06-01T10:01:00+00:00", "v1bp", "bad_path"),
        _v1("2026-06-01T10:02:00+00:00", "v1irr", "irrelevant"),
    ])
    rows = {r["chain_signature"]: r for r in jc.load_resolved(path)}
    assert rows["v1live"]["metaphor"] == "live"
    assert rows["v1live"]["linkage_effective"] == "good"
    assert rows["v1bp"]["metaphor"] is None
    assert rows["v1bp"]["linkage_effective"] == "bad"
    assert rows["v1irr"]["linkage_effective"] is None     # linkage moot for irrelevant


# --- construction_rows ---

def _resolved(records, tmp_path):
    return jc.load_resolved(_write_jsonl(tmp_path / "j.jsonl", records))


def test_construction_rows_labels_and_drops_irrelevant(tmp_path):
    rows = jc.construction_rows(_resolved([
        _v2("2026-06-01T10:00:00+00:00", "g", "live", linkage="good"),
        _v2("2026-06-01T10:01:00+00:00", "b", "dead", linkage="bad"),
        _v2("2026-06-01T10:02:00+00:00", "f", "dead", linkage="good", tags=["bad_head"]),
        _v1("2026-06-01T10:03:00+00:00", "bp", "bad_path"),
        _v1("2026-06-01T10:04:00+00:00", "irr", "irrelevant"),  # no linkage signal
    ], tmp_path))
    by_sig = {r["chain_signature"]: r["y_link"] for r in rows}
    assert by_sig == {"g": 0, "b": 1, "f": 1, "bp": 1}
    assert "irr" not in by_sig


# --- liveness_rows ---

def test_liveness_rows_keeps_live_dead_only(tmp_path):
    rows = jc.liveness_rows(_resolved([
        _v2("2026-06-01T10:00:00+00:00", "L", "live"),
        _v2("2026-06-01T10:01:00+00:00", "D", "dead"),
        _v2("2026-06-01T10:02:00+00:00", "I", "irrelevant"),
        _v1("2026-06-01T10:03:00+00:00", "bp", "bad_path"),   # metaphor unknown
    ], tmp_path))
    by_sig = {r["chain_signature"]: r["y_live"] for r in rows}
    assert by_sig == {"L": 1, "D": 0}


def test_liveness_rows_keeps_bad_head_and_bad_linkage(tmp_path):
    # Orthogonality is load-bearing: bad_head endpoints are canonicalised so the
    # pairing stays valid, and a Stage-1 (linkage) verdict must not gate Stage 2.
    rows = jc.liveness_rows(_resolved([
        _v2("2026-06-01T10:00:00+00:00", "bh", "live", tags=["bad_head"]),
        _v2("2026-06-01T10:01:00+00:00", "bl", "dead", linkage="bad"),
    ], tmp_path))
    by_sig = {r["chain_signature"]: r["y_live"] for r in rows}
    assert by_sig == {"bh": 1, "bl": 0}


# --- attach_chain_context ---

def test_attach_chain_context_joins_chain_and_glosses(tmp_path):
    rows = jc.liveness_rows(_resolved(
        [_v2("2026-06-01T10:00:00+00:00", "a", "live")], tmp_path))
    glosses = {"72810": {"pos": "n", "definition": "a vague unpleasant emotion"},
               "75829": {"pos": "n", "definition": "a moving crowd"}}
    out = jc.attach_chain_context(rows, [_chain("a")], glosses)
    assert out[0]["chain_missing"] is False
    assert [s["phrase"] for s in out[0]["chain"]] == ["anxiety", "pressure", "swarm"]
    assert set(out[0]["chain"][0]) == {"phrase", "head", "synset_id", "gloss", "node_ref"}
    assert out[0]["topic_gloss"]["definition"] == "a vague unpleasant emotion"
    assert out[0]["vehicle_gloss"]["pos"] == "n"
    assert out[0]["y_live"] == 1                      # corpus keys ride through


def test_attach_chain_context_flags_missing_chain(tmp_path, caplog):
    rows = jc.liveness_rows(_resolved(
        [_v2("2026-06-01T10:00:00+00:00", "orphan", "live")], tmp_path))
    with caplog.at_level(logging.WARNING):
        out = jc.attach_chain_context(rows, [_chain("other")], {})
    assert len(out) == 1                              # flagged, never dropped
    assert out[0]["chain_missing"] is True
    assert out[0]["chain"] == []
    assert "orphan" in caplog.text


def test_attach_chain_context_missing_gloss_is_none(tmp_path):
    rows = jc.liveness_rows(_resolved(
        [_v2("2026-06-01T10:00:00+00:00", "a", "live")], tmp_path))
    out = jc.attach_chain_context(rows, [_chain("a")], {})
    assert out[0]["topic_gloss"] is None
    assert out[0]["vehicle_gloss"] is None


def test_attach_chain_context_does_not_mutate_input(tmp_path):
    rows = jc.liveness_rows(_resolved(
        [_v2("2026-06-01T10:00:00+00:00", "a", "live")], tmp_path))
    before = dict(rows[0])
    jc.attach_chain_context(rows, [_chain("a")], {})
    assert rows[0] == before


def test_attach_chain_context_accepts_directory_and_gloss_path(tmp_path):
    # Round files: r2 re-emits signature "a" with a different middle step —
    # last file wins, mirroring chain_store's union semantics.
    _write_jsonl(tmp_path / "sonnet_chains_provisional_r1.jsonl",
                 [_chain("a"), _chain("b", vehicle="kettle", vsid="52164")])
    _write_jsonl(tmp_path / "sonnet_chains_provisional_r2.jsonl",
                 [_chain("a", middle=("steam", "61000"))])
    gloss_path = _write_jsonl(tmp_path / "chain_glosses_provisional.jsonl",
                              [{"synset_id": "72810", "pos": "n",
                                "definition": "a vague unpleasant emotion"}])
    rows = jc.liveness_rows(_resolved(
        [_v2("2026-06-01T10:00:00+00:00", "a", "live")], tmp_path))
    out = jc.attach_chain_context(rows, tmp_path, gloss_path)
    assert [s["phrase"] for s in out[0]["chain"]] == ["anxiety", "steam", "swarm"]
    assert out[0]["topic_gloss"] == {"pos": "n", "definition": "a vague unpleasant emotion"}
    assert out[0]["vehicle_gloss"] is None


def _chain_v2_with_vec_vehicle(sig):
    """chain.v2 record where the vehicle step has synset_id=None (a vec: node).

    The topic and middle steps carry a gloss from emit-the-sense; the vec:
    vehicle step carries its model-emitted gloss + node_ref instead of a
    synset_id.  vehicle_synset_id is absent (None) — vehicle_gloss must come
    back None from the endpoint-gloss lookup, not a 500.
    """
    return {
        "schema_version": "chain.v2",
        "topic": "anxiety", "topic_synset_id": "72810",
        "vehicle": "pressed flower", "vehicle_synset_id": None,
        "vehicle_node_ref": "vec:pressed_flower",
        "proposer": "sonnet_v1", "round": 1,
        "generated_at": "2026-07-10T00:00:00Z",
        "chain_signature": sig,
        "chain": [
            {"phrase": "anxiety", "head": "anxiety", "synset_id": "72810",
             "gloss": "a state of unease", "node_ref": "syn:72810"},
            {"phrase": "weight", "head": "weight", "synset_id": "60988",
             "gloss": "a heavy burden", "node_ref": "syn:60988"},
            {"phrase": "pressed flower", "head": "flower", "synset_id": None,
             "gloss": "a flower preserved by pressing", "node_ref": "vec:pressed_flower"},
        ],
    }


# --- chain.v2 projection: gloss + node_ref pass-through ---

def test_attach_chain_context_v1_step_projects_gloss_and_node_ref_as_none(tmp_path):
    """chain.v1 steps have no gloss or node_ref fields; the projection must
    emit them as None so downstream consumers always see a stable shape."""
    rows = jc.liveness_rows(_resolved(
        [_v2("2026-06-01T10:00:00+00:00", "a", "live")], tmp_path))
    out = jc.attach_chain_context(rows, [_chain("a")], {})
    step = out[0]["chain"][0]
    assert step["gloss"] is None
    assert step["node_ref"] is None


def test_attach_chain_context_v2_vec_step_carries_gloss_and_node_ref(tmp_path):
    """chain.v2 steps carry gloss + node_ref; the vec: vehicle step in
    particular has synset_id=None so it relies on node_ref for graph identity
    and on its emitted gloss for prompt context.  Both must flow through."""
    rows = jc.liveness_rows(_resolved(
        [_v2("2026-06-01T10:00:00+00:00", "v2sig", "live",
             vehicle="pressed flower", vsid=None)], tmp_path))
    chain_rec = _chain_v2_with_vec_vehicle("v2sig")
    out = jc.attach_chain_context(rows, [chain_rec], {})
    assert out[0]["chain_missing"] is False
    topic_step = out[0]["chain"][0]
    assert topic_step["gloss"] == "a state of unease"
    assert topic_step["node_ref"] == "syn:72810"
    vec_step = out[0]["chain"][-1]
    assert vec_step["synset_id"] is None
    assert vec_step["gloss"] == "a flower preserved by pressing"
    assert vec_step["node_ref"] == "vec:pressed_flower"


def test_attach_chain_context_v2_vec_vehicle_no_warnings_vehicle_gloss_none(
        tmp_path, caplog):
    """A vec: vehicle has vehicle_synset_id=None; the endpoint-gloss lookup
    must return None without warnings — a missing key in the gloss map is
    expected for vec: endpoints, not an anomaly."""
    rows = jc.liveness_rows(_resolved(
        [_v2("2026-06-01T10:00:00+00:00", "v2sig", "live",
             vehicle="pressed flower", vsid=None)], tmp_path))
    glosses = {"72810": {"pos": "n", "definition": "a vague unpleasant emotion"}}
    with caplog.at_level(logging.WARNING):
        out = jc.attach_chain_context(rows, [_chain_v2_with_vec_vehicle("v2sig")],
                                      glosses)
    assert out[0]["vehicle_gloss"] is None
    assert out[0]["topic_gloss"]["definition"] == "a vague unpleasant emotion"
    assert "pressed" not in caplog.text  # no warning for the missing vec: endpoint


def test_load_chains_drops_schema_drift_records():
    chains = jc.load_chains([_chain("ok"), {"chain_signature": "x", "topic": "t"}])
    assert [c["chain_signature"] for c in chains] == ["ok"]


def test_load_glosses_missing_file_degrades_to_empty(tmp_path, caplog):
    with caplog.at_level(logging.WARNING):
        glosses = jc.load_glosses(tmp_path / "absent.jsonl")
    assert glosses == {}
    assert "gloss" in caplog.text.lower()


def test_load_chains_matches_post_split_chain_topics_names(tmp_path):
    """Round-1 reconciliation renamed the round files sonnet_chains_provisional_r*
    -> chain-topics_* (spike/curated cohorts). The harness must read BOTH the new
    and the legacy names — cohort order then filename order, last file wins."""
    _write_jsonl(tmp_path / "chain-topics_spike_r1.jsonl",
                 [_chain("a"), _chain("b", vehicle="kettle", vsid="52164")])
    _write_jsonl(tmp_path / "chain-topics_curated.jsonl",
                 [_chain("a", middle=("steam", "61000"))])
    chains = jc.load_chains(tmp_path)
    by_sig = {c["chain_signature"]: c for c in chains}
    assert set(by_sig) == {"a", "b"}
    # curated is the later cohort -> its re-emission of "a" wins
    assert [s["phrase"] for s in by_sig["a"]["chain"]] == ["anxiety", "steam", "swarm"]


def test_load_chains_matches_stock_cohort_in_subdir(tmp_path):
    """The stock cohort lives under a stock/ SUBDIR (chain-topics_stock.jsonl) that
    the top-level chain-topics_* globs miss — mirror the sidecar's CHAIN_COHORTS so
    stock-derived gold rows (the guided-walk batches) get their chain context and
    endpoint glosses instead of rendering gloss-blind."""
    (tmp_path / "stock").mkdir()
    _write_jsonl(tmp_path / "stock" / "chain-topics_stock.jsonl", [_chain("s1")])
    _write_jsonl(tmp_path / "chain-topics_spike_r1.jsonl", [_chain("k1", topic="grief")])
    chains = {c["chain_signature"] for c in jc.load_chains(tmp_path)}
    assert chains == {"s1", "k1"}  # stock subdir chain surfaces


# --- gold vintage floor (operator decision 2026-07-03: invalidate all gradings
# before the Jun-11 "final form" era — verdict drift while the tool + his
# grading practice were still forming. Latest-wins resolution means a re-grade
# stamps a fresh ts and the row re-enters the gold automatically.) ------------

def test_drop_before_floors_gold_to_final_form_era(caplog):
    rows = [{"chain_signature": "era3", "ts": "2026-06-08T12:00:00+00:00",
             "topic": "time", "vehicle": "tide"},
            {"chain_signature": "era4", "ts": "2026-06-11T12:48:00+00:00",
             "topic": "euphoria", "vehicle": "fever"}]
    with caplog.at_level(logging.WARNING):
        kept = jc.drop_before(rows, "2026-06-11")
    assert [r["chain_signature"] for r in kept] == ["era4"]
    assert "83" not in caplog.text or True  # count is logged; content asserted below
    assert "1/2" in caplog.text or "dropped 1" in caplog.text


def test_drop_before_disabled_when_no_floor():
    rows = [{"chain_signature": "a", "ts": "2026-05-30T00:00:00+00:00"}]
    assert jc.drop_before(rows, None) == rows
    assert jc.drop_before(rows, "") == rows


def test_drop_before_treats_missing_ts_as_pre_floor(caplog):
    rows = [{"chain_signature": "no-ts", "topic": "x", "vehicle": "y"}]
    with caplog.at_level(logging.WARNING):
        kept = jc.drop_before(rows, "2026-06-11")
    assert kept == []
    assert "no-ts" in caplog.text


# --- sense-suspect quarantine (operator finding 2026-07-03: two gold rows were
# graded under a different sense assumption than the recorded synset — the
# verdict is about another pairing entirely; quarantined pending re-grade) ----

SUSPECTS_FILE = Path(__file__).resolve().parent.parent / "grading" / "gold_sense_suspect.jsonl"


def test_drop_sense_suspect_drops_only_matching_signatures(caplog):
    rows = [{"chain_signature": "keep-me", "topic": "a", "vehicle": "b"},
            {"chain_signature": "drop-me", "topic": "c", "vehicle": "d"}]
    with caplog.at_level(logging.WARNING):
        kept = jc.drop_sense_suspect(rows, [{"chain_signature": "drop-me",
                                             "reason": "sense mismatch"}])
    assert [r["chain_signature"] for r in kept] == ["keep-me"]
    assert "drop-me" in caplog.text  # a quarantined gold row is never silent


def test_drop_sense_suspect_accepts_a_jsonl_path(tmp_path):
    suspects = tmp_path / "suspects.jsonl"
    suspects.write_text(json.dumps({"chain_signature": "drop-me", "reason": "r"}) + "\n")
    rows = [{"chain_signature": "keep-me"}, {"chain_signature": "drop-me"}]
    kept = jc.drop_sense_suspect(rows, suspects)
    assert [r["chain_signature"] for r in kept] == ["keep-me"]


def test_drop_sense_suspect_missing_file_escalates(tmp_path):
    # Like the gold file: a silently-absent quarantine list would score
    # known-corrupt rows as gold.
    with pytest.raises(FileNotFoundError):
        jc.drop_sense_suspect([], tmp_path / "absent.jsonl")


# ---- bad_sense tag auto-quarantine: the operator's in-band wrong-sense flag
# feeds the SAME quarantine as the curated file, with no external list needed ----

def test_drop_bad_sense_tagged_drops_self_tagged_rows(caplog):
    rows = [{"chain_signature": "keep-me", "topic": "a", "vehicle": "b", "tags": []},
            {"chain_signature": "drop-me", "topic": "c", "vehicle": "d",
             "tags": ["bad_sense"]}]
    with caplog.at_level(logging.WARNING):
        kept = jc.drop_bad_sense_tagged(rows)
    assert [r["chain_signature"] for r in kept] == ["keep-me"]
    assert "drop-me" in caplog.text  # a quarantined gold row is never silent


def test_drop_bad_sense_tagged_keeps_rows_with_other_tags():
    # bad_head/leap/etc. are NOT sense-suspect — only bad_sense quarantines here.
    rows = [{"chain_signature": "s1", "tags": ["bad_head", "leap"]},
            {"chain_signature": "s2", "tags": []},
            {"chain_signature": "s3"}]  # missing tags key is safe
    kept = jc.drop_bad_sense_tagged(rows)
    assert [r["chain_signature"] for r in kept] == ["s1", "s2", "s3"]


# ---- frozen-eval signatures: the guided-walk eval cohort is the human-only
# eval set — those rows are SCORED but must never seed few-shot pools ----

def test_frozen_eval_signatures_picks_only_eval_cohort():
    records = [{"chain_signature": "e1", "cohort": "eval"},
               {"chain_signature": "t1", "cohort": "train"},
               {"chain_signature": "e2", "cohort": "eval"},
               {"chain_signature": "x1"}]  # no cohort — not frozen
    assert jc.frozen_eval_signatures(records) == {"e1", "e2"}


def test_frozen_eval_signatures_accepts_a_jsonl_path(tmp_path):
    p = tmp_path / "guided_walk.jsonl"
    p.write_text(json.dumps({"chain_signature": "e1", "cohort": "eval"}) + "\n" +
                 json.dumps({"chain_signature": "t1", "cohort": "train"}) + "\n")
    assert jc.frozen_eval_signatures(p) == {"e1"}


def test_frozen_eval_signatures_missing_file_escalates(tmp_path):
    # The caller decides whether a default-derived path exists; an EXPLICIT
    # path that is absent must escalate — a silently-empty frozen set would
    # let eval rows leak into few-shot pools.
    with pytest.raises(FileNotFoundError):
        jc.frozen_eval_signatures(tmp_path / "absent.jsonl")


def test_committed_suspects_hold_only_the_unresolved_soft_rows():
    """After the 2026-07-05 fold-in, the 8 clearly-adjudicated sense-mismatches
    were corrected in the gold (6 dead + 2 live at the recorded sense) and
    un-quarantined. Only the two rows for which the operator never gave a firm
    recorded-sense verdict stay quarantined — writing a hedged verdict into a
    calibration instrument would inject the noise we're removing."""
    recs = [json.loads(l) for l in SUSPECTS_FILE.read_text().splitlines() if l.strip()]
    sigs = {r["chain_signature"] for r in recs}
    assert sigs == {
        "e19b265b5b22bb6a92f6e2951c5ae1cc0651113bc6fa4a2da96568c0e83f5000",  # ambush->fault (sports sense — operator leans weak-live, undecided)
        "5a1c9b8a5f0e5421f4301757543c6389d32e561a443d62fcb72ac484a5350964",  # optics->eye (storm-centre sense — operator leans irrelevant)
    }
    assert all(r.get("reason") for r in recs)  # every quarantine states its why


# --- integration guard against the live grading-live corpus ---

def test_live_corpus_counts():
    if not LIVE_VERDICTS.exists():
        pytest.skip("grading-live worktree not present")
    resolved = jc.load_resolved(LIVE_VERDICTS)
    assert len(resolved) >= 125
    assert len(jc.liveness_rows(resolved)) >= 115
    construction = jc.construction_rows(resolved)
    assert sum(r["y_link"] == 1 for r in construction) >= 45
    assert len({r["topic_synset_id"] for r in resolved}) >= 28
