"""Inspect model provider `replay/<model name>`: returns the reply the old harness
saved for this exact prompt, and raises CacheMiss for anything else.

The model arg `cache` is the harness's saved-reply JSONL. Nothing here opens the
network; a caller that wants that enforced uses cache_only.block_network().
"""
from __future__ import annotations

import hashlib
import json
import logging
import sys
from pathlib import Path

from inspect_ai.model import GenerateConfig, ModelAPI, ModelOutput, modelapi

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))  # cache_only

from cache_only import CacheMiss  # noqa: E402

log = logging.getLogger(__name__)


def cache_key(model: str, prompt: str) -> str:
    """judge_llm.cache_key of the pinned harness: sha256(model NUL prompt)."""
    return hashlib.sha256(f"{model}\0{prompt}".encode("utf-8")).hexdigest()


def load_replies(path: str) -> dict:
    """{key: raw}; the latest line wins, as in the harness's append-only file."""
    replies = {}
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                record = json.loads(line)
                replies[record["key"]] = record["raw"]
    log.info("loaded %d saved replies from %s", len(replies), path)
    return replies


class ReplayAPI(ModelAPI):
    def __init__(self, model_name, base_url=None, api_key=None,
                 config=GenerateConfig(), *, cache: str):
        super().__init__(model_name, base_url, api_key, [], config)
        self._replies = load_replies(cache)

    async def generate(self, input, tools, tool_choice, config) -> ModelOutput:
        # Only the user text is in the key, so any other message would go unchecked.
        if len(input) != 1 or input[0].role != "user" or not isinstance(input[0].content, str):
            raise ValueError("replay needs exactly one user message of plain text, got "
                             f"{[m.role for m in input]}")
        key = cache_key(self.model_name, input[0].content)
        if key not in self._replies:
            raise CacheMiss(key)
        return ModelOutput.from_content(self.model_name, json.dumps(self._replies[key]))


@modelapi(name="replay")
def replay():
    return ReplayAPI
