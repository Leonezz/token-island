import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { clearProjectCache, parseGitRemoteSlug, projectFromCwd } from '../src/sources/util.js';

test('parseGitRemoteSlug normalizes SSH, HTTPS, and subgroup URLs', () => {
  assert.equal(parseGitRemoteSlug('git@github.com:Leonezz/quire.git'), 'leonezz/quire');
  assert.equal(parseGitRemoteSlug('git@github.com:Leonezz/quire'), 'leonezz/quire');
  assert.equal(parseGitRemoteSlug('https://github.com/Leonezz/Token-Island.git'), 'leonezz/token-island');
  assert.equal(parseGitRemoteSlug('ssh://git@github.com/Leonezz/quire.git'), 'leonezz/quire');
  assert.equal(parseGitRemoteSlug('https://user:tok@gitlab.com/Org/Team/Repo.git/'), 'org/team/repo');
  assert.equal(parseGitRemoteSlug(''), null);
  assert.equal(parseGitRemoteSlug('/local/path/only'), null);
});

test('projectFromCwd resolves canonical owner/repo from .git/config and worktrees', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ti-proj-test-'));
  try {
    clearProjectCache();

    // 1. Standard git repository + nested subdir
    const repoDir = path.join(root, 'stash-app');
    const subDir = path.join(repoDir, 'apps', 'desktop');
    const gitDir = path.join(repoDir, '.git');
    fs.mkdirSync(subDir, { recursive: true });
    fs.mkdirSync(gitDir, { recursive: true });
    fs.writeFileSync(
      path.join(gitDir, 'config'),
      '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = git@github.com:Leonezz/quire.git\n',
    );

    assert.equal(projectFromCwd(repoDir), 'leonezz/quire');
    assert.equal(projectFromCwd(subDir), 'leonezz/quire');

    // 2. Git worktree (.git file -> worktrees/<name> -> commondir -> main .git/config)
    const wtMeta = path.join(gitDir, 'worktrees', 'stash-app-wt');
    const wtDir = path.join(root, 'stash-app-wt');
    fs.mkdirSync(wtMeta, { recursive: true });
    fs.mkdirSync(wtDir, { recursive: true });
    fs.writeFileSync(path.join(wtMeta, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(wtDir, '.git'), `gitdir: ${wtMeta}\n`);

    assert.equal(projectFromCwd(wtDir), 'leonezz/quire');

    // 3. Non-git directory falls back to basename
    const plainDir = path.join(root, 'plain-folder');
    fs.mkdirSync(plainDir, { recursive: true });
    assert.equal(projectFromCwd(plainDir), 'plain-folder');

    // 4. Non-existent path falls back to basename
    assert.equal(projectFromCwd('/nonexistent/workspace/my-demo'), 'my-demo');
    assert.equal(projectFromCwd(''), 'unknown');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
