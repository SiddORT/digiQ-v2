---
name: Radix Select inside forms on React 19
description: Avoid SelectBubbleInput removeChild crashes when a form Select transitions from empty to an async default value.
---

Do not mount a Radix `<Select>` inside a `<form>` with an empty value (`""`) and then programmatically transition it to a non-empty value once async options load.

**Why:** On React 19.1 with `@radix-ui/react-select` 2.4.1, transitioning a form-bound `<Select>` from `""` to a selected value causes `SelectBubbleInput` to remove its synthetic `<option value="" />`, throwing `NotFoundError: Failed to execute 'removeChild' on 'Node'`.

**How to apply:** When a form `<Select>` auto-selects from an async query, wait for that query to load before mounting the form (showing a loading skeleton) and pass the resolved default value on the first render. Also pass explicit children to `<SelectValue>` when option text is dynamic.
