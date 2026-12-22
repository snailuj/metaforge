"""Guards: the replay model answers only the exact prompt under the exact model
name that was saved, and anything else raises."""
import asyncio
import json

import pytest
from inspect_ai.model import ChatMessageSystem, ChatMessageUser, get_model

import cache_only
import replay_provider

# printf 'sonnet\0judge this' | sha256sum
KEY = "2b31123f67cc1e3d624e33a782d2ba6b93514f361d68dedd7f05c54e31cc1df4"
PROMPT = "judge this"


@pytest.fixture
def saved(tmp_path):
    path = tmp_path / "replies.jsonl"
    path.write_text(
        json.dumps({"key": KEY, "raw": {"verdict": "dead"}}) + "\n\n"
        + json.dumps({"key": KEY, "raw": {"verdict": "live"}}) + "\n")
    return str(path)


def ask(saved, messages, model="replay/sonnet"):
    replay = get_model(model, cache=saved, memoize=False)
    return asyncio.run(replay.generate(messages)).completion


def test_cache_key_is_the_harness_content_address():
    assert replay_provider.cache_key("sonnet", PROMPT) == KEY


def test_hit_returns_the_latest_saved_reply_as_json(saved):
    reply = ask(saved, [ChatMessageUser(content=PROMPT)])
    assert json.loads(reply) == {"verdict": "live"}


@pytest.mark.parametrize("model, prompt", [
    ("replay/sonnet", "judge this "),
    ("replay/sonnet", "judge thiz"),
    ("replay/anthropic/claude-sonnet-4.6", PROMPT),
], ids=["trailing-space", "one-character", "other-model"])
def test_any_other_prompt_or_model_is_a_miss(saved, model, prompt):
    with pytest.raises(cache_only.CacheMiss):
        ask(saved, [ChatMessageUser(content=prompt)], model)


def test_a_system_message_is_refused_rather_than_left_out_of_the_key(saved):
    with pytest.raises(ValueError, match="one user message"):
        ask(saved, [ChatMessageSystem(content="persona"),
                    ChatMessageUser(content=PROMPT)])
