// Reads files from a git ref without checking it out, so indexing never touches a working tree.
import { execFileSync } from 'node:child_process';

export class GitTree {
  constructor(repo, ref) {
    this.repo = repo;
    this.ref = ref;
    this.commit = this.#git(['rev-parse', `${ref}^{commit}`]).trim();
    this.files = this.#git(['ls-tree', '-r', '--name-only', this.commit]).split('\n').filter(Boolean);
    this.fileSet = new Set(this.files);
  }

  #git(args) {
    return execFileSync('git', ['-C', this.repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  }

  has(path) {
    return this.fileSet.has(path);
  }

  list(prefix, suffix = '') {
    return this.files.filter((f) => f.startsWith(prefix) && f.endsWith(suffix));
  }

  read(path) {
    return this.#git(['show', `${this.commit}:${path}`]);
  }
}
