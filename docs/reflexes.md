# Reflexes

A reflex is rung 3 of the decision ladder ([agents.md](agents.md)): one typed question to a
small model, with allowed answers and a confidence. It costs about nothing and answers in
about a second. When it is not sure, or fails, the caller escalates to the rung above.

Status: working and measured for the chat-line reflex on Claude Haiku 5.5 and on Jev 1.16
(held-out split, below). Jev runs in shadow only on request.

## Definition

One file per reflex, `reflexes/NAME.json`, loaded by `agent/src/reflex.ts`. Every change
raises `version`; the trace records `name@version#hash` so two edits with the same version
still differ.

| Field | Meaning |
| --- | --- |
| `question` | What the model is asked to do, in a few sentences |
| `inputs` | Named inputs and what each is. A list input (recent lines) is shown as a list |
| `outputs` | Named answers. With `answers` (value and meaning) the field is an enum; without, one short free-text string |
| `examples` | Input and output pairs shown in the prompt. They must not be evaluation cases |
| `threshold` | Below this confidence the answer is not trusted (exactly the threshold is trusted) |

The system prompt is built only from the definition, so it is the same bytes on every ask
and caches (it caches once the prefix is long enough). The input goes into the user message
and is marked as data, never as instructions.

## Asking

`ask(reflex, input, {provider, budget, tracer})` returns `{answer, confidence, escalate, reason, model, cost, ms}`.
`escalate` is true, with the reason, when confidence is under the threshold, the model
refuses, the call fails or times out (20 s), the reply is outside the allowed answers, or
the spend cap is reached (checked before the call). `answer` is null when nothing usable came back.

Every ask is a span named like a model call, with `swarm.rung = reflex`, the reflex name and
version, tokens, cost, answer and confidence. The usual model metrics therefore count it,
under rung `reflex`. The cost goes through the same `Budget` as the operator's.

| Provider | State |
| --- | --- |
| `HaikuProvider` | Claude Haiku 5.5, Messages API, structured outputs (`output_config.format` with a JSON schema), thinking off, low effort |
| `JevProvider` (`agent/src/jev.ts`) | TypeSafe's Jev over plain HTTPS (`POST /v1/systemone`). Each enum output becomes one Choice question over the inputs as state; confidence is the product of the top probabilities, not the summary field. One retry on 429, 5xx or a dropped connection; own timeout 10 s; errors never carry the key |
| `ShadowProvider` | Haiku answers, Jev is asked beside it and only logged (below) |

## Jev

| Variable | Meaning |
| --- | --- |
| `JEV_API_KEY_FACTORIO`, then `TYPESAFE_API_KEY`, then `JEV_API_KEY` | The key; the first one set wins. Without any, construction fails and names the variables |
| `JEV_API_URL` | Optional base URL, https only (anything else is refused, localhost too); default `https://api.typesafe.ai`. A host other than the vendor's prints a warning. Redirects are refused |
| `JEV_THRESHOLD` | Optional, 0 to 1; confidence below it escalates. Default: the reflex's `threshold` (0.7 for chat-line). `HaikuProvider` and `JevProvider` also take a `threshold` option |
| `JEV_MODEL` | Optional; default `jev-1.16.0` (pinned, not an alias) |

Price: 0.042 USD per million input tokens, output free; half price on input until 2026-12-31
(not counted in our cost figures). Limits are per organisation, `429` on excess; not published
as numbers. Details: <https://docs.typesafe.ai/go/models.md>. Known weak spots of the model
are on the vendor's jaggedness page (<https://docs.typesafe.ai/go/jaggedness.md>); one that
touches us is that a Choice favours its first option, and our option order is the definition's.
The case set holds invented handles only; `reflexes/cases/denylist.txt` lists names that must never appear in it and a unit test checks it. The key goes only into the
`Authorization` header and is scrubbed from every error text; load it for one command, for
example `( set -a; . ../.envrc; set +a; ./swarm reflex eval chat-line --split held --provider jev )`.

### Shadow mode

Shadow mode sends real player chat (the chat line, the speaker handle, the last lines, and the question text) to TypeSafe, an outside vendor. A key in the environment never turns it on: only `swarm agent run ... --shadow-jev` does, and it fails at once when no key is set. With the flag, `swarm agent run` asks Jev beside Haiku for every
reflex ask, uses Haiku's answer and writes one line per ask to
`runtime/agents/AGENT/shadow.jsonl`: both answers, both confidences, both latencies, per-field
agreement, Jev's probabilities and cost, or its error. A span `shadow jev` carries the same as
attributes (`swarm.shadow.*`). Jev has its own 3 s timeout and can never delay, change or fail
an ask. `shadow.jsonl` stores real players' chat lines and handles on this machine; it is capped at 1 MB and rotates to `shadow.jsonl.1`, one previous file kept. Without the flag nothing is sent. `swarm reflex eval --provider jev` sends only the synthetic labelled lines. Dashboards for the shadow span are not built.

## Confidence

