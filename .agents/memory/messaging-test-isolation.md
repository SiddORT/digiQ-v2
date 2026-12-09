---
name: Messaging test isolation
description: Avoid external deliveries and long waits during lifecycle regression tests.
---

Isolate SMTP and KIT HTTP transports when running lifecycle regression tests; mocking only OTP delivery does not isolate other event notifications.

**Why:** Account and booking tests can trigger configured gateways through newly active templates, causing real delivery attempts and long waits even when OTP is mocked.

**How to apply:** Keep active-template checks and communication logging real, but replace outbound transports with deterministic test results. Do not disable or change shared channel settings just to speed up tests.
