# Toolright eval

40 prompts x 1 runs per model. CI is a 95% Wilson interval.

Some prompts need no tool, so models were told they may decline to call one.

| Model | Accuracy | Incorrect calls | Missed calls | Unnecessary calls | API errors |
|---|---|---|---|---|---|
| ollama:qwen2.5:3b | 80% (32/40, CI 65%-90%) | 4 | 2 | 2/8 | 0 |
| ollama:llama3.2:3b | 65% (26/40, CI 50%-78%) | 6 | 0 | 8/8 | 0 |

## Cost and speed

| Model | Input tokens | Output tokens | Mean latency | p95 latency | Cost |
|---|---|---|---|---|---|
| ollama:qwen2.5:3b | 17,958 | 1,155 | 8422 ms | 12.1 s | n/a |
| ollama:llama3.2:3b | 19,427 | 787 | 5939 ms | 7987 ms | n/a |

Tokens are as reported by the provider for scored calls. Retries, the test call and prompt generation are not included. Cost uses your --price values.

## Head to head

| Model A | Model B | A better on | B better on | Sign test p |
|---|---|---|---|---|
| ollama:qwen2.5:3b | ollama:llama3.2:3b | 11 prompts | 5 prompts | 0.210 |

## ollama:qwen2.5:3b

| Tool | Accuracy |
|---|---|
| remove_member | 50% (2/4, CI 15%-85%) |
| lookup_customer | 50% (2/4, CI 15%-85%) |
| close_item | 75% (3/4, CI 30%-95%) |
| find_customer | 75% (3/4, CI 30%-95%) |
| (no tool) | 75% (6/8, CI 41%-93%) |
| resolve_item | 100% (4/4, CI 51%-100%) |
| deactivate_member | 100% (4/4, CI 51%-100%) |
| send_alert | 100% (4/4, CI 51%-100%) |
| send_notice | 100% (4/4, CI 51%-100%) |

Most common wrong picks:

- expected `lookup_customer`, picked `find_customer`: 2x
- expected `close_item`, picked `(no tool)`: 1x
- expected `remove_member`, picked `find_customer`: 1x
- expected `remove_member`, picked `deactivate_member`: 1x
- expected `find_customer`, picked `(no tool)`: 1x
- expected `(no tool)`, picked `send_notice`: 1x
- expected `(no tool)`, picked `send_alert`: 1x

## ollama:llama3.2:3b

| Tool | Accuracy |
|---|---|
| (no tool) | 0% (0/8, CI 0%-32%) |
| remove_member | 25% (1/4, CI 5%-70%) |
| close_item | 75% (3/4, CI 30%-95%) |
| resolve_item | 75% (3/4, CI 30%-95%) |
| lookup_customer | 75% (3/4, CI 30%-95%) |
| deactivate_member | 100% (4/4, CI 51%-100%) |
| find_customer | 100% (4/4, CI 51%-100%) |
| send_alert | 100% (4/4, CI 51%-100%) |
| send_notice | 100% (4/4, CI 51%-100%) |

Most common wrong picks:

- expected `(no tool)`, picked `send_notice`: 4x
- expected `remove_member`, picked `deactivate_member`: 3x
- expected `(no tool)`, picked `find_customer`: 3x
- expected `close_item`, picked `deactivate_member`: 1x
- expected `resolve_item`, picked `send_notice`: 1x
- expected `lookup_customer`, picked `resolve_item`: 1x
- expected `(no tool)`, picked `send_alert`: 1x
