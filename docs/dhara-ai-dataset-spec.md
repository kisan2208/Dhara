# Dhara AI — what exists, and what a trained model would need

Read this before planning model work. The first section is the part people get
wrong.

## 1. What "Dhara AI" is today

There is **no trained model in this repository.** No dataset, no training code,
no weights, no evaluation checkpoints. What the name refers to is two things:

| Component | What it is | Where |
| --- | --- | --- |
| On-device pre-filter | Google ML Kit's **pretrained, generic** image labeller. Not trained by this project and not trainable from it. | `lib/core/services/vision.dart` |
| Server-side check | A **prompt** sent to a third-party hosted vision model, `nvidia/nemotron-3.5-super-vl:free` via OpenRouter. The model is general-purpose and knows nothing about Dhara. | `functions/api/src/lib/vision.js`, `lib/identity.js` |

Everything the system "knows" about trees is therefore carried in the wording of
two prompts and in the decision logic that reads the answers. That has real
consequences:

- It cannot be trained, fine-tuned, or improved with data. It can only be
  re-prompted, or swapped for a different model (`vision.model` in config).
- Its behaviour can change without warning when the provider updates the model.
  The free tier offers no version pinning.
- It has no notion of *your* trees. Asking it "is this the same tree" is asking a
  general model to compare two photographs, which is a far weaker thing than a
  re-identification model trained on tree identities.

**So statements like "the training dataset must include mature trees" cannot be
satisfied as written.** There is no training dataset. What *was* wrong, and is
now fixed, is that the prompt assumed every photograph was a newly planted
sapling — it stated "freshly disturbed soil is expected" and asked
`isFreshlyPlanted` for every submission. Pointed at a thirty-year-old peepal the
honest answer was "no", which read as failed planting evidence. The prompt is now
chosen by workflow (§24A.6 of the technical documentation).

## 2. What is measurable now

`scripts/evaluate_vision.mjs` runs labelled photographs through the same
functions the server calls and reports, per tree category:

| Measure | Why it is the one that matters |
| --- | --- |
| **False match rate** | A different tree accepted as the registered one. This pays credits for a tree nobody is tending. Reported first, never averaged into a combined "accuracy". |
| False reject rate | The real tree called a different one. This accuses an honest member. |
| Recognised outright | Same-tree pairs called `SAME_TREE_LIKELY`. |
| Referred to a person | The operational cost of caution. A system that answers `UNCERTAIN` to everything has no error rate and is useless; this is what makes that visible. |
| Species identified / **stated and wrong** | A wrong species is recorded against the tree for its whole life and inflates the CO₂ credited for it. An admitted "unknown" is a *correct* outcome here, so it is scored separately from a wrong guess. |
| **Dormant read as dead** | A leafless tree in February called dead. The confusion with the worst consequence. |
| Age read correctly | Where sapling bias would show up. |

Three properties keep it honest:

- **A sample floor.** Below 20 held-out cases a rate is withheld, not printed.
  Four out of four is 100%, and saying so is the lie this prevents.
- **No headline without the breakdown.** Every rate is reported per category. A
  system that reads saplings well and old trees badly has a respectable average,
  and the average is what gets quoted.
- **Held-out identities only.** Rows marked `split: "train"` are excluded from
  every rate and counted separately. Scoring a comparison on a tree whose
  photographs shaped the prompt measures the tuning, not the method.

```sh
cd scripts
node evaluate_vision.mjs --manifest ../eval/manifest.json          # validate only
node evaluate_vision.mjs --manifest ../eval/manifest.json --live   # call the model
```

It reads local image files and needs no Appwrite project. Only `--live` spends
anything.

## 3. Manifest format

