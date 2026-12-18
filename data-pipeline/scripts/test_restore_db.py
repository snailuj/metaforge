"""restore_db.sh rebuilds lexicon_v2.db from a SQL dump on every deploy.

Rule guarded: a database rebuilt by restore_db.sh always has the
lemmas-by-synset index, whether or not the dump carries it. Without it every
/thesaurus/lookup scans the whole lemmas table once per sense.
"""
import shutil
import sqlite3
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).parent / "restore_db.sh"

pytestmark = pytest.mark.skipif(
    shutil.which("sqlite3") is None, reason="sqlite3 CLI not installed"
)

DUMP_WITHOUT_INDEX = """
CREATE TABLE synsets (synset_id TEXT PRIMARY KEY, pos TEXT, definition TEXT);
CREATE TABLE lemmas (lemma TEXT, synset_id TEXT, PRIMARY KEY (lemma, synset_id));
INSERT INTO synsets VALUES ('s1', 'v', 'move fast'), ('s2', 'n', 'a jog');
INSERT INTO lemmas VALUES ('run', 's1'), ('run', 's2'), ('sprint', 's1');
"""

DUMP_WITH_INDEX = DUMP_WITHOUT_INDEX + """
CREATE INDEX idx_lemmas_synset_id ON lemmas(synset_id);
"""


def restore(tmp_path, dump_sql):
    dump = tmp_path / "dump.sql"
    dump.write_text(dump_sql)
    db = tmp_path / "out.db"
    result = subprocess.run(
        ["bash", str(SCRIPT), str(dump), str(db)],
        capture_output=True, text=True,
    )
    return result, db


def lemma_indexes(db):
    """Return [(index name, first column)] for the named index on lemmas."""
    con = sqlite3.connect(db)
    try:
        names = con.execute(
            "SELECT name FROM sqlite_master "
            "WHERE type='index' AND tbl_name='lemmas' AND name='idx_lemmas_synset_id'"
        ).fetchall()
        return [
            (name, con.execute(f"PRAGMA index_info({name})").fetchone()[2])
            for (name,) in names
        ]
    finally:
        con.close()


def test_restore_adds_lemmas_synset_index_when_dump_lacks_it(tmp_path):
    result, db = restore(tmp_path, DUMP_WITHOUT_INDEX)
    assert result.returncode == 0, result.stderr
    assert lemma_indexes(db) == [("idx_lemmas_synset_id", "synset_id")]
    assert "idx_lemmas_synset_id" in result.stdout


def test_restore_succeeds_when_dump_already_has_the_index(tmp_path):
    result, db = restore(tmp_path, DUMP_WITH_INDEX)
    assert result.returncode == 0, result.stderr
    assert lemma_indexes(db) == [("idx_lemmas_synset_id", "synset_id")]


def test_restore_twice_over_the_same_db_path_is_idempotent(tmp_path):
    restore(tmp_path, DUMP_WITHOUT_INDEX)
    result, db = restore(tmp_path, DUMP_WITHOUT_INDEX)
    assert result.returncode == 0, result.stderr
    assert lemma_indexes(db) == [("idx_lemmas_synset_id", "synset_id")]
    con = sqlite3.connect(db)
    assert con.execute("SELECT count(*) FROM lemmas").fetchone() == (3,)
    con.close()
