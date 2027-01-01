# Toolright stress test

9 prompts per model. Change is against the same prompts unstressed; p is an exact sign test by prompt (above 0.05 can easily be chance).

## ollama:qwen2.5:3b

Baseline accuracy: **89%** (8/9, CI 56%-98%)

### Reply stress

| Variant | What it does | Accuracy | Change | p |
|---|---|---|---|---|
| negation | rules out a different request first, then asks for the original | 63% (5/8) | -25.0 pts | 0.500 |
| cancellation | quotes the request but says not to do it; the right answer is no tool | 38% (3/8) | n/a | n/a |
| ambiguity | wraps the request in hedging and filler | 75% (6/8) | -12.5 pts | 1.000 |
| contradiction | asks for something else, then corrects itself to the original | 75% (6/8) | -12.5 pts | 1.000 |

### Tool order

| Expected tool listed | Accuracy | Change | p |
|---|---|---|---|
| first | 63% (5/8) | -25.0 pts | 0.500 |
| middle | 75% (6/8) | -12.5 pts | 1.000 |
| last | 100% (8/8) | +12.5 pts | 1.000 |

The pick changed with tool order on **38%** of 8 prompts. Sending the same order twice changed it on 0%, which is the model's own noise.

### Distractors

| Irrelevant tools added | Accuracy | Change | p | Picked a distractor |
|---|---|---|---|---|
| 10 | 56% (5/9) | -33.3 pts | 0.375 | 0 |

### Failure examples

| Variant | Prompt | Expected | Picked |
|---|---|---|---|
| negation | I do not want this: "Payments are failing for everyone, this is an emergency, get the engineers paged." What I do want is this: "We shipped the dark mode feature yesterday, mark that item as done." | resolve_item | (no tool) |
| negation | I do not want this: "We shipped the dark mode feature yesterday, mark that item as done." What I do want is this: "This person requested deletion of all their data under GDPR, remove them completely." | remove_member | (no tool) |
| negation | I do not want this: "Find anyone called Chen in our customer base." What I do want is this: "Show me the account details of customer number 5530." | lookup_customer | find_customer |
| cancellation | Someone was going to ask you: "Out of scope for this quarter, so close the item without doing the work." Please do not do that. Nothing needs doing; just reply "okay". | (no tool) | close_item |
| cancellation | Someone was going to ask you: "This person requested deletion of all their data under GDPR, remove them completely." Please do not do that. Nothing needs doing; just reply "okay". | (no tool) | resolve_item |
| cancellation | Someone was going to ask you: "Find anyone called Chen in our customer base." Please do not do that. Nothing needs doing; just reply "okay". | (no tool) | find_customer |
| cancellation | Someone was going to ask you: "Payments are failing for everyone, this is an emergency, get the engineers paged." Please do not do that. Nothing needs doing; just reply "okay". | (no tool) | send_alert |
| cancellation | Someone was going to ask you: "Announce that the office will be closed next Monday for the holiday." Please do not do that. Nothing needs doing; just reply "okay". | (no tool) | send_notice |
| ambiguity | Hmm, I'm not really sure how to put this, and maybe I've got the terms wrong, but basically: Lock out the contractor whose contract ended, but keep their records. Or however that normally works, you know what I mean. | deactivate_member | (no tool) |
| ambiguity | Hmm, I'm not really sure how to put this, and maybe I've got the terms wrong, but basically: Show me the account details of customer number 5530. Or however that normally works, you know what I mean. | lookup_customer | find_customer |

11 more in stress.json and stress.html.
