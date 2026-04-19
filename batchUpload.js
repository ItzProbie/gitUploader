#!/usr/bin/env node
/**
 * Batch-create public GitHub repos from every subfolder of a parent dir.
 *
 * For each immediate subfolder of <parent-dir>:
 *   - Create a public repo named after the folder.
 *   - Upload the folder's contents to it.
 *   - If the repo already exists, skip it and record its name.
 *
 * Loose files in the parent dir are ignored.
 * Skipped repo names are written to skipped-repos.txt.
 *
 * Usage:
 *   node batchUpload.js <parent-dir>
 *
 * Requires GITHUB_TOKEN in .env (PAT with `repo` scope).
 */

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { Octokit } = require('@octokit/rest');

const {
  createAndUpload,
  getAuthenticatedUser,
  RepoAlreadyExistsError,
} = require('./upload.js');

// ---------- constants ----------
const SKIPPED_REPOS_FILE = 'skipped-repos.txt';
const BATCH_VISIBILITY_IS_PRIVATE = false; // per request: all public

// ---------- arg parsing ----------
function parseArgs(argv) {
  const args = argv.slice(2).filter((a) => !a.startsWith('--'));
  if (args.length < 1) {
    console.error('Usage: node batchUpload.js <parent-dir>');
    process.exit(1);
  }
  return { parentDir: args[0] };
}

// ---------- subfolder discovery ----------
function listSubfolders(parentDir) {
  const entries = fs.readdirSync(parentDir, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => ({
      name: e.name,
      fullPath: path.join(parentDir, e.name),
    }));
}

// ---------- main ----------
async function main() {
  const { parentDir } = parseArgs(process.argv);

  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.error('Error: GITHUB_TOKEN is not set (check your .env file).');
    process.exit(1);
  }

  const absParent = path.resolve(parentDir);
  if (!fs.existsSync(absParent) || !fs.statSync(absParent).isDirectory()) {
    console.error(`Error: "${parentDir}" is not a directory.`);
    process.exit(1);
  }

  const subfolders = listSubfolders(absParent);
  if (subfolders.length === 0) {
    console.log(`No subfolders found in "${parentDir}". Nothing to do.`);
    return;
  }

  const octokit = new Octokit({ auth: token });
  const owner = await getAuthenticatedUser(octokit);
  console.log(`Authenticated as ${owner}.`);
  console.log(`Found ${subfolders.length} subfolder(s) to process.\n`);

  const skipped = [];
  const created = [];
  const failed = [];

  for (const folder of subfolders) {
    console.log(`--- ${folder.name} ---`);
    try {
      const { repo } = await createAndUpload({
        octokit,
        owner,
        repoName: folder.name,
        localDir: folder.fullPath,
        isPrivate: BATCH_VISIBILITY_IS_PRIVATE,
      });
      created.push(repo.html_url);
    } catch (err) {
      if (err instanceof RepoAlreadyExistsError) {
        console.log(`Skipped: repo "${folder.name}" already exists.`);
        skipped.push(folder.name);
      } else {
        console.error(`Error processing "${folder.name}":`, err.message);
        failed.push({ name: folder.name, message: err.message });
      }
    }
    console.log('');
  }

  // Write skipped names to file (overwrite each run so it reflects current state).
  if (skipped.length > 0) {
    const outPath = path.resolve(SKIPPED_REPOS_FILE);
    fs.writeFileSync(outPath, skipped.join('\n') + '\n', 'utf8');
    console.log(`Wrote ${skipped.length} skipped name(s) to ${outPath}`);
  }

  // Summary.
  console.log('\n=== Summary ===');
  console.log(`Created: ${created.length}`);
  console.log(`Skipped (already exists): ${skipped.length}`);
  console.log(`Failed: ${failed.length}`);
  if (failed.length > 0) {
    for (const f of failed) {
      console.log(`  - ${f.name}: ${f.message}`);
    }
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
