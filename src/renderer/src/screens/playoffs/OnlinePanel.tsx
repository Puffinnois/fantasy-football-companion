import { useState } from 'react'
import { MeChip, SectionHead, ToneChip } from '@/components/edition'
import { lockText, memberRows, syncLine } from '@/lib/playoffsOnline'
import { cn } from '@/lib/utils'
import type { ChallengeSettings } from '@shared/playoffs'
import type { OnlineError, OnlineMember, OnlineState } from '@shared/playoffsApi'
import { OnOff, Pill, Row, textInput } from './parts'

export interface OnlineActions {
  signInStart: () => void
  signInCheck: () => void
  joinClaim: (code: string) => void
  findByCode: (code: string) => void
  signOut: () => void
  publish: () => void
  copy: (text: string, what: string) => void
  rotate: () => void
  joinCodeOnly: (on: boolean) => void
  undoClaim: (member: OnlineMember) => void
  deleteLeague: () => void
  syncNow: () => void
}

interface Props {
  online: OnlineState
  error: OnlineError | null
  busy: boolean
  readOnly: boolean
  /** The official bracket's name: what "Publish" sends. */
  official: string | null
  mode: ChallengeSettings['mode'] | null
  titleOf: (round: number) => string
  actions: OnlineActions
}

const time = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const DOT = { good: 'bg-good', warn: 'bg-warn', bad: 'bg-bad' }

function SignIn({ online, busy, actions }: Props): React.JSX.Element {
  const [code, setCode] = useState('')
  const { verification, published } = online
  const ready = code.trim() !== ''
  return (
    <div className="flex flex-col gap-3 pt-3">
      {verification ? (
        <div className="flex flex-col gap-3 border border-ink bg-panel p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span
              data-testid="sign-in-code"
              className="font-mono text-[26px] leading-none font-semibold"
            >
              {verification.code}
            </span>
            <Pill onClick={() => actions.copy(verification.code, 'Sign-in code')}>Copy</Pill>
          </div>
          <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[13px] leading-[1.4] text-fg-2">
            <li>
              In Sleeper, open this league and edit your team name. Replace it with the code,{' '}
              {`“${verification.code}”`}, or add the code to a short name. Sleeper cuts names at 30
              characters, so a long name leaves no room for it.
            </li>
            <li>Come back here and press Check.</li>
            <li>
              Then change the name back
              {verification.teamName ? ` to “${verification.teamName}”` : ''}. Sleeper posts each
              name change in the league chat.
            </li>
          </ol>
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone="brand" disabled={busy} onClick={actions.signInCheck}>
              Check
            </Pill>
            <Pill tone="quiet" disabled={busy} onClick={actions.signInStart}>
              New code
            </Pill>
            <span className="text-[12px] text-fg-3">
              {verification.attemptsLeft} {verification.attemptsLeft === 1 ? 'try' : 'tries'} left ·
              until {time(verification.expiresAt)}
            </span>
          </div>
        </div>
      ) : (
        <>
          <p className="text-[12.5px] leading-[1.4] text-fg-2">
            Sign in to share picks with the league live. No email or password: you prove your
            Sleeper account by adding a short code to your team name for a minute.
          </p>
          <Pill tone="brand" disabled={busy} onClick={actions.signInStart} className="self-start">
            Sign in with Sleeper
          </Pill>
        </>
      )}
      <div className="flex flex-col gap-1.5">
        <span className="text-[12.5px] leading-[1.35] text-fg-2">
          {online.joinCodeOnly
            ? 'This league also lets members in with its join code.'
            : 'Have the league’s join code?'}
        </span>
        <div className="flex gap-2">
          <input
            type="text"
            aria-label="Join code"
            value={code}
            maxLength={40}
            spellCheck={false}
            onChange={(e) => setCode(e.target.value)}
            className={cn(textInput, 'flex-1 font-mono')}
          />
          {!published?.installed && (
            <Pill disabled={busy || !ready} onClick={() => actions.findByCode(code.trim())}>
              Get bracket
            </Pill>
          )}
          {online.joinCodeOnly && (
            <Pill disabled={busy || !ready} onClick={() => actions.joinClaim(code.trim())}>
              Join
            </Pill>
          )}
        </div>
      </div>
    </div>
  )
}

