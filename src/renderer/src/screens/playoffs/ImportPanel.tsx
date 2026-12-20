import { useState } from 'react'
import { SlideOver } from '@/components/SlideOver'
import { api } from '@/lib/api'
import { errorMessage } from '@/lib/format'
import type { SharePayload } from '@shared/playoffs'
import type { ImportCodeResult } from '@shared/playoffsApi'
import { Pill, Problems } from './parts'

/** Spec §7: paste a bracket, pick or standings code from the league chat. */
export function ImportPanel({
  open,
  onClose,
  onImported
}: {
  open: boolean
  onClose: () => void
  onImported: (kind: SharePayload['kind'], bracketId: string) => void
}): React.JSX.Element {
  const [code, setCode] = useState('')
  const [refused, setRefused] = useState<Extract<ImportCodeResult, { ok: false }> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function run(acceptLate?: boolean): Promise<void> {
    setBusy(true)
    setError(null)
    setRefused(null)
    try {
      const result = await api.playoffs.importCode(code.trim(), acceptLate)
      if (result.ok) {
        setCode('')
        onImported(result.kind, result.bracketId)
      } else setRefused(result)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SlideOver open={open} title="Import a code" onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-[13.5px] leading-[1.4] text-fg-2">
          Paste a bracket, a pick code or the standings someone copied from their Playoffs page.
        </p>
        <textarea
          aria-label="Code"
          value={code}
          rows={8}
          spellCheck={false}
          placeholder="FCB1.… / FCP1.… / FCS1.…"
          onChange={(e) => {
            setCode(e.target.value)
            setRefused(null)
            setError(null)
          }}
          className="w-full resize-none rounded-[3px] border border-line bg-panel p-3 font-mono text-[12px] leading-[1.4] break-all text-fg outline-none focus:border-ink"
        />
        {error && <p className="text-bad">{error}</p>}
        {refused && (
          <div className="flex flex-col gap-2 border-l-[3px] border-bad bg-bad-s px-3 py-2.5">
            <span role="alert" className="text-[13.5px] leading-[1.35] font-semibold">
              {refused.message}
            </span>
            <Problems messages={refused.problems.map((p) => p.message)} />
            {refused.canAcceptLate && (
              <Pill
                tone="bad"
                disabled={busy}
                onClick={() => void run(true)}
                title="The entry is marked as accepted late"
                className="mt-1 self-start"
              >
                Accept anyway
              </Pill>
            )}
          </div>
        )}
        <Pill
          tone="brand"
          disabled={busy || code.trim() === ''}
          onClick={() => void run()}
          className="self-start"
        >
          {busy ? 'Importing…' : 'Import'}
        </Pill>
      </div>
    </SlideOver>
  )
}
