date: 2026-12-12T21:14:42.580Z
bun: 1.4.4
kernel: 6.12.121+deb13-cloud-amd64
cpus: 16 x Intel(R) Xeon(R) W-2175 CPU @ 2.50GHz
load average before: 12.39 10.76 10.32
load average after: 8.90 10.35 10.27
tab-recap commit: 
rounds: 40 measured, 1 smoke round (round 0) not counted
build: binary present and fresh

| variant | word | runs | median ms | p95 ms | min ms | max ms | exit codes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| floor-bun-empty | usage-error | 40 | 204.8 | 231.6 | 177.3 | 254.0 | 0 |
| floor-bun-empty | status | 40 | 203.2 | 223.4 | 180.6 | 248.3 | 0 |
| floor-bun-empty | refresh | 40 | 210.9 | 242.6 | 173.7 | 270.5 | 0 |
| compiled-via-run | usage-error | 40 | 525.2 | 704.3 | 458.9 | 754.0 | 2 |
| compiled-via-run | status | 40 | 523.0 | 574.1 | 464.2 | 611.0 | 0 |
| compiled-via-run | refresh | 40 | 519.0 | 604.6 | 452.8 | 633.1 | 1 |
| compiled-direct | usage-error | 40 | 288.1 | 357.3 | 254.8 | 383.0 | 2 |
| compiled-direct | status | 40 | 293.6 | 333.1 | 248.0 | 354.2 | 0 |
| compiled-direct | refresh | 40 | 292.3 | 338.9 | 255.8 | 390.2 | 1 |
| source-via-run | usage-error | 40 | 616.6 | 730.9 | 531.0 | 887.2 | 2 |
| source-via-run | status | 40 | 593.3 | 729.4 | 534.1 | 837.5 | 0 |
| source-via-run | refresh | 40 | 602.5 | 680.4 | 533.4 | 742.5 | 1 |