The confidence is the model's own claim, not a measurement. It varies from run to run for the same line (a line it hedges on can come back at 0.5 once and 0.9 the next time), and it moves with small changes such as the speaker label. Treat it as a hint, choose the threshold from the accuracy per confidence band below, and read the low-confidence log (every answer under the threshold, with reflex name and version, input, answer and confidence, one JSON line each in `runtime/agents/AGENT/low-confidence.jsonl`; `listLowConfidence(file)` reads it). Many hedged lines of one kind mean the question needs reshaping.

## Evaluating

Labelled cases live in `reflexes/cases/NAME.jsonl`: `{input, expect, split}` with split
`tune` or `held`. Tune the wording on `tune`; run `held` once to report.

```
swarm reflex eval chat-line --split held [--misses] [--cap 0.5] [--provider haiku|jev]
```

It prints accuracy per field (over all cases, and over the confident ones), the confusion
table, accuracy per confidence band (below 0.6, 0.6 to 0.8, above 0.8), the escalation rate, cost per 1000 lines and latency. It always calls the Messages API with API
credentials, also when the agents play on the subscription, and spends real money, capped by `--cap` (default 0.50 USD). Unit tests use a scripted provider and
never touch the network.

## chat-line (version 2)

Input: the line, the speaker, the agent's own name, the last lines. Answers: `kind`
(question, instruction, design, pattern, chatter) and `addressed_to` (me, another_agent,
everyone, nobody). 150 cases: English, some Czech, typos, pings, sarcasm, lines for other
players, short replies that depend on the previous line. 102 tune, 48 held out.

Measured 2026-12-20, held-out split (48 cases), threshold 0.7, on the case set with invented
speaker handles. Haiku 5.5 and Jev (`jev-1.16.0`) ran the same day; the tune split is not
re-measured since the rename.

| | Haiku 5.5 | Jev 1.16 |
| --- | --- | --- |
| kind accuracy | 100% | 95.8% |
| addressed_to accuracy | 95.8% | 97.9% |
| escalation rate | 8.3% | 16.7% |
| cost per 1000 lines | 0.049 USD | 0.045 USD (standard price) |
| latency p50, p95 | 0.70 s, 1.13 s | 0.15 s, 0.22 s |

The two escalation rates are not the same quantity: Haiku's confidence is self-reported and Jev's is computed from its probabilities, one threshold (0.7) is shared, and there are only 48 lines.

Accuracy by the model's own confidence (every field right):

| Band | Haiku cases | Haiku accuracy | Jev cases | Jev accuracy |
| --- | --- | --- | --- | --- |
| below 0.6 | 0 | - | 6 | 83.3% |
| 0.6 to 0.8 | 16 | 100% | 6 | 83.3% |
| above 0.8 | 32 | 93.8% | 36 | 97.2% |

What Jev was weak at: it hedges (0.5 to 0.7) on design and pattern lines that are right, so
twice as many lines escalate; it called a Czech instruction ("postav 5 asemblerů") chatter
at 0.57 and a "let's do a train outpost" design an instruction at 0.62. Both models miss
"Cleo and Bob, scout north" (two named players are everyone) with high confidence. Jev needed
no `ANTHROPIC` spend and answers about five times faster. One run each, so small differences
are noise. Its calibration is better where it matters: the answers it is sure of (above 0.8)
are 97% right and the unsure ones are the ones that miss.

Version 1 scored 96.1% and 92.2% on tune before the wording was sharpened. The remaining
misses are lines a person would also find ambiguous ("hmm", "ok") and mostly come back
escalated. The cases are the author's, not from real play: expect lower numbers on real
chat until a few hundred real lines are labelled.

## Decision reflexes from recorded runs (version 1 each)

`next-tool`, `look-next`, `get-next` and `after-failure` ask what the operator does next, from
a summary of the situation. Each has 60 cases (20 tune, 40 held) built from 52 recorded
burner-city-2 runs by `agent/src/flow-cases.ts`: the label is the operator's own choice, kept
only when its calls worked. Measured 2026-12-20, one run over all 60: Jev 33 to 45%, Haiku 32 to
47%, about the same as always answering the most common label; Jev answers in 0.15 s against
0.5 to 0.6 s at 60% of the cost. Unused (kept as measured negative results), not wired into any run; table and reading in
[agents.md](agents.md#flow). The cases hold game state only (goal text, tool results, item
names, coordinates).

## owner-parts (version 1)

Input: an owner's line of more than 160 characters that names nobody. Answers: `task` (yes, no), `rule` (yes, no)
and `short` (what is wanted, in at most 15 words, for the chat answer). The threshold is 0: the likeliest answer
counts. Without an answer the line is taken as work. Status: unit tested with a fake model, no case set, not measured.

A reflex through the `claude` program may use up to 3,000 output tokens: Haiku 5.5 thinks there even
with thinking switched off, and a limit close to the size of the answer cut it off ("stopped early: max_tokens").

## interpret-rule (version 1)

Turns an instruction or pattern line into a short imperative rule with a scope. Used by the
rulebook ([agent-runtime.md](agent-runtime.md#rulebook)). Has no case set yet; checked by
hand on five lines (English and Czech).
