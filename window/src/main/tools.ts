/**
 * Tools of agents that the window carries out. The core has asked the user by the time one gets here,
 * and stops waiting for it after the time limit it has for that tool.
 */
import type { Content, ToolCall } from '../shared/protocol'

type Carry = (tool: string, args: unknown, chat: number) => Promise<Content[]>

/** By the id of their group in `core/src/tools.rs`. */
export const carriers: Record<string, Carry> = {}

/** What to send as `tool.answer`. An agent reads the text of an error. */
export async function carryOut({ call, chat, group, tool, arguments: args }: ToolCall): Promise<{ call: number; content?: Content[]; error?: string }> {
  try {
    if (!Object.hasOwn(carriers, group)) throw new Error('This window does not have that tool.')
    return { call, content: await carriers[group]!(tool, args, chat) }
  } catch (error) {
    return { call, error: (error as Error).message }
  }
}
