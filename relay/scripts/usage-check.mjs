// Compares the relay's Cloudflare usage with the free plan's daily limits, and the number of
// families with the cap. Run by .github/workflows/relay-usage.yml, which turns the report into
// a GitHub issue while something is close to a limit.
//
// Environment:
//   CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_ANALYTICS_TOKEN  (token with Account Analytics: Read)
//   RELAY_URLS          space-separated relay base URLs to ask for their family count
//   RELAY_STATS_TOKEN   the relays' STATS_TOKEN
//   REPORT_FILE         where to write the Markdown report
//   GITHUB_OUTPUT       set by Actions: gets `alert=true|false`
//
// Exit code 1 only when nothing could be read at all (a bad token, say); then the workflow
// fails and GitHub mails its owner.
import { appendFileSync, writeFileSync } from 'node:fs';

/** Share of a limit that raises the alert. */
const WARN = 0.8;
/** From this many hours into the UTC day, today's usage is also projected to midnight. */
const PROJECT_AFTER_HOURS = 6;

/**
 * Free plan daily limits, whole account (production and acceptance together); they reset at
 * 00:00 UTC. https://developers.cloudflare.com/durable-objects/platform/pricing/
 */
const LIMITS = {
  workerRequests: 100_000,
  doRequests: 100_000,
  doGbSeconds: 13_000,
  rowsRead: 5_000_000,
  rowsWritten: 100_000,
  // Total, not per day. The docs say 5 GB in one place and 1 GB in another: go by the lower.
  storedBytes: 1024 ** 3,
};

const METRICS = [
  { key: 'workerRequests', label: 'Worker requests', daily: true },
  { key: 'doRequests', label: 'Durable Object requests', daily: true },
  { key: 'doGbSeconds', label: 'Durable Object duration (GB-s)', daily: true },
  { key: 'rowsRead', label: 'Rows read', daily: true },
  { key: 'rowsWritten', label: 'Rows written', daily: true },
  { key: 'storedBytes', label: 'Stored data', daily: false },
];

/** Each query asks for one metric: a field Cloudflare renamed then only blanks that row. */
const QUERIES = {
  // Shaped like Cloudflare's own example: an inclusive end and a dimension; without them the
  // API answered "Internal server error".
  workerRequests: {
    dataset: 'workersInvocationsAdaptive',
    fields: 'sum { requests } dimensions { scriptName }',
    filter: 'datetime',
    read: (rows) => sum(rows, (r) => r.sum.requests),
  },
  doRequests: {
    dataset: 'durableObjectsInvocationsAdaptiveGroups',
    fields: 'sum { requests }',
    filter: 'date',
    read: (rows) => sum(rows, (r) => r.sum.requests),
  },
  // activeTime is in microseconds; Durable Objects are billed at 128 MB.
  doGbSeconds: {
    dataset: 'durableObjectsPeriodicGroups',
    fields: 'sum { activeTime }',
    filter: 'date',
    read: (rows) => (sum(rows, (r) => r.sum.activeTime) / 1e6) * 0.125,
  },
  rowsRead: {
    dataset: 'durableObjectsPeriodicGroups',
    fields: 'sum { rowsRead }',
    filter: 'date',
    read: (rows) => sum(rows, (r) => r.sum.rowsRead),
  },
  rowsWritten: {
    dataset: 'durableObjectsPeriodicGroups',
    fields: 'sum { rowsWritten }',
    filter: 'date',
    read: (rows) => sum(rows, (r) => r.sum.rowsWritten),
  },
  storedBytes: {
    dataset: 'durableObjectsStorageGroups',
    fields: 'max { storedBytes }',
    filter: 'date',
    read: (rows) => Math.max(0, ...rows.map((r) => r.max.storedBytes ?? 0)),
  },
};

function sum(rows, value) {
  return rows.reduce((total, r) => total + (value(r) ?? 0), 0);
}

const env = process.env;

async function graphql(query, variables) {
  const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.CLOUDFLARE_ANALYTICS_TOKEN ?? ''}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.errors?.length) {
    const message = json.errors?.map((e) => e.message).join('; ') || `HTTP ${response.status}`;
    throw new Error(message);
  }
  return json.data;
}

function day(date) {
  return date.toISOString().slice(0, 10);
}

/** One metric over [start, end): a datetime range, or the whole UTC dates it covers. */
async function metric(key, start, end) {
  const q = QUERIES[key];
  const filter =
    q.filter === 'datetime'
      ? `{ datetime_geq: "${start.toISOString()}", datetime_leq: "${new Date(end.getTime() - 1000).toISOString()}" }`
      : `{ date_geq: "${day(start)}", date_leq: "${day(new Date(end.getTime() - 1))}" }`;
  const data = await graphql(
    `query ($account: String!) {
      viewer { accounts(filter: { accountTag: $account }) {
        rows: ${q.dataset}(limit: 10000, filter: ${filter}) { ${q.fields} }
      } }
    }`,
    { account: env.CLOUDFLARE_ACCOUNT_ID ?? '' },
  );
  return q.read(data.viewer.accounts[0]?.rows ?? []);
}

