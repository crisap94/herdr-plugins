date: 2026-12-12T21:17:52.973Z
bun: 1.4.4
kernel: 6.12.121+deb13-cloud-amd64
cpus: 16 x Intel(R) Xeon(R) W-2175 CPU @ 2.50GHz
load average before: 8.90 10.35 10.27
load average after: 9.02 9.59 9.97
tab-recap commit: aa2b44fd1c64001414cd257397a1605a65df3a41
rounds: 40 measured, 1 smoke round (round 0) not counted
build: build step run by this run (binary was not fresh)

| variant | word | runs | median ms | p95 ms | min ms | max ms | exit codes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| floor-bun-empty | usage-error | 40 | 204.4 | 244.5 | 171.0 | 350.6 | 0 |
| floor-bun-empty | status | 40 | 206.7 | 227.2 | 168.9 | 248.6 | 0 |
| floor-bun-empty | refresh | 40 | 199.2 | 225.8 | 174.2 | 279.7 | 0 |
| compiled-via-run | usage-error | 40 | 534.7 | 578.9 | 454.4 | 623.9 | 2 |
| compiled-via-run | status | 40 | 547.3 | 606.5 | 490.1 | 632.1 | 0 |
| compiled-via-run | refresh | 40 | 486.3 | 518.2 | 437.0 | 559.9 | 1 |
| compiled-direct | usage-error | 40 | 284.6 | 320.3 | 240.1 | 381.1 | 2 |
| compiled-direct | status | 40 | 299.1 | 329.4 | 251.5 | 360.4 | 0 |
| compiled-direct | refresh | 40 | 249.0 | 280.6 | 217.3 | 381.3 | 1 |
| source-via-run | usage-error | 40 | 619.0 | 699.1 | 520.2 | 713.3 | 2 |
| source-via-run | status | 40 | 621.2 | 680.2 | 522.8 | 688.2 | 0 |
| source-via-run | refresh | 40 | 325.6 | 359.6 | 283.3 | 384.5 | 1 |
