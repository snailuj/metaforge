"""Audit: is the intermediate-hop signal genuinely new and robust?

Re-runs the headline computations from scratch and probes four concerns:
  (a) endpoint_cos_dist corr=1.000 with cascade cosine_distance — confirm.
  (b) corr(max_hop_cos, endpoint_cos_dist) — independent or just correlated?
  (c) Does [max_hop_cos, std_hop_cos] beat [endpoint_cos_dist] within-topic?
  (d) Sensitivity of the 0.674 within-topic AUC to centroid-coverage
      completeness (which chains have all hops vs drop some).
"""

import json
from collections import defaultdict
from itertools import combinations

import numpy as np

GRAPH = "../output/graph_features.jsonl"
CASCADE = "../output/cascade_features.jsonl"


def load(path):
    with open(path) as f:
        return [json.loads(l) for l in f if l.strip()]


def pearson(x, y):
    x = np.asarray(x, float)
    y = np.asarray(y, float)
    m = ~(np.isnan(x) | np.isnan(y))
    x, y = x[m], y[m]
    if len(x) < 3 or np.std(x) == 0 or np.std(y) == 0:
        return float("nan"), len(x)
    return float(np.corrcoef(x, y)[0, 1]), len(x)


def spearman(x, y):
    x = np.asarray(x, float)
    y = np.asarray(y, float)
    m = ~(np.isnan(x) | np.isnan(y))
    x, y = x[m], y[m]
    if len(x) < 3:
        return float("nan"), len(x)
    rx = np.argsort(np.argsort(x))
    ry = np.argsort(np.argsort(y))
    if np.std(rx) == 0 or np.std(ry) == 0:
        return float("nan"), len(x)
    return float(np.corrcoef(rx, ry)[0, 1]), len(x)


def within_topic_concordance(rows, feat, higher_is_live=True):
    """AUC-style concordance over within-topic discordant-label pairs."""
    by_topic = defaultdict(list)
    for r in rows:
        v = r.get(feat)
        if v is None:
            continue
        by_topic[r["topic_synset_id"]].append((v, r["y"]))
    conc = ties = total = 0
    for pairs in by_topic.values():
        for (v1, y1), (v2, y2) in combinations(pairs, 2):
            if y1 == y2:
                continue
            total += 1
            live_v, dead_v = (v1, v2) if y1 == 1 else (v2, v1)
            if live_v == dead_v:
                ties += 1
            elif (live_v > dead_v) == higher_is_live:
                conc += 1
    if total == 0:
        return float("nan"), 0
    return (conc + 0.5 * ties) / total, total


def in_sample_auc(rows, feat, higher_is_live=True):
    pos = [r[feat] for r in rows if r["y"] == 1 and r.get(feat) is not None]
    neg = [r[feat] for r in rows if r["y"] == 0 and r.get(feat) is not None]
    if not pos or not neg:
        return float("nan"), 0, 0
    c = t = 0
    for p in pos:
        for n in neg:
            if p > n:
                c += 1
            elif p == n:
                t += 1
    auc = (c + 0.5 * t) / (len(pos) * len(neg))
    if not higher_is_live:
        auc = 1 - auc
    return auc, len(pos), len(neg)


# ------------------------------------------------------------------ load
graph = load(GRAPH)
cascade = load(CASCADE)
print(f"graph rows={len(graph)}  cascade rows={len(cascade)}")
gn = sum(r["y"] == 1 for r in graph)
print(f"graph: live={gn} dead={len(graph)-gn}  base_rate={gn/len(graph):.3f}")
print(f"groups={len({r['topic_synset_id'] for r in graph})}")

# ============================================================ (a)
print("\n=== (a) endpoint_cos_dist vs cascade cosine_distance ===")
casc_by_sig = {r["chain_signature"]: r for r in cascade}
ep, cc = [], []
mismatch = 0
for r in graph:
    c = casc_by_sig.get(r["chain_signature"])
    if c is None:
        continue
    e = r.get("endpoint_cos_dist")
    cd = c.get("cosine_distance")
    if e is None or cd is None:
        continue
    ep.append(e)
    cc.append(cd)
    if abs(e - cd) > 1e-9:
        mismatch += 1
r_ab, n_ab = pearson(ep, cc)
print(f"matched pairs n={len(ep)}  pearson r={r_ab:.6f}  "
      f"exact-equal-rows(|Δ|>1e-9 are mismatches)={len(ep)-mismatch}/{len(ep)}")
maxabs = max((abs(a - b) for a, b in zip(ep, cc)), default=float("nan"))
print(f"max |endpoint - cascade_cosine| = {maxabs:.3e}  "
      f"(if ~0 they are literally the SAME number)")

