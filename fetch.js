/**
 * GitHub Contribution Graph Fetcher
 * ==================================
 * Fetches contribution data for a given GitHub username and generates:
 *   1. data.json   – raw contribution counts (for archival / debugging)
 *   2. grid.inc    – Rainmeter include file with pre-coloured Shape meters
 *
 * Supports two data sources:
 *   • GitHub GraphQL API  (requires a Personal Access Token in config.json)
 *   • Profile page scraping (no token needed – falls back automatically)
 *
 * This script is designed to run once and exit. No loops, no polling.
 */

const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

// ── Paths ────────────────────────────────────────────────────────────────────
const SCRIPT_DIR = __dirname;
const CONFIG_PATH = path.join(SCRIPT_DIR, 'config.json');
const DATA_PATH = path.join(SCRIPT_DIR, 'data.json');
const GRID_PATH = path.join(SCRIPT_DIR, 'grid.inc');

// ── Layout constants (must match GitHubWidget.ini) ───────────────────────────
const CELL = 10;       // cell width/height in px
const GAP = 3;         // gap between cells
const PITCH = CELL + GAP;
const PAD_X = 20;      // left padding inside the skin
const GRID_Y = 48;     // Y offset where the grid starts
const MAX_WEEKS = 53;  // GitHub shows up to 53 columns

// ── GitHub-style colour palette (R,G,B strings for Rainmeter) ────────────────
const PALETTE = [
  '22,27,34',     // level 0  – #161b22 – no contributions
  '14,68,41',     // level 1  – #0e4429 – low
  '0,109,50',     // level 2  – #006d32 – medium
  '38,166,65',    // level 3  – #26a641 – high
  '57,211,83',    // level 4  – #39d353 – highest
];

function countToColor(n) {
  if (n === 0) return PALETTE[0];
  if (n <= 2) return PALETTE[1];
  if (n <= 5) return PALETTE[2];
  if (n <= 9) return PALETTE[3];
  return PALETTE[4];
}

// ── Data source A: GitHub GraphQL API ────────────────────────────────────────
async function fetchGraphQL(username, token) {
  const query = `
    query ($login: String!) {
      user(login: $login) {
        contributionsCollection {
          contributionCalendar {
            totalContributions
            weeks {
              contributionDays {
                contributionCount
                date
                weekday
              }
            }
          }
        }
      }
    }`;

  const { data } = await axios.post(
    'https://api.github.com/graphql',
    { query, variables: { login: username } },
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'GitHubWidget/1.0',
      },
    },
  );

  if (data.errors) {
    throw new Error(data.errors.map((e) => e.message).join('; '));
  }

  const cal =
    data.data.user.contributionsCollection.contributionCalendar;

  const weeks = cal.weeks.map((w) =>
    w.contributionDays.map((d) => d.contributionCount),
  );

  return { weeks, total: cal.totalContributions };
}

// ── Data source B: Profile page scraping ─────────────────────────────────────
async function fetchScraping(username) {
  const url = `https://github.com/users/${username}/contributions`;
  const { data: html } = await axios.get(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
        '(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      Accept: 'text/html',
    },
  });

  const $ = cheerio.load(html);

  // Pre-fill a 53×7 grid with zeros
  const weeks = Array.from({ length: MAX_WEEKS }, () => Array(7).fill(0));
  let total = 0;
  let dayOfWeek = 0;

  // GitHub renders the calendar as a <table> with 7 <tr> rows (Sun–Sat).
  // Each <tr> contains <td> cells for each week column.
  $('table.ContributionCalendar-grid tbody tr').each((_, tr) => {
    const cells = $(tr).find('td:not(.ContributionCalendar-label)');
    if (cells.length === 0) return;

    cells.each((_, td) => {
      const $td = $(td);
      const weekIdx = parseInt($td.attr('data-ix') || '0', 10);
      const level = parseInt($td.attr('data-level') || '0', 10);

      // Try to extract the real count from the accessible label
      const srText = ($td.find('.sr-only').text() || '').trim();
      let count = 0;

      const m = srText.match(/^(\d+)\s+contribution/i);
      if (m) {
        count = parseInt(m[1], 10);
      } else if (!srText.toLowerCase().includes('no contribution')) {
        // Approximate from the 0-4 level when text parsing fails
        count = [0, 1, 3, 6, 10][level] || 0;
      }

      if (weekIdx < MAX_WEEKS && dayOfWeek < 7) {
        weeks[weekIdx][dayOfWeek] = count;
      }
      total += count;
    });

    dayOfWeek++;
  });

  // Trim trailing all-zero weeks but keep at least 52
  let last = weeks.length - 1;
  while (last > 51 && weeks[last].every((d) => d === 0)) last--;
  const trimmed = weeks.slice(0, last + 1);

  return { weeks: trimmed, total };
}

