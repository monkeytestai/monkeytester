/**
 * Single-active-run lock per `.monkeytest/` directory.
 *
 * Combines an in-process Set (for concurrent calls in one MCP server) with a
 * lock file `<monkeyDir>/.mcp.lock` (for multiple server processes pointing at
 * the same repo). Stale lock files from dead PIDs are cleaned up automatically.
 */

import { mkdirSync, openSync, closeSync, writeSync, readFileSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { McpToolError } from './errors.js';

const activeDirs = new Set<string>();

interface LockPayload {
  pid: number;
  startedAt: string;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    // EPERM means the process exists but belongs to another user.
    return code === 'EPERM';
  }
}

function tryRemoveStaleLock(lockPath: string): boolean {
  try {
    const raw = readFileSync(lockPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LockPayload>;
    if (typeof parsed.pid === 'number' && !isPidAlive(parsed.pid)) {
      unlinkSync(lockPath);
      return true;
    }
  } catch {
    // If the file disappeared or is unreadable/corrupt, remove it once.
    try { unlinkSync(lockPath); return true; } catch { return false; }
  }
  return false;
}

/**
 * Acquire an exclusive lock for `monkeyDir` (e.g. `<projectDir>/.monkeytest`).
 * Returns a release callback that must be invoked in a `finally` block.
 * Throws `McpToolError('run_in_progress', ...)` if a run is already active.
 */
export function acquireRunLock(monkeyDir: string): () => void {
  const canonicalDir = resolve(monkeyDir);
  if (activeDirs.has(canonicalDir)) {
    throw new McpToolError(
      'run_in_progress',
      `A monkeytester run is already active in ${canonicalDir}. Wait for it to finish before starting another.`,
    );
  }

  mkdirSync(canonicalDir, { recursive: true });
  const lockPath = resolve(canonicalDir, '.mcp.lock');
  const payload: LockPayload = { pid: process.pid, startedAt: new Date().toISOString() };

  const writeLockFile = () => {
    const fd = openSync(lockPath, 'wx');
    try {
      writeSync(fd, JSON.stringify(payload));
    } finally {
      closeSync(fd);
    }
  };

  try {
    writeLockFile();
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EEXIST') {
      if (tryRemoveStaleLock(lockPath)) {
        try {
          writeLockFile();
        } catch {
          throw new McpToolError(
            'run_in_progress',
            `A monkeytester run is already active in ${canonicalDir}.`,
          );
        }
      } else {
        throw new McpToolError(
          'run_in_progress',
          `A monkeytester run is already active in ${canonicalDir}.`,
        );
      }
    } else {
      throw err;
    }
  }

  activeDirs.add(canonicalDir);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeDirs.delete(canonicalDir);
    try { unlinkSync(lockPath); } catch { /* already removed */ }
  };
}
