date: 2026-12-12T21:05:11.537Z
bun: 1.4.4
kernel: 6.12.121+deb13-cloud-amd64
cpus: 16 x Intel(R) Xeon(R) W-2175 CPU @ 2.50GHz
load average before: 8.39 9.77 9.79
load average after: 11.70 10.94 10.26
tab-recap commit: 
rounds: 40 measured, 1 smoke round (round 0) not counted
build: built by this run (binary was missing)

| variant | word | runs | median ms | p95 ms | min ms | max ms | exit codes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| floor-bun-empty | usage-error | 40 | 209.5 | 228.4 | 179.4 | 245.1 | 0 |
| floor-bun-empty | status | 40 | 205.2 | 227.0 | 175.5 | 238.3 | 0 |
| floor-bun-empty | refresh | 40 | 216.8 | 226.1 | 179.8 | 238.6 | 0 |
| compiled-via-run | usage-error | 40 | 520.3 | 563.6 | 465.4 | 578.9 | 2 |
| compiled-via-run | status | 40 | 537.4 | 593.6 | 460.6 | 611.9 | 0 |
| compiled-via-run | refresh | 40 | 533.1 | 589.6 | 474.2 | 598.0 | 1 |
| compiled-direct | usage-error | 40 | 290.8 | 314.6 | 259.0 | 326.4 | 2 |
| compiled-direct | status | 40 | 290.5 | 325.9 | 254.6 | 338.9 | 0 |
| compiled-direct | refresh | 40 | 299.5 | 324.7 | 266.3 | 334.8 | 1 |
| source-via-run | usage-error | 40 | 617.2 | 673.9 | 538.0 | 742.0 | 2 |
| source-via-run | status | 40 | 624.0 | 685.1 | 552.2 | 695.5 | 0 |
| source-via-run | refresh | 40 | 595.5 | 687.7 | 502.2 | 743.9 | 1 |