// ── Rainmeter grid.inc generator ─────────────────────────────────────────────
function buildGridInc({ weeks, total }, username) {
  const numWeeks = Math.min(weeks.length, MAX_WEEKS);
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const lines = [
    '; ═══════════════════════════════════════════════════════════════',
    '; Auto-generated by fetch.js  —  DO NOT EDIT MANUALLY',
    `; ${new Date().toISOString()}`,
    `; @${username}  •  ${total.toLocaleString()} contributions`,
    '; ═══════════════════════════════════════════════════════════════',
    '',
    '[Variables]',
    `GitHubUsername=${username}`,
    `TotalContributions=${total}`,
    `NumWeeks=${numWeeks}`,
    '',
  ];

  // Generate one Shape meter per cell
  for (let w = 0; w < numWeeks; w++) {
    for (let d = 0; d < 7; d++) {
      const count = (weeks[w] && weeks[w][d]) || 0;
      const color = countToColor(count);
      const x = PAD_X + w * PITCH;
      const y = GRID_Y + d * PITCH;

      const tip =
        count === 0
          ? 'No contributions'
          : count === 1
            ? '1 contribution'
            : `${count} contributions`;

      lines.push(
        `[MeterC${w}_${d}]`,
        'Meter=Shape',
        `Shape=Rectangle 0,0,${CELL},${CELL},2 | Fill Color ${color} | StrokeWidth 0`,
        `X=${x}`,
        `Y=${y}`,
        `ToolTipText=${tip}`,
        `ToolTipTitle=${dayNames[d]}, Week ${w + 1}`,
        '',
      );
    }
  }

  return lines.join('\n');
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  try {
    // 1. Read configuration
    console.log('[GitHubWidget] Reading config.json ...');
    if (!fs.existsSync(CONFIG_PATH)) {
      console.error('[GitHubWidget] config.json not found!');
      process.exit(1);
    }
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    const { username, token } = config;

    if (!username || username === 'your-github-username') {
      console.error(
        '[GitHubWidget] Please set your GitHub username in config.json',
      );
      process.exit(1);
    }

    // 2. Fetch contribution data
    let result;
    if (token && token.trim().length > 0) {
      console.log('[GitHubWidget] Using GitHub GraphQL API ...');
      result = await fetchGraphQL(username, token);
    } else {
      console.log('[GitHubWidget] Using profile scraping (no token) ...');
      result = await fetchScraping(username);
    }

    console.log(
      `[GitHubWidget] Fetched ${result.weeks.length} weeks, ` +
        `${result.total} total contributions`,
    );

    // 3. Write data.json
    fs.writeFileSync(DATA_PATH, JSON.stringify(result, null, 2), 'utf8');
    console.log('[GitHubWidget] Saved data.json');

    // 4. Generate Rainmeter grid include
    const grid = buildGridInc(result, username);
    fs.writeFileSync(GRID_PATH, grid, 'utf8');
    console.log('[GitHubWidget] Generated grid.inc');

    console.log('[GitHubWidget] Done ✓');
  } catch (err) {
    console.error('[GitHubWidget] ERROR:', err.message);

    // Write an empty fallback so Rainmeter doesn't break
    const empty = {
      weeks: Array.from({ length: 52 }, () => Array(7).fill(0)),
      total: 0,
    };
    fs.writeFileSync(DATA_PATH, JSON.stringify(empty, null, 2), 'utf8');
    fs.writeFileSync(GRID_PATH, buildGridInc(empty, 'error'), 'utf8');
    process.exit(1);
  }
}

main();
