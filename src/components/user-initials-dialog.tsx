import { useEffect, useState } from 'react'
import { useStore } from '@nanostores/react'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Button } from '~/components/ui/button'
import { KnownNames } from '~/components/known-names'
import {
  appReadyStore,
  loadUserSession,
  nameDialogRequestedStore,
  saveUserSession,
  userSessionLoadedStore,
  userSessionStore,
} from '~/stores/ui'

/**
 * The name your identifications are saved under. Asks once when none is set, and opens with
 * the current name filled in when you choose "Change user name…". Closing without saving
 * keeps the name you had.
 */
export function UserInitialsDialog() {
  const session = useStore(userSessionStore)
  const ready = useStore(appReadyStore)
  const requested = useStore(nameDialogRequestedStore)
  const current = session?.initials?.trim() ?? ''
  // Closed without a name: don't ask again until someone opens it from the menu.
  const [dismissed, setDismissed] = useState(false)
  const open = requested || (ready && !current && !dismissed)
  const [initials, setInitials] = useState('')

  useEffect(() => {
    // Kick off load once
    if (!userSessionLoadedStore.get()) void loadUserSession()
  }, [])

  // Each time it opens, start from the current name.
  useEffect(() => {
    if (open) setInitials(current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  function close() {
    nameDialogRequestedStore.set(false)
    if (!current) setDismissed(true)
  }

  function onSave() {
    const trimmed = (initials || '').trim()
    if (!trimmed) return
    void saveUserSession({ initials: trimmed })
    nameDialogRequestedStore.set(false)
    setDismissed(false)
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    onSave()
  }

  return (
    <Dialog open={open}>
      <DialogContent onClose={close}>
        <form onSubmit={onSubmit} className='col gap-y-8'>
          <DialogHeader>
            <DialogTitle>{current ? 'Change your name' : 'Set your Name'}</DialogTitle>
          </DialogHeader>

          <input
            className='w-full rounded border px-8 py-8 text-14 mt-12 mb-4'
            placeholder='e.g. BL'
            value={initials}
            onChange={(e) => setInitials(e.target.value)}
            autoFocus
            autoComplete='off'
            autoCorrect='off'
            data-1p-ignore
          />
          <KnownNames current={initials} onPick={setInitials} className='mb-4' />
          <p className='text-12 text-ink-secondary'>
            Your identifications are saved under this name. Pick yours if you’ve worked on this project before, or type a new one.
          </p>

          <DialogFooter>
            {current ? (
              <Button type='button' variant='outline' onClick={close}>
                Cancel
              </Button>
            ) : null}
            <Button type='submit' disabled={!initials.trim()}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
