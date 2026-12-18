"""The site blocks that serve the API and the SPA compress their responses.

Rule: each Caddy site file declares `encode zstd gzip` exactly once, directly
in the site block (not inside a handle), so every route is covered and no
route is configured separately. Its match list never includes the forest's
event stream, because an encoder can hold back streamed events. /thesaurus/lookups returns about 524 KB of
JSON that gzips to 79 KB.
"""
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SITE_FILES = [
    "deploy/staging/metaforge-staging.caddy",
    "deploy/production/metaforge-prod.caddy",
]


def depth_of_encode_lines(text):
    """Return the brace depth of every `encode` directive line."""
    depth, found = 0, []
    for line in text.splitlines():
        code = line.split("#", 1)[0].strip()
        if code.split(" ")[0] == "encode":
            found.append((depth, code))
        depth += code.count("{") - code.count("}")
    return found


@pytest.mark.parametrize("path", SITE_FILES)
def test_site_block_encodes_once_at_site_level(path):
    found = depth_of_encode_lines((ROOT / path).read_text())
    assert found == [(1, "encode zstd gzip {")]


@pytest.mark.parametrize("path", SITE_FILES)
def test_encode_compresses_json_but_not_the_event_stream(path):
    text = (ROOT / path).read_text()
    block = text.split("encode zstd gzip {", 1)[1].split("\n    }", 1)[0]
    assert "header Content-Type application/json*" in block
    assert "event-stream" not in block
    assert "text/*" not in block
