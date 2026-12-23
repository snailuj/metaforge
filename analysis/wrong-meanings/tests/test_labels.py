import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from labels import import_labels, is_right, kappa, merge  # noqa: E402

ITEMS = {"x": {"id": "x", "candidates": [{"synset_id": "10"}, {"synset_id": "20"}]}}


def lab(fit, modifier="none"):
    return {"id": "x", "fit": fit, "modifier": modifier}


def write(tmp_path, *rows):
    (tmp_path / "s.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    return tmp_path


def test_letters_become_the_sense_ids_shown_beside_them(tmp_path):
    rows = import_labels(write(tmp_path, lab(["B"])), ITEMS)
    assert rows[0]["fit"] == ["20"]


@pytest.mark.parametrize("bad", [lab(["C"]), lab(["A"], "maybe"), {**lab([]), "id": "y"}])
def test_a_label_that_matches_no_item_letter_or_role_is_refused(tmp_path, bad):
    with pytest.raises((KeyError, ValueError)):
        import_labels(write(tmp_path, bad), ITEMS)


def test_a_repeated_item_is_refused(tmp_path):
    with pytest.raises(ValueError, match="twice"):
        import_labels(write(tmp_path, lab([]), lab([])), ITEMS)


def test_a_sense_counts_only_with_two_of_three_votes():
    assert merge(lab(["10"]), lab(["10", "20"]), lab(["20"]))["fit"] == ["10", "20"]
    assert merge(lab(["10"]), lab([]), lab(["20"]))["fit"] == []


def test_a_dispute_without_a_third_label_is_an_error():
    with pytest.raises(ValueError, match="third"):
        merge(lab(["10"]), lab([]), None)


def test_leaving_a_step_without_a_sense_is_right_only_when_none_fits():
    assert is_right(None, []) and not is_right(None, ["10"])
    assert is_right("10", ["10"]) and not is_right("10", [])


def test_kappa_matches_a_worked_example():
    x = [1] * 25 + [0] * 25
    y = [1] * 20 + [0] * 5 + [1] * 10 + [0] * 15
    assert kappa(x, y) == pytest.approx(0.4)
    assert kappa(x, x) == 1
