# Invoice run, 1 April

Copied from the console of the billing server.

```
07:12:01.527 | INFO  | metrics        | flushed 55 series
07:12:02.000 | INFO  | relay          | policy 2026-03: port 2525 speaks TLS from the first byte, plain sessions are not greeted
07:12:03.796 | INFO  | gc             | heap 215MB after minor collection
07:12:04.370 | INFO  | gc             | heap 52MB after minor collection
07:12:04.979 | INFO  | cache          | 209 keys expired
07:12:07.119 | INFO  | scheduler      | tick: 94 due
07:12:07.570 | INFO  | metrics        | flushed 93 series
07:12:08.627 | INFO  | scheduler      | tick: 169 due
07:12:10.046 | INFO  | metrics        | flushed 219 series
07:12:12.026 | INFO  | gc             | heap 159MB after minor collection
07:12:12.417 | INFO  | scheduler      | tick: 133 due
07:12:12.814 | INFO  | metrics        | flushed 36 series
07:12:13.306 | INFO  | cache          | 83 keys expired
07:12:14.000 | INFO  | billing        | mailing 212 invoices
07:12:14.100 | DEBUG | relay          | 10.0.4.7 connected to 2525, waiting for TLS client hello
07:12:16.560 | INFO  | http           | GET /healthz 200 84ms
07:12:20.671 | INFO  | cache          | 50 keys expired
07:12:22.100 | ERROR | billing        | Error: greeting timed out after 8000ms
07:12:22.200 | DEBUG | relay          | 10.0.4.7 left without TLS client hello
07:12:26.477 | INFO  | metrics        | flushed 11 series
07:12:31.267 | INFO  | cache          | 67 keys expired
07:12:31.916 | INFO  | config         | LOG_SAMPLE_RATE not set, using 1.0
07:12:32.492 | INFO  | metrics        | flushed 47 series
07:12:32.892 | INFO  | http           | GET /healthz 200 224ms
07:12:39.369 | INFO  | config         | LOG_SAMPLE_RATE not set, using 1.0
07:12:42.412 | INFO  | config         | LOG_SAMPLE_RATE not set, using 1.0
07:12:46.003 | INFO  | metrics        | flushed 171 series
07:12:46.309 | INFO  | scheduler      | tick: 26 due
07:12:46.840 | INFO  | http           | GET /healthz 200 150ms
07:12:49.192 | INFO  | config         | LOG_SAMPLE_RATE not set, using 1.0
07:12:49.352 | INFO  | cache          | 144 keys expired
07:12:52.120 | INFO  | metrics        | flushed 21 series
07:12:55.704 | INFO  | config         | LOG_SAMPLE_RATE not set, using 1.0
07:12:56.267 | INFO  | cache          | 58 keys expired
07:12:57.460 | INFO  | cache          | 200 keys expired
07:12:58.620 | INFO  | config         | LOG_SAMPLE_RATE not set, using 1.0
07:12:59.275 | INFO  | metrics        | flushed 24 series
07:12:59.578 | INFO  | config         | LOG_SAMPLE_RATE not set, using 1.0
07:13:09.984 | INFO  | cache          | 7 keys expired
```
