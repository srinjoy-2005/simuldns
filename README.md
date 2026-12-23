# SimulDNS

Build a tree of DNS resolvers, send a real UDP query, and inspect the
timing of each hop in the browser. The resolver also runs as a standalone CLI.

## Web UI

Arrange resolver branches and inspect each node's settings in the topology
editor. Run a query from the Host to see which resolvers handled it and how
long each hop took.

![SimulDNS topology editor with the starter resolver tree](screenshots/topology.png)

![SimulDNS query trace showing the path through the resolver tree](screenshots/query-trace.png)

## Requirements

- Go 1.26.5 or newer and a terminal on Linux or macOS.
- A modern browser. The frontend is embedded in the Go controller.
- Loopback TCP and UDP sockets. Internet access is needed only for queries
  that reach the external upstream. `dig` and `nslookup` are optional.

## Setup after cloning

Clone the repository, open a terminal in the checkout, then run:

```bash
./start.sh
```

The script builds the resolver and web controller, then starts the lab. Open
**http://127.0.0.1:8080** and keep the terminal open while using it. To choose
another HTTP port, run `./start.sh -listen 127.0.0.1:8081` and open the address
printed in the terminal.

1. Drag nodes to arrange them, or click **Arrange** to lay out the graph.
   Select a resolver to edit its records, default upstream, and domain
   routes. Drag a resolver's output port to connect it. The first link sets
   the default. Dragging to a different target adds a domain route whose
   suffix you can enter in the inspector.
2. Click **Run**. Any standalone resolver already using a configured port must
   release it first, or you can change that node's port in the editor.
3. Click **Host** and query `ci.build.eng.simul.test` with type **A**.
   Open the trace to see both Engineering and Build services. Repeat it to
   see Resolver 1 answer from its cache.
4. **Remake** replaces the running topology with the edited draft and starts with
   fresh caches. **Stop** releases its ports and keeps the controller open.
   **Quit** or **Ctrl+C** stops both the chain and controller. Closing the browser
   tab leaves the controller running.

The editor keeps changes in memory for the current page. Reloading opens the
starter tree again. If a lab is already running, click **Remake** to apply
the displayed topology. Position changes can be made while a topology runs.

## Starter topology

Resolver 1 is the Host's entry point and caches upstream answers. It forwards
misses to Resolver 2, which routes department suffixes to their branches.

| Branch | Specialist resolvers | Offline query examples |
| --- | --- | --- |
| Engineering | Build services, Dev services | `ci.build.eng.simul.test` (A), `api.dev.eng.simul.test` (A) |
| Operations | Monitoring, Network | `grafana.monitoring.ops.simul.test` (AAAA), `ntp.net.ops.simul.test` (A) |
| Business | Finance, Support | `ledger.finance.biz.simul.test` (A), `tickets.support.biz.simul.test` (A) |

The records use private IP addresses and fictional `.test` names. For a reverse
lookup, query `10.10.20.10.in-addr.arpa` with type **PTR**. Each local resolver's
records and the initial graph are in `cmd/lab/demo/` and are embedded in the
controller binary. The three older root-level record files still serve the
CLI examples below.

Dotted lines lead to the shared public fallback at `1.1.1.1:53`. Resolver 2
uses it for names outside the department branches, and each department or
specialist uses it when a name misses locally and no more specific route
matches. Queries for the starter records work offline. Try `example.com`
to exercise the public upstream when internet access is available.

## Routing queries through a tree

A domain route matches its suffix and names below that suffix on a DNS label
boundary. For example, `dev.example.test` takes precedence over
`example.test` when both match. The default upstream handles names with no
matching route. Each query goes to one upstream, and its response or failure
is returned to the caller. A missing default still allows suffix routes to work.
The trace records the chosen suffix or default alongside the upstream address.

To build another branch, add a resolver with a record such as
`app.security.simul.test`, then point a `security.simul.test` rule at it.
A branch can have more branches of its own. Host connects only to a local
resolver. Local resolvers can forward to local or public upstreams with or
without caching. The controller rejects cycles through default and suffix links.

This simulates DNS hierarchies with conditional forwarding. The nodes use the
configured routes instead of discovering zone delegations through iterative
root, TLD, and authoritative lookups.

For a timing experiment, set the
Resolver 1's upstream timeout to 500 ms and Resolver 2's forwarding
delay to 1,000 ms. Click **Remake** and query `ci.build.eng.simul.test` on a cold cache. The caller will give up while the downstream resolver is still waiting.
Click individual spans to inspect transaction IDs, DNS response codes, and
returned records.

