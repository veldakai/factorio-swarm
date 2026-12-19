# Reflexes

A reflex is rung 3 of the decision ladder ([agents.md](agents.md)): one typed question to a
small model, with allowed answers and a confidence. It costs about nothing and answers in
about a second. When it is not sure, or fails, the caller escalates to the rung above.

Status: working and measured for the chat-line reflex on Claude Haiku 5.5. The Jev
provider is a stub: it reads its settings but has no protocol yet.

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
| `JevProvider` | Needs `JEV_API_URL` and `JEV_API_KEY`; without them construction fails with "Jev is not configured". With them it still throws "protocol not implemented" until the API details exist. An ask turns that into an escalation |

## Confidence

The confidence is the model's own claim, not a measurement. It varies from run to run for the same line (a line it hedges on can come back at 0.5 once and 0.9 the next time), and it moves with small changes such as the speaker label. Treat it as a hint, choose the threshold from the accuracy per confidence band below, and read the low-confidence log (every answer under the threshold, with reflex name and version, input, answer and confidence, one JSON line each in `runtime/agents/AGENT/low-confidence.jsonl`; `listLowConfidence(file)` reads it). Many hedged lines of one kind mean the question needs reshaping.

## Evaluating

Labelled cases live in `reflexes/cases/NAME.jsonl`: `{input, expect, split}` with split
`tune` or `held`. Tune the wording on `tune`; run `held` once to report.

```
swarm reflex eval chat-line --split held [--misses] [--cap 0.5] [--provider haiku|jev]
```

It prints accuracy per field (over all cases, and over the confident ones), the confusion
table, accuracy per confidence band (below 0.6, 0.6 to 0.8, above 0.8), the escalation rate, cost per 1000 lines and latency. It needs credentials and spends
real money, capped by `--cap` (default 0.50 USD). Unit tests use a scripted provider and
never touch the network.

## chat-line (version 2)

Input: the line, the speaker, the agent's own name, the last lines. Answers: `kind`
(question, instruction, design, pattern, chatter) and `addressed_to` (me, another_agent,
everyone, nobody). 150 cases: English, some Czech, typos, pings, sarcasm, lines for other
players, short replies that depend on the previous line. 102 tune, 48 held out.

Measured on Haiku 5.5, 2026-12-19, threshold 0.7:

| | tune (102) | held out (48) |
| --- | --- | --- |
| kind accuracy | 98.0% | 100% |
| addressed_to accuracy | 97.1% | 93.8% |
| escalation rate | 7.8% | 10.4% |
| cost per 1000 lines | 0.041 USD | 0.034 USD |
| latency mean, p95 | 1.1 s, 1.4 s | 1.1 s, 1.2 s |

Accuracy by the model's own confidence, all 150 cases (every field right):

| Band | Cases | Accuracy |
| --- | --- | --- |
| below 0.6 | 0 | - |
| 0.6 to 0.8 | 54 | 92.6% |
| above 0.8 | 96 | 99.0% |

The model hedges at exactly 0.6 or 0.5; at threshold 0.7 about 5% of lines escalate and the band under it is still 93% right, so 0.7 keeps rules strict without escalating much. The server console is shown to the reflex as the speaker "operator": the raw name `<server>` made it hedge on clear instructions.

Version 1 scored 96.1% and 92.2% on tune before the wording was sharpened. The remaining
misses are lines a person would also find ambiguous ("hmm", "ok") and mostly come back
escalated. The cases are the author's, not from real play: expect lower numbers on real
chat until a few hundred real lines are labelled.

## interpret-rule (version 1)

Turns an instruction or pattern line into a short imperative rule with a scope. Used by the
rulebook ([agent-runtime.md](agent-runtime.md#rulebook)). Has no case set yet; checked by
hand on five lines (English and Czech).