async function familyCounts() {
  const urls = (env.RELAY_URLS ?? '').split(/\s+/).filter(Boolean);
  return Promise.all(
    urls.map(async (url) => {
      try {
        const response = await fetch(`${url.replace(/\/+$/, '')}/v1/stats`, {
          headers: { authorization: `Bearer ${env.RELAY_STATS_TOKEN ?? ''}` },
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const { families, maxFamilies } = await response.json();
        return { url, families, maxFamilies };
      } catch (e) {
        return { url, error: e.message };
      }
    }),
  );
}

function format(key, value) {
  if (value === undefined) return '–';
  if (key === 'storedBytes') return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return Math.round(value).toLocaleString('en-US');
}

function percent(share) {
  return `${Math.round(share * 100)}%`;
}

async function main() {
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const yesterday = new Date(today.getTime() - 24 * 3600_000);
  const hours = (now - today) / 3600_000;

  const rows = [];
  const problems = [];
  let read = 0;
  for (const m of METRICS) {
    const limit = LIMITS[m.key];
    const row = { ...m, limit };
    try {
      row.today = await metric(m.key, today, now);
      read++;
      if (m.daily) row.yesterday = await metric(m.key, yesterday, today);
    } catch (e) {
      row.error = e.message;
    }
    if (row.error) {
      problems.push(`Could not read **${m.label}**: ${row.error}`);
    } else if (m.daily) {
      if (hours >= PROJECT_AFTER_HOURS) row.projected = (row.today / hours) * 24;
      const worst = Math.max(row.today, row.yesterday ?? 0);
      if (worst >= WARN * limit) {
        problems.push(`**${m.label}** at ${percent(worst / limit)} of the daily limit.`);
      } else if (row.projected !== undefined && row.projected >= limit) {
        problems.push(
          `**${m.label}** heading for ${percent(row.projected / limit)} of the daily limit today.`,
        );
      }
    } else if (row.today >= WARN * limit) {
      problems.push(`**${m.label}** at ${percent(row.today / limit)} of the free storage.`);
    }
    rows.push(row);
  }

  const relays = await familyCounts();
  for (const r of relays) {
    if (r.error) problems.push(`Could not read the family count of ${r.url}: ${r.error}`);
    else if (r.maxFamilies && r.families >= WARN * r.maxFamilies) {
      problems.push(`**${r.url}** has ${r.families} of its ${r.maxFamilies} families.`);
    }
  }

  const checked = now.toISOString().slice(0, 16).replace('T', ' ');
  const lines = [
    problems.length
      ? 'The relay is close to a Cloudflare free-plan limit or its family cap, or the check could not read something.'
      : 'All relay usage is under 80% of the limits.',
    '',
    ...problems.map((p) => `- ${p}`),
    '',
    `Checked ${checked} UTC, ${hours.toFixed(1)} h into the UTC day (limits reset at 00:00 UTC). ` +
      'Whole Cloudflare account: production and acceptance together.',
    '',
    '| | Limit | Yesterday | Today so far | Projected today |',
    '|---|---:|---:|---:|---:|',
    ...rows.map((r) =>
      r.error
        ? `| ${r.label} | ${format(r.key, r.limit)} | could not read | | |`
        : `| ${r.label} | ${format(r.key, r.limit)}${r.daily ? '/day' : ' total'} | ` +
          `${format(r.key, r.yesterday)} | ${format(r.key, r.today)} | ${format(r.key, r.projected)} |`,
    ),
    '',
    '| Relay | Families | Cap |',
    '|---|---:|---:|',
    ...relays.map((r) =>
      r.error
        ? `| ${r.url} | could not read | |`
        : `| ${r.url} | ${r.families} | ${r.maxFamilies ?? 'none'} |`,
    ),
    '',
    'What to do: raise `MAX_FAMILIES` in `relay/wrangler.jsonc` only while the daily usage has ' +
      'room; otherwise move to the Workers Paid plan before raising it. ' +
      'This issue comes from `.github/workflows/relay-usage.yml` and closes itself once ' +
      'everything is under 80% again.',
  ];
  const report = lines.join('\n');
  if (env.REPORT_FILE) writeFileSync(env.REPORT_FILE, report);
  console.log(report);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `alert=${problems.length > 0}\n`);
  if (read === 0 && relays.every((r) => r.error)) process.exit(1);
}

await main();
