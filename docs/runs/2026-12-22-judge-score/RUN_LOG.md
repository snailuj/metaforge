# Judge score run log

## 2026-12-22 -- Stage 1, reproduce

- Command: `analysis/judge-score/reproduce.sh`. Detail: `analysis/judge-score/STAGE1.md`.
- 19 Dec AUC reproduced: 0.686 [0.612, 0.761], 190 pairs, 95 topics.
- July kappas 0.524 / 0.501 / 0.515 not reproducible: their saved replies are not in the repository (0 hits of 190 each).
- June kappas reproduce exactly from saved replies (0.297, 0.335).
- Finding: each July kappa rests on 38 distinct pairs, the same 38 with the same text and gold labels in all three. The variants differ only in example blocks.
- Needed to finish the July half: the uncommitted `judge_cache.jsonl` from the July run, if it still exists.

## Decided without you

| Call | Reason |
|---|---|
| Added the June runs and a harvest prompt rebuild as controls | without them, 0 hits could mean a broken replay |
| Tried both model names against both saved files | the July runs' model string is not recorded |
| Took post-regrade gold at `cd50ec0` | last autosave before the report's commit |
| Used the newest gold (`76fe3eb`) for the AUC | it gives the reported 190 pairs and 95 topics |
| Fallback kappa shown with and without the 11 June floor | with the floor only 15 pairs overlap |
| Left the harvest's example pairs out of the fallback | the judge was shown their answers |
| Sparse read-only worktrees | a full checkout is about 350 MB, and nine are needed |
| Pinned Python 3.13 package versions | they are what produced the figures |
| Commit trailer names Claude Opus 5.5 as briefed | the worker that made the commits was Claude Sonnet 5.6 |