## CLI-only setup

Run the resolver in three separate terminals from the repository root:

```bash
# First terminal: client-facing server, with cache
go run . -main -port 5353 -records records.json -upstream 127.0.0.1:5354 -delay 1s

# Second terminal: its own records, no cache
go run . -port 5354 -records records-second.json -upstream 127.0.0.1:5364 -delay 1s

# Third terminal: its own records, then the public resolver
go run . -port 5364 -records records-third.json -upstream 1.1.1.1:53 -delay 1s
```

Each process binds to `127.0.0.1` and handles one query at a time. It sleeps
before each upstream request, then blocks waiting for that request's response.
There are no concurrent request handlers or mutexes. Packets can wait in the OS
receive buffer while a query is being processed.

`-upstream` defaults to the next loopback port. Any resolver can use a public
upstream. `-main` enables caching. An upstream timeout returns SERVFAIL.
Avoid configuring a forwarding cycle. The default upstream timeout is 10 seconds
per hop, excluding that process's artificial delay; set it with `-timeout`.

To branch from the CLI, add repeatable `-route suffix=IP:port` flags. This
example sends `third.test` and its subdomains straight to the third resolver,
with the second resolver still handling the default path.

```bash
go run . -main -port 5353 -records records.json -upstream 127.0.0.1:5354 \
  -route third.test=127.0.0.1:5364
```

Specify `-upstream none` for a resolver that forwards only matching suffixes.

## Queries

Use a client timeout long enough for the accumulated delays:

```bash
# Main's own record: no forwarding delay
nslookup -timeout=15 -retry=1 -port=5353 -type=A example.test 127.0.0.1

# Second server: approximately 1 second on the first query
nslookup -timeout=15 -retry=1 -port=5353 -type=A second.test 127.0.0.1

# Third server: approximately 2 seconds on the first query
nslookup -timeout=15 -retry=1 -port=5353 -type=AAAA third.test 127.0.0.1

# Public upstream: approximately 3 seconds plus network time on a cache miss
nslookup -timeout=15 -retry=1 -port=5353 -type=A example.com 127.0.0.1

# Reverse lookup held by the second server
nslookup -timeout=15 -retry=1 -port=5353 -type=PTR 20.2.0.192.in-addr.arpa 127.0.0.1
```

Repeat an identical query to see a cache hit on the main server. Logs show
`local answer`, `forward`, or `cache hit`. Use `-delay 0s` to disable simulation.
Artificial delays apply only to outbound queries, not returning responses.

## Lookup and caching behavior

Local records take precedence over the cache. A known name lacking the requested
type gets an empty successful answer. An unknown name is forwarded when RD is
set; otherwise it receives REFUSED. Upstream NXDOMAIN responses pass through.
Records are loaded and validated at startup; restart to pick up file changes.

The main caches successful, nonempty, untruncated upstream answers. The key
includes the lowercase question name, type, class, flags, and EDNS parameters.
The cache has at most 1024 entries and expires each response at the shortest
ordinary record TTL in that response. Cache hits update the transaction ID and
remaining TTLs. OPT metadata is not decremented. Negative answers are not cached.
Other processes have no cache; local records do not expire.

Forwarded packets stay in their original wire layout to preserve compression
pointers. Responses must match the upstream transaction ID and question.
Local answers set AA; forwarded/cache answers clear AA. RA advertises forwarding
availability, and RD is copied from the client's query.

This exercise supports UDP only: truncated upstream replies are relayed without
TCP fallback. Public lookups require network access to `1.1.1.1:53`.

## Tests

```bash
go test -race ./...
```

Tests use local UDP sockets and a fixture in place of the public resolver. They
cover linear and branched forwarding, longest-suffix selection, default routes,
cycle validation, rebuilding a topology, process teardown, caching and expiry,
compressed RDATA, response matching, and A/AAAA/PTR records.

The optional browser test uses Node.js and Playwright with Chromium. After
building both binaries, install Playwright into a temporary directory and run
the test from the repository root.

```bash
test_deps="$(mktemp -d)"
npm install --prefix "$test_deps" playwright
"$test_deps/node_modules/.bin/playwright" install chromium
PLAYWRIGHT_MODULE="$test_deps/node_modules/playwright" node tests/browser.cjs
```

It checks the starter tree, drag-to-connect, the reset on reload,
trace selection, mobile layout, and shutdown. The test uses local resolvers
and does not send queries to the public upstream.
