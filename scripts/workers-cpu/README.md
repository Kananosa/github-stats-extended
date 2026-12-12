# Local Workers CPU spike

From the repository root, use Node 24, the pinned pnpm version, and Python 3 on macOS or Linux.

```sh
pnpm install --frozen-lockfile
apps/workers/node_modules/.bin/esbuild scripts/workers-cpu/card.js scripts/workers-cpu/fixtures.js --bundle --platform=browser --format=esm --outdir=scripts/workers-cpu/build
python3 scripts/workers-cpu/measure.py
```

The driver starts a fresh native workerd process per card on an ephemeral loopback port. The card Worker runs the existing core handlers, including query validation, upstream requests through Axios's Fetch adapter, JSON decoding, aggregation and SVG rendering. Its outbound service is a second Worker that serves the Wizard's recorded responses. The client checks every status and XML-parses the first SVG per case. The spike needs no credentials, bindings to remote services or Node compatibility flags.

Each run makes 200 serial uncached requests per card. The driver reads the operating system's user and system CPU clock for the whole workerd process immediately before sending and after reading each response. This includes the fixture service, local transport and V8 threads. First-request measurements start after the listening socket opens. Warm percentiles exclude the first request. Wall time is measured separately.

Three runs on ARM64 macOS with workerd 1.20260131.0 produced the following results in milliseconds. The last column counts fixture fetches for each request.

| Card and fixture                                                           | First CPU range | Highest warm CPU p95 | Fetches |
| -------------------------------------------------------------------------- | --------------: | -------------------: | ------: |
| Stats, two star pages, nine contribution years, all-time and activity rows |       7.23–9.64 |                 2.24 |      10 |
| Top languages, 84 repositories, 191 edges, vertical donut, 20-language cap |       3.36–4.18 |                 0.58 |       1 |
| Repository pin, all five activity searches                                 |       4.64–5.04 |                 1.50 |       6 |
| Gist, owner and wrapped description                                        |       3.01–3.13 |                 0.56 |       1 |
| WakaTime, 12 languages                                                     |       2.78–2.92 |                 0.41 |       1 |

The most expensive cold stats request leaves little local margin below the Free plan's 10 ms CPU limit. Its first-request wall time ranged from 7.62 to 15.62 ms. These measurements estimate rendering feasibility on one machine. Production request accounting, edge hardware, auth, D1, cache access, larger histories, pagination splits and retries can change the result. The search fixtures share the recorded response shape for authored and commented searches. Cloudflare's `CPUTimeMs` on a deployed Worker is needed to verify the full production path. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
