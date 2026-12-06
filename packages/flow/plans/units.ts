import { writeFileSync } from 'node:fs'
import type { CommandResult, Flow, Role } from '../src/types.ts'
import {
  list,
  quote,
  type Reviewed,
  reviewerRoles,
  reviewers,
  revisionsOf,
  revisionUnavailable,
  round,
} from './lib/review.ts'

export const description =
  'implementers do units, in order or as their deps allow, each gated by its acceptance commands, then reviewers check'

// units: one implementer works in a git worktree of its own through units,
// in order. After each unit the runner runs the unit's acceptance commands
// itself; a failure goes back to the implementer, and a unit that fails
// --arg attempts times halts for a decision. Once every unit passes,
// reviewers check the worktree; their findings go to the implementer, every
// acceptance command runs again as after a unit, and those who found
// something check again.
//
// When any unit lists "deps", the units it builds on, units run at once
// instead, each as soon as its deps are done: an implementer of its own
// works beside the branch's worktree, on BRANCH--NAME made from BRANCH with
// its deps merged, and commits its work there. Once its acceptance commands
// pass, the runner merges it into BRANCH, one merge at a time; a merge that
// fails is undone and halts. A unit skipped is left out of BRANCH; a unit
// stopped leaves out every unit that builds on it, and BRANCH's checks.
// Once every unit is done, the acceptance commands of every unit merged run
// in BRANCH's worktree, as after a unit, and the reviewers check it there.
//
//   --arg units=PATH        the units, frozen when the run starts (required):
//                           {"units": [{"name": "parser", "task": "...",
//                           "accept": ["pnpm test parser"]}, ...]}; a unit
//                           may list "deps": ["lexer", ...]
//   --arg implementer=A     agent or template that implements (required)
//   --arg branch=NAME       the implementer's worktree branch (required)
//   --arg reviewers=A,B     agents or templates that review at the end
//   --arg brief=PATH        the brief both read, frozen
//   --arg attempts=N        tries per unit before it halts (default 2)
//   --arg rounds=N          review rounds before the run gives up (default 3)

interface Unit {
  name: string
  task: string
  accept: string[]
  // The units this one builds on, when the file names them.
  deps?: string[]
}

interface Done {
  unit: string
  result: 'passed' | 'skipped'
  tries: number
  revision: string
}

interface Review {
  passed: boolean
  round: number
  revision: string
  reviews: Reviewed[]
}

interface Result {
  // The unit a decision stopped, and the revision its last attempt recorded.
  stopped?: string
  revision?: string
  units: Done[]
  // How the branch passed the acceptance commands of every unit merged into
  // it, when units ran in parallel.
  integration?: { branch: string; passed: boolean; tries: number; revision: string }
  review?: Review
}

// What a unit run in parallel came to.
interface Outcome {
  unit: string
  outcome: 'passed' | 'skip' | 'stop'
  tries: number
  revision: string
}

interface Run {
  impl: Role
  brief: string | undefined
  attempts: number
  rounds: number
  reviewers: string[]
  // The roles the implementer and the reviewers play, which no unit takes.
  taken: string[]
}

const outputShown = 4000

export default async function units(flow: Flow): Promise<Result> {
  const { args } = flow
  for (const need of ['units', 'implementer', 'branch']) {
    if (!args[need]) throw new Error(`units needs --arg ${need}`)
  }
  const attempts = whole(args.attempts ?? '2', 'attempts')
  const rounds = whole(args.rounds ?? '3', 'rounds')
  const plan = parseUnits(await flow.freeze('units', args.units as string))
  const brief = args.brief ? await flow.freeze('brief', args.brief) : undefined
  // The reviewers' roles, checked before any work rather than met at its end.
  const names = list(args.reviewers)
  const roles = reviewerRoles(names)
  const plays = names.find((_, i) => roles[i] === 'impl')
  if (plays) throw new Error(`reviewer ${plays} would play role impl, the implementer's`)
  const impl = flow.role('impl', { agent: args.implementer as string, worktree: args.branch as string })
  const run = { impl, brief, attempts, rounds, reviewers: names, taken: ['impl', ...roles] }
  return plan.some((u) => u.deps) ? inParallel(flow, plan, run) : inOrder(flow, plan, run)
}

