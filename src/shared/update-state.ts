export type UpdateState = {
  phase: 'idle' | 'checking' | 'downloading' | 'installing' | 'error'
  message: string
  percent?: number
  transferred?: number
  total?: number
}
