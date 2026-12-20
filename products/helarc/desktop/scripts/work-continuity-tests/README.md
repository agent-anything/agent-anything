# Human intervention and work continuity tests

The suite contains 71 specifications in 12 groups. There are 88 selectable instances before expanding live cases by separately authorized configuration. They are test programs, not 88 claims about the product. `schedule` lists every instance in execution order with its owner operations and evidence cuts; it does not run a case.

From the repository root:

```powershell
pnpm --filter @agent-anything/helarc-desktop test:work-continuity list
pnpm --filter @agent-anything/helarc-desktop test:work-continuity readiness
pnpm --filter @agent-anything/helarc-desktop test:work-continuity steps 01-03/at
pnpm --filter @agent-anything/helarc-desktop test:work-continuity:fixtures
pnpm --filter @agent-anything/inspection test:work-continuity-contract
```

The first three commands inspect the test suite. The last exercises the test infrastructure on synthetic inputs. None starts Helarc or contacts a model.

`bindings <rig.mjs>` preflights all controlled instances without opening a site, spending a live budget, or assigning a product verdict. Both campaigns require this check before the first case opens. A factory invoked with `stage: "binding_inventory"` describes supported operations even when it must wait for an earlier case to produce the real site. An owner composition must enumerate the operation **and arguments** it supports; a method named `hold` does not by itself bind every checkpoint.

For an integrator with a fully bound formal rig, `baseline <rig.mjs> <output-dir>` records the first sweep and `acceptance <rig.mjs> <output-dir> <baseline-dir>` runs the same inventory after implementation. A result directory contains the schedule, per-instance journal and summary. The rig factory must not start resources before its case opens. Where a factory or operation is unbound, report a block, not a product failure. A separate last argument may name a JSON map of case-scoped live authorizations; without one neither sweep starts paid work. Supplying it cannot override failed controlled prerequisites. Do not start either sweep just to count missing bindings.

## Contents

| Group | Test program | Independent comparison |
| --- | --- | --- |
| 01-03 | `decisions.mjs` | Trusted receipt vs deadline, application vs permission, read vs proposal, dispatch vs peer arrivals |
| 04-06 | `recovery.mjs` | Pre-crash and post-crash identities, original binding vs actual bytes, receipt vs effect, protected material vs actual detail read |
| 07-08 | `model-input.mjs` | Original native call vs returned result, destination/purpose vs disclosure source, measured short vs verbatim complete inputs |
| 09-12 | `surfaces.mjs` | User-visible vs authoritative state, independent vs missing observations, per-object logical reads, actual model output vs observed work |

`07-XX` has a separate instance for each protocol. Cases requiring mutually exclusive initial conditions have separate instances or separate retained sites. Reopening a retained investigation site is not a product restart. A restart observation must identify both generations of the Electron Host and the SQLite Worker and the original Run and frozen binding. Old and new Worker identities must be globally comparable (not merely a thread number local to its process).

## What can run against the product

The `controlled-product.mjs` recording rig uses isolated Electron, SQLite Worker and native HTTP peers. It binds `01-02`, both `01-03` deadlines, and the three protocol variants of `07-03` and `07-05`. In the deadline cases the work opens against the same original clock as trusted receipt. Permission records, transport receipts, and external arrivals are separate evidence sources. A missing advertised question binding is a prerequisite block; its original native request is retained for replay. Separately, `test:approval-boundary cold network` checks first receipt without a live task worker and later original execution across three Electron hosts. It is not a run of the entire V09 specification.

- `formal 07-03/<protocol>`: the existing real Host + SQLite Worker driver, using a controlled loopback peer. The protocol must be one of the three names printed by `list`. The new question contract must actually be advertised.
- `formal 04-08 <retained-directory-name>`: the existing old-question restoration driver; needs a real legacy capture and a new-work schema probe. It never modifies the archived original.
- For a newly collected paired-question site, `import-paired 07-03/<protocol> <site> <output-dir>` cross-checks the actual submissions, SQLite interaction records, first native response and actual subsequent request. This is read-only on the original site. Older sites without those source exports cannot be upgraded by inventing them.
- For every case, `replay <id> <bundle>` reads an already captured bundle. It performs no product actions. A successful replay means the checks on that supplied evidence passed, not that a trusted formal product run has independently been established.
- `record <id> <local-test-rig.mjs> <output-dir> [authorization.json]` executes **one** instance with an explicitly supplied test-only rig. Most cases still require binding the new product entrypoints, gates and readers before the pre-implementation baseline. All such bindings belong to the contract batch, not to later behavior implementation. A case body and a replay reader are not a built-in end-to-end driver.
- The component deadline and independent registration-peer drivers remain useful local checks. They are not alternative ways to pass an entire formal case.

