date: 2026-12-12T21:08:19.388Z
bun: 1.4.4
kernel: 6.12.121+deb13-cloud-amd64
cpus: 16 x Intel(R) Xeon(R) W-2175 CPU @ 2.50GHz
load average before: 11.70 10.94 10.26
load average after: 9.55 10.36 10.17
tab-recap commit: 1b2e228735ffdc2de3e6a04345a92366c3369c1b
rounds: 40 measured, 1 smoke round (round 0) not counted
build: binary present and fresh

| variant | word | runs | median ms | p95 ms | min ms | max ms | exit codes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| floor-bun-empty | usage-error | 40 | 209.9 | 238.5 | 176.8 | 253.4 | 0 |
| floor-bun-empty | status | 40 | 205.2 | 227.7 | 178.3 | 230.6 | 0 |
| floor-bun-empty | refresh | 40 | 205.5 | 229.2 | 189.1 | 234.4 | 0 |
| compiled-via-run | usage-error | 40 | 524.8 | 579.7 | 474.3 | 703.0 | 2 |
| compiled-via-run | status | 40 | 517.7 | 596.6 | 476.8 | 648.7 | 0 |
| compiled-via-run | refresh | 40 | 492.0 | 534.2 | 427.9 | 589.6 | 1 |
| compiled-direct | usage-error | 40 | 289.7 | 323.8 | 248.9 | 335.3 | 2 |
| compiled-direct | status | 40 | 300.9 | 335.3 | 252.2 | 368.9 | 0 |
| compiled-direct | refresh | 40 | 255.5 | 288.5 | 213.3 | 309.7 | 1 |
| source-via-run | usage-error | 40 | 616.8 | 684.1 | 518.0 | 733.7 | 2 |
| source-via-run | status | 40 | 611.3 | 680.0 | 523.7 | 710.3 | 0 |
| source-via-run | refresh | 40 | 325.7 | 360.0 | 268.7 | 375.6 | 1 |
