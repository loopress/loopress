// What an `lps <resource> rm` does, decided before anything is deleted (rule 6): stop at the plan
// (--dry-run), refuse for want of a confirmation, ask for one, and whether the site's state is
// saved as a rollback snapshot around the deletion. Pure: the caller reads the flags and the
// terminal, and applies the plan (LoopressCommand.applyRm). The production guard is not part of
// it: it runs before any refusal or prompt, in the apply, the same as for a push.

export type RmPlanInput = {
  dryRun: boolean
  // A TTY a prompt can be shown in.
  interactive: boolean
  // What happens outside a TTY with no --yes: `refuse` (most resources) or `remove` with no
  // prompt (option, app), the behavior their scripts relied on.
  unattended: 'refuse' | 'remove'
  yes: boolean
}

export type RmPlan =
  // --dry-run: the plan is shown, nothing is read or deleted.
  | {action: 'dry-run'}
  // A deletion nobody confirmed: refused, the flag accepts it.
  | {action: 'refuse'; flag: '--yes'}
  // `confirm`: asked first (declined: aborted). `snapshotFirst`: the state is read before the
  // deletion (its read failing stops it) and saved with the state after, so that
  // `lps <resource> rollback` puts the item back.
  | {action: 'remove'; confirm: boolean; snapshotFirst: boolean}

export function planRm(input: RmPlanInput): RmPlan {
  if (input.dryRun) return {action: 'dry-run'}
  if (!input.yes && !input.interactive && input.unattended === 'refuse') return {action: 'refuse', flag: '--yes'}
  // Nothing is deleted that cannot be undone.
  return {action: 'remove', confirm: !input.yes && input.interactive, snapshotFirst: true}
}
