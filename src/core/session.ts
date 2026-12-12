import { Context, Service } from 'cordis'
import type { ChatMessage } from './types.ts'

export type LogEntryPayload =
  | {
      t: 'session'
      v: 1
      workspace: string
      profile: string
      mode: string
      resumedFrom?: string
    }
  | { t: 'message'; msg: ChatMessage }
  | { t: 'tool-start'; callId: string; tool: string; args: string }
  | { t: 'tool-end'; callId: string; result: ChatMessage }
  | { t: 'compact'; id: string; fromSeq: number; toSeq: number; summary: string }
  | { t: 'compact-undo'; compactId: string }
  | { t: 'mode'; mode: string }
  | { t: 'model'; model: string; pinned: boolean }
  | {
      t: 'permission'
      callId: string
      decision: 'allow' | 'deny'
      by: 'rule' | 'user' | 'yes'
    }
  | { t: 'clear' }
  | { t: 'note'; kind: string; step: number; detail?: string }
  | { t: 'end'; reason: 'exit' | 'interrupt' | 'error' }

export type LogEntryInput = LogEntryPayload & {
  agent?: string
  ts?: number
}

export type LogEntry = LogEntryPayload & {
  ts: number
  seq: number
  agent?: string
}

export interface SessionInfo {
  id: string
  workspace: string
  profile: string
  startedAt: number
  updatedAt: number
  logPath: string
}

export interface ReopenResult {
  lastSeq: number
  repairedBytes: number
}

/**
 * Pure interface for the append-only session log (D-47, D-49, D-56).
 * Disk I/O lives in `plugins/config-fs.ts` to keep `src/core/` isolated.
 */
export abstract class SessionLog extends Service {
  constructor(ctx: Context) {
    super(ctx, 'session')
  }

  abstract readonly id: string
  abstract readonly logPath: string
  abstract append(entry: LogEntryInput, opts?: { sync?: boolean }): Promise<LogEntry>
  abstract read(id?: string): AsyncIterable<LogEntry>
  abstract reopen(id: string): Promise<ReopenResult>
  abstract list(filter?: { workspace?: string }): SessionInfo[]
}

declare module 'cordis' {
  interface Context {
    session: SessionLog
  }
}