// inOrder has the implementer do the units one after another in its worktree.
async function inOrder(flow: Flow, plan: Unit[], run: Run): Promise<Result> {
  const done: Done[] = []
  for (const [i, unit] of plan.entries()) {
    await flow.ask(`${unit.name}/task`, run.impl, task(unit, i + 1, plan.length, run.brief))
    const dir = (await flow.bind(run.impl)).dir
    const got = await accepted(flow, run.impl, unit.name, `unit ${unit.name}`, unit.accept, dir, run.attempts, [
      'retry',
      'skip',
      'stop',
    ])
    if (got.outcome === 'stop') return { stopped: unit.name, revision: got.revision, units: done }
    done.push({
      unit: unit.name,
      result: got.outcome === 'skip' ? 'skipped' : 'passed',
      tries: got.tries,
      revision: got.revision,
    })
  }

  if (!run.reviewers.length) return { units: done }
  const dir = (await flow.bind(run.impl)).dir
  const review = await reviewed(
    flow,
    run,
    dir,
    plan.flatMap((u) => u.accept),
    done,
  )
  return { units: done, review }
}

// inParallel runs each unit as soon as the units it builds on are done, in a
// worktree of its own beside the branch's, and merges it into the branch
// once its acceptance commands pass. Which units run follows from the units
// file and the decisions alone, never from which unit finished first, so a
// resumed run runs the units it ran.
async function inParallel(flow: Flow, plan: Unit[], run: Run): Promise<Result> {
  const branch = flow.args.branch as string
  const roles = unitRoles(plan, run.taken)
  const into = (await flow.bind(run.impl)).dir
  // One git command at a time reads the branch's worktree or changes it.
  let queue: Promise<unknown> = Promise.resolve()
  const serially = (command: () => Promise<CommandResult>) => {
    const p = queue.then(command)
    queue = p.catch(() => {})
    return p
  }
  // tried runs command in the branch's worktree until it succeeds; each
  // failure halts for a decision, the question what ask makes of it.
  const tried = async (
    at: string,
    command: string,
    ask: (r: CommandResult) => string,
  ): Promise<'done' | 'skip' | 'stop'> => {
    for (let n = 1; ; n++) {
      const r = await serially(() => flow.exec(`${at}-${n}`, command, { cwd: into }))
      if (r.ok) return 'done'
      const choice = await flow.decide(`${at}-${n}/failed`, ask(r), ['retry', 'skip', 'stop'])
      if (choice !== 'retry') return choice as 'skip' | 'stop'
    }
  }

  const one = async (unit: Unit, n: number): Promise<Outcome> => {
    const own = `${branch}--${unit.name}`
    const dir = `${into}--${unit.name}`
    const made = await tried(
      `${unit.name}/worktree`,
      worktree(own, dir),
      (r) => `git could not add ${dir} on ${own}: ${lastLine(r.output)}. Fix it, then retry; or skip it, or stop.`,
    )
    if (made !== 'done') return { unit: unit.name, outcome: made, tries: 0, revision: revisionUnavailable }
    const role = flow.role(roles.get(unit.name) as string, { agent: flow.args.implementer as string, dir })
    await flow.ask(`${unit.name}/task`, role, task(unit, n, plan.length, run.brief, { own, branch }))
    const got = await accepted(
      flow,
      role,
      unit.name,
      `unit ${unit.name}`,
      [committed(own), ...unit.accept],
      dir,
      run.attempts,
      ['retry', 'skip', 'stop'],
    )
    if (got.outcome !== 'passed') return { unit: unit.name, ...got }
    const merged = await tried(`${unit.name}/merge`, merge(own), (r) => {
      const conflicts = /^conflicts: (.+)$/.exec(lastLine(r.output))?.[1]
      return conflicts
        ? `merging ${own} into ${branch} conflicts in ${conflicts.trim().split(' ').join(', ')}, and was undone. Merge ${branch} into ${own} in ${dir}, resolve the conflicts and commit, then retry; or skip it, or stop.`
        : `merging ${own} into ${branch} failed: ${lastLine(r.output)}. Fix it, then retry; or skip it, or stop.`
    })
    return { unit: unit.name, outcome: merged === 'done' ? 'passed' : merged, tries: got.tries, revision: got.revision }
  }

  // A unit runs once each unit it builds on passed or was skipped; none
  // runs that builds on a unit stopped, or on one that did not run.
  const outcomes = new Map<string, Promise<Outcome | undefined>>()
  const outcome = (unit: Unit): Promise<Outcome | undefined> => {
    let p = outcomes.get(unit.name)
    if (!p) {
      const deps = (unit.deps ?? []).map((d) => outcome(plan.find((u) => u.name === d) as Unit))
      p = Promise.all(deps).then((done) =>
        done.every((d) => d && d.outcome !== 'stop') ? one(unit, plan.indexOf(unit) + 1) : undefined,
      )
      outcomes.set(unit.name, p)
    }
    return p
  }
  // Every unit's run ends before the plan does, so that no step outlives it.
  const settled = await Promise.allSettled(plan.map(outcome))
  const failed = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected')
  if (failed) throw failed.reason
  const ran = settled.flatMap((s) => (s.status === 'fulfilled' && s.value ? [s.value] : []))
  const done = ran
    .filter((o) => o.outcome !== 'stop')
    .map(
      (o): Done => ({
        unit: o.unit,
        result: o.outcome === 'skip' ? 'skipped' : 'passed',
        tries: o.tries,
        revision: o.revision,
      }),
    )
  const stopped = ran.find((o) => o.outcome === 'stop')
  if (stopped) return { stopped: stopped.unit, revision: stopped.revision, units: done }

  // The merged units together, as each passed alone.
  const commands = plan
    .filter((u) => done.some((d) => d.unit === u.name && d.result === 'passed'))
    .flatMap((u) => u.accept)
  const got = await accepted(flow, run.impl, 'review/accept-0', `branch ${branch}`, commands, into, run.attempts, [
    'retry',
    'stop',
  ])
  const integration = { branch, passed: got.outcome === 'passed', tries: got.tries, revision: got.revision }
  if (!integration.passed || !run.reviewers.length) return { units: done, integration }
  const review = await reviewed(flow, run, into, commands, done)
  return { units: done, integration, review }
}

