date: 2026-12-12T21:00:31.466Z
bun: 1.4.4
kernel: 6.12.121+deb13-cloud-amd64
cpus: 16 x Intel(R) Xeon(R) W-2175 CPU @ 2.50GHz
load average before: 12.11 10.99 10.06
load average after: 9.46 10.23 9.93
tab-recap commit: 1b2e228735ffdc2de3e6a04345a92366c3369c1b
rounds: 40 measured, 1 smoke round (round 0) not counted
build: built by this run (binary was missing)

| variant | word | runs | median ms | p95 ms | min ms | max ms | exit codes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| floor-bun-empty | usage-error | 40 | 204.2 | 226.7 | 173.1 | 232.2 | 0 |
| floor-bun-empty | status | 40 | 203.1 | 238.2 | 172.0 | 243.8 | 0 |
| floor-bun-empty | refresh | 40 | 209.3 | 227.7 | 176.4 | 241.7 | 0 |
| compiled-via-run | usage-error | 40 | 525.0 | 574.8 | 456.6 | 593.5 | 2 |
| compiled-via-run | status | 40 | 524.0 | 590.6 | 453.5 | 629.2 | 0 |
| compiled-via-run | refresh | 40 | 479.0 | 522.0 | 441.7 | 539.8 | 1 |
| compiled-direct | usage-error | 40 | 290.9 | 316.4 | 246.4 | 326.2 | 2 |
| compiled-direct | status | 40 | 297.7 | 329.8 | 250.6 | 347.9 | 0 |
| compiled-direct | refresh | 40 | 251.6 | 278.8 | 218.1 | 299.7 | 1 |
| source-via-run | usage-error | 40 | 612.9 | 706.7 | 541.9 | 729.4 | 2 |
| source-via-run | status | 40 | 607.0 | 667.0 | 538.9 | 699.3 | 0 |
| source-via-run | refresh | 40 | 321.5 | 371.9 | 282.3 | 500.9 | 1 |
