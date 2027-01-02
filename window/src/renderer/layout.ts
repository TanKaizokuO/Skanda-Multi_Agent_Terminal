/**
 * How the room beside the sidebar is shared out: a tree of splits whose leaves are panes.
 * Only plain values, so that it can be remembered as it is. The core knows nothing of it.
 */

/** What a pane shows. Another kind is one more member here, and its part in `idOf` and in `Panes.tsx`. */
export type Pane =
  | { type: 'chat'; /** The chat's key, which outlives its id. */ chat: string }
  /** A file that is open; the core reads and saves it inside `root`. */
  | { type: 'file'; root: string; path: string }
  /** A web page, by the name it has in the main process. */
  | { type: 'browser'; page: string }
/** `first` is at the left or on top, and `share` is its part of the room. */
export type Split = { dir: 'row' | 'column'; share: number; first: Tree; second: Tree }
export type Tree = Pane | Split
/** `at` is the pane that has the keyboard. */
export type Layout = { tree: Tree; at: Pane }

export type Side = 'left' | 'right' | 'up' | 'down'
/** Parts of the whole room, from 0 to 1. */
export type Box = { x: number; y: number; w: number; h: number }
/** The line between the two halves of a split. `path` leads to it from the root: 0 for the first half, 1 for the second. */
export type Edge = { path: string; dir: Split['dir']; share: number; box: Box }

export const MOST = 4
export const WHOLE: Box = { x: 0, y: 0, w: 1, h: 1 }
/** The smallest part of a split that a half can have. */
const LEAST = 0.15

const isSplit = (tree: Tree): tree is Split => 'dir' in tree
/** The same thing is never in two panes, so what a pane shows also names it. */
export const idOf = (pane: Pane): string => `${pane.type}:${pane.type === 'chat' ? pane.chat : pane.type === 'file' ? pane.path : pane.page}`
export const same = (a: Pane, b: Pane): boolean => idOf(a) === idOf(b)

export const chatPane = (chat: string): Pane => ({ type: 'chat', chat })
export const filePane = (root: string, path: string): Pane => ({ type: 'file', root, path })
export const browserPane = (page: string): Pane => ({ type: 'browser', page })
export const alone = (pane: Pane): Layout => ({ tree: pane, at: pane })

export const panes = (tree: Tree): Pane[] => (isSplit(tree) ? [...panes(tree.first), ...panes(tree.second)] : [tree])
export const has = (layout: Layout, pane: Pane): boolean => panes(layout.tree).some((p) => same(p, pane))

function halves({ dir, share }: Split, { x, y, w, h }: Box): [Box, Box] {
  return dir === 'row'
    ? [{ x, y, w: w * share, h }, { x: x + w * share, y, w: w * (1 - share), h }]
    : [{ x, y, w, h: h * share }, { x, y: y + h * share, w, h: h * (1 - share) }]
}

/** Where each pane is. */
export function boxes(tree: Tree, box = WHOLE): { pane: Pane; box: Box }[] {
  if (!isSplit(tree)) return [{ pane: tree, box }]
  const [first, second] = halves(tree, box)
  return [...boxes(tree.first, first), ...boxes(tree.second, second)]
}

export const boxOf = (tree: Tree, pane: Pane): Box => boxes(tree).find((b) => same(b.pane, pane))?.box ?? WHOLE

/** Every edge that can be dragged, with the room its split has. */
export function edges(tree: Tree, box = WHOLE, path = ''): Edge[] {
  if (!isSplit(tree)) return []
  const [first, second] = halves(tree, box)
  return [{ path, dir: tree.dir, share: tree.share, box }, ...edges(tree.first, first, `${path}0`), ...edges(tree.second, second, `${path}1`)]
}

function replaced(tree: Tree, by: (pane: Pane) => Tree): Tree {
  return isSplit(tree) ? { ...tree, first: replaced(tree.first, by), second: replaced(tree.second, by) } : by(tree)
}

/** The tree without a pane, whose room goes to the other half of its split. */
function pruned(tree: Tree, pane: Pane): Tree | null {
  if (!isSplit(tree)) return same(tree, pane) ? null : tree
  const first = pruned(tree.first, pane)
  const second = pruned(tree.second, pane)
  return first && second ? { ...tree, first, second } : (first ?? second)
}

/** Closes a pane. When it had the keyboard, the one that takes its room gets it. Null when it was the last. */
export function close(layout: Layout, pane: Pane): Layout | null {
  const tree = pruned(layout.tree, pane)
  if (!tree) return null
  if (!same(layout.at, pane)) return { ...layout, tree }
  const { x, y } = boxOf(layout.tree, pane)
  const heir = boxes(tree).find(({ box: b }) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h)
  return { tree, at: heir?.pane ?? panes(tree)[0]! }
}