# ============================================================ (b)
print("\n=== (b) max_hop_cos independence from endpoint_cos_dist ===")
have_both = [r for r in graph
             if r.get("max_hop_cos") is not None
             and r.get("endpoint_cos_dist") is not None]
mh = [r["max_hop_cos"] for r in have_both]
en = [r["endpoint_cos_dist"] for r in have_both]
r_p, n_p = pearson(mh, en)
r_s, _ = spearman(mh, en)
print(f"n={n_p}  corr(max_hop_cos, endpoint_cos_dist): pearson={r_p:.3f} "
      f"spearman={r_s:.3f}  R^2={r_p**2:.3f}")
# std_hop too
sh = [r.get("std_hop_cos") for r in have_both]
r_se, n_se = pearson(sh, en)
print(f"corr(std_hop_cos, endpoint): pearson={r_se:.3f} (n={n_se})")
# residualise max_hop on endpoint, then re-check within-topic concordance of residual
print("  -> residualising max_hop_cos on endpoint_cos_dist (global linear fit):")
x = np.array(en)
ymh = np.array(mh)
b1 = np.cov(x, ymh, bias=True)[0, 1] / np.var(x)
b0 = ymh.mean() - b1 * x.mean()
resid_map = {}
for r in have_both:
    pred = b0 + b1 * r["endpoint_cos_dist"]
    resid_map[r["chain_signature"]] = r["max_hop_cos"] - pred
rows_resid = [dict(r, max_hop_resid=resid_map[r["chain_signature"]])
              for r in have_both]
auc_resid, tot_resid = within_topic_concordance(rows_resid, "max_hop_resid")
print(f"     within-topic concordance of RESIDUAL max_hop_cos = "
      f"{auc_resid:.3f} (pairs={tot_resid})")
print("     (if this stays >0.6, the signal is NOT just endpoint distance)")

# ============================================================ (c)
print("\n=== (c) within-topic: [max_hop,std_hop] vs [endpoint] ===")
for feat in ["endpoint_cos_dist", "max_hop_cos", "std_hop_cos",
             "path_total_cos", "n_hops", "mean_hop_cos", "min_hop_cos"]:
    auc, tot = within_topic_concordance(graph, feat)
    isa, npos, nneg = in_sample_auc(graph, feat)
    print(f"  {feat:22s} within-topic AUC={auc:.3f} (pairs={tot:3d})  "
          f"in-sample AUC={isa:.3f}")

# Composite: fit a within-topic logistic-ish via simple standardised sum.
# Honest pairwise test: does the PAIR [max_hop,std_hop] beat endpoint on the
# SAME discordant pairs? Use a within-topic 2-feature linear score chosen by
# leave-one-topic-out so we don't peek. Keep it simple: z-score each feature
# within the full sample, sum, then within-topic concordance.
def zscore_map(rows, feat):
    vals = [r[feat] for r in rows if r.get(feat) is not None]
    mu, sd = np.mean(vals), np.std(vals) or 1.0
    return {id(r): (r[feat] - mu) / sd for r in rows if r.get(feat) is not None}


z_max = zscore_map(graph, "max_hop_cos")
z_std = zscore_map(graph, "std_hop_cos")
combo_rows = []
for r in graph:
    if id(r) in z_max and id(r) in z_std:
        combo_rows.append(dict(r, combo=z_max[id(r)] + z_std[id(r)]))
auc_combo, tot_combo = within_topic_concordance(combo_rows, "combo")
print(f"  {'[max+std z-sum]':22s} within-topic AUC={auc_combo:.3f} "
      f"(pairs={tot_combo})")
# endpoint on the SAME rows that have both hop features (fair comparison set)
auc_ep_same, tot_ep_same = within_topic_concordance(combo_rows, "endpoint_cos_dist")
print(f"  {'endpoint(same rows)':22s} within-topic AUC={auc_ep_same:.3f} "
      f"(pairs={tot_ep_same})")

# ============================================================ (d)
print("\n=== (d) sensitivity to centroid coverage completeness ===")
# A chain's hops = consecutive node pairs with BOTH centroids present.
# n_hops feature = len(path)-1 (intended hops). Compare to actual hops used.
# We can't recompute centroids here without the DB, but we CAN detect chains
# whose hop array is shorter than n_hops by checking path_total/max consistency
# is unavailable; instead, flag chains where max_hop_cos is None (no hops at all)
# and partition by whether std_hop_cos exists (needs >1 hop) and n_hops.
n_no_hops = sum(r.get("max_hop_cos") is None for r in graph)
n_no_std = sum(r.get("std_hop_cos") is None for r in graph)
print(f"chains with NO usable hop (max_hop_cos None) = {n_no_hops}/{len(graph)}")
print(f"chains with std_hop_cos None (=<=1 usable hop) = {n_no_std}/{len(graph)}")