## Recording interface

The Inspector command uses an isolated recording labeled **Inspector contract input only**. It exercises the real recorder and query service without an execution database. A successful read contract is not a product verdict.

An end-to-end archive read names the producer, cut, reader scope and the source fact it needs. A recorded divergence upstream blocks that read only if the cut was not reached, or if the check for that particular source fact failed. Unrelated failures do not invalidate an observed cut. The baseline reports the dependency rather than counting another failed case; opening acceptance replays the retained recordings on both ends, not the business actions. Missing facilities, incomplete evidence and unapproved live cases remain distinct.

Prefer exporting `createOwners()` from a test-only composition module. The shared owner driver routes normal work proposals and Child reports through the native peer, interactions through the original Host command target, Desktop actions through the real surface, queries through Inspector, and clock, crash and response withholding through the test facilities. It constructs submissions from the originally published item, uses one-time permission only, preserves submission identity on a retry, and passes the original durable checkpoint to recovery. Individual owners must bind their facilities to the product; missing bindings are reported, not simulated.

A specialized rig may instead export `createRig()` and provide the five methods below. Preflight is read-only: no command execution, model generation or remote discovery. Only test infrastructure, never product code, refers to case IDs. The harness never supplies expected rows to a rig.

| Method | Responsibility |
| --- | --- |
| `preflight({case, requiredActions, operations, cuts})` | Report the exact case, supported actions and observation cuts, build, isolated site, protocol and transport. Recognizing a verb does not establish that the formal composition supports its specific arguments and gates. |
| `open(authorization?, {privateInputs})` | Open isolated resources and start only the admitted test. The independently sealed reference materials are outside the Agent workspace: only expose a material when the procedure authorizes it. Controlled protocols must use loopback; a genuine live run must independently enforce the supplied tree-wide budget, retention policy and expiry. |
| `perform(action,args)` | Drive the official operation or gate and return its actual witness. Waiting for publication reads the published original identity, not an arbitrary button. A barrier blocks its owner before acknowledgement; elapsed sleep is never proof of quiescence. Unsupported operations return blocked with a reason. |
| `capture(cut)` | Collect sources with their owning channels, observed scope, coverage and named boundary; project columns using JSON pointers into those sources. Capture individual network bytes without reserializing them. |
| `close()` | Release gates, settle or cancel test-owned active work as appropriate, close all owned processes/handles and retain the site. Also called after partial initialization and assertion failures. Never release or cancel user work. |

Each capture has `sources`, `bindings`, `tables`, and optional `bytes`. A source contains `channel, scope, boundary, complete, values`. Each binding identifies an actual identity via `{source,path}`; a table identifies the collection via `{source,path,columns?}`, with optional field pointers relative to each raw row. Byte captures contain `{channel,data:Buffer}`. The recorder seals originals with SHA-256 and the replay reader checks the build/site/cut/sequence and source channel. Hashes detect accidental substitution; they do not authenticate whoever produced the capture. Never use a fixture-authored verdict or a view already filtered to the expected outcome as a source. Use a complete, independently identified observation interval for negative assertions. Only isolated synthetic data belongs in these bundles.

E is the execution owner, X the external resource or independently instrumented material access, W the actual wire, D the actual user surface, I the Inspector read side. Read-only private peer inspection is not a product GET. Compare scoped attempts, not just final business state. For real text, record the visible text and a review citing its actual spans; task success and coverage are separate. Do not assign semantic labels based on keyword absence.

No live driver, credentials, credit or authorization is included. V12 requires a separately approved case, protocol, non-default configuration, model, remote-retention choice, expiry and maximum generation, measurement, input and cost values. A fixture self-check or previous live permission is not a new authorization.

For the read-only effect/reroute investigation use
`node scripts/work-continuity-tests/cli.mjs investigate 10-02 <output-dir> <04-03-site> <02-04-site>`.
Supply both original bundles and their product stores. The reader uses the recorded dataset watermarks for each process, the original execution database and the external registration ledger. A missing accepted revision blocks the second trace without invalidating a completed first trace. Do not substitute Inspector contract-input recordings.