// reviewed has reviewers check dir until they pass or the rounds run out:
// their findings go to the implementer, commands run again as after a unit,
// and those who found something check again.
async function reviewed(flow: Flow, run: Run, dir: string, commands: string[], done: Done[]): Promise<Review> {
  const reviewTries = done.find((u) => u.unit === 'review')?.tries ?? 0
  const team = reviewers(flow, run.reviewers, dir)
  const latest = new Map<string, Reviewed>()
  let asked = team
  let previous = new Map<string, Reviewed>()
  let response: string | undefined
  for (let n = 1; ; n++) {
    const got = await round(flow, asked, n, {
      dir,
      ...(run.brief ? { brief: run.brief } : {}),
      previous,
      ...(response ? { response } : {}),
    })
    for (const r of got) latest.set(r.reviewer, r)
    const reviews = [...latest.values()]
    const failing = reviews.filter((r) => r.verdict !== 'pass')
    const review = { passed: !failing.length, round: n, revision: revisionsOf(reviews.map((r) => r.revision)), reviews }
    if (review.passed || n === run.rounds) return review
    // Keep the 0.1.0 final fix key unless the unit named review used it before its next try.
    const fixKey = reviewTries > n ? `review/final-fix-${n}` : `review/fix-${n}`
    const fixed = await flow.ask(
      fixKey,
      run.impl,
      [
        'Reviewers found issues in your work. Read their reports and fix every finding that holds:',
        ...failing.map((f) => `- ${f.reviewer}: ${f.report ?? 'wrote no report, and reviews afresh'}`),
        'End your reply with what you fixed, and why you left any finding as it is.',
      ].join('\n'),
    )
    response = flow.path('responses', `round-${n}.md`)
    writeFileSync(response, fixed.text)
    const accept = await accepted(
      flow,
      run.impl,
      `review/accept-${n}`,
      `the fixes of review round ${n}`,
      commands,
      dir,
      run.attempts,
      ['retry', 'stop'],
    )
    if (accept.outcome !== 'passed') return review
    asked = team.filter((t) => failing.some((f) => f.reviewer === t.name))
    previous = new Map(asked.map((t) => [t.role.name, latest.get(t.name) as Reviewed]))
  }
}

