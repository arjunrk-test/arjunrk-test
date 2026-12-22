// Reads public data from the GitHub GraphQL API and saves it to profile/data/github.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const here = (p) => new URL(p, import.meta.url);
const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.log('No GITHUB_TOKEN set, so nothing was fetched. The cards will use sample data.');
  process.exit(0);
}
const { username } = JSON.parse(await readFile(here('config.json'), 'utf8'));

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'profile-cards' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.errors) throw new Error(`GitHub API ${res.status}: ${JSON.stringify(body.errors ?? body.message)}`);
  return body.data;
}

const { user } = await gql(
  `query($login: String!) {
    user(login: $login) {
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      contributionsCollection {
        contributionYears
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount contributionLevel } }
        }
      }
    }
  }`,
  { login: username },
);
if (!user) throw new Error(`GitHub user ${username} not found`);

// Commits come one year at a time, so add the years up.
let commits = 0;
for (const year of user.contributionsCollection.contributionYears) {
  const data = await gql(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) { contributionsCollection(from: $from, to: $to) { totalCommitContributions } }
    }`,
    { login: username, from: `${year}-01-01T00:00:00Z`, to: `${year}-12-31T23:59:59Z` },
  );
  commits += data.user.contributionsCollection.totalCommitContributions;
}

// The user's own public repos, forks left out.
let repos = 0, stars = 0, after = null;
const sizes = {};
do {
  const data = await gql(
    `query($login: String!, $after: String) {
      user(login: $login) {
        repositories(first: 100, after: $after, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
          totalCount
          pageInfo { hasNextPage endCursor }
          nodes { stargazerCount languages(first: 50) { edges { size node { name } } } }
        }
      }
    }`,
    { login: username, after },
  );
  const page = data.user.repositories;
  repos = page.totalCount;
  for (const repo of page.nodes) {
    stars += repo.stargazerCount;
    for (const { size, node } of repo.languages.edges) sizes[node.name] = (sizes[node.name] ?? 0) + size;
  }
  after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
} while (after);

const levels = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
const calendar = user.contributionsCollection.contributionCalendar;
const out = {
  followers: user.followers.totalCount,
  stats: { commits, prs: user.pullRequests.totalCount, issues: user.issues.totalCount, stars, repos },
  languages: Object.entries(sizes).map(([name, size]) => ({ name, size })).sort((a, b) => b.size - a.size),
  totalContributions: calendar.totalContributions,
  days: calendar.weeks.flatMap((w) => w.contributionDays)
    .map((d) => ({ date: d.date, count: d.contributionCount, level: levels[d.contributionLevel] })),
};
await mkdir(here('data/'), { recursive: true });
await writeFile(here('data/github.json'), JSON.stringify(out, null, 2));
console.log(`Saved data for ${username}: ${commits} commits, ${repos} repos, ${out.days.length} days.`);
