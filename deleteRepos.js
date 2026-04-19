#!/usr/bin/env node
/**
 * Delete one or more GitHub repos owned by the authenticated user.
 *
 * Usage:
 *   node deleteRepos.js <repo1> [repo2 ...] [--yes]
 *
 * Without --yes: prints what would be deleted and exits (dry run).
 * With --yes:    actually deletes.
 *
 * Requires GITHUB_TOKEN in .env with `delete_repo` scope.
 */

require('dotenv').config();

const { Octokit } = require('@octokit/rest');
const { getAuthenticatedUser } = require('./upload.js');

// ---------- constants ----------
const CONFIRM_FLAG = '--yes';

// ---------- arg parsing ----------
function parseArgs(argv) {
  const args = argv.slice(2);
  const flags = args.filter((a) => a.startsWith('--'));
  const repoNames = args.filter((a) => !a.startsWith('--'));

  if (repoNames.length === 0) {
    console.error(
      'Usage: node deleteRepos.js <repo1> [repo2 ...] [--yes]'
    );
    process.exit(1);
  }

  const confirm = flags.includes(CONFIRM_FLAG);
  return { repoNames, confirm };
}

// ---------- github helpers ----------
async function repoExists(octokit, owner, repoName) {
  try {
    await octokit.repos.get({ owner, repo: repoName });
    return true;
  } catch (err) {
    if (err.status === 404) return false;
    throw err;
  }
}

async function deleteRepo(octokit, owner, repoName) {
  await octokit.repos.delete({ owner, repo: repoName });
}

// ---------- main ----------
async function main() {
  const { repoNames, confirm } = parseArgs(process.argv);

  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.error('Error: GITHUB_TOKEN is not set (check your .env file).');
    process.exit(1);
  }

  const octokit = new Octokit({ auth: token });
  const owner = await getAuthenticatedUser(octokit);
  console.log(`Authenticated as ${owner}.`);

  if (!confirm) {
    console.log(
      '\nDRY RUN (no --yes flag). The following repos would be deleted:'
    );
    for (const name of repoNames) {
      console.log(`  - ${owner}/${name}`);
    }
    console.log('\nRe-run with --yes to actually delete.');
    return;
  }

  console.log(`\nDeleting ${repoNames.length} repo(s)...\n`);

  const deleted = [];
  const missing = [];
  const failed = [];

  for (const name of repoNames) {
    try {
      const exists = await repoExists(octokit, owner, name);
      if (!exists) {
        console.log(`  ? ${owner}/${name} does not exist, skipping.`);
        missing.push(name);
        continue;
      }
      await deleteRepo(octokit, owner, name);
      console.log(`  - Deleted ${owner}/${name}`);
      deleted.push(name);
    } catch (err) {
      // 403 usually means the token lacks the delete_repo scope.
      const hint =
        err.status === 403
          ? ' (token may be missing `delete_repo` scope)'
          : '';
      console.error(`  ! Failed to delete ${owner}/${name}: ${err.message}${hint}`);
      failed.push({ name, message: err.message });
    }
  }

  console.log('\n=== Summary ===');
  console.log(`Deleted: ${deleted.length}`);
  console.log(`Missing: ${missing.length}`);
  console.log(`Failed:  ${failed.length}`);

  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal:', err.message);
  if (err.response && err.response.data) {
    console.error(err.response.data);
  }
  process.exit(1);
});
