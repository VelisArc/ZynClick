# Prometheus metrics

Set `METRICS_BEARER_TOKEN` to a random secret of at least 32 characters to
enable `GET /metrics` on the API listener. Configure the scraper with a bearer
token using the same secret. Keep the listener on a private network or restrict
access at the reverse proxy. Without a token the endpoint returns 404.

The endpoint exposes completed request counts, duration histograms, process
uptime and memory. Labels use registered route templates, HTTP method and
status class. Query strings and parameter values are excluded. Excess distinct
series are aggregated into an overflow series. Counters reset on process restart
and each replica must be scraped separately.

## Local monitoring stack

The files in `deploy/monitoring` provision Prometheus, Grafana and the ZynClick
dashboard. Set `METRICS_TOKEN_FILE` to an absolute path containing the same
token as the API's `METRICS_BEARER_TOKEN`. Set `GRAFANA_ADMIN_PASSWORD` to a
strong password. Keep both values outside version control.

```sh
docker compose -f deploy/monitoring/compose.yml up -d
```

Prometheus is available on `127.0.0.1:9090` and Grafana on
`127.0.0.1:3002`. Sign in as `admin` using the configured password. The default
scrape target is the host API on port 3000. Adjust the target in both Prometheus
configuration files for your network and add every replica individually.

For notification delivery, put the Alertmanager webhook URL in a protected file,
set `ALERT_WEBHOOK_FILE` to its absolute path, and start the optional override.

```sh
docker compose -f deploy/monitoring/compose.yml -f deploy/monitoring/compose.alertmanager.yml up -d
```

Alert rules cover scrape failure, missing targets, elevated server errors and
p95 latency. The error and latency alerts require at least about one request per
minute. Review thresholds and notification routing for your service objectives.
Without the override, rules are evaluated in Prometheus without notifications.
