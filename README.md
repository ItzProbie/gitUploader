# gitUploader

Small set of Node.js scripts to create GitHub repos and upload local folders
to them via the GitHub REST API. No `git` CLI required.

## Scripts

| Script | Purpose |
| --- | --- |
| `upload.js` | Create a single repo and upload one folder to it. |
| `batchUpload.js` | Loop over every subfolder of a parent dir, create a public repo for each, and upload its contents. |
| `deleteRepos.js` | Delete one or more repos owned by the authenticated user. |

## Prerequisites

- Node.js 18 or newer.
- A GitHub **Personal Access Token (classic)** with the following scopes:
  - `repo` — required for creating repos and pushing content.
  - `delete_repo` — required **only** if you plan to use `deleteRepos.js`.
- The token stored in a `.env` file at the project root:

  ```env
  GITHUB_TOKEN=ghp_your_token_here
  ```

Create a token at <https://github.com/settings/tokens>.

## Install

```bash
npm install
```

## upload.js — single repo upload

Creates a new repo named `<repo-name>` on your account and uploads everything
inside `<local-dir>`. Honors `.gitignore` inside the folder and always skips
`.git/`. Errors out if the repo already exists.

### Usage

```
node upload.js <repo-name> <local-dir> [--public | --private]
```

- Default visibility is **private** when neither flag is given.
- Pass `--public` or `--private` explicitly to be clear.

### Examples

Upload `./my-project` as a private repo named `my-project`:

```bash
node upload.js my-project ./my-project
```

Upload the same folder as a public repo:

```bash
node upload.js my-project ./my-project --public
```

Upload from anywhere on disk:

```bash
node upload.js experiments /Users/piykul/code/experiments --public
```

## batchUpload.js — many folders, many repos

Walks the immediate subfolders of `<parent-dir>` and creates one **public**
repo per folder, named after the folder. Loose files in `<parent-dir>` are
ignored. If a repo with the same name already exists, that folder is skipped
and its name is written to `skipped-repos.txt` in the current directory.

### Usage

```
node batchUpload.js <parent-dir>
```

### Example

Given this layout:

```
parentFolder/
├── project-a/
│   └── hello.txt
├── project-b/
│   ├── src/index.js
│   └── README.md
└── notes.md        (loose file — ignored)
```

Run:

```bash
node batchUpload.js ./parentFolder
```

Result:

- `project-a` and `project-b` are created as public repos on your account.
- Each gets the contents of its matching folder.
- `notes.md` is skipped because it's not inside a subfolder.
- If either repo already existed, its name is appended to
  `skipped-repos.txt` and the script continues with the next folder.

### About the auto-generated README

Each new repo is created with `auto_init: true`, so GitHub seeds the first
commit with its own `README.md`. If your uploaded folder also contains a
`README.md`, your version overwrites GitHub's on the current branch —
GitHub's version only lives in the initial commit in history.

## deleteRepos.js — delete repos

Deletes one or more repos owned by the authenticated user. Requires the PAT
to have the `delete_repo` scope.

Without `--yes`, the script runs in dry-run mode: it prints what it would
delete and exits without calling the API.

### Usage

```
node deleteRepos.js <repo1> [repo2 ...] [--yes]
```

### Examples

Dry run — see what would be deleted:

```bash
node deleteRepos.js project-a project-b
```

Actually delete:

```bash
node deleteRepos.js project-a project-b --yes
```

Missing repo names are reported and skipped; the script continues with the
rest. Exits with a non-zero status only if an actual API call fails.

## Typical end-to-end flow

```bash
# 1. One-time setup
npm install
echo "GITHUB_TOKEN=ghp_..." > .env

# 2. Create repos for every subfolder of parentFolder
node batchUpload.js ./parentFolder

# 3. Clean up when you're done experimenting
node deleteRepos.js project-a project-b --yes
```

## Troubleshooting

- **`401 Bad credentials`** — token is missing, expired, or has the wrong
  scopes. Regenerate on GitHub and update `.env`.
- **`403` on delete** — PAT lacks the `delete_repo` scope.
- **`Repo "..." already exists. Aborting.`** — from `upload.js`. Pick a
  different name, or delete the existing repo with `deleteRepos.js`.
- **Deprecation warning about `POST /user/repos`** — informational only,
  the endpoint still works until 2028.
