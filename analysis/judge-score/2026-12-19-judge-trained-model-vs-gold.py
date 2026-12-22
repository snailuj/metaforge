# usage: script GOLD_JUDGEMENTS GOLD_FEATURES JUDGE_HARNESS_CHECKOUT COMPLETION_HARNESS_CHECKOUT
#        [SCORES_OUT GUIDED_WALK]   write the gold-topics-removed scores for Stage 2
import json, sys, numpy as np
JH, CH = sys.argv[3], sys.argv[4]
sys.path.insert(0, JH + "/data-pipeline/scripts")
from judge_corpus import load_resolved, liveness_rows, drop_bad_sense_tagged
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.impute import SimpleImputer
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import StratifiedGroupKFold
F=["shared_props_count","topic_props_count","vehicle_props_count","jaccard_raw","salience_sum_shared","topic_concreteness","vehicle_concreteness","signed_delta","ortony_score","gate_passed","cosine_distance","re_rank_bonus","type_diversity_bonus","contrast_count","cascade_score_prod"]
rd=lambda p:[json.loads(l) for l in open(p) if l.strip()]
gold=liveness_rows(drop_bad_sense_tagged(load_resolved(sys.argv[1])))
print("gold live/dead rows", len(gold), "live", sum(r["y_live"] for r in gold) if "y_live" in gold[0] else gold[0].keys())
CF=rd(CH + "/data-pipeline/output/cascade_features.jsonl")+rd(sys.argv[2])
cf={r["chain_signature"]:r for r in CF}
key=lambda r:(str(r.get("topic_synset_id")),str(r.get("vehicle_synset_id")))
pf={key(r):r for r in CF}
J=rd(CH + "/data-pipeline/output/edge_harvest/features_r1b.jsonl")
jf={r["chain_signature"]:r for r in J}
pf.update({key(r):r for r in J})
G=[]
for g in gold:
    s=g["chain_signature"]; f=cf.get(s) or jf.get(s) or pf.get(key(g))
    if f: G.append({**f,"y":g["y_live"],"topic_synset_id":g["topic_synset_id"],"sig":s,"judge_y":(jf.get(s) or ({key(r):r for r in J}.get(key(g))) or {}).get("y")})
print("gold with features", len(G), "live", sum(r["y"] for r in G), "topics", len({r["topic_synset_id"] for r in G}), "from harvest", sum(r["sig"] in jf for r in G))
X=lambda rows:np.array([[np.nan if r.get(n) is None else float(r[n]) for n in F] for r in rows])
mk=lambda:Pipeline([("i",SimpleImputer(strategy="median",keep_empty_features=True)),("s",StandardScaler()),("m",LogisticRegression(C=1.0,max_iter=2000))])
yG=np.array([r["y"] for r in G]); tG=np.array([r["topic_synset_id"] for r in G])
gtop=set(tG); gsig={r["sig"] for r in G}; gpair={key(r) for r in G}
rng=np.random.default_rng(0)
def boot(p):
    ts=sorted(gtop); a=[]
    for _ in range(2000):
        pick=rng.choice(ts,len(ts)); idx=np.concatenate([np.where(tG==t)[0] for t in pick])
        if len(set(yG[idx]))==2: a.append(roc_auc_score(yG[idx],p[idx]))
    return np.percentile(a,[2.5,97.5]).round(3)
for name,train in [("judge-trained, gold topics removed",[r for r in J if r["topic_synset_id"] not in gtop]),
                   ("judge-trained, only gold chains removed",[r for r in J if key(r) not in gpair])]:
    m=mk().fit(X(train),[r["y"] for r in train]); p=m.predict_proba(X(G))[:,1]
    print(f"{name}: n_train={len(train)} AUC on gold={roc_auc_score(yG,p):.3f} band={boot(p)}")
    if len(sys.argv) > 5 and name == "judge-trained, gold topics removed":
        from kappa_replay import auc_rows, frozen_signatures, write_jsonl
        scored=auc_rows(G,p,frozen_signatures(sys.argv[6]))
        write_jsonl(sys.argv[5], scored)
        print(f"CHECK auc_scores.jsonl: rows={len(scored)} frozen={sum(r['frozen'] for r in scored)}")
    pc=np.array([r["cascade_score_prod"] or 0 for r in G]); 
print(f"cascade scalar alone on gold: AUC={roc_auc_score(yG,pc):.3f} band={boot(pc)}")
# gold-only grouped CV
aucs=[]
for rep in range(20):
    p=np.zeros(len(G))
    for tr,te in StratifiedGroupKFold(5,shuffle=True,random_state=rep).split(X(G),yG,tG):
        p[te]=mk().fit(X(G)[tr],yG[tr]).predict_proba(X(G)[te])[:,1]
    aucs.append(roc_auc_score(yG,p))
print(f"gold-only grouped CV: AUC mean={np.mean(aucs):.3f} range={np.min(aucs):.3f}-{np.max(aucs):.3f}")
H=[r for r in G if r["judge_y"] is not None]
if H:
    yh=[r["y"] for r in H]; jh=[r["judge_y"] for r in H]
    print(f"judge labels vs gold on {len(H)} shared pairs: AUC(binary)={roc_auc_score(yh,jh):.3f} agree={np.mean(np.array(yh)==np.array(jh)):.2f} judge live={np.mean(jh):.2f} gold live={np.mean(yh):.2f}")
