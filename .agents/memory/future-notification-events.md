---
name: Future notification events
description: Distinguish configured templates from events that the product actually supports.
---

Future-event templates may be edited, previewed, tested, and configured for DLT in advance, but activation must be blocked until a production event producer exists.

**Why:** An activation toggle that says “Fires on event” misleads administrators when the workflow does not exist. Preserve existing seeded content and states rather than rewriting them.

**How to apply:** When introducing a producer, remove its future-event restriction at the same time. Preserve availability metadata across both template screens and enforce it on both the content-save and status endpoints.
