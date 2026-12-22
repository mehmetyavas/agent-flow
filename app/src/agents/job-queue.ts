import { randomUUID } from 'crypto'

export interface QueuedJob { id: string; label: string; text: string; taskId?: string }

/** How long a sent job may take to show up as work before the agent counts as free again */
const PICKUP_MS = 15_000

/**
 * Jobs waiting for one agent. The next one leaves only when the agent is free,
 * and an agent that was just given a job is not free until it has worked on it.
 */
export class JobQueue {
  private jobs: QueuedJob[] = []
  private sentAt: number | null = null

  constructor(private readonly send: (text: string) => void) {}

  get waiting(): readonly QueuedJob[] { return this.jobs }

  add(job: Omit<QueuedJob, 'id'>): QueuedJob {
    const queued = { ...job, id: randomUUID() }
    this.jobs.push(queued)
    return queued
  }

  remove(id: string): boolean {
    const before = this.jobs.length
    this.jobs = this.jobs.filter(j => j.id !== id)
    return this.jobs.length < before
  }

  /** Something was sent past the queue */
  noteSent(now = Date.now()) { this.sentAt = now }

  isFree(idle: boolean, now = Date.now()): boolean {
    return idle && (this.sentAt === null || now - this.sentAt > PICKUP_MS)
  }

  /** Call regularly with what the agent is doing */
  tick(idle: boolean, now = Date.now()): QueuedJob | null {
    if (!idle) { this.sentAt = null; return null }
    if (!this.isFree(idle, now)) return null
    const next = this.jobs.shift()
    if (!next) return null
    this.sentAt = now
    this.send(next.text)
    return next
  }
}
