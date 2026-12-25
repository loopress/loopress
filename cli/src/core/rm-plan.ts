// What an `lps <resource> rm` does, decided before anything is deleted (rule 6): stop at the plan
// (--dry-run), refuse for want of a confirmation, or ask for one. Pure: the caller reads the flags and the
// terminal, and applies the plan (LoopressCommand.applyRm). The production guard is not part of
// it: it runs before any refusal or prompt, in the apply, the same as for a push.

export type RmPlanInput = {
  dryRun: boolean
  // A TTY a prompt can be shown in.
  interactive: boolean
  // Whether it needs --yes outside a TTY (most resources). The others remove with no prompt
  // (option, app), the behavior their scripts relied on.
  needsYes: boolean
  yes: boolean
}

export type RmPlan =
  // --dry-run: the plan is shown, nothing is read or deleted.
  | {action: 'dry-run'}
  // A deletion nobody confirmed: refused, the flag accepts it.
  | {action: 'refuse'; flag: '--yes'}
  // `confirm`: asked first (declined: aborted). The state is always read before the deletion (its
  // read failing stops it) and saved with the state after, so that `lps <resource> rollback` puts
  // the item back.
  | {action: 'remove'; confirm: boolean}

export function planRm(input: RmPlanInput): RmPlan {
  if (input.dryRun) return {action: 'dry-run'}
  if (!input.yes && !input.interactive && input.needsYes) return {action: 'refuse', flag: '--yes'}
  return {action: 'remove', confirm: !input.yes && input.interactive}
}
