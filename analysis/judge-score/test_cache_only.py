"""Guards: a replay never reaches the network, and never reports a kappa built
from anything but saved responses."""
import socket

import pytest

import cache_only


def _judge(cache):
    return cache_only.CacheOnlyJudge(
        cache, key_fn=lambda prompt: "k:" + prompt,
        build_prompt=lambda few_shot, item: f"{len(few_shot)}/{item['chain_signature']}",
        parse_verdict=lambda raw: {"live": 1, "dead": 0}[raw])


def _item(sig, gold):
    return {"chain_signature": sig, "y_live": gold}


def test_saved_response_is_returned_and_counted_as_a_hit():
    judge = _judge({"k:2/a": "live", "k:2/b": "dead"})
    assert judge([0, 0], _item("a", 1)) == 1
    assert judge([0, 0], _item("b", 1)) == 0
    assert (judge.hits, judge.misses) == (2, 0)


def test_missing_response_raises_and_is_counted():
    judge = _judge({"k:2/a": "live"})
    with pytest.raises(cache_only.CacheMiss):
        judge([0, 0, 0], _item("a", 1))  # same item, different few-shot block
    assert (judge.hits, judge.misses) == (0, 1)


def test_every_presented_item_is_recorded_hit_or_miss():
    judge = _judge({"k:0/a": "live"})
    judge([], _item("a", 0))
    for _ in range(2):
        with pytest.raises(cache_only.CacheMiss):
            judge([], _item("b", 1))
    assert judge.seen == {"a": 0, "b": 1}
    assert judge.gold_slots == {0: 1, 1: 2}


def test_kappa_is_withheld_when_any_call_missed():
    result = {"kappa": 0.4}
    assert cache_only.reportable_kappa(result, misses=1) is None


def test_kappa_is_reported_when_every_call_hit():
    assert cache_only.reportable_kappa({"kappa": 0.4}, misses=0) == 0.4


def test_kappa_tolerates_exactly_the_original_abstentions():
    result = {"kappa": 0.4}
    assert cache_only.reportable_kappa(result, misses=2, original_abstentions=2) == 0.4
    assert cache_only.reportable_kappa(result, misses=3, original_abstentions=2) is None


@pytest.fixture
def restored_socket(monkeypatch):
    for owner, name in cache_only.NETWORK_ENTRY_POINTS:
        monkeypatch.setattr(owner, name, getattr(owner, name))


@pytest.mark.parametrize("attempt", [
    lambda s: s.connect(("127.0.0.1", 9)),
    lambda s: s.connect_ex(("127.0.0.1", 9)),
    lambda s: s.sendto(b"x", ("127.0.0.1", 9)),
    lambda s: socket.create_connection(("127.0.0.1", 9)),
    lambda s: socket.getaddrinfo("localhost", 9),
], ids=["connect", "connect_ex", "sendto", "create_connection", "getaddrinfo"])
def test_blocked_network_raises_on_every_way_out(restored_socket, attempt):
    cache_only.block_network()
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        with pytest.raises(cache_only.NetworkBlocked):
            attempt(sock)