/** Puts a pane beside another one and gives it the keyboard. One that is already here moves. Null when there is no room. */
export function split(layout: Layout, to: Pane, side: Side, pane: Pane): Layout | null {
  if (same(to, pane) || !has(layout, to)) return null
  const tree = pruned(layout.tree, pane)
  if (!tree || panes(tree).length >= MOST) return null
  const before = side === 'left' || side === 'up'
  return {
    at: pane,
    tree: replaced(tree, (p) =>
      same(p, to) ? { dir: side === 'left' || side === 'right' ? 'row' : 'column', share: 0.5, first: before ? pane : p, second: before ? p : pane } : p,
    ),
  }
}

/** Shows `pane` where `to` is, and gives it the keyboard. One that is already here trades places with it. */
export function put(layout: Layout, to: Pane, pane: Pane): Layout {
  return { at: pane, tree: replaced(layout.tree, (p) => (same(p, to) ? pane : same(p, pane) ? to : p)) }
}

/** Moves the edge at `path`. */
export function resize(layout: Layout, path: string, share: number): Layout {
  const go = (tree: Tree, rest: string): Tree => {
    if (!isSplit(tree)) return tree
    if (!rest) return { ...tree, share: Math.min(1 - LEAST, Math.max(LEAST, share)) }
    return rest[0] === '0' ? { ...tree, first: go(tree.first, rest.slice(1)) } : { ...tree, second: go(tree.second, rest.slice(1)) }
  }
  return { ...layout, tree: go(layout.tree, path) }
}

/** Moves the nearest edge of the pane with the keyboard to one side. */
export function nudge(layout: Layout, side: Side, by = 0.05): Layout {
  const dir = side === 'left' || side === 'right' ? 'row' : 'column'
  const { x, y, w, h } = boxOf(layout.tree, layout.at)
  const around = ({ box: b }: Edge) => x >= b.x && y >= b.y && x + w <= b.x + b.w + 1e-9 && y + h <= b.y + b.h + 1e-9
  // The inner splits come last.
  const edge = edges(layout.tree).findLast((e) => e.dir === dir && around(e))
  return edge ? resize(layout, edge.path, edge.share + (side === 'left' || side === 'up' ? -by : by)) : layout
}

/** The pane at one side of the one with the keyboard. */
export function toward(layout: Layout, side: Side): Pane | null {
  const from = boxOf(layout.tree, layout.at)
  const [cx, cy] = [from.x + from.w / 2, from.y + from.h / 2]
  const near = 1e-6
  const touching = boxes(layout.tree).filter(({ box: b }) => {
    if (side === 'left' || side === 'right') {
      const meets = side === 'left' ? Math.abs(b.x + b.w - from.x) < near : Math.abs(from.x + from.w - b.x) < near
      return meets && b.y < from.y + from.h - near && from.y < b.y + b.h - near
    }
    const meets = side === 'up' ? Math.abs(b.y + b.h - from.y) < near : Math.abs(from.y + from.h - b.y) < near
    return meets && b.x < from.x + from.w - near && from.x < b.x + b.w - near
  })
  // Of several, the one across from the middle.
  const across = ({ box: b }: { box: Box }) => (side === 'left' || side === 'right' ? cy >= b.y && cy < b.y + b.h : cx >= b.x && cx < b.x + b.w)
  return (touching.find(across) ?? touching[0])?.pane ?? null
}

/** A layout is remembered while it has two panes and a chat, by which it is found again. */
const lasting = (layout: Layout): boolean => isSplit(layout.tree) && panes(layout.tree).some((p) => p.type === 'chat')

/**
 * All layouts after `next` took the place of `old`, the latest first. Each thing is in one of them only, and a
 * pane that is alone needs none.
 */
export function kept(layouts: Layout[], old: Layout | null, next: Layout | null): Layout[] {
  const mine = next ? panes(next.tree) : []
  const others = layouts.filter((l) => l !== old).map((l) => mine.reduce<Layout | null>((rest, pane) => rest && close(rest, pane), l))
  return [next, ...others].filter((l) => l !== null).filter(lasting)
}

/** The layouts without the chats that are no longer there. */
export function living(layouts: Layout[], chats: Set<string>): Layout[] {
  const gone = (l: Layout) => panes(l.tree).filter((p) => p.type === 'chat' && !chats.has(p.chat))
  return layouts.map((l) => gone(l).reduce<Layout | null>((rest, pane) => rest && close(rest, pane), l)).filter((l) => l !== null).filter(lasting)
}

/** The layouts without web pages, which end with the window: none loads before the user asks for it. */
export const withoutPages = (layouts: Layout[]): Layout[] =>
  layouts.map((l) => panes(l.tree).filter((p) => p.type === 'browser').reduce<Layout | null>((rest, pane) => rest && close(rest, pane), l)).filter((l) => l !== null).filter(lasting)