# Coverage completeness proxy: does the chain have std_hop_cos (>=2 hops)?
# The 0.674 max_hop AUC pairs come only from chains WITH max_hop_cos.
# Recompute within-topic concordance on the SUBSET that ALSO has std_hop_cos
# (multi-hop, more 'complete') vs those with exactly the geometry.
have_max = [r for r in graph if r.get("max_hop_cos") is not None]
have_std = [r for r in graph if r.get("std_hop_cos") is not None]
print(f"\nmax_hop_cos within-topic AUC on rows-with-max  : ", end="")
a, t = within_topic_concordance(have_max, "max_hop_cos")
print(f"{a:.3f} (pairs={t}, rows={len(have_max)})")
print(f"max_hop_cos within-topic AUC on rows-with-std  : ", end="")
a, t = within_topic_concordance(have_std, "max_hop_cos")
print(f"{a:.3f} (pairs={t}, rows={len(have_std)})")

# n_hops distribution and its own concordance — is max_hop just a proxy for
# 'more hops -> bigger max by chance'?
print("\nn_hops distribution (intended hops):")
from collections import Counter
print("  ", dict(sorted(Counter(r["n_hops"] for r in graph).items())))
# concordance of max_hop WITHIN fixed n_hops strata (kills the length confound)
print("max_hop_cos within-topic concordance, stratified ALSO by n_hops:")
by_tn = defaultdict(list)
for r in have_max:
    by_tn[(r["topic_synset_id"], r["n_hops"])].append((r["max_hop_cos"], r["y"]))
conc = ties = total = 0
for pairs in by_tn.values():
    for (v1, y1), (v2, y2) in combinations(pairs, 2):
        if y1 == y2:
            continue
        total += 1
        lv, dv = (v1, v2) if y1 == 1 else (v2, v1)
        if lv == dv:
            ties += 1
        elif lv > dv:
            conc += 1
print(f"  AUC={(conc+0.5*ties)/total:.3f} (pairs={total}) "
      f"[same topic AND same n_hops -> length confound removed]")

# Leave-one-topic-out robustness of the 0.674: drop each topic, recompute.
print("\nLeave-one-topic-out robustness of max_hop_cos within-topic AUC:")
topics = sorted({r["topic_synset_id"] for r in have_max})
aucs = []
for drop in topics:
    sub = [r for r in have_max if r["topic_synset_id"] != drop]
    a, t = within_topic_concordance(sub, "max_hop_cos")
    if t > 0 and not np.isnan(a):
        aucs.append((a, t, drop))
vals = [a for a, _, _ in aucs]
print(f"  range=[{min(vals):.3f}, {max(vals):.3f}]  "
      f"mean={np.mean(vals):.3f}  median={np.median(vals):.3f}")
# which single topic, if dropped, most reduces it (= most influential)
aucs_sorted = sorted(aucs)
print(f"  most-deflating drops (topic -> AUC without it):")
for a, t, d in aucs_sorted[:3]:
    tname = next(r["topic"] for r in have_max if r["topic_synset_id"] == d)
    print(f"     drop {tname:14s} -> AUC={a:.3f} (pairs={t})")
print(f"  most-inflating drops:")
for a, t, d in aucs_sorted[-3:]:
    tname = next(r["topic"] for r in have_max if r["topic_synset_id"] == d)
    print(f"     drop {tname:14s} -> AUC={a:.3f} (pairs={t})")

# How concentrated are the within-topic discordant pairs across topics?
print("\nDiscordant within-topic pair counts per topic (concentration):")
by_topic_pairs = defaultdict(lambda: [0, 0, 0])  # [conc, disc-pairs, rows]
for tid in topics:
    rows_t = [r for r in have_max if r["topic_synset_id"] == tid]
    pairs = [(r["max_hop_cos"], r["y"]) for r in rows_t]
    dp = c = 0
    for (v1, y1), (v2, y2) in combinations(pairs, 2):
        if y1 == y2:
            continue
        dp += 1
        lv, dv = (v1, v2) if y1 == 1 else (v2, v1)
        if lv > dv:
            c += 1
    if dp:
        tname = rows_t[0]["topic"]
        by_topic_pairs[tname] = (c, dp, len(rows_t))
tot_pairs = sum(v[1] for v in by_topic_pairs.values())
for tname, (c, dp, nr) in sorted(by_topic_pairs.items(), key=lambda kv: -kv[1][1]):
    print(f"  {tname:16s} pairs={dp:2d} ({100*dp/tot_pairs:4.1f}%)  "
          f"concordant={c}/{dp}={c/dp:.2f}  rows={nr}")
