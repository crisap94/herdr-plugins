date: 2026-12-12T02:37:35.273Z
bun: 1.4.4
kernel: 6.12.121+deb13-cloud-amd64
cpus: 16 x Intel(R) Xeon(R) W-2175 CPU @ 2.50GHz
load average before: 53.10 39.42 23.22
load average after: 52.34 43.38 26.84
tab-recap commit: 4d02fc87827ade70f2a182e1457022a6b69311bd
rounds: 40 measured, 1 smoke round (round 0) not counted
build: binary present

| variant | word | runs | median ms | p95 ms | min ms | max ms | exit codes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| floor-bun-empty | usage-error | 40 | 48.8 | 66.1 | 37.7 | 105.6 | 0 |
| floor-bun-empty | status | 40 | 47.4 | 67.0 | 36.5 | 70.4 | 0 |
| floor-bun-empty | refresh | 40 | 48.8 | 57.5 | 37.1 | 62.3 | 0 |
| compiled-via-run | usage-error | 40 | 272.1 | 333.1 | 201.1 | 402.4 | 2 |
| compiled-via-run | status | 40 | 267.6 | 329.0 | 216.4 | 450.3 | 0 |
| compiled-via-run | refresh | 40 | 273.3 | 331.8 | 219.1 | 349.4 | 1 |
| compiled-direct | usage-error | 40 | 170.1 | 211.3 | 140.8 | 234.7 | 2 |
| compiled-direct | status | 40 | 180.6 | 228.7 | 128.0 | 292.1 | 0 |
| compiled-direct | refresh | 40 | 184.1 | 321.2 | 140.4 | 345.8 | 1 |
| source-via-run | usage-error | 40 | 586.2 | 785.2 | 452.8 | 968.4 | 2 |
| source-via-run | status | 40 | 572.7 | 674.0 | 455.5 | 888.1 | 0 |
| source-via-run | refresh | 40 | 586.9 | 795.4 | 448.3 | 921.8 | 1 |
