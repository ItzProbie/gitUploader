#!/usr/bin/env node
/**
 * Create a GitHub repo and upload all files from a local directory.
 *
 * Usage:
 *   node upload.js <repo-name> <local-dir> [--public | --private]
 *
 * Requires GITHUB_TOKEN in .env (PAT with `repo` scope).
 *
 * Also exports createAndUpload() for reuse by batch scripts.
 */

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { Octokit } = require('@octokit/rest');
const { globSync } = require('glob');
const ignore = require('ignore').default;

// ---------- constants ----------
const DEFAULT_BRANCH = 'main';
const DEFAULT_COMMIT_MESSAGE = 'Initial commit';
const VISIBILITY_PUBLIC = '--public';
const VISIBILITY_PRIVATE = '--private';

// ---------- custom errors ----------
class RepoAlreadyExistsError extends Error {
  constructor(owner, repoName) {
    super(`Repo "${owner}/${repoName}" already exists.`);
    this.name = 'RepoAlreadyExistsError';
    this.owner = owner;
    this.repoName = repoName;
  }
}

// ---------- arg parsing ----------
function parseArgs(argv) {
  const args = argv.slice(2);
  const flags = args.filter((a) => a.startsWith('--'));
  const positional = args.filter((a) => !a.startsWith('--'));

  if (positional.length < 2) {
    console.error(
      'Usage: node upload.js <repo-name> <local-dir> [--public | --private]'
    );
    process.exit(1);
  }

  const [repoName, localDir] = positional;

  const hasPublic = flags.includes(VISIBILITY_PUBLIC);
  const hasPrivate = flags.includes(VISIBILITY_PRIVATE);

  if (hasPublic && hasPrivate) {
    console.error('Error: cannot pass both --public and --private.');
    process.exit(1);
  }

  // Default to private if neither flag given.
  const isPrivate = hasPublic ? false : true;

  return { repoName, localDir, isPrivate };
}

// ---------- gitignore loading ----------
function loadIgnore(localDir) {
  const ig = ignore();
  // Always ignore .git folder.
  ig.add('.git');

  const gitignorePath = path.join(localDir, '.gitignore');
  if (fs.existsSync(gitignorePath)) {
    const contents = fs.readFileSync(gitignorePath, 'utf8');
    ig.add(contents);
  }
  return ig;
}

// ---------- file collection ----------
function collectFiles(localDir) {
  const ig = loadIgnore(localDir);

  const all = globSync('**/*', {
    cwd: localDir,
    dot: true,
    nodir: true,
    absolute: false,
  });

  const filtered = all.filter((rel) => !ig.ignores(rel));

  return filtered.map((rel) => ({
    relPath: rel.split(path.sep).join('/'), // git uses forward slashes
    absPath: path.join(localDir, rel),
  }));
}

// ---------- github helpers ----------
async function getAuthenticatedUser(octokit) {
  const { data } = await octokit.users.getAuthenticated();
  return data.login;
}

async function repoExists(octokit, owner, repoName) {
  try {
    await octokit.repos.get({ owner, repo: repoName });
    return true;
  } catch (err) {
    if (err.status === 404) return false;
    throw err;
  }
}

async function createRepo(octokit, repoName, isPrivate) {
  const { data } = await octokit.repos.createForAuthenticatedUser({
    name: repoName,
    private: isPrivate,
    auto_init: true, // creates an initial commit so we have a base tree
  });
  return data;
}

