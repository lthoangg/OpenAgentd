/**
 * Which session a Send or Stop belongs to. The user can open another session
 * while the server has not answered, so the action captures its target when
 * it starts and never reads "the current session" again after a wait.
 */
import type { AgentStore, SendTarget } from './types'

type Session = Pick<AgentStore, 'sessionId' | '_workspace' | '_sessionGeneration' | 'sessionModel' | 'sessionThinkingLevel'>

/** The session on screen. */
export function sendTarget(state: Session): SendTarget {
  return {
    sessionId: state.sessionId,
    workspace: state._workspace,
    generation: state._sessionGeneration,
    model: state.sessionModel || null,
    thinkingLevel: state.sessionThinkingLevel || null,
  }
}

/** Whether ``target`` is on screen; a new chat still is once it has its session. */
export function isTargetOpen(state: Session, target: SendTarget): boolean {
  return target.sessionId === null ? state._sessionGeneration === target.generation : state.sessionId === target.sessionId
}