function Commissioner({ online, busy, readOnly, official, actions }: Props): React.JSX.Element {
  const { published, joinCode } = online
  return (
    <section aria-label="Publishing" className="flex flex-col">
      <div className="flex min-h-[46px] items-center justify-between gap-3 border-b border-line py-2">
        <span className="min-w-0 text-[12.5px] leading-[1.35] text-fg-2">
          {published === null
            ? official === null
              ? 'Mark a bracket as official in Customise, then publish it.'
              : `“${official}” is not published yet.`
            : published.needsPublish
              ? `“${published.name}” is published; your changes since are not.`
              : `“${published.name}” is published and up to date.`}
        </span>
        {!readOnly && official !== null && (published === null || published.needsPublish) && (
          <Pill tone="brand" disabled={busy} onClick={actions.publish}>
            {published === null ? 'Publish' : 'Publish changes'}
          </Pill>
        )}
      </div>
      {joinCode !== null && (
        <>
          <Row label="Join code" help="Members find the bracket with it.">
            <span className="flex items-center gap-1.5">
              <span className="font-mono text-[14px] font-semibold">{joinCode}</span>
              <Pill
                label="Copy join code"
                onClick={() => actions.copy(joinCode, 'Join code')}
                className="px-2.5"
              >
                Copy
              </Pill>
              <Pill tone="quiet" label="New join code" disabled={busy} onClick={actions.rotate}>
                New
              </Pill>
            </span>
          </Row>
          <Row
            label="Join by code"
            help="Members claim their team with the code, without the Sleeper proof. You can undo a claim."
          >
            <OnOff
              label="Join by code"
              value={online.joinCodeOnly}
              onChange={actions.joinCodeOnly}
            />
          </Row>
        </>
      )}
    </section>
  )
}

/** Spec §8: signing in, publishing, who has joined and locked, and how fresh all of it is. */
export function OnlinePanel(props: Props): React.JSX.Element {
  const { online, error, busy, mode, titleOf, actions } = props
  const sync = syncLine(online)
  const rows = memberRows(online)
  return (
    <section aria-label="Online">
      <SectionHead
        title="Online"
        note={online.signedIn ? undefined : 'Live picks for the whole league'}
      />
      {error && (
        <p
          role="alert"
          className="mt-3 border-l-[3px] border-bad bg-bad-s px-3 py-2 text-[12.5px] leading-[1.35] font-medium"
        >
          {error.message}
        </p>
      )}
      {!online.signedIn || !online.me ? (
        <SignIn {...props} />
      ) : (
        <>
          <div className="flex min-h-[46px] items-center justify-between gap-2 border-b border-line">
            <span className="flex min-w-0 items-center gap-2 text-[13px]">
              <span className="truncate font-semibold">{online.me.displayName}</span>
              {online.commissioner && (
                <ToneChip tone="neutral" className="text-[10.5px] tracking-[0.08em]">
                  COMMISSIONER
                </ToneChip>
              )}
            </span>
            <Pill tone="quiet" disabled={busy} onClick={actions.signOut}>
              Sign out
            </Pill>
          </div>
          <div className="flex min-h-[42px] items-center justify-between gap-2 border-b border-line py-1.5">
            <span className="flex items-start gap-2 text-[12.5px] leading-[1.35] text-fg-2">
              <span className={cn('mt-[5px] size-1.5 shrink-0 rounded-full', DOT[sync.tone])} />
              {sync.text}
            </span>
            <Pill tone="quiet" disabled={busy} onClick={actions.syncNow}>
              Sync now
            </Pill>
          </div>
          {online.commissioner && <Commissioner {...props} />}
          {!online.commissioner && online.published === null && (
            <p className="py-3 text-[12.5px] text-fg-3">
              The commissioner has not published a bracket yet.
            </p>
          )}
          {rows.length > 0 && (
            <div className="pt-4">
              <div className="border-b border-line pb-1.5 font-cond text-[12px] leading-none font-extrabold tracking-[0.14em] text-fg-3 uppercase">
                Joined <span className="text-fg">{online.members.length}</span>
              </div>
              <ul aria-label="Members">
                {rows.map((r) => (
                  <li
                    key={r.key}
                    className={cn(
                      'flex min-h-[34px] items-center gap-2 border-b border-line text-[13px]',
                      r.isMe && 'bg-me'
                    )}
                  >
                    <span className="min-w-0 truncate font-semibold">{r.name}</span>
                    {r.isMe && <MeChip className="px-1 py-[2px] text-[10px]">YOU</MeChip>}
                    <span
                      className={cn(
                        'ml-auto text-right text-[12px]',
                        r.lockedRounds?.length ? 'font-medium text-good' : 'text-fg-3'
                      )}
                    >
                      {lockText(r.lockedRounds, mode, titleOf)}
                    </span>
                    {online.commissioner && r.member?.method === 'joinCode' && !r.isMe && (
                      <Pill
                        tone="quiet"
                        disabled={busy}
                        label={`Undo the claim of ${r.name}`}
                        title="Came in with the join code"
                        onClick={() => r.member && actions.undoClaim(r.member)}
                      >
                        Undo
                      </Pill>
                    )}
                  </li>
                ))}
              </ul>
              <p className="pt-1.5 text-[11.5px] leading-[1.3] text-fg-3">
                Picks stay hidden from the others until their round locks.
              </p>
            </div>
          )}
          {online.commissioner && (
            <Pill disabled={busy} onClick={actions.deleteLeague} className="mt-4 text-bad">
              Delete online data
            </Pill>
          )}
        </>
      )}
    </section>
  )
}
