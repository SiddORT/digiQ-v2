---
name: Radix Select inside forms on React 19
description: Shared Select wrapper guards against SelectBubbleInput removeChild crashes on React 19.1; keep unstable_Provider guard until upstream fixes it.
---

The shared `<Select>` wrapper guards against the React 19.1 + `@radix-ui/react-select` 2.4.x `SelectBubbleInput` `removeChild` crash by rendering `unstable_Provider` directly, omitting `unstable_BubbleInput` unless native form attributes (`name`, `required`, `form`, `autoComplete`) are passed, and keying `unstable_BubbleInput` on empty-vs-selected state when used.

**Why:** Through `@radix-ui/react-select` 2.4.4, `SelectBubbleInput` throws `NotFoundError: Failed to execute 'removeChild' on 'Node'` on React 19.1 when toggling its synthetic `<option value="" />` on empty-to-filled transitions, when swapping option sets (`nativeSelectKey` changes), or when unmounting conditionally inside a mounted `<form>`.

**How to apply:** Keep the `unstable_Provider` + keyed `unstable_BubbleInput` guard in the shared `Select` wrapper (do not revert to `SelectPrimitive.Root` unless an upstream Radix release fixes `SelectBubbleInput`). Also pass explicit children to `<SelectValue>` when option text is dynamic, and still prefer loading async defaults cleanly before showing forms where UX benefits from a loading state.