```json
{
  "version": 1,
  "config": { "vision.identity_confidence_min": 0.6 },
  "photos": [
    {
      "id": "neem-01-front",
      "file": "img/neem-01-front.jpg",
      "treeIdentity": "neem-01",
      "category": "mature",
      "split": "test",
      "declaredSpecies": "Neem",
      "expected": {
        "isPlant": true,
        "species": "Neem",
        "maturity": "mature",
        "health": "healthy"
      }
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `treeIdentity` | **Which physical tree this is of.** Comparison pairs are generated from this, so two photographs sharing it are a same-tree pair and two that differ are a different-tree pair. Labelling this is most of the work; pairs are free. |
| `category` | `sapling`, `young`, `mature`, `old` or `unknown`. Drives the per-category breakdown. |
| `split` | `test` (scored) or `train` (excluded, counted separately). |
| `expected.isPlant` | `false` for the negative controls — walls, pets, screens. Without these there is no false-positive rate. |
| `expected.species` | The true species, or omit if you do not know it. Never guess here. |
| `expected.health` | One of the six condition labels. |

`pairs` may be given explicitly instead, as `[{ "a": id, "b": id, "sameTree": bool }]`.

Different-tree pairs are drawn from the **same species and the same category
first**. Two photographs of unrelated species are a comparison no honest system
would get wrong, and scoring them flatters the result.

## 4. What to collect

The point of a tree category list is that the set must span it. A thousand
sapling photographs tell you nothing about mature trees.

| Category | Minimum for a meaningful rate | Notes |
| --- | --- | --- |
| Sapling | 20 trees × 3 views | What the programme has today |
| Young | 20 × 3 | |
| Mature | 20 × 3 | **The gap.** Existing-tree registration lives here. |
| Old | 20 × 3 | Hollow trunks, dead limbs, heavy branch structure |
| Damaged | 15 × 3 | Broken stems, stripped bark, browsing, fire, flood |
| Leafless / dormant | 20 × 3 | **Collect in winter and in the dry season.** Without these the dormant-read-as-dead rate cannot be measured, and that is the failure that ends a member's earning on a living tree. |
| Dead | 15 × 3 | Needed as the contrast to dormant |
| Negative controls | 30 | Walls, pets, ground, printed photographs, photographs of screens |

Per tree, for the comparison to be testable at all:

- **At least 3 views** — two sides and one showing trunk plus surroundings.
- **At least 2 occasions months apart.** Same-tree pairs from one afternoon
  measure nothing: the hard case is the same tree across a season, and a set
  without that will report a false reject rate far better than reality.
- Mixed lighting, mixed weather, mixed distance.
- **Several different trees of one species in one place.** The genuinely hard
  negative is two neem saplings in the same housing block, and a set without
  those will report a false match rate far better than reality.

Species coverage should match the seeded catalogue: neem, peepal, banyan, mango,
guava, gulmohar, ashoka, jamun, bamboo, coconut.

## 5. If a re-identification model is trained later

The brief asks for metric learning on tree identities. That is the right
approach, and this is what it would take.

**Approach.** An embedding model trained with a triplet or contrastive loss on
`(anchor, same tree, different tree)`, where negatives are mined hard — same
species, same age, same locality. Identity then becomes a distance threshold in
embedding space, chosen on a validation split to hit a target false match rate.

**Data.** Realistically a few hundred tree identities with several views each,
across at least two seasons. The 20×3 table above is the floor for *measuring*
a system, not for *training* one; training needs an order of magnitude more.

**The threshold is the product decision, not the model's.** An embedding model
gives a distance; what counts as the same tree is a choice about how many honest
members you are willing to send to a review queue to stop one fraud. That choice
belongs in `app_config`, as `vision.identity_confidence_min` does now.

**Serving.** The current architecture calls an external HTTP API from the
Appwrite Function. A trained model needs somewhere to run with a similar
interface. Note the inversion: an embedding model would let you compare one new
photograph against *every* registered tree nearby cheaply, which is a far better
duplicate check than the current one — which can only afford three comparisons
per registration because each is a separate model call.

**Keep the prompt path.** Whatever is trained, `vision.identity_enabled` and the
fallback in `onComparisonUnavailable` are what keep the programme running when
the model is down. A trained model should be an additional signal, not a single
point of failure.

**Measure it with this harness, against the prompt.** The only comparison that
matters is whether the trained model beats the prompt on *your* photographs, per
category. `evaluate_vision.mjs` is the apparatus for that, and the sample floor
and per-category breakdown apply equally to it.

## 6. What may not be claimed

Until independent field testing with real members, real trees and a full year of
seasons demonstrates otherwise:

- Not that the system identifies trees. It compares photographs, and the result
  is evidence.
- Not an accuracy figure without the sample size and the per-category
  breakdown beside it.
- Not a figure measured on photographs that shaped the prompt.
- Not that `dead_suspected` means a tree is dead. It is a request for a person
  to look, and only an audited administrator decision closes a tree.

`report()` in `functions/api/src/lib/evaluation.js` enforces the first and last
of these: the caveat about field testing is appended to every report and cannot
be removed by a good score. There is a test asserting that a perfect score still
carries it.
