"""Cache-only stand-in for the LLM judge. A replay either finds a saved response
or raises; nothing here can call a model."""
from __future__ import annotations

import collections
import socket

NETWORK_ENTRY_POINTS = (
    (socket.socket, "connect"),
    (socket.socket, "connect_ex"),
    (socket.socket, "sendto"),
    (socket, "getaddrinfo"),  # socket.create_connection goes through this
)


class CacheMiss(LookupError):
    """No saved response exists for this prompt."""


class NetworkBlocked(RuntimeError):
    """Something tried to open the network during a replay."""


def _refuse(*args, **kwargs):
    raise NetworkBlocked("replay is cache-only; network access is blocked")


def block_network() -> None:
    """Make every outbound socket call in this process raise."""
    for owner, name in NETWORK_ENTRY_POINTS:
        setattr(owner, name, _refuse)


class CacheOnlyJudge:
    """JudgeFn `(few_shot, item) -> 0/1` backed only by a {key: raw} dict.

    The harness turns a raised CacheMiss into an abstention and carries on, so
    the counters here are what says whether a result is complete.
    """

    def __init__(self, cache: dict, *, key_fn, build_prompt, parse_verdict):
        self._cache = cache
        self._key_fn = key_fn
        self._build_prompt = build_prompt
        self._parse_verdict = parse_verdict
        self.hits = 0
        self.misses = 0
        self.seen: dict[str, int] = {}
        self.gold_slots: collections.Counter = collections.Counter()

    def __call__(self, few_shot, item) -> int:
        self.seen[item["chain_signature"]] = item["y_live"]
        self.gold_slots[item["y_live"]] += 1
        key = self._key_fn(self._build_prompt(few_shot, item))
        if key not in self._cache:
            self.misses += 1
            raise CacheMiss(key)
        self.hits += 1
        return self._parse_verdict(self._cache[key])


def reportable_kappa(result: dict, *, misses: int, original_abstentions: int = 0):
    """The harness kappa, or None when the replay scored fewer items than the
    original run did (a kappa over the hits alone is a different figure)."""
    return result["kappa"] if misses <= original_abstentions else None
