declare module 'marked-terminal' {
  import type { MarkedExtension } from 'marked'

  export interface MarkedTerminalOptions {
    reflowText?: boolean
    width?: number
    showSectionPrefix?: boolean
    tab?: number
    [key: string]: unknown
  }

  export function markedTerminal(options?: MarkedTerminalOptions): MarkedExtension
}