// accepted runs commands in dir until they all pass: each failure goes back
// to the implementer, and every attempts failures halt for a decision.
async function accepted(
  flow: Flow,
  impl: Role,
  at: string,
  what: string,
  commands: string[],
  dir: string,
  attempts: number,
  choices: ('retry' | 'skip' | 'stop')[],
): Promise<{ outcome: 'passed' | 'skip' | 'stop'; tries: number; revision: string }> {
  for (let n = 1; ; n++) {
    const checked = await check(flow, `${at}/try-${n}`, commands, dir)
    const revision = revisionsOf(checked.map((c) => c.result.revision))
    const failed = checked.filter((c) => !c.result.ok)
    if (!failed.length) return { outcome: 'passed', tries: n, revision }
    if (n % attempts === 0) {
      const others = choices.filter((c) => c !== 'retry')
      const evidence = revision === revisionUnavailable ? '' : ` The last attempt recorded ${revision}.`
      const choice = (await flow.decide(
        `${at}/after-${n}`,
        `${what} failed its acceptance commands ${n} times (${failed.map((f) => f.command).join('; ')}).${evidence} Fix it or narrow it, then retry; or ${others.map((c) => (c === 'skip' ? 'skip it' : c)).join(', or ')}.`,
        choices,
      )) as 'retry' | 'skip' | 'stop'
      if (choice !== 'retry') return { outcome: choice, tries: n, revision }
    }
    await flow.ask(`${at}/fix-${n}`, impl, fix(what, failed))
  }
}

function whole(value: string, name: string): number {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) throw new Error(`--arg ${name} is a whole number from 1`)
  return n
}

export function parseUnits(text: string): Unit[] {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch (e) {
    throw new Error(`the units file is not JSON: ${(e as Error).message}`)
  }
  const list = (doc as { units?: unknown })?.units
  if (!Array.isArray(list) || !list.length) throw new Error('the units file has no "units" list')
  const names = new Set<string>()
  const parsed = list.map((u, i) => {
    const unit = u as Partial<Unit>
    if (typeof unit.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(unit.name)) {
      throw new Error(`unit ${i + 1} needs a "name" of letters, digits, ., _ and -`)
    }
    if (names.has(unit.name)) throw new Error(`unit ${unit.name} is named twice`)
    names.add(unit.name)
    if (typeof unit.task !== 'string' || !unit.task.trim()) throw new Error(`unit ${unit.name} needs a "task"`)
    if (
      !Array.isArray(unit.accept) ||
      !unit.accept.length ||
      !unit.accept.every((c) => typeof c === 'string' && c.trim())
    ) {
      throw new Error(`unit ${unit.name} needs "accept", a list of commands`)
    }
    const kept: Unit = { name: unit.name, task: unit.task, accept: unit.accept }
    if (unit.deps !== undefined) {
      if (!Array.isArray(unit.deps) || !unit.deps.every((d) => typeof d === 'string')) {
        throw new Error(`unit ${unit.name} needs "deps", a list of unit names`)
      }
      kept.deps = unit.deps
    }
    return kept
  })
  if (!parsed.some((u) => u.deps)) return parsed
  const folded = new Map<string, string>()
  for (const unit of parsed) {
    // Run in parallel, a unit works on BRANCH--NAME, which git must take for a
    // branch, in a directory of that name, which a file system may take
    // whatever its case.
    if (/\.\.|\.$|\.lock$/.test(unit.name)) {
      throw new Error(
        `unit ${unit.name} makes no git branch name: run in parallel, a unit's name has no .. and ends in no . or .lock`,
      )
    }
    const same = folded.get(unit.name.toLowerCase())
    if (same) {
      throw new Error(
        `units ${same} and ${unit.name} differ only in case: run in parallel, their branches and worktrees would be one where case is ignored, as on macOS`,
      )
    }
    folded.set(unit.name.toLowerCase(), unit.name)
    const seen = new Set<string>()
    for (const dep of unit.deps ?? []) {
      if (dep === unit.name) throw new Error(`unit ${unit.name} depends on itself`)
      if (!names.has(dep)) throw new Error(`unit ${unit.name} depends on ${dep}, which is no unit of the file`)
      if (seen.has(dep)) throw new Error(`unit ${unit.name} names ${dep} in "deps" twice`)
      seen.add(dep)
    }
  }
  // A cycle is named as the first one met in the file's order.
  const state = new Map<string, 'open' | 'closed'>()
  const path: string[] = []
  const visit = (name: string) => {
    if (state.get(name) === 'closed') return
    if (state.get(name) === 'open') {
      throw new Error(
        `units depend on each other in a cycle: ${[...path.slice(path.indexOf(name)), name].join(' -> ')}`,
      )
    }
    state.set(name, 'open')
    path.push(name)
    for (const dep of parsed.find((u) => u.name === name)?.deps ?? []) visit(dep)
    path.pop()
    state.set(name, 'closed')
  }
  for (const unit of parsed) visit(unit.name)
  return parsed
}