async function uploadFiles(octokit, owner, repoName, files, branch, logger) {
  // 1. Get the current commit SHA of the branch.
  const ref = await octokit.git.getRef({
    owner,
    repo: repoName,
    ref: `heads/${branch}`,
  });
  const baseCommitSha = ref.data.object.sha;

  const baseCommit = await octokit.git.getCommit({
    owner,
    repo: repoName,
    commit_sha: baseCommitSha,
  });
  const baseTreeSha = baseCommit.data.tree.sha;

  // 2. Create a blob for each file.
  logger(`Uploading ${files.length} file(s)...`);
  const blobs = [];
  for (const f of files) {
    const content = fs.readFileSync(f.absPath);
    const { data } = await octokit.git.createBlob({
      owner,
      repo: repoName,
      content: content.toString('base64'),
      encoding: 'base64',
    });
    blobs.push({ path: f.relPath, sha: data.sha });
    logger(`  + ${f.relPath}`);
  }

  // 3. Build a new tree off the base tree.
  const { data: newTree } = await octokit.git.createTree({
    owner,
    repo: repoName,
    base_tree: baseTreeSha,
    tree: blobs.map((b) => ({
      path: b.path,
      mode: '100644',
      type: 'blob',
      sha: b.sha,
    })),
  });

  // 4. Commit the tree.
  const { data: newCommit } = await octokit.git.createCommit({
    owner,
    repo: repoName,
    message: DEFAULT_COMMIT_MESSAGE,
    tree: newTree.sha,
    parents: [baseCommitSha],
  });

  // 5. Move the branch ref forward.
  await octokit.git.updateRef({
    owner,
    repo: repoName,
    ref: `heads/${branch}`,
    sha: newCommit.sha,
  });
}

/**
 * Core reusable flow: create a repo and upload the local dir's files.
 *
 * @param {Object} params
 * @param {Octokit} params.octokit   Authenticated Octokit instance.
 * @param {string} params.owner      GitHub username (owner of the new repo).
 * @param {string} params.repoName   Repo name to create.
 * @param {string} params.localDir   Absolute or relative path to upload.
 * @param {boolean} params.isPrivate Repo visibility.
 * @param {Function} [params.logger] Optional log function (defaults to console.log).
 * @returns {Promise<{repo: object, fileCount: number}>}
 * @throws  {RepoAlreadyExistsError} If the repo already exists.
 */
async function createAndUpload({
  octokit,
  owner,
  repoName,
  localDir,
  isPrivate,
  logger = console.log,
}) {
  const absDir = path.resolve(localDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`"${localDir}" is not a directory.`);
  }

  if (await repoExists(octokit, owner, repoName)) {
    throw new RepoAlreadyExistsError(owner, repoName);
  }

  logger(
    `Creating ${isPrivate ? 'private' : 'public'} repo "${owner}/${repoName}"...`
  );
  const repo = await createRepo(octokit, repoName, isPrivate);
  logger(`Created: ${repo.html_url}`);

  const files = collectFiles(absDir);
  if (files.length === 0) {
    logger('No files to upload (after applying .gitignore).');
    return { repo, fileCount: 0 };
  }

  await uploadFiles(octokit, owner, repoName, files, DEFAULT_BRANCH, logger);
  logger(`Done. View at ${repo.html_url}`);
  return { repo, fileCount: files.length };
}

// ---------- main (CLI) ----------
async function main() {
  const { repoName, localDir, isPrivate } = parseArgs(process.argv);

  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.error('Error: GITHUB_TOKEN is not set (check your .env file).');
    process.exit(1);
  }

  const octokit = new Octokit({ auth: token });
  const owner = await getAuthenticatedUser(octokit);
  console.log(`Authenticated as ${owner}.`);

  try {
    await createAndUpload({
      octokit,
      owner,
      repoName,
      localDir,
      isPrivate,
    });
  } catch (err) {
    if (err instanceof RepoAlreadyExistsError) {
      console.error(`Error: ${err.message} Aborting.`);
      process.exit(1);
    }
    throw err;
  }
}

// Only run main() when invoked directly, not when required from another script.
if (require.main === module) {
  main().catch((err) => {
    console.error('Failed:', err.message);
    if (err.response && err.response.data) {
      console.error(err.response.data);
    }
    process.exit(1);
  });
}

module.exports = {
  createAndUpload,
  getAuthenticatedUser,
  RepoAlreadyExistsError,
};
