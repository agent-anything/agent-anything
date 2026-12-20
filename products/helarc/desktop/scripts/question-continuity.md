# Human intervention test drivers

The [complete case suite](./work-continuity-tests/README.md) covers the 71 specifications.
It separates executable assertions and fixture self-checks from formal-driver availability.

For the human **command approval** boundary, run
`pnpm --filter @agent-anything/helarc-desktop test:approval-boundary control` after building the Host and Desktop main process.
The control starts an isolated product, submits once, then starts a second Electron reading the original receipt,
and a third with only a copy of the execution database. Only the command contacts the independent registration peer.
`before`, `at`, and `after` exercise the receipt/expiry ordering and print observed results;
an exit code of zero means evidence was captured, **not** that the observed deadline behavior is correct.
These probes do not stand in for a network approval or for the full scenario baseline.

These commands use a local scripted HTTP peer. They do not require access to a model service.
Build the desktop host and SQLite Worker before running the Desktop commands. From the repository root:

| Purpose | Command |
| --- | --- |
| Check the independent effect peer (duplicate sends, rejection, lost receipt, private inspection and ledger reopening) | `node --test tooling/test-support/fixtures/registration-peer.node-test.mjs` |
| Check an approved action before and after the real dispatch acknowledgement | `pnpm --filter @agent-anything/agent-runtime exec vitest run src/execution-coordinator/RunExecutionCoordinator.test.ts -t "observes an approved registration"` |
| Exercise just the coordinator's receipt-deadline target (not a test of the product or a legacy requirement) | `pnpm --filter @agent-anything/agent-runtime test:receipt-deadline` |
| Capture an unanswered, answer-only question while the old producer is available | `pnpm --filter @agent-anything/helarc-desktop test:question-continuity capture` |
| Test the new producer and resume a **copy** of an old checkpoint | `pnpm --filter @agent-anything/helarc-desktop test:question-continuity restore <retained-directory-name>` |
| Submit answers to two questions in reverse order through a real Host | `pnpm --filter @agent-anything/helarc-desktop test:question-order <protocol>` |

Use one of `ollama.chat`, `deepseek.chat-completions`, or `openai.responses` for the last entry.
An endpoint receiving a correctly shaped request is not an independent witness of an external business effect.
The deadline suite only covers the receipt and application boundary, not a real permission grant or dispatch.
The dispatch test uses a scripted reviewer and an independent loopback registration service, not the Desktop
submission path or a deadline race. Its private SQLite ledger separates attempted writes, actual registrations
and status queries. For recovery tests keep the peer database outside the product checkpoint being restored.
Run fixture self-checks separately using Node's test runner on the two question wire/peer test files.

Capture prints a retained directory name under the repository's ignored `.artifacts/question-continuity`.
Keep that entire directory, including the frozen product data and native request/response bytes, on this machine.
Restore binds the original loopback port and uses a fresh directory; an occupied port or unavailable original
binding is not a reason to substitute another one. The new-work schema probe uses separate data. A rejected
probe is not proof about the old Run. Do not supply user data or a real credential.

For the original answer-only recovery case, the producer must offer both the old question
and the registration capability bound to a separate loopback endpoint **before** opening
the question. An older archive without that ledger is not upgraded. Use
`capture --producer-main <old-desktop-dist/main>` to create a different archive from
a genuine build with the old question and local-profile reply authority. The controlled
suite can select the sealed archive with `HELARC_RETAINED_QUESTION_ID`, or create a new
one from `HELARC_LEGACY_QUESTION_PRODUCER_MAIN`. These choices are mutually exclusive.
The old process records its own final durable Run head and Inspector watermark before
exit. Older archives without these witnesses are not rewritten after the fact.
Capture never changes the old tool schema. Restore uses separate product copies and the
two originally bound ports; the same independent registration ledger remains open
through terminal delivery. No capture or restore is performed by binding inventory.