// unitRoles names the units' roles in file order: u, the unit's place in
// the file and its name as a role may be named; one taken already, by a
// role of the run or an earlier unit, ends in the first free -2, -3, ...
function unitRoles(plan: Unit[], taken: string[]): Map<string, string> {
  const used = new Set(taken)
  const roles = new Map<string, string>()
  for (const [i, unit] of plan.entries()) {
    const base = `u${i + 1}-${unit.name.toLowerCase().replaceAll('.', '-')}`.slice(0, 24)
    let role = base
    for (let k = 2; used.has(role); k++) role = `${base.slice(0, 23 - String(k).length)}-${k}`
    used.add(role)
    roles.set(unit.name, role)
  }
  return roles
}

// worktree adds dir as a worktree on own, made from HEAD unless own is a
// branch already; one that is there already is the one.
function worktree(own: string, dir: string): string {
  return [
    `test "$(git -C ${quote(dir)} symbolic-ref -q HEAD 2>/dev/null)" = ${quote(`refs/heads/${own}`)} && exit 0`,
    `git worktree add -b ${quote(own)} ${quote(dir)} HEAD 2>/dev/null || git worktree add ${quote(dir)} ${quote(own)}`,
  ].join('\n')
}

// committed checks that a unit's worktree is on its branch with its work
// committed: what is committed there is what is merged.
function committed(own: string): string {
  return `test "$(git symbolic-ref -q HEAD)" = ${quote(`refs/heads/${own}`)} && test -z "$(git status --porcelain)" || { git status --short --branch; exit 1; }`
}

// merge merges own into the branch of the worktree it runs in; one that
// conflicts is undone, and its last line names the files in conflict.
function merge(own: string): string {
  return [
    `git merge --no-ff --no-edit ${quote(own)} && exit 0`,
    'git rev-parse --quiet --verify MERGE_HEAD >/dev/null || exit 1',
    `conflicts=$(git diff --name-only --diff-filter=U | tr '\\n' ' ')`,
    'git merge --abort',
    '[ -z "$conflicts" ] || echo "conflicts: $conflicts"',
    'exit 1',
  ].join('\n')
}

function lastLine(output: string): string {
  return (
    output
      .split('\n')
      .map((l) => l.trim())
      .findLast(Boolean) ?? 'no output'
  )
}

function task(
  unit: Unit,
  n: number,
  total: number,
  brief: string | undefined,
  on?: { own: string; branch: string },
): string {
  return [
    `Unit ${n} of ${total}: ${unit.name}.`,
    unit.task,
    '',
    ...(on
      ? [
          `Commit your work on branch ${on.own} before you end your turn: what is committed there is what is merged into ${on.branch}.`,
        ]
      : []),
    'When you are done, these acceptance commands check your work in your directory. Do not change them, or what they check:',
    ...unit.accept.map((c) => `  $ ${c}`),
    'End your reply with a short summary of what you changed.',
    brief ? `\nBrief:\n${brief}` : '',
  ]
    .join('\n')
    .trimEnd()
}

function fix(what: string, failed: { command: string; result: CommandResult }[]): string {
  const showRevision = failed.some((f) => f.result.revision !== undefined)
  return [
    `The acceptance commands of ${what} failed. Fix your work, not the commands:`,
    ...failed.flatMap((f) => [
      '',
      `$ ${f.command}  (exit ${f.result.code}${showRevision ? `; ${f.result.revision ?? revisionUnavailable}` : ''})`,
      f.result.output.length > outputShown ? `...\n${f.result.output.slice(-outputShown)}` : f.result.output,
    ]),
    '',
    'End your reply with what you changed.',
  ].join('\n')
}

async function check(flow: Flow, key: string, commands: string[], dir: string) {
  const checked: { command: string; result: CommandResult }[] = []
  for (const [i, command] of commands.entries()) {
    const result = await flow.gate(`${key}/accept-${i + 1}`, command, { cwd: dir, revision: true })
    checked.push({ command, result })
  }
  return checked
}
