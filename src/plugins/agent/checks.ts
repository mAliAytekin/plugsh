import fs from 'node:fs'
import path from 'node:path'
import type { TurnState, TurnToolRecord } from '../../core/types.ts'

/** Extensions whose changes call for a check before finishing (D-78). */
export const DEFAULT_SOURCE_EXTENSIONS: readonly string[] = [
  '.py', '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx', '.vue', '.svelte',
  '.go', '.rs', '.java', '.kt', '.kts', '.scala', '.groovy', '.c', '.h', '.cc', '.cpp', '.cxx',
  '.hpp', '.cs', '.fs', '.rb', '.php', '.swift', '.m', '.mm', '.dart', '.lua', '.r', '.jl',
  '.ex', '.exs', '.erl', '.hs', '.ml', '.clj', '.zig', '.nim', '.pl', '.sh', '.bash', '.zsh',
  '.ps1', '.sql',
]

export function isSourcePath(file: string, extensions: readonly string[] = DEFAULT_SOURCE_EXTENSIONS): boolean {
  return extensions.includes(path.extname(file).toLowerCase())
}

const CHECK_WORDS =
  /(^|[\s;&|(/])(test|tests|pytest|unittest|jest|vitest|mocha|ava|tap|tsc|typecheck|lint|eslint|ruff|mypy|pyright|flake8|pylint|cargo|go|make|gradle|gradlew|mvn|npm|npx|pnpm|yarn|bun|deno|node|python|python3|py|ruby|rspec|php|phpunit|dotnet|swift|java|javac|gcc|clang|ctest|check|build|verify)([\s;&|)]|$)/i

/** Whether an exec call looks like it checks code rather than only reading or writing files. */
export function looksLikeCheck(command: string, testCommand?: string): boolean {
  const cmd = command.trim()
  if (!cmd) return false
  if (testCommand && cmd.includes(testCommand)) return true
  return CHECK_WORDS.test(cmd)
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function listNames(dir: string): string[] {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

/** Finds the project's test command from its manifest files; undefined when none is evident. */
export function detectTestCommand(root: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const pkg = readJson(path.join(root, 'package.json'))
  if (pkg) {
    const scripts = (pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}) as Record<string, unknown>
    const exists = (name: string) => fs.existsSync(path.join(root, name))
    const runner = exists('bun.lock') || exists('bun.lockb')
      ? 'bun run'
      : exists('pnpm-lock.yaml') ? 'pnpm' : exists('yarn.lock') ? 'yarn' : 'npm'
    const test = scripts.test
    if (typeof test === 'string' && test.trim() && !/no test specified/i.test(test)) {
      return runner === 'npm' ? 'npm test' : `${runner} test`
    }
    if (typeof scripts.typecheck === 'string') {
      return runner === 'npm' ? 'npm run typecheck' : `${runner} typecheck`
    }
  }
  if (fs.existsSync(path.join(root, 'go.mod'))) return 'go test ./...'
  if (fs.existsSync(path.join(root, 'Cargo.toml'))) return 'cargo test'

  const python = platform === 'win32' ? 'python' : 'python3'
  const pyproject = readText(path.join(root, 'pyproject.toml'))
  const usesPytest =
    pyproject.includes('[tool.pytest') ||
    fs.existsSync(path.join(root, 'pytest.ini')) ||
    fs.existsSync(path.join(root, 'conftest.py')) ||
    readText(path.join(root, 'setup.cfg')).includes('[tool:pytest]') ||
    readText(path.join(root, 'tox.ini')).includes('[pytest]')
  if (usesPytest) return `${python} -m pytest -q`

  const rootTests = listNames(root).filter((n) => /^test_.*\.py$|_test\.py$/.test(n))
  const testsDir = path.join(root, 'tests')
  const dirTests = listNames(testsDir).filter((n) => /^test.*\.py$/.test(n))
  if (rootTests.length > 0 || dirTests.length > 0) {
    const sample = [...rootTests.map((n) => path.join(root, n)), ...dirTests.map((n) => path.join(testsDir, n))]
    if (sample.some((file) => /^\s*(import pytest|from pytest\b)/m.test(readText(file)))) {
      return `${python} -m pytest -q`
    }
    return dirTests.length > 0 && rootTests.length === 0
      ? `${python} -m unittest discover -s tests`
      : `${python} -m unittest`
  }

  if (/^test\s*:/m.test(readText(path.join(root, 'Makefile')))) return 'make test'
  return undefined
}

/** Index of the last record that changed a source file, or -1. */
export function lastSourceChangeIndex(
  turn: TurnState,
  extensions: readonly string[] = DEFAULT_SOURCE_EXTENSIONS,
): number {
  for (let i = turn.records.length - 1; i >= 0; i--) {
    if (turn.records[i]!.changed.some((file) => isSourcePath(file, extensions))) return i
  }
  return -1
}

/** Check-like exec calls that ran after the last source change (D-78). */
export function checksSinceLastChange(
  turn: TurnState,
  testCommand?: string,
  extensions: readonly string[] = DEFAULT_SOURCE_EXTENSIONS,
): { changeIndex: number; checks: TurnToolRecord[] } {
  const changeIndex = lastSourceChangeIndex(turn, extensions)
  if (changeIndex === -1) return { changeIndex, checks: [] }
  const isCheck = (r: TurnToolRecord) => r.tags.includes('exec') && !r.skipped && looksLikeCheck(r.subject, testCommand)
  const checks = turn.records.slice(changeIndex + 1).filter(isCheck)
  const change = turn.records[changeIndex]!
  // A command that both edited and ran a check (e.g. `sed -i … && pytest`) counts for itself.
  if (checks.length === 0 && isCheck(change) && testCommand && change.subject.includes(testCommand)) {
    checks.push(change)
  }
  return { changeIndex, checks }
}
